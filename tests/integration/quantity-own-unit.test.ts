// Before any module that loads Next.js: server actions need its request scope (isolation/requestScope.ts).
import "./isolation/nextRuntime";

import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";

import { POST as mcpPost } from "../../src/app/api/mcp/route";
import { PATCH as updateAttributeRoute } from "../../src/app/api/v1/attributes/[attributeId]/route";
import { GET as getPartRoute } from "../../src/app/api/v1/parts/[id]/route";
import { GET as listPartsRoute, POST as createPartRoute } from "../../src/app/api/v1/parts/route";
import { auth } from "../../src/server/auth/auth";
import { createBomLineItem } from "../../src/server/designs/bomLineItems";
import { createDesign } from "../../src/server/designs/designs";
import {
  attachOrOverrideCategoryAttribute,
  attachOrOverrideWorkspaceAttribute,
  createAttribute
} from "../../src/server/parts/attributeMutations";
import { getEffectivePartCategoryAttributes } from "../../src/server/parts/attributes";
import { createPartCategory } from "../../src/server/parts/categories";
import { updatePart } from "../../src/server/parts/createPart";
import { getAttributeNumericFilterWhere } from "../../src/server/parts/getAttributeNumericFilterWhere";
import { ensureDefaultUnitsForWorkspace, getDefaultPartUnitId } from "../../src/server/units/defaultUnits";
import { bearer, createApiTestWorkspace, createTestToken, uniqueSuffix } from "./apiFixtures";
import { runInRequest } from "./isolation/requestScope";
import { prisma } from "./ownerPrisma";

/**
 * A quantity written in its attribute's own unit (#623). The part dialog sends the stored values
 * back as the app displays them, so a displayed value that does not read back as itself is refused
 * or silently changed when the part is saved.
 */

const base = "http://localhost/api/v1";
const units = { tempco: "ppm/°C", wavelength: "nm", length: "m", slewRate: "V/s" } as const;

type Key = keyof typeof units;
type Part = {
  id: string;
  catalogNumber: string;
  attributeValues: Array<{ attributeId: string; displayValue: string }>;
};

