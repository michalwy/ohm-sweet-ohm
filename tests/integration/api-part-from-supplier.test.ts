import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";

import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";

import { POST as mcpPost } from "../../src/app/api/mcp/route";
import { POST as fromSupplier } from "../../src/app/api/v1/parts/from-supplier/route";
import { GET as searchSupplierParts } from "../../src/app/api/v1/supplier-parts/route";
import { GET as listMatchings, PUT as saveMatching } from "../../src/app/api/v1/supplier-matchings/route";
import { prisma } from "./ownerPrisma";
import { upsertWorkspaceDigiKeyIntegration } from "../../src/server/integrations/digikey";
import { setWorkspaceActiveSupplierProvider } from "../../src/server/integrations/providerSettings";
import {
  attachOrOverrideCategoryAttribute,
  createAttribute
} from "../../src/server/parts/attributeMutations";
import { createPartCategory } from "../../src/server/parts/categories";
import {
  ensureDefaultUnitsForWorkspace,
  getDefaultPartUnitId
} from "../../src/server/units/defaultUnits";
import { bearer, createApiTestWorkspace, createTestToken } from "./apiFixtures";

/**
 * Creating a part from a supplier catalog number (#510). DigiKey is a stub of `fetch` that records
 * every request, so the tests check that the operation sends the add-part dialog's search and
 * nothing else (the guardrail of #285).
 */

const base = "http://localhost/api/v1";

type RecordedRequest = { url: string; method: string; body: string | null };

const recorded: RecordedRequest[] = [];
const realFetch = globalThis.fetch;

const products = [
  {
    Manufacturer: { Name: "Texas Instruments" },
    ManufacturerProductNumber: "NE555P",
    Description: { ProductDescription: "IC OSC SINGLE TIMER 100KHZ 8-DIP" },
    Category: { Name: "Timers" },
    Parameters: [
      { ParameterText: "Frequency", ValueText: "100kHz" },
      { ParameterText: "Voltage - Supply", ValueText: "4.5V ~ 16V" },
      { ParameterText: "Mounting Type", ValueText: "Through Hole" },
      { ParameterText: "Packaging", ValueText: "Tube" }
    ]
  },
  {
    Manufacturer: { Name: "Texas Instruments" },
    ManufacturerProductNumber: "NE555PWR",
    Description: { ProductDescription: "IC OSC SINGLE TIMER 8-TSSOP" },
    Category: { Name: "Timers" },
    Parameters: []
  }
];

async function supplierStub(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
  const body = init?.body === undefined || init.body === null ? null : String(init.body);

  recorded.push({ url, method: init?.method ?? "GET", body });

  const json = (value: unknown) =>
    new Response(JSON.stringify(value), { status: 200, headers: { "content-type": "application/json" } });

  if (url.includes("digikey.com") && url.includes("token")) {
    return json({ access_token: "digikey-access-token" });
  }

  if (url.includes("digikey.com")) {
    return json({ Products: products, ProductsCount: products.length });
  }

  return new Response("not stubbed", { status: 500 });
}

before(() => {
  globalThis.fetch = supplierStub as typeof fetch;
});

after(() => {
  globalThis.fetch = realFetch;
});

async function takeRecorded<T>(action: () => Promise<T>) {
  recorded.length = 0;
  const result = await action();
  return { result, requests: recorded.splice(0) };
}

function send(method: string, path: string, token: string, body?: unknown) {
  return new Request(`${base}${path}`, {
    method,
    headers: { ...bearer(token), "content-type": "application/json" },
    ...(body === undefined ? {} : { body: JSON.stringify(body) })
  });
}

