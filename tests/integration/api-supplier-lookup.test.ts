import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";

import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";

import { POST as mcpPost } from "../../src/app/api/mcp/route";
import { POST as createPartFromSupplier } from "../../src/app/api/v1/parts/from-supplier/route";
import { POST as createPartsBatch } from "../../src/app/api/v1/parts/batch/route";
import { POST as createPart } from "../../src/app/api/v1/parts/route";
import { POST as matchingSuggestions } from "../../src/app/api/v1/supplier-matching-suggestions/route";
import { GET as supplierAttributes } from "../../src/app/api/v1/supplier-parts/attributes/route";
import { GET as searchSupplierParts } from "../../src/app/api/v1/supplier-parts/route";
import { PUT as saveMatching } from "../../src/app/api/v1/supplier-matchings/route";
import { prisma } from "./ownerPrisma";
import {
  searchDigiKeyParts,
  upsertWorkspaceDigiKeyIntegration
} from "../../src/server/integrations/digikey";
import { deleteSupplierMatchings } from "../../src/server/integrations/matchingManagement";
import { setWorkspaceActiveSupplierProvider } from "../../src/server/integrations/providerSettings";
import {
  fetchTmeProductParameters,
  upsertWorkspaceTmeIntegration
} from "../../src/server/integrations/tme";
import {
  attachOrOverrideCategoryAttribute,
  createAttribute
} from "../../src/server/parts/attributeMutations";
import { createPartCategory } from "../../src/server/parts/categories";
import {
  ensureDefaultUnitsForWorkspace,
  getDefaultPartUnitId
} from "../../src/server/units/defaultUnits";
import { bearer, createApiTestWorkspace, createTestToken, uniqueSuffix } from "./apiFixtures";

/**
 * Supplier lookup in the API and MCP (#285). DigiKey and TME are replaced by a stub of `fetch`
 * that records every request, so the tests can check that the API sends exactly what the UI's
 * code path sends (the owner's guardrail decision in #285) and never returns the credentials.
 */

const base = "http://localhost/api/v1";
const DIGIKEY_SECRET = "digikey-secret-value";
const TME_SECRET = "tme-secret-value";

type RecordedRequest = { url: string; method: string; headers: Record<string, string>; body: string | null };

const recorded: RecordedRequest[] = [];
const realFetch = globalThis.fetch;

async function supplierStub(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
  const body = init?.body === undefined || init.body === null ? null : String(init.body);

  recorded.push({
    url,
    method: init?.method ?? "GET",
    headers: Object.fromEntries(new Headers(init?.headers).entries()),
    body
  });

  const json = (value: unknown) =>
    new Response(JSON.stringify(value), { status: 200, headers: { "content-type": "application/json" } });

  if (url.includes("digikey.com") && url.includes("token")) {
    return json({ access_token: "digikey-access-token" });
  }

  if (url.includes("digikey.com")) {
    return json({
      Products: [
        {
          Manufacturer: { Name: "Texas Instruments" },
          ManufacturerProductNumber: "NE555P",
          Description: { ProductDescription: "IC OSC SINGLE TIMER 100KHZ 8-DIP" }
        }
      ],
      ProductsCount: 1
    });
  }

  if (url.startsWith("https://api.tme.eu/auth/token")) {
    return json({ access_token: "tme-access-token" });
  }

  if (url.startsWith("https://api.tme.eu/products/parameters")) {
    return json({
      status: "OK",
      data: {
        elements: [
          {
            symbol: "NE555P",
            parameters: { elements: tmeParameters }
          },
          ...unlistedTmeProducts
            .filter((product) => new URL(url).searchParams.getAll("symbols[]").includes(product.symbol))
            .map(({ symbol, parameters }) => ({ symbol, parameters: { elements: parameters } }))
        ]
      }
    });
  }

  if (url.startsWith("https://api.tme.eu/products/categories/list")) {
    return json({
      status: "OK",
      data: {
        elements: [
          { id: 1, parent_id: null, name: "Enclosures" },
          { id: 2, parent_id: 1, name: "Multipurpose Enclosures" },
          { id: 3, parent_id: null, name: "Diodes" }
        ]
      }
    });
  }

  if (url.startsWith("https://api.tme.eu/products/search")) {
    return json(tmeSearchAnswer);
  }

  return new Response("not stubbed", { status: 500 });
}

/**
 * TME's search answer (#533): `parameters` is the search's filter panel, aggregated over every
 * product the phrase matches, here an enclosure, a diode and products not on the page.
 */
const tmeFilterPanel = [
  { id: 10, name: "Type of tool", values: [{ id: 1, value: "hammer" }] },
  { id: 11, name: "Type of transistor", values: [{ id: 2, value: "N-MOSFET" }] },
  {
    id: 12,
    name: "Manufacturer",
    values: [
      { id: 3, value: "HAMMOND" },
      { id: 4, value: "PanJit" },
      { id: 5, value: "VISHAY" }
    ]
  }
];

let tmeSearchAnswer: unknown = null;
type TmeParameter = { name: string; values: Array<{ value: string }> };

/** Products that TME's search does not list and its parameters still describe (#693). */
let unlistedTmeProducts: Array<{ symbol: string; parameters: TmeParameter[] }> = [];
let tmeParameters: TmeParameter[] = [{ name: "Frequency", values: [{ value: "100kHz" }] }];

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

async function createSupplierWorkspace(label: string, provider: "digikey" | "tme" | null) {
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

  if (provider === "digikey") {
    await upsertWorkspaceDigiKeyIntegration({
      workspaceId: workspace.id,
      clientId: "digikey-client",
      clientSecret: DIGIKEY_SECRET
    });
  }

  if (provider === "tme") {
    await upsertWorkspaceTmeIntegration({
      workspaceId: workspace.id,
      clientId: "tme-client",
      clientSecret: TME_SECRET
    });
  }

  if (provider) {
    await setWorkspaceActiveSupplierProvider({ workspaceId: workspace.id, provider });
  }

  const { value: readWrite } = await createTestToken(owner.id, workspace.id, { access: "read-write" });
  const { value: readOnly } = await createTestToken(owner.id, workspace.id, { access: "read-only" });

  return {
    workspace,
    unitId: unitId as string,
    timersId: timers.id,
    frequencyId: frequency.id,
    readWrite,
    readOnly
  };
}

function get(url: string, token: string) {
  return new Request(url, { headers: bearer(token) });
}

function post(url: string, token: string, body: unknown) {
  return new Request(url, {
    method: "POST",
    headers: { ...bearer(token), "content-type": "application/json" },
    body: JSON.stringify(body)
  });
}

async function connect(token: string) {
  const transport = new StreamableHTTPClientTransport(new URL("http://localhost/api/mcp"), {
    requestInit: { headers: bearer(token) },
    fetch: async (input, init) => mcpPost(new Request(input, init))
  });
  const client = new Client({ name: "oso-supplier-test", version: "1.0.0" });

  await client.connect(transport);

  return client;
}

function toolError(result: unknown) {
  const [content] = (result as { content: Array<{ text: string }> }).content;
  return (JSON.parse(content.text) as { error: { code: string } }).error;
}