/** A workspace whose owner has a session, with one category that has an attribute for each unit. */
async function createQuantityWorkspace(label: string) {
  const { workspace } = await createApiTestWorkspace(label);

  await ensureDefaultUnitsForWorkspace(prisma, workspace.id);

  const unitId = await getDefaultPartUnitId(prisma, workspace.id);
  assert.ok(unitId);

  process.env.OSO_AUTH_ALLOW_SIGN_UP = "1";
  const email = `quantity-${label}-${uniqueSuffix()}@example.test`;
  const password = "correct horse battery staple";
  const { user } = await auth.api.signUpEmail({ body: { name: `Quantity ${label}`, email, password } });
  const signedIn = await auth.api.signInEmail({ body: { email, password }, returnHeaders: true });
  const cookie = (signedIn.headers.get("set-cookie") ?? "").split(";")[0];
  const ownerRole = await prisma.role.findFirstOrThrow({
    where: { workspaceId: workspace.id, name: "owner" },
    select: { id: true }
  });

  await prisma.workspaceMember.create({
    data: { userId: user.id, workspaceId: workspace.id, roles: { create: { roleId: ownerRole.id } } }
  });

  const category = await createPartCategory({
    workspaceId: workspace.id,
    parentId: null,
    name: "Everything",
    isAssignable: true
  });
  const attributeIds = {} as Record<Key, string>;

  for (const [index, key] of (Object.keys(units) as Key[]).entries()) {
    const attribute = await createAttribute({
      workspaceId: workspace.id,
      name: key,
      type: "QUANTITY",
      baseUnitSymbol: units[key]
    });

    attributeIds[key] = attribute.id;
    await attachOrOverrideCategoryAttribute({
      workspaceId: workspace.id,
      categoryId: category.id,
      attributeId: attribute.id,
      sortOrder: index,
      defaultValue: null,
      isPrimary: false
    });
  }

  const { value: token } = await createTestToken(user.id, workspace.id, { access: "read-write" });

  async function create(catalogNumber: string, values: Partial<Record<Key, string>>) {
    const response = await createPartRoute(
      new Request(`${base}/parts`, {
        method: "POST",
        headers: { ...bearer(token), "content-type": "application/json" },
        body: JSON.stringify({
          catalogNumber,
          manufacturerName: "Acme",
          unitId,
          primaryCategoryId: category.id,
          attributeValues: Object.fromEntries(
            Object.entries(values).map(([key, value]) => [attributeIds[key as Key], value])
          )
        })
      })
    );

    assert.equal(response.status, 200, await response.clone().text());

    return (await response.json()) as Part;
  }

  /** What is stored for the part: the base value and the text the app shows. */
  async function stored(partId: string) {
    const rows = await prisma.partAttributeValue.findMany({
      where: { partId },
      select: { attributeId: true, quantityBaseValue: true, displayValue: true }
    });

    return Object.fromEntries(
      (Object.keys(units) as Key[]).flatMap((key) => {
        const row = rows.find((candidate) => candidate.attributeId === attributeIds[key]);

        return row ? [[key, [row.quantityBaseValue?.toFixed(), row.displayValue]]] : [];
      })
    );
  }

  /** Saves the part from its dialog, which submits every attribute as the app displays it. */
  async function saveUnchanged(part: Part) {
    const result = await submit(part);

    assert.equal(result.ok, true, JSON.stringify(result));
  }

  async function submit(part: Part, changed: Partial<Record<Key, string>> = {}) {
    const form = new FormData();

    form.set("workspaceSlug", workspace.slug);
    form.set("id", part.id);
    form.set("unitId", unitId as string);
    form.set("catalogNumber", part.catalogNumber);
    form.set("manufacturerName", "Acme");
    form.set("primaryCategoryId", category.id);
    for (const { attributeId, displayValue } of part.attributeValues) {
      form.set(`attributeValue:${attributeId}`, displayValue);
    }
    for (const [key, value] of Object.entries(changed)) {
      form.set(`attributeValue:${attributeIds[key as Key]}`, value);
    }

    return runInRequest(cookie, () => updatePart(form));
  }

  return { workspace, user, unitId: unitId as string, categoryId: category.id, attributeIds, token, create, stored, saveUnchanged, submit };
}