async function createWorkspace(label: string) {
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
  const supply = await createAttribute({
    workspaceId: workspace.id,
    name: "Supply voltage",
    type: "QUANTITY",
    baseUnitSymbol: "V"
  });

  for (const [index, attributeId] of [frequency.id, supply.id].entries()) {
    await attachOrOverrideCategoryAttribute({
      workspaceId: workspace.id,
      categoryId: timers.id,
      attributeId,
      sortOrder: index,
      defaultValue: null,
      isPrimary: false
    });
  }

  await upsertWorkspaceDigiKeyIntegration({
    workspaceId: workspace.id,
    clientId: "digikey-client",
    clientSecret: "digikey-secret-value"
  });
  await setWorkspaceActiveSupplierProvider({ workspaceId: workspace.id, provider: "digikey" });

  const { value: token } = await createTestToken(owner.id, workspace.id, { access: "read-write" });

  // The matching the add-part dialog would have learned: Timers, TI, two attributes, one ignored.
  const saved = await saveMatching(
    send("PUT", "/supplier-matchings", token, {
      provider: "digikey",
      sourceCategoryKey: "Timers",
      targetCategoryId: timers.id,
      attributeMappings: [
        { sourceAttributeKey: "Frequency", targetAttributeId: frequency.id },
        { sourceAttributeKey: "Voltage - Supply", targetAttributeId: supply.id },
        { sourceAttributeKey: "Packaging", targetAttributeId: "ignore" }
      ],
      sourceManufacturerKey: "Texas Instruments",
      targetManufacturerName: "TI"
    })
  );
  assert.equal(saved.status, 200, await saved.clone().text());

  return { workspace, unitId: unitId as string, timersId: timers.id, frequencyId: frequency.id, supplyId: supply.id, token };
}

type Result = {
  partId: string | null;
  provider: string;
  part: {
    catalogNumber: string;
    manufacturerName: string;
    description: string | null;
    primaryCategoryId: string | null;
    attributeValues: Record<string, string>;
  };
  warnings: Array<{ reason: string; source: string; value: string | null; attributeId: string | null }>;
};