describe("supplier lookup REST API", () => {
  test("searches DigiKey with exactly the request the add-part dialog makes", async () => {
    const ws = await createSupplierWorkspace("supplier-digikey", "digikey");

    // The add-part dialog's search: the same provider function, with its page size of 10.
    const ui = await takeRecorded(() =>
      searchDigiKeyParts({ workspaceId: ws.workspace.id, query: "NE555P", limit: 10, offset: 0 })
    );
    const api = await takeRecorded(() =>
      searchSupplierParts(get(`${base}/supplier-parts?query=NE555P&offset=0`, ws.readWrite))
    );

    assert.equal(api.result.status, 200);
    assert.equal(api.requests.length, 2);
    assert.deepEqual(api.requests, ui.requests);

    const text = await api.result.text();

    assert.ok(!text.includes(DIGIKEY_SECRET));
    assert.ok(!text.includes("digikey-access-token"));

    const page = JSON.parse(text) as {
      provider: string;
      items: Array<{ manufacturerName: string; catalogNumber: string; sourceAttributes: unknown[] }>;
      nextOffset: number | null;
    };

    assert.equal(page.provider, "digikey");
    assert.deepEqual(
      page.items.map((item) => [item.manufacturerName, item.catalogNumber]),
      [["Texas Instruments", "NE555P"]]
    );
    assert.equal(page.nextOffset, null);

    // DigiKey has no attribute lookup: the search result's attributes are the ones to use.
    const attributes = await takeRecorded(() =>
      supplierAttributes(get(`${base}/supplier-parts/attributes?catalogNumber=NE555P`, ws.readWrite))
    );

    assert.equal(attributes.result.status, 200);
    assert.deepEqual(await attributes.result.json(), { provider: "digikey", sourceAttributes: null });
    assert.equal(attributes.requests.length, 0);
  });

  test("reads a TME part's attributes with exactly the request the add-part dialog makes", async () => {
    const ws = await createSupplierWorkspace("supplier-tme", "tme");

    const ui = await takeRecorded(() =>
      fetchTmeProductParameters({ workspaceId: ws.workspace.id, symbol: "NE555P" })
    );
    const api = await takeRecorded(() =>
      supplierAttributes(get(`${base}/supplier-parts/attributes?catalogNumber=NE555P`, ws.readWrite))
    );

    assert.equal(api.result.status, 200);
    assert.equal(api.requests.length, 2);
    assert.deepEqual(api.requests, ui.requests);

    const text = await api.result.text();

    assert.ok(!text.includes(TME_SECRET));
    assert.deepEqual(JSON.parse(text), {
      provider: "tme",
      sourceAttributes: [{ name: "Frequency", value: "100kHz", unit: null }]
    });
  });

  test("answers missing-credentials when no supplier is active, and 502 when it fails", async () => {
    const none = await createSupplierWorkspace("supplier-none", null);
    const missing = await takeRecorded(() =>
      searchSupplierParts(get(`${base}/supplier-parts?query=NE555P`, none.readWrite))
    );

    assert.equal(missing.result.status, 400);
    assert.equal(((await missing.result.json()) as { error: { code: string } }).error.code, "missing-credentials");
    assert.equal(missing.requests.length, 0);

    const ws = await createSupplierWorkspace("supplier-down", "digikey");

    globalThis.fetch = (async () => new Response("down", { status: 503 })) as typeof fetch;

    try {
      const failed = await searchSupplierParts(get(`${base}/supplier-parts?query=NE555P`, ws.readWrite));

      assert.equal(failed.status, 502);
      assert.equal(((await failed.json()) as { error: { code: string } }).error.code, "token-request-failed");
    } finally {
      globalThis.fetch = supplierStub as typeof fetch;
    }
  });

  test("refuses a page larger than the dialog's", async () => {
    const ws = await createSupplierWorkspace("supplier-limit", "digikey");
    const response = await searchSupplierParts(
      get(`${base}/supplier-parts?query=NE555P&limit=11`, ws.readWrite)
    );

    assert.equal(response.status, 400);
    assert.equal(((await response.json()) as { error: { code: string } }).error.code, "invalid-input");
  });

  test("records accepted matches through create_part and suggests them next time", async () => {
    const ws = await createSupplierWorkspace("supplier-matching", "digikey");
    const supplierPart = {
      provider: "digikey",
      sourceManufacturerName: "Texas Instruments",
      sourceCategory: "Integrated Circuits (ICs) » Clock/Timing » Programmable Timers and Oscillators",
      sourceAttributes: [
        { name: "Frequency", value: "100kHz", unit: null },
        { name: "Mounting Type", value: "Through Hole", unit: null }
      ]
    };

    const before = await takeRecorded(() =>
      matchingSuggestions(post(`${base}/supplier-matching-suggestions`, ws.readWrite, supplierPart))
    );

    assert.equal(before.result.status, 200);
    assert.equal(before.requests.length, 0, "suggestions never call the supplier");

    const empty = (await before.result.json()) as {
      sourceCategoryKey: string;
      sourceManufacturerKey: string;
      suggestedTargetCategoryId: string | null;
      suggestedTargetManufacturerName: string | null;
      attributeRows: Array<{ sourceAttributeKey: string; suggestedTargetAttributeId: string | null }>;
    };

    assert.equal(empty.suggestedTargetCategoryId, null);
    assert.equal(empty.suggestedTargetManufacturerName, null);
    assert.equal(empty.attributeRows.length, 2);

    const created = await createPart(
      post(`${base}/parts`, ws.readWrite, {
        catalogNumber: "NE555P",
        manufacturerName: "TI",
        unitId: ws.unitId,
        primaryCategoryId: ws.timersId,
        supplierMatching: {
          provider: "digikey",
          sourceCategoryKey: empty.sourceCategoryKey,
          sourceManufacturerKey: empty.sourceManufacturerKey,
          targetCategoryId: ws.timersId,
          attributeMappings: [
            { sourceAttributeKey: empty.attributeRows[0].sourceAttributeKey, targetAttributeId: ws.frequencyId }
          ]
        }
      })
    );

    assert.equal(created.status, 200, await created.clone().text());

    const category = (await (
      await matchingSuggestions(post(`${base}/supplier-matching-suggestions`, ws.readWrite, supplierPart))
    ).json()) as typeof empty;

    assert.equal(category.suggestedTargetCategoryId, ws.timersId);
    assert.equal(category.suggestedTargetManufacturerName, "TI");

    const scoped = (await (
      await matchingSuggestions(
        post(`${base}/supplier-matching-suggestions`, ws.readWrite, {
          ...supplierPart,
          targetCategoryId: ws.timersId
        })
      )
    ).json()) as typeof empty;

    assert.deepEqual(
      scoped.attributeRows.map((row) => row.suggestedTargetAttributeId),
      [ws.frequencyId, null]
    );
  });

  test("a read-only token is refused", async () => {
    const ws = await createSupplierWorkspace("supplier-denied", "digikey");

    const search = await takeRecorded(() =>
      searchSupplierParts(get(`${base}/supplier-parts?query=NE555P`, ws.readOnly))
    );

    assert.equal(search.result.status, 403);
    assert.equal(search.requests.length, 0, "a refused call never reaches the supplier");

    const attributes = await supplierAttributes(
      get(`${base}/supplier-parts/attributes?catalogNumber=NE555P`, ws.readOnly)
    );

    assert.equal(attributes.status, 403);

    const suggestions = await matchingSuggestions(
      post(`${base}/supplier-matching-suggestions`, ws.readOnly, {
        provider: "digikey",
        sourceCategory: null,
        sourceAttributes: []
      })
    );

    assert.equal(suggestions.status, 403);
  });

  test("a token for one workspace uses neither another's supplier nor its matches", async () => {
    const a = await createSupplierWorkspace("supplier-iso-a", "digikey");
    const b = await createSupplierWorkspace("supplier-iso-b", null);
    const supplierPart = {
      provider: "digikey",
      sourceManufacturerName: "Texas Instruments",
      sourceCategory: "Timers",
      sourceAttributes: [{ name: "Frequency", value: "100kHz", unit: null }]
    };
    const keys = (await (
      await matchingSuggestions(post(`${base}/supplier-matching-suggestions`, a.readWrite, supplierPart))
    ).json()) as { sourceCategoryKey: string; sourceManufacturerKey: string; attributeRows: Array<{ sourceAttributeKey: string }> };

    const learned = await createPart(
      post(`${base}/parts`, a.readWrite, {
        catalogNumber: `NE555-${uniqueSuffix()}`,
        manufacturerName: "TI",
        unitId: a.unitId,
        primaryCategoryId: a.timersId,
        supplierMatching: {
          provider: "digikey",
          sourceCategoryKey: keys.sourceCategoryKey,
          sourceManufacturerKey: keys.sourceManufacturerKey,
          targetCategoryId: a.timersId,
          attributeMappings: [
            { sourceAttributeKey: keys.attributeRows[0].sourceAttributeKey, targetAttributeId: a.frequencyId }
          ]
        }
      })
    );

    assert.equal(learned.status, 200);

    // B has no supplier of its own: A's credentials are never used for it.
    const search = await takeRecorded(() =>
      searchSupplierParts(get(`${base}/supplier-parts?query=NE555P`, b.readWrite))
    );

    assert.equal(search.result.status, 400);
    assert.equal(search.requests.length, 0);

    // A's learned matches are not B's.
    const bSuggestions = (await (
      await matchingSuggestions(post(`${base}/supplier-matching-suggestions`, b.readWrite, supplierPart))
    ).json()) as { suggestedTargetCategoryId: string | null; suggestedTargetManufacturerName: string | null };

    assert.equal(bSuggestions.suggestedTargetCategoryId, null);
    assert.equal(bSuggestions.suggestedTargetManufacturerName, null);

    // B cannot record matches to A's category or attributes.
    const baseBody = {
      catalogNumber: `NE555-${uniqueSuffix()}`,
      manufacturerName: "TI",
      unitId: b.unitId,
      supplierMatching: {
        provider: "digikey",
        sourceCategoryKey: keys.sourceCategoryKey,
        sourceManufacturerKey: keys.sourceManufacturerKey,
        targetCategoryId: a.timersId,
        attributeMappings: []
      }
    };
    const foreignCategory = await createPart(post(`${base}/parts`, b.readWrite, baseBody));

    assert.equal(foreignCategory.status, 404);
    assert.equal(((await foreignCategory.json()) as { error: { code: string } }).error.code, "category-not-found");

    const foreignAttribute = await createPart(
      post(`${base}/parts`, b.readWrite, {
        ...baseBody,
        supplierMatching: {
          ...baseBody.supplierMatching,
          targetCategoryId: null,
          attributeMappings: [
            { sourceAttributeKey: keys.attributeRows[0].sourceAttributeKey, targetAttributeId: a.frequencyId }
          ]
        }
      })
    );

    assert.equal(foreignAttribute.status, 404);
    assert.equal(((await foreignAttribute.json()) as { error: { code: string } }).error.code, "attribute-not-found");
    assert.equal(
      await prisma.supplierAttributeMappingStat.count({ where: { workspaceId: b.workspace.id } }),
      0
    );
  });
});

