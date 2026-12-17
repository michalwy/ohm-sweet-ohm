import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";

import { POST as mcpPost } from "../../src/app/api/mcp/route";
import { POST as createPart } from "../../src/app/api/v1/parts/route";
import { POST as matchingSuggestions } from "../../src/app/api/v1/supplier-matching-suggestions/route";
import {
  DELETE as deleteMatchings,
  GET as listMatchings,
  PUT as saveMatching
} from "../../src/app/api/v1/supplier-matchings/route";
import { prisma } from "../../src/server/db/prisma";
import { createAttribute } from "../../src/server/parts/attributeMutations";
import { createPartCategory } from "../../src/server/parts/categories";
import {
  ensureDefaultUnitsForWorkspace,
  getDefaultPartUnitId
} from "../../src/server/units/defaultUnits";
import { bearer, createApiTestWorkspace, createTestToken } from "./apiFixtures";

/**
 * Managing stored supplier matchings (#509): list, save, delete and "ignore", through REST and
 * MCP. None of it talks to DigiKey or TME, so no supplier is set up here.
 */

const base = "http://localhost/api/v1";
const CATEGORY = "Integrated Circuits (ICs) » Clock/Timing » Programmable Timers and Oscillators";
const CATEGORY_KEY = CATEGORY.toLocaleLowerCase("en");

type Row = {
  kind: string;
  provider: string;
  sourceKey: string;
  sourceAttributeKey: string | null;
  scopeCategoryId: string | null;
  targetId: string | null;
  targetName: string | null;
  ignored: boolean;
  timesAccepted: number;
};

async function createMatchingWorkspace(label: string) {
  const { workspace, owner } = await createApiTestWorkspace(label);

  await ensureDefaultUnitsForWorkspace(prisma, workspace.id);

  const unitId = await getDefaultPartUnitId(prisma, workspace.id);
  assert.ok(unitId);

  const timers = await createPartCategory({
    workspaceId: workspace.id,
    parentId: null,
    name: "Timers",
    isAssignable: true
  });
  const frequency = await createAttribute({
    workspaceId: workspace.id,
    name: "Frequency",
    type: "QUANTITY",
    baseUnitSymbol: "Hz"
  });
  const mounting = await createAttribute({ workspaceId: workspace.id, name: "Mounting", type: "TEXT" });
  const { value: readWrite } = await createTestToken(owner.id, workspace.id, { access: "read-write" });
  const { value: readOnly } = await createTestToken(owner.id, workspace.id, { access: "read-only" });

  return {
    workspace,
    unitId: unitId as string,
    timersId: timers.id,
    frequencyId: frequency.id,
    mountingId: mounting.id,
    readWrite,
    readOnly
  };
}

function send(method: string, path: string, token: string, body?: unknown) {
  return new Request(`${base}${path}`, {
    method,
    headers: { ...bearer(token), "content-type": "application/json" },
    ...(body === undefined ? {} : { body: JSON.stringify(body) })
  });
}

async function list(token: string, query = "") {
  const response = await listMatchings(send("GET", `/supplier-matchings${query}`, token));
  assert.equal(response.status, 200, await response.clone().text());
  return (await response.json()) as { items: Row[]; nextCursor: string | null; totalCount: number; filteredCount: number };
}

async function suggest(token: string, targetCategoryId: string | null) {
  const response = await matchingSuggestions(
    send("POST", "/supplier-matching-suggestions", token, {
      provider: "digikey",
      sourceManufacturerName: "Texas Instruments",
      sourceCategory: CATEGORY,
      sourceAttributes: [
        { name: "Frequency", value: "100kHz", unit: null },
        { name: "Mounting Type", value: "Through Hole", unit: null },
        { name: "Packaging", value: "Tube", unit: null }
      ],
      targetCategoryId
    })
  );
  assert.equal(response.status, 200, await response.clone().text());
  return (await response.json()) as {
    suggestedTargetCategoryId: string | null;
    suggestedTargetManufacturerName: string | null;
    attributeRows: Array<{
      sourceAttributeKey: string;
      suggestedTargetAttributeId: string | null;
      ignored: boolean;
    }>;
  };
}

