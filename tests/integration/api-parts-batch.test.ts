import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";

import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";

import { POST as mcpPost } from "../../src/app/api/mcp/route";
import { POST as createParts } from "../../src/app/api/v1/parts/batch/route";
import { prisma } from "../../src/server/db/prisma";
import { upsertWorkspaceDigiKeyIntegration } from "../../src/server/integrations/digikey";
import { setWorkspaceActiveSupplierProvider } from "../../src/server/integrations/providerSettings";
import {
  ensureDefaultUnitsForWorkspace,
  getDefaultPartUnitId
} from "../../src/server/units/defaultUnits";
import { bearer, createApiTestWorkspace, createTestToken } from "./apiFixtures";

/**
 * Creating many parts in one call (#511). Each item is created on its own, as `create_part` or
 * `create_part_from_supplier` would create it; DigiKey is a stub of `fetch` that counts searches.
 */

const base = "http://localhost/api/v1";
const realFetch = globalThis.fetch;
let supplierSearches = 0;

async function supplierStub(input: RequestInfo | URL): Promise<Response> {
  const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
  const json = (value: unknown) =>
    new Response(JSON.stringify(value), { status: 200, headers: { "content-type": "application/json" } });

  if (url.includes("digikey.com") && url.includes("token")) {
    return json({ access_token: "digikey-access-token" });
  }

  if (url.includes("digikey.com")) {
    supplierSearches += 1;
    return json({
      Products: [
        {
          Manufacturer: { Name: "Texas Instruments" },
          ManufacturerProductNumber: "NE555P",
          Description: { ProductDescription: "IC OSC SINGLE TIMER 100KHZ 8-DIP" },
          Category: { Name: "Timers" },
          Parameters: []
        }
      ],
      ProductsCount: 1
    });
  }

  return new Response("not stubbed", { status: 500 });
}

before(() => {
  globalThis.fetch = supplierStub as typeof fetch;
});

after(() => {
  globalThis.fetch = realFetch;
});

async function createWorkspace(label: string) {
  const { workspace, owner } = await createApiTestWorkspace(label);

  await ensureDefaultUnitsForWorkspace(prisma, workspace.id);

  const unitId = await getDefaultPartUnitId(prisma, workspace.id);
  assert.ok(unitId);

  await upsertWorkspaceDigiKeyIntegration({
    workspaceId: workspace.id,
    clientId: "digikey-client",
    clientSecret: "digikey-secret-value"
  });
  await setWorkspaceActiveSupplierProvider({ workspaceId: workspace.id, provider: "digikey" });

  const { value: token } = await createTestToken(owner.id, workspace.id, { access: "read-write" });

  return { workspace, unitId: unitId as string, token };
}

function post(token: string, body: unknown) {
  return createParts(
    new Request(`${base}/parts/batch`, {
      method: "POST",
      headers: { ...bearer(token), "content-type": "application/json" },
      body: JSON.stringify(body)
    })
  );
}

type BatchResult = {
  created: number;
  results: Array<{
    index: number;
    ok: boolean;
    partId: string | null;
    error?: { code: string; message: string };
    warnings?: Array<{ reason: string }>;
  }>;
};

function plain(unitId: string, catalogNumber: string) {
  return { catalogNumber, manufacturerName: "Acme", unitId };
}