describe("TME search attributes (#533)", () => {
  test("each result carries only its own product's attributes, never the search's filter panel", async () => {
    const ws = await createSupplierWorkspace("supplier-tme-search", "tme");
    const client = await connect(ws.readWrite);

    tmeSearchAnswer = {
      status: "OK",
      data: {
        products: {
          elements: [
            {
              symbol: "1591XXASBK",
              producer: "HAMMOND",
              description: "Enclosure: multipurpose",
              category: { id: 2 },
              parameters: [{ name: "Material", value: "ABS", unit: null }]
            },
            { symbol: "1N4148", producer: "VISHAY", description: "Diode: switching", category: { id: 3 } }
          ]
        },
        parameters: { elements: tmeFilterPanel },
        counters: { total: 7 }
      }
    };

    const search = await takeRecorded(() =>
      client.callTool({ name: "search_supplier_parts", arguments: { query: "1591XXASBK", limit: 2 } })
    );

    assert.equal(search.result.isError, undefined);

    const items = (search.result.structuredContent as {
      items: Array<{ catalogNumber: string; sourceCategory: string | null; sourceAttributes: unknown[] }>;
    }).items;

    assert.deepEqual(
      items.map((item) => [item.catalogNumber, item.sourceCategory, item.sourceAttributes]),
      [
        ["1591XXASBK", "Enclosures > Multipurpose Enclosures", [{ name: "Material", value: "ABS", unit: null }]],
        ["1N4148", "Diodes", []]
      ]
    );

    // What is sent to TME is unchanged: the same search, with the same scopes.
    const searchRequest = search.requests.find((request) =>
      request.url.startsWith("https://api.tme.eu/products/search")
    );
    const params = new URL(searchRequest?.url ?? "https://invalid").searchParams;

    assert.equal(params.get("phrase"), "1591XXASBK");
    assert.equal(params.get("limit"), "2");
    assert.deepEqual(params.getAll("scope[]"), ["products", "parameters", "counters"]);

    // A single product on a page of a larger search (the reported limit 1) gets none of the panel.
    tmeSearchAnswer = {
      status: "OK",
      data: {
        products: {
          elements: [{ symbol: "1591XXASBK", producer: "HAMMOND", description: "Enclosure", category: { id: 2 } }]
        },
        parameters: { elements: tmeFilterPanel },
        counters: { total: 7 }
      }
    };

    const first = await client.callTool({
      name: "search_supplier_parts",
      arguments: { query: "1591XXASBK", limit: 1 }
    });

    assert.deepEqual(
      (first.structuredContent as { items: Array<{ sourceAttributes: unknown[] }> }).items.map(
        (item) => item.sourceAttributes
      ),
      [[]]
    );

    // When the search matched exactly one product, the panel is that product's own parameters.
    tmeSearchAnswer = {
      status: "OK",
      data: {
        products: {
          elements: [{ symbol: "1591XXASBK", producer: "HAMMOND", description: "Enclosure", category: { id: 2 } }]
        },
        parameters: {
          elements: [{ id: 20, name: "Colour", values: [{ id: 6, value: "black" }] }]
        },
        counters: { total: 1 }
      }
    };

    const only = await client.callTool({
      name: "search_supplier_parts",
      arguments: { query: "1591XXASBK", limit: 1 }
    });

    assert.deepEqual(
      (only.structuredContent as { items: Array<{ sourceAttributes: unknown[] }> }).items.map(
        (item) => item.sourceAttributes
      ),
      [[{ name: "Colour", value: "black", unit: null }]]
    );

    await client.close();
  });
});