describe("a quantity in its attribute's own unit", () => {
  test("saving an unchanged part from its dialog does not turn metres into millimetres", async () => {
    const ws = await createQuantityWorkspace("metres");
    const part = await ws.create("SAME-M", { length: "5" });

    assert.deepEqual(await ws.stored(part.id), { length: ["5", "5 m"] });
    await ws.saveUnchanged(part);
    assert.deepEqual(await ws.stored(part.id), { length: ["5", "5 m"] });
  });

  test("saving an unchanged part from its dialog keeps ppm/°C, nm and V/s values", async () => {
    const ws = await createQuantityWorkspace("dialog");
    // Plain numbers are base units, whatever the unit's spelling.
    const part = await ws.create("SAME-1", { tempco: "50", wavelength: "500", slewRate: "13M" });
    const before = await ws.stored(part.id);

    assert.deepEqual(before, {
      tempco: ["50", "50 ppm/°C"],
      wavelength: ["500", "500 nm"],
      slewRate: ["13000000", "13 MV/s"]
    });
    await ws.saveUnchanged(part);
    assert.deepEqual(await ws.stored(part.id), before);
  });

  test("the dialog is told every value that was refused, and nothing is saved (#624)", async () => {
    const ws = await createQuantityWorkspace("refused");
    const part = await ws.create("REFUSED-1", { tempco: "50", length: "5" });
    const result = await ws.submit(part, { tempco: "50 ppm", length: "7", slewRate: "fast" });

    assert.ok(!result.ok);
    assert.equal(result.error, "invalid-attribute-value");
    assert.deepEqual(result.refusedValues, [
      { attributeId: ws.attributeIds.tempco, attributeName: "tempco", value: "50 ppm" },
      { attributeId: ws.attributeIds.slewRate, attributeName: "slewRate", value: "fast" }
    ]);
    assert.deepEqual(await ws.stored(part.id), { tempco: ["50", "50 ppm/°C"], length: ["5", "5 m"] });
  });

  test("a part is created from values as a datasheet writes them", async () => {
    const ws = await createQuantityWorkspace("datasheet");
    const part = await ws.create("NEW-1", {
      tempco: "50ppm/°C",
      wavelength: "500 nm",
      length: "5 mm",
      slewRate: "13V/\u03bcs"
    });

    assert.deepEqual(await ws.stored(part.id), {
      tempco: ["50", "50 ppm/°C"],
      wavelength: ["500", "500 nm"],
      length: ["0.005", "5 mm"],
      slewRate: ["13000000", "13 MV/s"]
    });
  });

  test("attribute defaults, BOM requirements and numeric filters read the same forms", async () => {
    const ws = await createQuantityWorkspace("elsewhere");
    const workspaceId = ws.workspace.id;

    await attachOrOverrideCategoryAttribute({
      workspaceId,
      categoryId: ws.categoryId,
      attributeId: ws.attributeIds.length,
      sortOrder: 0,
      defaultValue: { rawValue: "5 m" },
      isPrimary: false
    });

    const effective = await getEffectivePartCategoryAttributes({ workspaceId, categoryId: ws.categoryId });

    assert.equal(
      effective.find(({ attribute }) => attribute.id === ws.attributeIds.length)?.defaultValue?.displayValue,
      "5 m"
    );

    const design = await createDesign({
      userId: ws.user.id,
      workspaceId,
      workspaceName: ws.workspace.name,
      name: "Lamp",
      catalogNumber: "LAMP-1",
      unitId: ws.unitId
    });

    assert.ok(design.ok);

    const revision = await prisma.designRevision.findFirstOrThrow({ where: { workspaceId }, select: { id: true } });
    const line = await createBomLineItem({
      userId: ws.user.id,
      workspaceId,
      revisionId: revision.id,
      input: {
        designators: "D1",
        matchers: [{ attributeId: ws.attributeIds.wavelength, operator: "EQ", rawValue: "500 nm" }]
      }
    });

    assert.ok(line.ok, JSON.stringify(line));

    const matcher = await prisma.bomMatcher.findFirstOrThrow({
      where: { attributeId: ws.attributeIds.wavelength },
      select: { quantityBaseValue: true, displayValue: true }
    });

    assert.deepEqual([matcher.quantityBaseValue?.toFixed(), matcher.displayValue], ["500", "500 nm"]);

    const slow = await ws.create("SLOW", { slewRate: "0.5M", length: "1" });
    const fast = await ws.create("FAST", { slewRate: "13M", length: "20" });

    for (const [key, serializedFilter, expected] of [
      ["slewRate", "gte:13 V/µs", [fast.id]],
      ["length", "lt:5 m", [slow.id]]
    ] as const) {
      const where = await getAttributeNumericFilterWhere({
        attributeId: ws.attributeIds[key],
        workspaceId,
        serializedFilter
      });

      assert.ok(where, serializedFilter);
      assert.deepEqual(
        (await prisma.part.findMany({ where: { workspaceId, ...where }, select: { id: true } })).map(({ id }) => id),
        expected
      );
    }
  });
});