describe("supplier matchings REST API (#509)", () => {
  test("saves a matching without creating a part, lists it and suggests it", async () => {
    const ws = await createMatchingWorkspace("matchings-save");
    const saved = await saveMatching(
      send("PUT", "/supplier-matchings", ws.readWrite, {
        provider: "digikey",
        sourceCategoryKey: CATEGORY,
        targetCategoryId: ws.timersId,
        attributeMappings: [
          { sourceAttributeKey: "Frequency", targetAttributeId: ws.frequencyId },
          { sourceAttributeKey: "mounting type::", targetAttributeId: ws.mountingId },
          { sourceAttributeKey: "Packaging", targetAttributeId: "ignore" }
        ],
        sourceManufacturerKey: "Texas Instruments",
        targetManufacturerName: "TI"
      })
    );

    assert.equal(saved.status, 200, await saved.clone().text());
    assert.deepEqual(await saved.json(), { saved: 5, removed: 0 });

    const page = await list(ws.readWrite);

    assert.equal(page.totalCount, 5);
    assert.deepEqual(
      page.items.map((row) => [row.kind, row.sourceKey, row.sourceAttributeKey, row.targetName, row.ignored]),
      [
        ["category", CATEGORY_KEY, null, "Timers", false],
        ["attribute", CATEGORY_KEY, "frequency::", "Frequency", false],
        ["attribute", CATEGORY_KEY, "mounting type::", "Mounting", false],
        ["attribute", CATEGORY_KEY, "packaging::", null, true],
        ["manufacturer", "texas instruments", null, "TI", false]
      ]
    );
    assert.ok(page.items.every((row) => row.timesAccepted === 0));
    assert.ok(
      page.items
        .filter((row) => row.kind === "attribute")
        .every((row) => row.scopeCategoryId === ws.timersId)
    );

    const unscoped = await suggest(ws.readWrite, null);

    assert.equal(unscoped.suggestedTargetCategoryId, ws.timersId);
    assert.equal(unscoped.suggestedTargetManufacturerName, "TI");

    const scoped = await suggest(ws.readWrite, ws.timersId);

    assert.deepEqual(
      scoped.attributeRows.map((row) => [row.suggestedTargetAttributeId, row.ignored]),
      [
        [ws.frequencyId, false],
        [ws.mountingId, false],
        [null, true]
      ]
    );

    const filtered = await list(ws.readWrite, "?kind=manufacturer");

    assert.equal(filtered.filteredCount, 1);
    assert.equal(filtered.totalCount, 5);

    const paged = await list(ws.readWrite, "?pageSize=2");

    assert.equal(paged.items.length, 2);
    assert.ok(paged.nextCursor);

    const second = await list(ws.readWrite, `?pageSize=2&cursor=${paged.nextCursor}`);

    assert.equal(second.items[0].sourceAttributeKey, "mounting type::");
  });

  test("a save replaces the other mappings it names; replace mode also the ones it does not", async () => {
    const ws = await createMatchingWorkspace("matchings-replace");
    const save = (body: Record<string, unknown>) =>
      saveMatching(
        send("PUT", "/supplier-matchings", ws.readWrite, {
          provider: "digikey",
          sourceCategoryKey: CATEGORY,
          targetCategoryId: ws.timersId,
          ...body
        })
      );

    await save({
      attributeMappings: [
        { sourceAttributeKey: "Frequency", targetAttributeId: ws.frequencyId },
        { sourceAttributeKey: "Mounting Type", targetAttributeId: ws.mountingId }
      ]
    });

    const remapped = await save({
      attributeMappings: [{ sourceAttributeKey: "Frequency", targetAttributeId: "ignore" }]
    });

    assert.deepEqual(await remapped.json(), { saved: 2, removed: 1 });

    let rows = (await list(ws.readWrite, "?kind=attribute")).items;

    assert.deepEqual(
      rows.map((row) => [row.sourceAttributeKey, row.ignored, row.targetId]),
      [
        ["frequency::", true, null],
        ["mounting type::", false, ws.mountingId]
      ]
    );

    const replaced = await save({
      mode: "replace",
      attributeMappings: [{ sourceAttributeKey: "Frequency", targetAttributeId: ws.frequencyId }]
    });

    assert.deepEqual(await replaced.json(), { saved: 2, removed: 2 });

    rows = (await list(ws.readWrite, "?kind=attribute")).items;

    assert.deepEqual(
      rows.map((row) => [row.sourceAttributeKey, row.targetId]),
      [["frequency::", ws.frequencyId]]
    );
  });

  test("create_part learns an ignored attribute, which wins once it is chosen more often", async () => {
    const ws = await createMatchingWorkspace("matchings-learn-ignore");
    const create = (catalogNumber: string, target: string) =>
      createPart(
        send("POST", "/parts", ws.readWrite, {
          catalogNumber,
          manufacturerName: "TI",
          unitId: ws.unitId,
          primaryCategoryId: ws.timersId,
          supplierMatching: {
            provider: "digikey",
            sourceCategoryKey: CATEGORY_KEY,
            sourceManufacturerKey: "texas instruments",
            targetCategoryId: ws.timersId,
            attributeMappings: [{ sourceAttributeKey: "mounting type::", targetAttributeId: target }]
          }
        })
      );

    assert.equal((await create("NE555P", ws.mountingId)).status, 200);
    assert.equal((await create("NE555D", "ignore")).status, 200);
    assert.equal((await create("NE555S", "ignore")).status, 200);

    const scoped = await suggest(ws.readWrite, ws.timersId);
    const mounting = scoped.attributeRows.find((row) => row.sourceAttributeKey === "mounting type::");

    assert.deepEqual(mounting, {
      ...mounting,
      suggestedTargetAttributeId: null,
      ignored: true
    });

    const rows = (await list(ws.readWrite, "?kind=attribute")).items;

    assert.deepEqual(
      rows.map((row) => [row.ignored, row.timesAccepted]).sort(),
      [
        [false, 1],
        [true, 2]
      ]
    );
  });

  test("deletes one attribute, a category, a whole category matching and a manufacturer", async () => {
    const ws = await createMatchingWorkspace("matchings-delete");

    await saveMatching(
      send("PUT", "/supplier-matchings", ws.readWrite, {
        provider: "digikey",
        sourceCategoryKey: CATEGORY,
        targetCategoryId: ws.timersId,
        attributeMappings: [
          { sourceAttributeKey: "Frequency", targetAttributeId: ws.frequencyId },
          { sourceAttributeKey: "Mounting Type", targetAttributeId: ws.mountingId },
          { sourceAttributeKey: "Packaging", targetAttributeId: "ignore" }
        ],
        sourceManufacturerKey: "Texas Instruments",
        targetManufacturerName: "TI"
      })
    );

    const remove = async (body: Record<string, unknown>) => {
      const response = await deleteMatchings(
        send("DELETE", "/supplier-matchings", ws.readWrite, { provider: "digikey", ...body })
      );
      assert.equal(response.status, 200, await response.clone().text());
      return ((await response.json()) as { deleted: number }).deleted;
    };

    assert.equal(
      await remove({ kind: "attribute", sourceKey: CATEGORY, sourceAttributeKey: "Packaging" }),
      1
    );
    assert.equal(
      await remove({ kind: "attribute", sourceKey: CATEGORY, scopeCategoryId: null }),
      0,
      "the scope without a category holds nothing"
    );
    assert.equal(await remove({ kind: "category", sourceKey: CATEGORY_KEY }), 1);
    assert.equal((await list(ws.readWrite)).totalCount, 3);
    assert.equal(await remove({ kind: "all", sourceKey: CATEGORY }), 2);
    assert.equal(await remove({ kind: "manufacturer", sourceKey: "Texas Instruments" }), 1);
    assert.equal((await list(ws.readWrite)).totalCount, 0);
  });

  test("a read-only token is refused, and another workspace's ids and matchings stay apart", async () => {
    const ws = await createMatchingWorkspace("matchings-denied");
    const other = await createMatchingWorkspace("matchings-other");

    const denied = await listMatchings(send("GET", "/supplier-matchings", ws.readOnly));

    assert.equal(denied.status, 403);

    const foreign = await saveMatching(
      send("PUT", "/supplier-matchings", ws.readWrite, {
        provider: "digikey",
        sourceCategoryKey: CATEGORY,
        targetCategoryId: null,
        attributeMappings: [{ sourceAttributeKey: "Frequency", targetAttributeId: other.frequencyId }]
      })
    );

    assert.equal(foreign.status, 404);
    assert.equal(((await foreign.json()) as { error: { code: string } }).error.code, "attribute-not-found");

    await saveMatching(
      send("PUT", "/supplier-matchings", other.readWrite, {
        provider: "digikey",
        sourceCategoryKey: CATEGORY,
        targetCategoryId: other.timersId,
        attributeMappings: []
      })
    );

    assert.equal((await list(ws.readWrite)).totalCount, 0);
    assert.equal((await list(other.readWrite)).totalCount, 1);
  });
});