describe("the manufacturer's part number as the part number (#534)", () => {
  // The shape of TME's v2 documentation (#626): the manufacturer's numbers are a list.
  const tmeProduct = (symbol: string, manufacturerSymbols: string[], manufacturer = "DIOTEC SEMICONDUCTOR") => ({
    symbol,
    manufacturer_symbols: manufacturerSymbols,
    manufacturer,
    description: "Diode: rectifying",
    category: { id: 3 }
  });

  function fromSupplier(token: string, body: Record<string, unknown>) {
    return createPartFromSupplier(
      new Request(`${base}/parts/from-supplier`, {
        method: "POST",
        headers: { ...bearer(token), "content-type": "application/json" },
        body: JSON.stringify(body)
      })
    );
  }

  type FromSupplierAnswer = {
    partId: string | null;
    part: { catalogNumber: string; manufacturerName: string };
    warnings: Array<{ reason: string; source: string; value: string | null }>;
  };

  test("TME: the part takes the manufacturer's number, found by symbol or by MPN, and sends the dialog's requests", async () => {
    const ws = await createSupplierWorkspace("supplier-tme-mpn", "tme");

    tmeSearchAnswer = {
      status: "OK",
      data: {
        products: { elements: [tmeProduct("1N4007-DIO", ["1N4007"])] },
        parameters: { elements: [] },
        counters: { total: 1 }
      }
    };

    for (const asked of ["1N4007-DIO", "1n4007"]) {
      const { result, requests } = await takeRecorded(() =>
        fromSupplier(ws.readWrite, { catalogNumber: asked, unitId: ws.unitId, dryRun: true })
      );

      assert.equal(result.status, 200, await result.clone().text());

      const body = (await result.json()) as FromSupplierAnswer;

      assert.equal(body.part.catalogNumber, "1N4007");
      assert.equal(body.part.manufacturerName, "DIOTEC SEMICONDUCTOR");
      assert.deepEqual(body.warnings.filter((warning) => warning.reason === "close-match"), []);

      // Unchanged requests: the dialog's search for the number as given, and the parameter lookup
      // for TME's own symbol, never the manufacturer's part number.
      const search = requests.find((request) => request.url.startsWith("https://api.tme.eu/products/search"));
      const lookup = requests.find((request) => request.url.startsWith("https://api.tme.eu/products/parameters"));

      assert.equal(new URL(search?.url ?? "https://invalid").searchParams.get("phrase"), asked);
      assert.equal(new URL(search?.url ?? "https://invalid").searchParams.get("limit"), "10");
      assert.deepEqual(new URL(lookup?.url ?? "https://invalid").searchParams.getAll("symbols[]"), ["1N4007-DIO"]);
    }

    // Overrides win, and the part is created with them.
    const overridden = await fromSupplier(ws.readWrite, {
      catalogNumber: "1N4007-DIO",
      unitId: ws.unitId,
      partCatalogNumber: "1N4007-E3",
      manufacturerName: "Diotec"
    });

    assert.equal(overridden.status, 200, await overridden.clone().text());

    const created = (await overridden.json()) as FromSupplierAnswer;
    const part = await prisma.part.findUniqueOrThrow({
      where: { id: created.partId ?? "" },
      select: { catalogNumber: true, manufacturer: { select: { name: true } } }
    });

    assert.deepEqual([part.catalogNumber, part.manufacturer.name], ["1N4007-E3", "Diotec"]);

    // TME lists no manufacturer's number: the supplier's number stays the part's.
    tmeSearchAnswer = {
      status: "OK",
      data: {
        products: { elements: [tmeProduct("NE555P", [], "TEXAS INSTRUMENTS")] },
        parameters: { elements: [] },
        counters: { total: 1 }
      }
    };

    const plain = await fromSupplier(ws.readWrite, { catalogNumber: "NE555P", unitId: ws.unitId, dryRun: true });

    assert.equal(((await plain.json()) as FromSupplierAnswer).part.catalogNumber, "NE555P");
  });

  test("TME: an operating voltage written with DC fills an attribute in volts (#692)", async () => {
    const ws = await createSupplierWorkspace("supplier-tme-voltage-dc", "tme");
    const voltage = await createAttribute({
      workspaceId: ws.workspace.id,
      name: "Voltage rating",
      type: "QUANTITY",
      baseUnitSymbol: "V"
    });

    await attachOrOverrideCategoryAttribute({
      workspaceId: ws.workspace.id,
      categoryId: ws.timersId,
      attributeId: voltage.id,
      sortOrder: 0,
      defaultValue: null,
      isPrimary: false
    });

    const saved = await saveMatching(
      new Request(`${base}/supplier-matchings`, {
        method: "PUT",
        headers: { ...bearer(ws.readWrite), "content-type": "application/json" },
        body: JSON.stringify({
          provider: "tme",
          sourceCategoryKey: "Diodes",
          targetCategoryId: ws.timersId,
          attributeMappings: [{ sourceAttributeKey: "Operating voltage", targetAttributeId: voltage.id }]
        })
      })
    );
    assert.equal(saved.status, 200, await saved.clone().text());

    tmeSearchAnswer = {
      status: "OK",
      data: {
        products: { elements: [tmeProduct("NE555P", [], "TEXAS INSTRUMENTS")] },
        parameters: { elements: [] },
        counters: { total: 1 }
      }
    };
    const usualParameters = tmeParameters;
    tmeParameters = [{ name: "Operating voltage", values: [{ value: "50V DC" }] }];

    try {
      const response = await fromSupplier(ws.readWrite, { catalogNumber: "NE555P", unitId: ws.unitId });
      assert.equal(response.status, 200, await response.clone().text());

      const body = (await response.json()) as FromSupplierAnswer;
      assert.deepEqual(body.warnings.filter((warning) => warning.reason === "invalid-value"), []);

      const values = await prisma.partAttributeValue.findMany({
        where: { partId: body.partId ?? "", attributeId: voltage.id },
        select: { displayValue: true, quantityBaseValue: true }
      });
      assert.deepEqual(
        values.map((value) => [value.displayValue, value.quantityBaseValue?.toString()]),
        [["50 V", "50"]]
      );
    } finally {
      tmeParameters = usualParameters;
    }
  });

  test("TME: of several manufacturer's numbers the part takes the one searched for, else the first (#626)", async () => {
    const ws = await createSupplierWorkspace("supplier-tme-several-mpn", "tme");
    const client = await connect(ws.readWrite);

    tmeSearchAnswer = {
      status: "OK",
      data: {
        products: {
          elements: [
            tmeProduct("ERA6AEB5361V-PAN", ["ERA6AEB5361V", "ERA-6AEB5361V"], "PANASONIC"),
            tmeProduct("1N4007-DIO", ["1N4007"]),
            tmeProduct("NE555P", [], "TEXAS INSTRUMENTS")
          ]
        },
        parameters: { elements: [] },
        counters: { total: 3 }
      }
    };

    // What was asked for, and the number of the Panasonic part: the second one when it was asked
    // for in any letter case, the first for its other names.
    const expected = [
      ["era-6aeb5361v", "ERA-6AEB5361V"],
      ["ERA6AEB5361V", "ERA6AEB5361V"],
      ["ERA6AEB5361V-PAN", "ERA6AEB5361V"]
    ];

    for (const [asked, number] of expected) {
      const search = await takeRecorded(() =>
        client.callTool({ name: "search_supplier_parts", arguments: { query: asked } })
      );
      const items = (search.result.structuredContent as {
        items: Array<{ catalogNumber: string; manufacturerPartNumber: string | null }>;
      }).items;

      assert.deepEqual(
        items.map((item) => [item.catalogNumber, item.manufacturerPartNumber]),
        [
          ["ERA6AEB5361V-PAN", number],
          ["1N4007-DIO", "1N4007"],
          ["NE555P", null]
        ]
      );

      const created = await takeRecorded(() =>
        fromSupplier(ws.readWrite, { catalogNumber: asked, unitId: ws.unitId, dryRun: true })
      );

      assert.equal(created.result.status, 200, await created.result.clone().text());

      const body = (await created.result.json()) as FromSupplierAnswer;

      assert.equal(body.part.catalogNumber, number);
      assert.equal(body.part.manufacturerName, "PANASONIC");

      // The requests are the ones made before: the number as given, then TME's own symbol.
      for (const { requests } of [search, created]) {
        const sent = requests.filter((request) => request.url.startsWith("https://api.tme.eu/products/search"));

        assert.equal(sent.length, 1);

        const params = new URL(sent[0].url).searchParams;

        assert.equal(params.get("phrase"), asked);
        assert.deepEqual([...params.keys()], ["country", "phrase", "limit", "page", "scope[]", "scope[]", "scope[]"]);
      }

      assert.deepEqual(
        created.requests
          .filter((request) => request.url.startsWith("https://api.tme.eu/products/parameters"))
          .map((request) => new URL(request.url).searchParams.getAll("symbols[]")),
        [["ERA6AEB5361V-PAN"]]
      );
    }

    await client.close();
  });

  test("TME: an old symbol is a close match with a warning only when one symbol extends it", async () => {
    const ws = await createSupplierWorkspace("supplier-tme-close", "tme");

    tmeSearchAnswer = {
      status: "OK",
      data: {
        products: {
          elements: [tmeProduct("MBB02070C4701FCT00", ["MBB02070C4701FC100"], "VISHAY")]
        },
        parameters: { elements: [] },
        counters: { total: 1 }
      }
    };

    const close = await fromSupplier(ws.readWrite, {
      catalogNumber: "MBB02070C4701FCT",
      unitId: ws.unitId,
      dryRun: true
    });

    assert.equal(close.status, 200, await close.clone().text());

    const body = (await close.json()) as FromSupplierAnswer;

    assert.equal(body.part.catalogNumber, "MBB02070C4701FC100");
    assert.deepEqual(
      body.warnings.filter((warning) => warning.reason === "close-match").map((warning) => [warning.source, warning.value]),
      [["MBB02070C4701FCT", "MBB02070C4701FCT00"]]
    );

    tmeSearchAnswer = {
      status: "OK",
      data: {
        products: {
          elements: [
            tmeProduct("MBB02070C4701FCT00", ["MBB02070C4701FC100"], "VISHAY"),
            tmeProduct("MBB02070C4701FCT01", ["MBB02070C4701FC101"], "VISHAY")
          ]
        },
        parameters: { elements: [] },
        counters: { total: 2 }
      }
    };

    const several = await fromSupplier(ws.readWrite, {
      catalogNumber: "MBB02070C4701FCT",
      unitId: ws.unitId,
      dryRun: true
    });

    assert.equal(several.status, 404);

    const error = ((await several.json()) as { error: { code: string; details?: Record<string, string> } }).error;

    assert.equal(error.code, "supplier-part-not-found");
    assert.equal(error.details?.closeMatches, "MBB02070C4701FCT00, MBB02070C4701FCT01");
  });

  test("DigiKey: the manufacturer product number stays the part number, with no close match", async () => {
    const ws = await createSupplierWorkspace("supplier-digikey-mpn", "digikey");
    const exact = await fromSupplier(ws.readWrite, { catalogNumber: "NE555P", unitId: ws.unitId, dryRun: true });

    assert.equal(((await exact.json()) as FromSupplierAnswer).part.catalogNumber, "NE555P");

    const prefix = await fromSupplier(ws.readWrite, { catalogNumber: "NE555", unitId: ws.unitId, dryRun: true });

    assert.equal(prefix.status, 404);
  });
});