describe("the display unit of a quantity attribute (#625)", () => {
  type Listed = { items: Part[] };

  async function read(ws: Awaited<ReturnType<typeof createQuantityWorkspace>>, query: Record<string, string>) {
    const response = await listPartsRoute(
      new Request(`${base}/parts?${new URLSearchParams(query)}`, { headers: bearer(ws.token) })
    );

    assert.equal(response.status, 200, await response.clone().text());
    return ((await response.json()) as Listed).items;
  }

  function setAttribute(
    ws: Awaited<ReturnType<typeof createQuantityWorkspace>>,
    key: Key,
    body: Record<string, unknown>
  ) {
    return updateAttributeRoute(
      new Request(`${base}/attributes/${ws.attributeIds[key]}`, {
        method: "PATCH",
        headers: { ...bearer(ws.token), "content-type": "application/json" },
        body: JSON.stringify(body)
      }),
      { params: Promise.resolve({ attributeId: ws.attributeIds[key] }) }
    );
  }

  const shownIn = (part: Part, attributeId: string) =>
    part.attributeValues.find((value) => value.attributeId === attributeId)?.displayValue;

  test("changes how saved values are shown everywhere, not the values, sorting or filters", async () => {
    const ws = await createQuantityWorkspace("display-unit");
    const { slewRate } = ws.attributeIds;
    const fast = await ws.create("FAST", { slewRate: "13M", length: "5" });
    const slow = await ws.create("SLOW", { slewRate: "0.5M" });
    const slowest = await ws.create("SLOWEST", { slewRate: "2000" });
    const queries: Array<Record<string, string>> = [
      { sortBy: `attribute:${slewRate}`, sortDir: "asc" },
      { attributeFilters: `${slewRate}=gte:500000` },
      { attributeFilters: `${slewRate}=gte:0.5 V/µs` }
    ];
    const before = [];
    for (const query of queries) before.push((await read(ws, query)).map(({ id }) => id));

    const set = await setAttribute(ws, "slewRate", { displayUnitSymbol: "V/\u03bcs" });

    assert.equal(set.status, 200, await set.clone().text());
    assert.equal((await set.json()).displayUnitSymbol, "V/µs");

    // The dialog reads what is stored; the list and the API give the same text.
    assert.deepEqual(await ws.stored(fast.id), {
      length: ["5", "5 m"],
      slewRate: ["13000000", "13 V/µs"]
    });
    assert.deepEqual((await ws.stored(slow.id)).slewRate, ["500000", "0.5 V/µs"]);
    assert.deepEqual((await ws.stored(slowest.id)).slewRate, ["2000", "0.002 V/µs"]);

    const listed = (await read(ws, {})).find(({ id }) => id === fast.id);
    const one = await getPartRoute(new Request(`${base}/parts/${fast.id}`, { headers: bearer(ws.token) }), {
      params: Promise.resolve({ id: fast.id })
    });

    assert.ok(listed);
    assert.equal(shownIn(listed, slewRate), "13 V/µs");
    assert.equal(shownIn((await one.json()) as Part, slewRate), "13 V/µs");

    const client = new Client({ name: "oso-test", version: "1.0.0" });
    await client.connect(
      new StreamableHTTPClientTransport(new URL("http://localhost/api/mcp"), {
        requestInit: { headers: bearer(ws.token) },
        fetch: async (input, init) => mcpPost(new Request(input, init))
      })
    );
    const viaMcp = await client.callTool({ name: "get_part", arguments: { id: fast.id } });
    await client.close();
    assert.equal(shownIn(viaMcp.structuredContent as Part, slewRate), "13 V/µs");

    const after = [];
    for (const query of queries) after.push((await read(ws, query)).map(({ id }) => id));
    assert.deepEqual(after, before);
    assert.deepEqual(before[1], before[2]);
    assert.equal(before[1].length, 2);

    // Saving the dialog as it is shown keeps the value; a new value is shown in the unit too.
    await ws.saveUnchanged(listed);
    assert.deepEqual((await ws.stored(fast.id)).slewRate, ["13000000", "13 V/µs"]);
    assert.ok((await ws.submit(listed, { slewRate: "20 MV/s" })).ok);
    assert.deepEqual((await ws.stored(fast.id)).slewRate, ["20000000", "20 V/µs"]);

    // Other changes leave the unit; null goes back to the automatic prefix.
    assert.equal((await (await setAttribute(ws, "slewRate", { name: "Slew" })).json()).displayUnitSymbol, "V/µs");
    assert.equal((await setAttribute(ws, "slewRate", { displayUnitSymbol: null })).status, 200);
    assert.deepEqual((await ws.stored(fast.id)).slewRate, ["20000000", "20 MV/s"]);
    assert.deepEqual((await ws.stored(slow.id)).slewRate, ["500000", "500 kV/s"]);
  });

  test("rewrites the text of defaults and BOM requirements, and only in its own workspace", async () => {
    const ws = await createQuantityWorkspace("display-unit-elsewhere");
    const other = await createQuantityWorkspace("display-unit-other");
    const workspaceId = ws.workspace.id;
    const attributeId = ws.attributeIds.length;
    const untouched = await other.create("OTHER", { length: "5" });

    await attachOrOverrideCategoryAttribute({
      workspaceId,
      categoryId: ws.categoryId,
      attributeId,
      sortOrder: 0,
      defaultValue: { rawValue: "5 m" },
      isPrimary: false
    });
    await attachOrOverrideWorkspaceAttribute({
      workspaceId,
      attributeId,
      sortOrder: 0,
      defaultValue: { rawValue: "20 mm" },
      isPrimary: false
    });

    const design = await createDesign({
      userId: ws.user.id,
      workspaceId,
      workspaceName: ws.workspace.name,
      name: "Cable",
      catalogNumber: "CABLE-1",
      unitId: ws.unitId
    });
    assert.ok(design.ok);

    const revision = await prisma.designRevision.findFirstOrThrow({ where: { workspaceId }, select: { id: true } });
    const addLine = (designators: string) =>
      createBomLineItem({
        userId: ws.user.id,
        workspaceId,
        revisionId: revision.id,
        input: { designators, matchers: [{ attributeId, operator: "GTE", rawValue: "1.5" }] }
      });
    const matchers = async () =>
      (await prisma.bomMatcher.findMany({ where: { workspaceId }, orderBy: { createdAt: "asc" } })).map(
        ({ quantityBaseValue, displayValue }) => [quantityBaseValue?.toFixed(), displayValue]
      );

    assert.ok((await addLine("W1")).ok);
    assert.deepEqual(await matchers(), [["1.5", "1.5 m"]]);
    assert.equal((await setAttribute(ws, "length", { displayUnitSymbol: "mm" })).status, 200);
    assert.ok((await addLine("W2")).ok);
    assert.deepEqual(await matchers(), [["1.5", "1500 mm"], ["1.5", "1500 mm"]]);

    const effective = await getEffectivePartCategoryAttributes({ workspaceId, categoryId: ws.categoryId });
    const length = effective.find(({ attribute }) => attribute.id === attributeId);

    assert.equal(length?.attribute.displayUnitSymbol, "mm");
    assert.deepEqual(
      [length?.defaultValue?.quantityBaseValue, length?.defaultValue?.displayValue],
      ["5", "5000 mm"]
    );
    assert.deepEqual(
      [length?.inheritedAttribute?.defaultValue?.quantityBaseValue, length?.inheritedAttribute?.defaultValue?.displayValue],
      ["0.02", "20 mm"]
    );
    assert.deepEqual(await other.stored(untouched.id), { length: ["5", "5 m"] });
  });

  test("refuses a unit the values cannot be written in", async () => {
    const ws = await createQuantityWorkspace("display-unit-refused");
    const part = await ws.create("KEPT", { slewRate: "13M" });

    for (const displayUnitSymbol of ["V", "k", "µs"]) {
      const response = await setAttribute(ws, "slewRate", { displayUnitSymbol });

      assert.equal(response.status, 400, displayUnitSymbol);
      assert.equal((await response.json()).error.code, "invalid-display-unit");
    }
    assert.deepEqual((await ws.stored(part.id)).slewRate, ["13000000", "13 MV/s"]);

    // An attribute that is no longer a quantity has no display unit.
    assert.equal((await setAttribute(ws, "length", { displayUnitSymbol: "mm" })).status, 200);
    assert.equal((await (await setAttribute(ws, "length", { type: "TEXT" })).json()).displayUnitSymbol, null);
  });
});