describe("supplier matchings MCP tools (#509)", () => {
  test("the three tools are offered with their behaviour and work over MCP", async () => {
    const ws = await createMatchingWorkspace("matchings-mcp");
    const transport = new StreamableHTTPClientTransport(new URL("http://localhost/api/mcp"), {
      requestInit: { headers: bearer(ws.readWrite) },
      fetch: async (input, init) => mcpPost(new Request(input, init))
    });
    const client = new Client({ name: "oso-matchings-test", version: "1.0.0" });

    await client.connect(transport);

    const { tools } = await client.listTools();
    const byName = new Map(tools.map((tool) => [tool.name, tool]));

    assert.equal(byName.get("list_supplier_matchings")?.annotations?.readOnlyHint, true);
    assert.equal(byName.get("save_supplier_matching")?.annotations?.destructiveHint, true);
    assert.equal(byName.get("delete_supplier_matchings")?.annotations?.destructiveHint, true);
    assert.equal(byName.get("delete_supplier_matchings")?.annotations?.openWorldHint, false);

    const saved = await client.callTool({
      name: "save_supplier_matching",
      arguments: {
        provider: "tme",
        sourceCategoryKey: "Timers",
        targetCategoryId: ws.timersId,
        attributeMappings: [{ sourceAttributeKey: "Frequency", targetAttributeId: ws.frequencyId }]
      }
    });

    assert.equal(saved.isError, undefined);

    const listed = await client.callTool({ name: "list_supplier_matchings", arguments: { provider: "tme" } });

    assert.equal((listed.structuredContent as { filteredCount: number }).filteredCount, 2);

    const deleted = await client.callTool({
      name: "delete_supplier_matchings",
      arguments: { kind: "all", provider: "tme", sourceKey: "Timers" }
    });

    assert.deepEqual(deleted.structuredContent, { deleted: 2 });

    await client.close();
  });
});