describe("an AC and a DC rating in one TME field (#694)", () => {
  const usualParameters = tmeParameters;

  before(() => {
    tmeSearchAnswer = {
      status: "OK",
      data: {
        products: {
          elements: [{ symbol: "NE555P", producer: "WIMA", description: "Capacitor", category: { id: 3 } }]
        },
        parameters: { elements: [] },
        counters: { total: 1 }
      }
    };
  });

  after(() => {
    tmeParameters = usualParameters;
  });

  test("its halves are matched, ignored and remembered on their own", async () => {
    const ws = await createSupplierWorkspace("supplier-tme-ac-dc", "tme");
    const [acVoltage, dcVoltage] = await Promise.all(
      ["AC voltage", "DC voltage"].map((name) =>
        createAttribute({ workspaceId: ws.workspace.id, name, type: "QUANTITY", baseUnitSymbol: "V" })
      )
    );

    for (const [sortOrder, attribute] of [acVoltage, dcVoltage].entries()) {
      await attachOrOverrideCategoryAttribute({
        workspaceId: ws.workspace.id,
        categoryId: ws.timersId,
        attributeId: attribute.id,
        sortOrder,
        defaultValue: null,
        isPrimary: false
      });
    }

    const save = async (attributeMappings: Array<{ sourceAttributeKey: string; targetAttributeId: string }>) => {
      const response = await saveMatching(
        new Request(`${base}/supplier-matchings`, {
          method: "PUT",
          headers: { ...bearer(ws.readWrite), "content-type": "application/json" },
          body: JSON.stringify({
            provider: "tme",
            sourceCategoryKey: "Diodes",
            targetCategoryId: ws.timersId,
            attributeMappings
          })
        })
      );

      assert.equal(response.status, 200, await response.clone().text());
    };
    const create = async (partCatalogNumber: string) => {
      const { result, requests } = await takeRecorded(() =>
        createPartFromSupplier(
          post(`${base}/parts/from-supplier`, ws.readWrite, {
            catalogNumber: "NE555P",
            partCatalogNumber,
            unitId: ws.unitId
          })
        )
      );

      assert.equal(result.status, 200, await result.clone().text());

      const body = (await result.json()) as {
        part: { attributeValues: Record<string, string> };
        warnings: Array<{ reason: string; source: string }>;
      };

      return {
        values: body.part.attributeValues,
        warnings: body.warnings.map((warning) => [warning.reason, warning.source]),
        requests: requests.filter((request) => !request.url.includes("/products/categories/list"))
      };
    };
    const operatingVoltage = (...values: string[]) => {
      tmeParameters = [{ name: "Operating voltage", values: values.map((value) => ({ value })) }];
    };

    // The matching of the undivided field fills neither half, and stays for a single value.
    await save([{ sourceAttributeKey: "Operating voltage", targetAttributeId: dcVoltage.id }]);
    operatingVoltage("50V DC");

    const single = await create("SINGLE");

    assert.deepEqual(single.values, { [dcVoltage.id]: "50V DC" });

    operatingVoltage("63V AC, 100V DC");

    const unmatched = await create("PAIR-1");

    assert.deepEqual(unmatched.values, {});
    assert.deepEqual(unmatched.warnings, [
      ["unmapped-attribute", "Operating voltage (AC)"],
      ["unmapped-attribute", "Operating voltage (DC)"]
    ]);
    assert.deepEqual(unmatched.requests, single.requests, "the requests do not depend on the answer");

    // Matched to two attributes, for the next parts too, however TME sends the pair.
    await save([
      { sourceAttributeKey: "Operating voltage (AC)", targetAttributeId: acVoltage.id },
      { sourceAttributeKey: "Operating voltage (DC)", targetAttributeId: dcVoltage.id }
    ]);

    for (const [index, values] of [["63V AC, 100V DC"], ["63V AC", "100V DC"], ["100V DC", "63V AC"]].entries()) {
      operatingVoltage(...values);

      const matched = await create(`PAIR-MATCHED-${index}`);

      assert.deepEqual(matched.values, { [acVoltage.id]: "63V AC", [dcVoltage.id]: "100V DC" });
      assert.deepEqual(matched.warnings, []);
      assert.deepEqual(matched.requests, single.requests);
    }

    // One half ignored.
    await save([{ sourceAttributeKey: "Operating voltage (AC)", targetAttributeId: "ignore" }]);

    for (const number of ["PAIR-IGNORED-1", "PAIR-IGNORED-2"]) {
      const ignored = await create(number);

      assert.deepEqual(ignored.values, { [dcVoltage.id]: "100V DC" });
      assert.deepEqual(ignored.warnings, []);
    }

    // The two read tools show the same two attributes, also for the field as TME writes it.
    const attributes = (await (
      await supplierAttributes(get(`${base}/supplier-parts/attributes?catalogNumber=NE555P`, ws.readWrite))
    ).json()) as { sourceAttributes: Array<{ name: string; value: string; unit: string | null }> };

    assert.deepEqual(attributes.sourceAttributes, [
      { name: "Operating voltage (DC)", value: "100V DC", unit: null },
      { name: "Operating voltage (AC)", value: "63V AC", unit: null }
    ]);

    for (const [provider, sourceAttributes, names] of [
      ["tme", attributes.sourceAttributes, ["Operating voltage (DC)", "Operating voltage (AC)"]],
      [
        "tme",
        [{ name: "Operating voltage", value: "100V DC, 63V AC", unit: null }],
        ["Operating voltage (DC)", "Operating voltage (AC)"]
      ],
      ["digikey", [{ name: "Operating voltage", value: "100V DC, 63V AC", unit: null }], ["Operating voltage"]]
    ] as const) {
      const suggestions = (await (
        await matchingSuggestions(
          post(`${base}/supplier-matching-suggestions`, ws.readWrite, {
            provider,
            sourceCategory: "Diodes",
            sourceAttributes,
            targetCategoryId: ws.timersId
          })
        )
      ).json()) as { attributeRows: Array<{ sourceAttribute: string }> };

      assert.deepEqual(
        suggestions.attributeRows.map((row) => row.sourceAttribute),
        names
      );
    }
  });
});