describe("create many parts in one call (#511)", () => {
  test("a duplicate in the middle fails on its own and the others are created", async () => {
    const ws = await createWorkspace("parts-batch-duplicate");
    const response = await post(ws.token, {
      items: [
        plain(ws.unitId, "R-100"),
        plain(ws.unitId, "R-200"),
        plain(ws.unitId, "R-100"),
        { fromSupplier: true, catalogNumber: "NE555P", unitId: ws.unitId },
        plain(ws.unitId, "R-300")
      ]
    });

    assert.equal(response.status, 200, await response.clone().text());

    const body = (await response.json()) as BatchResult;

    assert.equal(body.created, 4);
    assert.deepEqual(
      body.results.map((result) => [result.index, result.ok, result.error?.code ?? null]),
      [
        [0, true, null],
        [1, true, null],
        [2, false, "duplicate-part"],
        [3, true, null],
        [4, true, null]
      ]
    );
    assert.equal(body.results[2].partId, null);
    assert.ok(body.results[3].warnings?.some((warning) => warning.reason === "unmapped-category"));
    assert.equal(body.results[0].warnings, undefined);

    const parts = await prisma.part.findMany({
      where: { workspaceId: ws.workspace.id },
      select: { catalogNumber: true },
      orderBy: { catalogNumber: "asc" }
    });

    assert.deepEqual(
      parts.map((part) => part.catalogNumber),
      ["NE555P", "R-100", "R-200", "R-300"]
    );
  });

  test("stopOnError stops at the first failure and leaves the rest untried", async () => {
    const ws = await createWorkspace("parts-batch-stop");
    const response = await post(ws.token, {
      stopOnError: true,
      items: [plain(ws.unitId, "C-1"), plain(ws.unitId, "C-1"), plain(ws.unitId, "C-2")]
    });
    const body = (await response.json()) as BatchResult;

    assert.equal(body.created, 1);
    assert.deepEqual(
      body.results.map((result) => result.ok),
      [true, false]
    );
    assert.equal(await prisma.part.count({ where: { workspaceId: ws.workspace.id } }), 1);
  });

  test("each item is checked against its own tool's input", async () => {
    const ws = await createWorkspace("parts-batch-invalid");
    const response = await post(ws.token, {
      items: [
        { catalogNumber: "L-1", unitId: ws.unitId },
        { fromSupplier: true, catalogNumber: "NE555P", unitId: ws.unitId, dryRun: true },
        { fromSupplier: true, unitId: ws.unitId }
      ]
    });
    const body = (await response.json()) as BatchResult;

    assert.equal(body.created, 0);
    assert.equal(body.results[0].ok, false, "create_part needs a manufacturer");
    assert.equal(body.results[1].ok, true);
    assert.equal(body.results[1].partId, null, "a dry run creates nothing");
    assert.equal(body.results[2].ok, false, "create_part_from_supplier needs a catalog number");
    assert.equal(body.results[0].error?.code, body.results[2].error?.code);
  });

  test("more than 50 items, or none, are refused as a whole", async () => {
    const ws = await createWorkspace("parts-batch-limit");
    const tooMany = await post(ws.token, {
      items: Array.from({ length: 51 }, (_, index) => plain(ws.unitId, `X-${index}`))
    });
    const none = await post(ws.token, { items: [] });

    assert.equal(tooMany.status, 400);
    assert.equal(none.status, 400);
    assert.equal(await prisma.part.count({ where: { workspaceId: ws.workspace.id } }), 0);
  });

  test("a supplier item makes one search, as create_part_from_supplier does", async () => {
    const ws = await createWorkspace("parts-batch-searches");

    supplierSearches = 0;
    await post(ws.token, {
      items: [
        plain(ws.unitId, "D-1"),
        { fromSupplier: true, catalogNumber: "NE555P", unitId: ws.unitId, dryRun: true }
      ]
    });

    assert.equal(supplierSearches, 1);
  });

  test("the MCP tool answers as REST does", async () => {
    const ws = await createWorkspace("parts-batch-mcp");
    const transport = new StreamableHTTPClientTransport(new URL("http://localhost/api/mcp"), {
      requestInit: { headers: bearer(ws.token) },
      fetch: async (input, init) => mcpPost(new Request(input, init))
    });
    const client = new Client({ name: "oso-parts-batch-test", version: "1.0.0" });

    await client.connect(transport);

    const { tools } = await client.listTools();
    const tool = tools.find((candidate) => candidate.name === "create_parts");

    assert.equal(tool?.annotations?.openWorldHint, true);
    assert.equal(tool?.annotations?.destructiveHint, false);

    const result = await client.callTool({
      name: "create_parts",
      arguments: {
        items: [
          plain(ws.unitId, "M-1"),
          plain(ws.unitId, "M-1"),
          { fromSupplier: true, catalogNumber: "NE555P", unitId: ws.unitId }
        ]
      }
    });

    assert.equal(result.isError, undefined);

    const body = result.structuredContent as BatchResult;

    assert.equal(body.created, 2);
    assert.equal(body.results[1].error?.code, "duplicate-part");

    await client.close();
  });
});