describe("create a part from a supplier catalog number (#510)", () => {
  test("a dry run sends only the dialog's search, applies the matching and creates nothing", async () => {
    const ws = await createWorkspace("from-supplier-dry");
    const dialogSearch = await takeRecorded(() =>
      searchSupplierParts(send("GET", "/supplier-parts?query=ne555p", ws.token))
    );
    const dry = await takeRecorded(() =>
      fromSupplier(
        send("POST", "/parts/from-supplier", ws.token, {
          catalogNumber: "ne555p",
          unitId: ws.unitId,
          dryRun: true
        })
      )
    );

    assert.equal(dry.result.status, 200, await dry.result.clone().text());
    // The access token may be cached between the two, so only the searches are compared.
    const searches = (requests: RecordedRequest[]) =>
      requests
        .filter((request) => !request.url.includes("token"))
        .map((request) => [request.method, request.url, request.body]);

    assert.equal(searches(dialogSearch.requests).length, 1);
    assert.deepEqual(
      searches(dry.requests),
      searches(dialogSearch.requests),
      "the same request as the dialog's search, and no other"
    );

    const body = (await dry.result.json()) as Result;

    assert.equal(body.partId, null);
    assert.equal(body.provider, "digikey");
    assert.deepEqual(body.part, {
      catalogNumber: "NE555P",
      manufacturerName: "TI",
      description: "IC OSC SINGLE TIMER 100KHZ 8-DIP",
      primaryCategoryId: ws.timersId,
      secondaryCategoryId: null,
      attributeValues: { [ws.frequencyId]: "100kHz" },
      // This answer names no product status (#630, digikey-lifecycle.test.ts).
      lifecycleStatus: null
    });
    assert.deepEqual(
      body.warnings.map((warning) => [warning.reason, warning.source, warning.attributeId]),
      [
        ["invalid-value", "Voltage - Supply", ws.supplyId],
        ["unmapped-attribute", "Mounting Type", null]
      ],
      "an ignored attribute is no warning"
    );
    assert.equal(await prisma.part.count({ where: { workspaceId: ws.workspace.id } }), 0);
  });

  test("creates the part, records the matching, and refuses a duplicate", async () => {
    const ws = await createWorkspace("from-supplier-create");
    const created = await fromSupplier(
      send("POST", "/parts/from-supplier", ws.token, { catalogNumber: "NE555P", unitId: ws.unitId })
    );

    assert.equal(created.status, 200, await created.clone().text());

    const body = (await created.json()) as Result;

    assert.ok(body.partId);

    const part = await prisma.part.findUniqueOrThrow({
      where: { id: body.partId },
      select: {
        catalogNumber: true,
        primaryCategoryId: true,
        manufacturer: { select: { name: true } },
        attributeValues: { select: { attributeId: true, displayValue: true } }
      }
    });

    assert.equal(part.manufacturer.name, "TI");
    assert.equal(part.primaryCategoryId, ws.timersId);
    assert.deepEqual(part.attributeValues, [{ attributeId: ws.frequencyId, displayValue: "100 kHz" }]);

    const rows = (await (await listMatchings(send("GET", "/supplier-matchings", ws.token))).json()) as {
      items: Array<{ kind: string; sourceAttributeKey: string | null; ignored: boolean; timesAccepted: number }>;
    };

    assert.deepEqual(
      rows.items.map((row) => [row.kind, row.sourceAttributeKey, row.ignored, row.timesAccepted]),
      [
        ["manufacturer", null, false, 1],
        ["category", null, false, 1],
        ["attribute", "frequency::", false, 1],
        ["attribute", "packaging::", true, 1],
        ["attribute", "voltage - supply::", false, 1]
      ],
      "the accepted matching is recorded as the dialog records it"
    );

    for (const dryRun of [false, true]) {
      const duplicate = await fromSupplier(
        send("POST", "/parts/from-supplier", ws.token, { catalogNumber: "NE555P", unitId: ws.unitId, dryRun })
      );

      assert.equal(duplicate.status, 409);
      assert.equal(((await duplicate.json()) as { error: { code: string } }).error.code, "duplicate-part");
    }
  });

  test("a dry run refuses what the creation refuses, with the same error, and leaves nothing behind (#624)", async () => {
    const ws = await createWorkspace("from-supplier-refusals");
    const workspaceId = ws.workspace.id;
    const outside = await createAttribute({
      workspaceId,
      name: "Resistance",
      type: "QUANTITY",
      baseUnitSymbol: "Ω"
    });
    const shelf = await createPartCategory({ workspaceId, parentId: null, name: "Folder", isAssignable: false });
    const existing = await fromSupplier(
      send("POST", "/parts/from-supplier", ws.token, { catalogNumber: "NE555PWR", unitId: ws.unitId })
    );

    assert.equal(existing.status, 200, await existing.clone().text());

    async function rowsLeft() {
      const [parts, organizations, roles, matchings] = await Promise.all([
        prisma.part.count({ where: { workspaceId } }),
        prisma.organization.findMany({ where: { workspaceId }, select: { name: true }, orderBy: { name: "asc" } }),
        prisma.organizationRole.count({ where: { organization: { workspaceId } } }),
        listMatchings(send("GET", "/supplier-matchings", ws.token)).then((response) => response.json())
      ]);

      return { parts, organizations, roles, matchings };
    }

    const before = await rowsLeft();
    const refusals: Array<[string, Record<string, unknown>]> = [
      ["invalid-attribute-value", { attributeValues: { [ws.supplyId]: "five", [ws.frequencyId]: "5 V" } }],
      ["invalid-attribute", { attributeValues: { [outside.id]: "10k" } }],
      ["invalid-unit", { unitId: "no-such-unit" }],
      ["category-not-found", { primaryCategoryId: "no-such-category" }],
      ["invalid-category", { primaryCategoryId: shelf.id }],
      ["invalid-category", { secondaryCategoryId: shelf.id }],
      ["secondary-without-primary", { primaryCategoryId: null, secondaryCategoryId: ws.timersId }],
      ["duplicate-categories", { secondaryCategoryId: ws.timersId }],
      ["invalid-default-location", { defaultLocationId: "no-such-location" }],
      ["invalid-minimum-stock", { minimumStock: "-1" }],
      ["invalid-minimum-stock", { minimumStock: "1.5", divisible: false }],
      ["duplicate-part", { catalogNumber: "NE555PWR", manufacturerName: "TI" }],
      // Two faults: the creation reports the value before the duplicate.
      [
        "invalid-attribute-value",
        { catalogNumber: "NE555PWR", manufacturerName: "TI", attributeValues: { [ws.supplyId]: "five" } }
      ]
    ];

    for (const [code, input] of refusals) {
      const answer = async (dryRun: boolean) => {
        const response = await fromSupplier(
          send("POST", "/parts/from-supplier", ws.token, {
            catalogNumber: "NE555P",
            unitId: ws.unitId,
            manufacturerName: "Nobody Yet",
            ...input,
            dryRun
          })
        );

        return { status: response.status, body: (await response.json()) as { error?: { code: string } } };
      };
      const label = `${code} ${JSON.stringify(input)}`;
      const dry = await answer(true);

      assert.equal(dry.body.error?.code, code, label);
      assert.deepEqual(await rowsLeft(), before, `${label}: the dry run wrote something`);
      assert.deepEqual(await answer(false), dry, `${label}: the creation answers the same`);
      assert.equal((await rowsLeft()).parts, before.parts, label);
    }

    const refused = await fromSupplier(
      send("POST", "/parts/from-supplier", ws.token, {
        catalogNumber: "NE555P",
        unitId: ws.unitId,
        attributeValues: { [ws.supplyId]: "five", [ws.frequencyId]: "5 V" },
        dryRun: true
      })
    );
    const { error } = (await refused.json()) as { error: { issues: Array<{ path: string }> } };

    assert.deepEqual(
      [...error.issues].sort((a, b) => a.path.localeCompare(b.path)),
      [
        {
          path: `attributeValues.${ws.frequencyId}`,
          code: "invalid-attribute-value",
          message: 'Frequency: "5 V" is not a quantity in Hz.'
        },
        {
          path: `attributeValues.${ws.supplyId}`,
          code: "invalid-attribute-value",
          message: 'Supply voltage: "five" is not a quantity in V.'
        }
      ].sort((a, b) => a.path.localeCompare(b.path))
    );
  });

  test("overrides, recordMatching false, and a number the supplier does not have", async () => {
    const ws = await createWorkspace("from-supplier-options");
    const created = await fromSupplier(
      send("POST", "/parts/from-supplier", ws.token, {
        catalogNumber: "NE555P",
        unitId: ws.unitId,
        description: "Timer",
        attributeValues: { [ws.supplyId]: "5V", [ws.frequencyId]: null },
        recordMatching: false
      })
    );

    assert.equal(created.status, 200, await created.clone().text());

    const body = (await created.json()) as Result;

    assert.equal(body.part.description, "Timer");
    assert.deepEqual(body.part.attributeValues, { [ws.supplyId]: "5V" });

    const rows = (await (await listMatchings(send("GET", "/supplier-matchings", ws.token))).json()) as {
      items: Array<{ timesAccepted: number }>;
    };

    assert.ok(rows.items.every((row) => row.timesAccepted === 0), "nothing was recorded");

    const uncategorized = await fromSupplier(
      send("POST", "/parts/from-supplier", ws.token, {
        catalogNumber: "NE555PWR",
        unitId: ws.unitId,
        primaryCategoryId: null,
        dryRun: true
      })
    );

    assert.equal(((await uncategorized.json()) as Result).part.primaryCategoryId, null);

    const missing = await fromSupplier(
      send("POST", "/parts/from-supplier", ws.token, { catalogNumber: "NE555", unitId: ws.unitId })
    );

    assert.equal(missing.status, 404);
    assert.equal(((await missing.json()) as { error: { code: string } }).error.code, "supplier-part-not-found");
  });

  test("the MCP tool is open-world and answers as REST does", async () => {
    const ws = await createWorkspace("from-supplier-mcp");
    const transport = new StreamableHTTPClientTransport(new URL("http://localhost/api/mcp"), {
      requestInit: { headers: bearer(ws.token) },
      fetch: async (input, init) => mcpPost(new Request(input, init))
    });
    const client = new Client({ name: "oso-from-supplier-test", version: "1.0.0" });

    await client.connect(transport);

    const { tools } = await client.listTools();
    const tool = tools.find((candidate) => candidate.name === "create_part_from_supplier");

    assert.equal(tool?.annotations?.openWorldHint, true);
    assert.equal(tool?.annotations?.readOnlyHint, false);

    const result = await client.callTool({
      name: "create_part_from_supplier",
      arguments: { catalogNumber: "NE555P", unitId: ws.unitId, dryRun: true }
    });

    assert.equal(result.isError, undefined);
    assert.equal((result.structuredContent as Result).part.manufacturerName, "TI");

    await client.close();
  });
});