describe("a range and memory sizes in one TME field (#761)", () => {
  const usualParameters = tmeParameters;
  const parameter = (name: string, ...values: string[]): TmeParameter => ({
    name,
    values: values.map((value) => ({ value }))
  });

  before(() => {
    tmeSearchAnswer = {
      status: "OK",
      data: {
        products: {
          elements: [{ symbol: "NE555P", producer: "MICROCHIP", description: "Microcontroller", category: { id: 3 } }]
        },
        parameters: { elements: [parameter("Supply voltage", "2.3...5.5V DC")] },
        counters: { total: 1 }
      }
    };
  });

  after(() => {
    tmeParameters = usualParameters;
  });

  async function prepare(label: string) {
    const ws = await createSupplierWorkspace(label, "tme");
    const otherCategory = await createPartCategory({
      workspaceId: ws.workspace.id,
      parentId: null,
      name: "Other",
      isAssignable: true
    });
    const [minimum, maximum, sram, text] = await Promise.all(
      (
        [
          ["Minimum voltage", "QUANTITY", "V"],
          ["Maximum voltage", "QUANTITY", "V"],
          ["SRAM", "QUANTITY", "B"],
          ["Voltage range", "TEXT", null]
        ] as const
      ).map(async ([name, type, baseUnitSymbol], sortOrder) => {
        const attribute = await createAttribute({ workspaceId: ws.workspace.id, name, type, baseUnitSymbol });

        for (const categoryId of [ws.timersId, otherCategory.id]) {
          await attachOrOverrideCategoryAttribute({
            workspaceId: ws.workspace.id,
            categoryId,
            attributeId: attribute.id,
            sortOrder,
            defaultValue: null,
            isPrimary: false
          });
        }

        return attribute.id;
      })
    );

    return {
      ...ws,
      otherCategoryId: otherCategory.id,
      minimum,
      maximum,
      sram,
      text,
      save: async (mappings: Record<string, string>) => {
        const response = await saveMatching(
          new Request(`${base}/supplier-matchings`, {
            method: "PUT",
            headers: { ...bearer(ws.readWrite), "content-type": "application/json" },
            body: JSON.stringify({
              provider: "tme",
              sourceCategoryKey: "Diodes",
              targetCategoryId: ws.timersId,
              attributeMappings: Object.entries(mappings).map(([sourceAttributeKey, targetAttributeId]) => ({
                sourceAttributeKey,
                targetAttributeId
              }))
            })
          })
        );

        assert.equal(response.status, 200, await response.clone().text());
      },
      create: async (partCatalogNumber: string, primaryCategoryId?: string) => {
        const { result, requests } = await takeRecorded(() =>
          createPartFromSupplier(
            post(`${base}/parts/from-supplier`, ws.readWrite, {
              catalogNumber: "NE555P",
              partCatalogNumber,
              unitId: ws.unitId,
              primaryCategoryId
            })
          )
        );

        assert.equal(result.status, 200, await result.clone().text());

        const body = (await result.json()) as {
          part: { attributeValues: Record<string, string> };
          warnings: Array<{ reason: string; source: string }>;
        };

        return {
          values: body.part.attributeValues,
          warnings: body.warnings.map((warning) => [warning.reason, warning.source]),
          requests: requests.filter((request) => !request.url.includes("/products/categories/list"))
        };
      },
      attributes: async () => {
        const response = await supplierAttributes(
          get(`${base}/supplier-parts/attributes?catalogNumber=NE555P`, ws.readWrite)
        );
        const body = (await response.json()) as {
          sourceAttributes: Array<{ name: string; value: string; unit: string | null }>;
        };

        return body.sourceAttributes;
      },
      suggest: async (sourceAttributes: unknown, targetCategoryId: string, provider = "tme") => {
        const response = await matchingSuggestions(
          post(`${base}/supplier-matching-suggestions`, ws.readWrite, {
            provider,
            sourceCategory: "Diodes",
            sourceAttributes,
            targetCategoryId
          })
        );
        const body = (await response.json()) as {
          attributeRows: Array<{ sourceAttribute: string; suggestedTargetAttributeId: string | null }>;
        };

        return body.attributeRows.map((row) => [row.sourceAttribute, row.suggestedTargetAttributeId]);
      }
    };
  }

  test("the values are matched, ignored and remembered on their own", async () => {
    const ws = await prepare("supplier-tme-ranges");

    tmeParameters = [parameter("Supply voltage", "5V DC")];

    const single = await ws.create("SINGLE");

    tmeParameters = [
      parameter("Supply voltage", "2.3...5.5V DC"),
      parameter("Memory", "128B EEPROM", "224B SRAM", "3500B FLASH")
    ];

    const unmatched = await ws.create("RANGE-UNMATCHED");

    assert.deepEqual(unmatched.values, {});
    assert.deepEqual(
      unmatched.warnings,
      [
        ["unmapped-category", "Diodes"],
        ...[
          "Supply voltage (min)",
          "Supply voltage (max)",
          "Memory (EEPROM)",
          "Memory (SRAM)",
          "Memory (FLASH)"
        ].map((source) => ["unmapped-attribute", source])
      ]
    );
    assert.deepEqual(unmatched.requests, single.requests, "the requests do not depend on the answer");

    await ws.save({
      "Supply voltage (min)": ws.minimum,
      "Supply voltage (max)": ws.maximum,
      "Memory (SRAM)": ws.sram,
      "Memory (EEPROM)": "ignore",
      "Memory (FLASH)": "ignore"
    });

    const first = await ws.create("RANGE-1");

    assert.deepEqual(first.values, { [ws.minimum]: "2.3V DC", [ws.maximum]: "5.5V DC", [ws.sram]: "224B" });
    assert.deepEqual(first.warnings, []);
    assert.deepEqual(first.requests, single.requests);

    // The next part, with other values and a single memory.
    tmeParameters = [parameter("Supply voltage", "1.8...3.6V DC"), parameter("Memory", "4kB SRAM")];

    const next = await ws.create("RANGE-2");

    assert.deepEqual(next.values, { [ws.minimum]: "1.8V DC", [ws.maximum]: "3.6V DC", [ws.sram]: "4kB" });
    assert.deepEqual(next.warnings, []);
    assert.deepEqual(next.requests, single.requests);

    // The read tools show the same, the search result too, and also for a field as TME writes it.
    const parts = [
      { name: "Supply voltage (min)", value: "1.8V DC", unit: null },
      { name: "Supply voltage (max)", value: "3.6V DC", unit: null }
    ];
    const attributes = await ws.attributes();

    assert.deepEqual(attributes, [...parts, { name: "Memory (SRAM)", value: "4kB", unit: null }]);

    const search = (await (
      await searchSupplierParts(get(`${base}/supplier-parts?query=NE555P`, ws.readWrite))
    ).json()) as { items: Array<{ sourceAttributes: Array<{ name: string; value: string }> }> };

    assert.deepEqual(
      search.items[0].sourceAttributes.map((attribute) => [attribute.name, attribute.value]),
      [
        ["Supply voltage (min)", "2.3V DC"],
        ["Supply voltage (max)", "5.5V DC"]
      ]
    );

    const undivided = [{ name: "Supply voltage", value: "1.8...3.6V DC", unit: null }];
    const rows = [
      ["Supply voltage (min)", ws.minimum],
      ["Supply voltage (max)", ws.maximum]
    ];

    assert.deepEqual(await ws.suggest(parts, ws.timersId), rows);
    assert.deepEqual(await ws.suggest(undivided, ws.timersId), rows);
    assert.deepEqual(await ws.suggest(undivided, ws.timersId, "digikey"), [["Supply voltage", null]]);
  });

  test("a matching saved for the undivided field works until it is deleted", async () => {
    const ws = await prepare("supplier-tme-undivided");
    const parts = [
      ["Supply voltage (min)", null],
      ["Supply voltage (max)", null]
    ];

    tmeParameters = [parameter("Supply voltage", "2.3...5.5V DC")];
    await ws.save({ "Supply voltage": ws.text });

    // Creating parts records the matching again: it stays, beside the new attributes.
    for (const number of ["UNDIVIDED-1", "UNDIVIDED-2"]) {
      const created = await ws.create(number, ws.timersId);

      assert.deepEqual(created.values, { [ws.text]: "2.3...5.5V DC" });
      assert.deepEqual(created.warnings, [
        ["unmapped-attribute", "Supply voltage (min)"],
        ["unmapped-attribute", "Supply voltage (max)"]
      ]);
    }

    const attributes = await ws.attributes();

    assert.deepEqual(
      attributes.map((attribute) => attribute.name),
      ["Supply voltage", "Supply voltage (min)", "Supply voltage (max)"]
    );
    assert.deepEqual(await ws.suggest(attributes, ws.timersId), [["Supply voltage", ws.text], ...parts]);

    // In a category where it is not matched, only the new ones are offered.
    assert.deepEqual(await ws.suggest(attributes, ws.otherCategoryId), parts);

    const elsewhere = await ws.create("UNDIVIDED-ELSEWHERE", ws.otherCategoryId);

    assert.deepEqual(elsewhere.values, {});
    assert.deepEqual(
      elsewhere.warnings.map(([, source]) => source),
      ["Supply voltage (min)", "Supply voltage (max)"]
    );

    // All three filled together.
    await ws.save({ "Supply voltage (min)": ws.minimum, "Supply voltage (max)": ws.maximum });

    const together = await ws.create("UNDIVIDED-AND-PARTS", ws.timersId);

    assert.deepEqual(together.values, {
      [ws.text]: "2.3...5.5V DC",
      [ws.minimum]: "2.3V DC",
      [ws.maximum]: "5.5V DC"
    });

    // Deleted, as "Forget" does: the undivided field is gone, its parts stay matched.
    const { deleted } = await deleteSupplierMatchings(ws.workspace.id, {
      kind: "attribute",
      provider: "tme",
      sourceKey: "Diodes",
      sourceAttributeKey: "Supply voltage",
      scopeCategoryId: ws.timersId
    });

    assert.equal(deleted, 1);

    const forgotten = await ws.create("FORGOTTEN", ws.timersId);

    assert.deepEqual(forgotten.values, { [ws.minimum]: "2.3V DC", [ws.maximum]: "5.5V DC" });
    assert.deepEqual(forgotten.warnings, []);
    assert.deepEqual(
      (await ws.attributes()).map((attribute) => attribute.name),
      ["Supply voltage (min)", "Supply voltage (max)"]
    );
  });

  test("an ignored undivided field, or one matched for its single values, is not offered", async () => {
    const ws = await prepare("supplier-tme-undivided-ignored");

    for (const target of ["ignore", ws.minimum]) {
      await ws.save({ "Supply voltage": target });
      tmeParameters = [parameter("Supply voltage", "2.3...5.5V DC")];

      const range = await ws.create(`RANGE-${target}`, ws.timersId);

      assert.deepEqual(range.values, {});
      assert.deepEqual(range.warnings, [
        ["unmapped-attribute", "Supply voltage (min)"],
        ["unmapped-attribute", "Supply voltage (max)"]
      ]);
    }

    // The single value keeps the field's name and matching.
    tmeParameters = [parameter("Supply voltage", "5V DC")];

    const single = await ws.create("SINGLE", ws.timersId);

    assert.deepEqual(single.values, { [ws.minimum]: "5V DC" });
    assert.deepEqual(single.warnings, []);
  });
});

describe("a TME number that its search no longer lists (#693)", () => {
  const parameter = (name: string, value: string): TmeParameter => ({ name, values: [{ value }] });
  const noResults = {
    status: "OK",
    data: { products: { elements: [] }, parameters: { elements: [] }, counters: { total: 0 } }
  };
  const symbolOf = (request: RecordedRequest) => new URL(request.url).searchParams.getAll("symbols[]");
  const sentTo = (requests: RecordedRequest[], path: string) =>
    requests.filter((request) => request.url.startsWith(`https://api.tme.eu${path}`));

  before(() => {
    unlistedTmeProducts = [
      {
        symbol: "UEP1C470MED1TD",
        parameters: [
          parameter("Manufacturer", "NICHICON"),
          parameter("Frequency", "100kHz"),
          parameter("Mounting", "THT"),
          parameter("Packaging", "bulk"),
          parameter("Part status", "Obsolete")
        ]
      },
      { symbol: "MC5-470N", parameters: [parameter("Frequency", "50kHz")] }
    ];
    tmeSearchAnswer = noResults;
  });

  after(() => {
    unlistedTmeProducts = [];
  });

  type Answer = {
    partId: string | null;
    part: {
      catalogNumber: string;
      manufacturerName: string;
      description: string | null;
      primaryCategoryId: string | null;
      attributeValues: Record<string, string>;
      lifecycleStatus: string | null;
    };
    warnings: Array<{ reason: string; source: string; value: string | null; attributeId: string | null }>;
    error?: { code: string; details?: Record<string, string> };
  };

  async function fromSupplier(token: string, body: Record<string, unknown>) {
    const { result, requests } = await takeRecorded(() =>
      createPartFromSupplier(post(`${base}/parts/from-supplier`, token, body))
    );

    return { status: result.status, body: (await result.json()) as Answer, requests };
  }

  async function saveTmeMatching(token: string, body: Record<string, unknown>) {
    const response = await saveMatching(
      new Request(`${base}/supplier-matchings`, {
        method: "PUT",
        headers: { ...bearer(token), "content-type": "application/json" },
        body: JSON.stringify({ provider: "tme", ...body })
      })
    );

    assert.equal(response.status, 200, await response.clone().text());
  }

  async function createTimerWorkspace(label: string) {
    const ws = await createSupplierWorkspace(label, "tme");

    await attachOrOverrideCategoryAttribute({
      workspaceId: ws.workspace.id,
      categoryId: ws.timersId,
      attributeId: ws.frequencyId,
      sortOrder: 0,
      defaultValue: null,
      isPrimary: false
    });

    return ws;
  }

  const matchingRows = (workspaceId: string) =>
    Promise.all([
      prisma.supplierCategoryMappingStat.findMany({ where: { workspaceId } }),
      prisma.supplierAttributeMappingStat.findMany({ where: { workspaceId } }),
      prisma.supplierAttributeIgnoreStat.findMany({ where: { workspaceId } }),
      prisma.supplierManufacturerMappingStat.findMany({ where: { workspaceId } })
    ]);

  test("is created from its parameters, after one more request and with a warning", async () => {
    const ws = await createTimerWorkspace("tme-not-listed");
    const dry = await fromSupplier(ws.readWrite, {
      catalogNumber: " UEP1C470MED1TD ",
      unitId: ws.unitId,
      dryRun: true
    });

    assert.equal(dry.status, 200, JSON.stringify(dry.body));
    assert.equal(dry.body.partId, null);
    assert.deepEqual(dry.body.part, {
      catalogNumber: "UEP1C470MED1TD",
      manufacturerName: "NICHICON",
      description: null,
      primaryCategoryId: null,
      secondaryCategoryId: null,
      attributeValues: {},
      // TME's `Part status` is not used (the owner, 2026-12-25, #693).
      lifecycleStatus: null
    });
    assert.deepEqual(dry.body.warnings.slice(0, 2), [
      { reason: "not-listed", source: "UEP1C470MED1TD", value: null, attributeId: null },
      { reason: "unmapped-category", source: "(no supplier category)", value: null, attributeId: null }
    ]);
    assert.equal(await prisma.part.count({ where: { workspaceId: ws.workspace.id } }), 0);
    assert.equal(
      await prisma.organization.count({ where: { workspaceId: ws.workspace.id, name: "NICHICON" } }),
      0
    );

    // Exactly the dialog's search, then exactly the dialog's parameter lookup for the number given.
    const dialogSearch = await takeRecorded(() =>
      searchSupplierParts(get(`${base}/supplier-parts?query=UEP1C470MED1TD`, ws.readWrite))
    );
    const dialogLookup = await takeRecorded(() =>
      fetchTmeProductParameters({ workspaceId: ws.workspace.id, symbol: "UEP1C470MED1TD" })
    );
    const withoutCategoryList = (requests: RecordedRequest[]) =>
      requests.filter((request) => !request.url.includes("/products/categories/list"));

    assert.deepEqual(withoutCategoryList(dry.requests), [
      ...withoutCategoryList(dialogSearch.requests),
      ...dialogLookup.requests
    ]);
    assert.equal(
      sentTo(dry.requests, "/products/parameters")[0].url,
      "https://api.tme.eu/products/parameters?country=PL&symbols%5B%5D=UEP1C470MED1TD"
    );

    const created = await fromSupplier(ws.readWrite, { catalogNumber: "UEP1C470MED1TD", unitId: ws.unitId });

    assert.equal(created.status, 200, JSON.stringify(created.body));
    assert.deepEqual(created.body.part, dry.body.part);
    assert.deepEqual(created.requests, dry.requests.filter((request) => !request.url.includes("/categories/list")));

    const part = await prisma.part.findUniqueOrThrow({
      where: { id: created.body.partId ?? "" },
      select: { catalogNumber: true, lifecycleStatus: true, manufacturer: { select: { name: true } } }
    });

    assert.deepEqual(part, {
      catalogNumber: "UEP1C470MED1TD",
      lifecycleStatus: null,
      manufacturer: { name: "NICHICON" }
    });
    assert.deepEqual(await matchingRows(ws.workspace.id), [[], [], [], []], "no matching is recorded");
  });

  test("takes the caller's manufacturer, number and description, and asks for a manufacturer when there is none", async () => {
    const ws = await createTimerWorkspace("tme-not-listed-manufacturer");
    const named = await fromSupplier(ws.readWrite, {
      catalogNumber: "UEP1C470MED1TD",
      manufacturerName: "Nichicon Corp.",
      partCatalogNumber: "UEP1C470MED",
      description: "47 µF",
      unitId: ws.unitId,
      dryRun: true
    });

    assert.deepEqual(
      [named.body.part.manufacturerName, named.body.part.catalogNumber, named.body.part.description],
      ["Nichicon Corp.", "UEP1C470MED", "47 µF"]
    );

    // MC5-470N's parameters name no manufacturer.
    for (const dryRun of [true, false]) {
      const unnamed = await fromSupplier(ws.readWrite, { catalogNumber: "MC5-470N", unitId: ws.unitId, dryRun });

      assert.equal(unnamed.status, 400);
      assert.equal(unnamed.body.error?.code, "manufacturer-name-required");
      assert.match(unnamed.body.error?.details?.suggestion ?? "", /manufacturerName/);
    }

    const given = await fromSupplier(ws.readWrite, {
      catalogNumber: "MC5-470N",
      manufacturerName: "MIFLEX",
      unitId: ws.unitId
    });

    assert.equal(given.status, 200, JSON.stringify(given.body));
    assert.equal(given.body.part.manufacturerName, "MIFLEX");

    // Another manufacturer than the one asked for is not the part.
    const other = await fromSupplier(ws.readWrite, {
      catalogNumber: "UEP1C470MED1TD",
      supplierManufacturer: "PANASONIC",
      unitId: ws.unitId
    });

    assert.equal(other.body.error?.code, "supplier-part-not-found");
  });

  test("applies the mappings learned for the chosen category under any supplier category, and records none", async () => {
    const ws = await createTimerWorkspace("tme-not-listed-matching");
    const other = await createAttribute({
      workspaceId: ws.workspace.id,
      name: "Other frequency",
      type: "QUANTITY",
      baseUnitSymbol: "Hz"
    });

    await attachOrOverrideCategoryAttribute({
      workspaceId: ws.workspace.id,
      categoryId: ws.timersId,
      attributeId: other.id,
      sortOrder: 1,
      defaultValue: null,
      isPrimary: false
    });
    await saveTmeMatching(ws.readWrite, {
      sourceCategoryKey: "Capacitors",
      targetCategoryId: ws.timersId,
      attributeMappings: [
        { sourceAttributeKey: "Frequency", targetAttributeId: ws.frequencyId },
        { sourceAttributeKey: "Packaging", targetAttributeId: "ignore" }
      ],
      sourceManufacturerKey: "NICHICON",
      targetManufacturerName: "Nichicon"
    });
    await saveTmeMatching(ws.readWrite, {
      sourceCategoryKey: "Capacitors > THT",
      targetCategoryId: ws.timersId,
      attributeMappings: [{ sourceAttributeKey: "Frequency", targetAttributeId: ws.frequencyId }]
    });
    await saveTmeMatching(ws.readWrite, {
      sourceCategoryKey: "Diodes",
      targetCategoryId: ws.timersId,
      attributeMappings: [{ sourceAttributeKey: "Frequency", targetAttributeId: other.id }]
    });
    // A category learned for parts without a supplier category is not this part's.
    await saveTmeMatching(ws.readWrite, {
      sourceCategoryKey: "",
      targetCategoryId: ws.timersId,
      attributeMappings: []
    });
    // Two and two acceptances under two supplier categories outweigh three under one.
    const scope = { workspaceId: ws.workspace.id, sourceAttributeKey: "frequency::" };
    await prisma.supplierAttributeMappingStat.updateMany({
      where: { ...scope, targetAttributeId: ws.frequencyId },
      data: { score: 2 }
    });
    await prisma.supplierAttributeMappingStat.updateMany({
      where: { ...scope, targetAttributeId: other.id },
      data: { score: 3 }
    });

    const before = await matchingRows(ws.workspace.id);
    const uncategorized = await fromSupplier(ws.readWrite, {
      catalogNumber: "UEP1C470MED1TD",
      unitId: ws.unitId,
      dryRun: true
    });

    assert.equal(uncategorized.body.part.primaryCategoryId, null);
    assert.ok(uncategorized.body.warnings.some((warning) => warning.reason === "unmapped-category"));
    assert.deepEqual(uncategorized.body.part.attributeValues, {});

    const created = await fromSupplier(ws.readWrite, {
      catalogNumber: "UEP1C470MED1TD",
      primaryCategoryId: ws.timersId,
      unitId: ws.unitId
    });

    assert.equal(created.status, 200, JSON.stringify(created.body));
    assert.equal(created.body.part.manufacturerName, "Nichicon");
    assert.equal(created.body.part.primaryCategoryId, ws.timersId);
    assert.deepEqual(created.body.part.attributeValues, { [ws.frequencyId]: "100kHz" });
    assert.deepEqual(
      created.body.warnings.map((warning) => [warning.reason, warning.source]),
      [
        ["not-listed", "UEP1C470MED1TD"],
        ["unmapped-attribute", "Manufacturer"],
        ["unmapped-attribute", "Mounting"],
        ["unmapped-attribute", "Part status"]
      ]
    );
    assert.deepEqual(await matchingRows(ws.workspace.id), before, "nothing was recorded");
  });

  test("without parameters the answer is supplier-part-not-found, with its close matches", async () => {
    const ws = await createTimerWorkspace("tme-not-listed-none");
    const none = await fromSupplier(ws.readWrite, { catalogNumber: "MKS2-1U/50", unitId: ws.unitId });

    assert.equal(none.status, 404);
    assert.equal(none.body.error?.code, "supplier-part-not-found");
    assert.deepEqual(sentTo(none.requests, "/products/parameters").map(symbolOf), [["MKS2-1U/50"]]);

    // Nothing was searched for a number this short, so nothing more is asked.
    const short = await fromSupplier(ws.readWrite, { catalogNumber: "M", unitId: ws.unitId });

    assert.equal(short.body.error?.code, "supplier-part-not-found");
    assert.deepEqual(short.requests, []);

    const products = (...symbols: string[]) => ({
      status: "OK",
      data: {
        products: { elements: symbols.map((symbol) => ({ symbol, producer: "NICHICON", description: "Capacitor" })) },
        parameters: { elements: [] },
        counters: { total: symbols.length }
      }
    });

    try {
      tmeSearchAnswer = products("MKS2-1U/50A", "MKS2-1U/50B");

      const several = await fromSupplier(ws.readWrite, { catalogNumber: "MKS2-1U/50", unitId: ws.unitId });

      assert.equal(several.body.error?.details?.closeMatches, "MKS2-1U/50A, MKS2-1U/50B");
      assert.deepEqual(sentTo(several.requests, "/products/parameters").map(symbolOf), [["MKS2-1U/50"]]);

      // Several close matches, and TME knows the number itself: it is that number.
      tmeSearchAnswer = products("UEP1C470MED1TD-A", "UEP1C470MED1TD-B");

      const known = await fromSupplier(ws.readWrite, {
        catalogNumber: "UEP1C470MED1TD",
        unitId: ws.unitId,
        dryRun: true
      });

      assert.equal(known.body.warnings[0].reason, "not-listed");

      // One close match, or the number itself: as before, one lookup, for the symbol found.
      for (const [listed, reason] of [
        ["UEP1C470MED1TD-A", "close-match"],
        ["UEP1C470MED1TD", "unmapped-category"]
      ]) {
        tmeSearchAnswer = products(listed);

        const found = await fromSupplier(ws.readWrite, {
          catalogNumber: "UEP1C470MED1TD",
          unitId: ws.unitId,
          dryRun: true
        });

        assert.equal(found.body.warnings[0].reason, reason);
        assert.deepEqual(sentTo(found.requests, "/products/parameters").map(symbolOf), [[listed]]);
      }

      // The search lists the number, by another manufacturer: it was found, so nothing more is asked.
      const otherManufacturer = await fromSupplier(ws.readWrite, {
        catalogNumber: "UEP1C470MED1TD",
        supplierManufacturer: "PANASONIC",
        unitId: ws.unitId
      });

      assert.equal(otherManufacturer.body.error?.code, "supplier-part-not-found");
      assert.deepEqual(sentTo(otherManufacturer.requests, "/products/parameters"), []);
    } finally {
      tmeSearchAnswer = noResults;
    }
  });

  test("create_parts does the same for each item, and DigiKey is asked nothing more", async () => {
    const ws = await createTimerWorkspace("tme-not-listed-batch");
    const batch = await takeRecorded(() =>
      createPartsBatch(
        post(`${base}/parts/batch`, ws.readWrite, {
          items: ["UEP1C470MED1TD", "MKS2-1U/50"].map((catalogNumber) => ({
            fromSupplier: true,
            catalogNumber,
            unitId: ws.unitId
          }))
        })
      )
    );
    const body = (await batch.result.json()) as {
      created: number;
      results: Array<{ ok: boolean; warnings?: Array<{ reason: string }>; error?: { code: string } }>;
    };

    assert.equal(body.created, 1);
    assert.equal(body.results[0].warnings?.[0].reason, "not-listed");
    assert.equal(body.results[1].error?.code, "supplier-part-not-found");
    assert.deepEqual(sentTo(batch.requests, "/products/parameters").map(symbolOf), [
      ["UEP1C470MED1TD"],
      ["MKS2-1U/50"]
    ]);

    const digikey = await createSupplierWorkspace("digikey-not-listed", "digikey");
    const missing = await fromSupplier(digikey.readWrite, { catalogNumber: "UEP1C470MED1TD", unitId: digikey.unitId });

    assert.equal(missing.body.error?.code, "supplier-part-not-found");
    assert.equal(missing.requests.filter((request) => !request.url.includes("token")).length, 1);
  });
});

describe("supplier lookup MCP tools", () => {
  test("the tools search, read attributes and suggest, with the same permission and isolation", async () => {
    const ws = await createSupplierWorkspace("supplier-mcp", "tme");
    const client = await connect(ws.readWrite);
    const { tools } = await client.listTools();
    const byName = new Map(tools.map((tool) => [tool.name, tool]));

    assert.equal(byName.get("search_supplier_parts")?.annotations?.readOnlyHint, true);
    assert.equal(byName.get("search_supplier_parts")?.annotations?.openWorldHint, true);
    assert.equal(byName.get("get_supplier_part_attributes")?.annotations?.openWorldHint, true);
    assert.equal(byName.get("get_supplier_matching_suggestions")?.annotations?.readOnlyHint, true);
    assert.equal(byName.get("get_supplier_matching_suggestions")?.annotations?.openWorldHint, false);
    assert.ok(
      byName.get("create_part")?.inputSchema.properties &&
        "supplierMatching" in (byName.get("create_part")?.inputSchema.properties ?? {})
    );

    const attributes = await takeRecorded(() =>
      client.callTool({ name: "get_supplier_part_attributes", arguments: { catalogNumber: "NE555P" } })
    );

    assert.equal(attributes.result.isError, undefined);
    assert.deepEqual(attributes.result.structuredContent, {
      provider: "tme",
      sourceAttributes: [{ name: "Frequency", value: "100kHz", unit: null }]
    });
    assert.ok(!JSON.stringify(attributes.result).includes(TME_SECRET));

    const suggestions = await client.callTool({
      name: "get_supplier_matching_suggestions",
      arguments: {
        provider: "tme",
        sourceCategory: "Timers",
        sourceAttributes: [{ name: "Frequency", value: "100kHz", unit: null }]
      }
    });

    assert.equal(suggestions.isError, undefined);
    assert.equal(
      (suggestions.structuredContent as { attributeRows: unknown[] }).attributeRows.length,
      1
    );

    await client.close();

    const readOnly = await connect(ws.readOnly);
    const denied = await takeRecorded(() =>
      readOnly.callTool({ name: "search_supplier_parts", arguments: { query: "NE555P" } })
    );

    assert.equal(denied.result.isError, true);
    assert.equal(toolError(denied.result).code, "permission-denied");
    assert.equal(denied.requests.length, 0);

    await readOnly.close();

    const other = await createSupplierWorkspace("supplier-mcp-other", null);
    const otherClient = await connect(other.readWrite);
    const missing = await otherClient.callTool({
      name: "search_supplier_parts",
      arguments: { query: "NE555P" }
    });

    assert.equal(missing.isError, true);
    assert.equal(toolError(missing).code, "missing-credentials");

    await otherClient.close();
  });
});
