import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";

import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";

import { POST as mcpPost } from "../../src/app/api/mcp/route";
import { GET as getPrices, PUT as setPrice } from "../../src/app/api/v1/parts/[id]/prices/route";
import { POST as refreshPrices } from "../../src/app/api/v1/parts/[id]/prices/refresh/route";
import { GET as searchSupplierParts } from "../../src/app/api/v1/supplier-parts/route";
import { POST as createList } from "../../src/app/api/v1/shopping-lists/route";
import { GET as getList } from "../../src/app/api/v1/shopping-lists/[listId]/route";
import { POST as addItem } from "../../src/app/api/v1/shopping-lists/[listId]/items/route";
import { Prisma } from "../../src/generated/prisma/client";
import { prisma } from "./ownerPrisma";
import { upsertWorkspaceDigiKeyIntegration } from "../../src/server/integrations/digikey";
import { fetchTmeProductPrices, upsertWorkspaceTmeIntegration } from "../../src/server/integrations/tme";
import { setWorkspaceActiveSupplierProvider } from "../../src/server/integrations/providerSettings";
import {
  PRICE_CHECK_INTERVAL_MS,
  PRICE_REFRESH_INTERVAL_MS,
  getPartSupplierPricesOnOpen,
  refreshPartSupplierPrices
} from "../../src/server/parts/supplierPrices";
import { resolveMemberActor } from "../../src/server/access-control/actor";
import { bearer, createApiTestWorkspace, createTestToken, uniqueSuffix } from "./apiFixtures";
import { uniqueCurrency } from "./currencyCodes";

/**
 * The supplier price list (#421): prices saved from DigiKey's search answer with their date, the
 * owner's request rules (an extra request only on opening a part, never twice in 24 hours, or on
 * refreshing it, never twice in a minute), prices typed in by hand, and the shopping list's estimate with the cheaper supplier.
 * DigiKey and TME (#483) are a stub of `fetch` that records every request.
 */

const base = "http://localhost/api/v1";
const realFetch = globalThis.fetch;
const recorded: string[] = [];

const digikeyProduct = {
  Manufacturer: { Name: "Texas Instruments" },
  ManufacturerProductNumber: "NE555P",
  Description: { ProductDescription: "IC OSC SINGLE TIMER 100KHZ 8-DIP" },
  ProductVariations: [
    {
      DigiKeyProductNumber: "296-NE555P-REEL-ND",
      StandardPricing: [
        { BreakQuantity: 2000, UnitPrice: 0.2 },
        { BreakQuantity: 4000, UnitPrice: 0.18 }
      ]
    },
    {
      DigiKeyProductNumber: "296-1411-5-ND",
      StandardPricing: [
        { BreakQuantity: 1, UnitPrice: 0.5 },
        { BreakQuantity: 10, UnitPrice: 0.42 },
        { BreakQuantity: 100, UnitPrice: 0.35 }
      ]
    }
  ]
};

/** What DigiKey answers a keyword search with; a test that changes it puts it back. */
let digikeyProducts: Array<typeof digikeyProduct> = [digikeyProduct];

const tmePrices: Record<string, Array<{ amount: number; price: number }>> = {
  NE555P: [
    { amount: 10, price: 0.98 },
    { amount: 1, price: 1.23 },
    { amount: 100, price: 0.815 }
  ],
  "LM358DR-TI": [{ amount: 1, price: 2.5 }],
  "LM358DR-ST": [{ amount: 1, price: 2.1 }]
};

type TmePriceKind = { type?: unknown; tax?: unknown };

/**
 * What TME says about its prices beside the breaks (#875): by the account the token belongs to (the
 * client id the token was asked with), and for one product of it where the test needs that.
 */
const tmePriceKinds: Record<string, TmePriceKind> = {};

function tmePriceKind(init: RequestInit | undefined, symbol: string): TmePriceKind {
  const account = new Headers(init?.headers).get("authorization")?.replace("Bearer token-of-", "") ?? "";
  return tmePriceKinds[`${account}/${symbol}`] ?? tmePriceKinds[account] ?? { type: "NET", tax: { type: "VAT", rate: 23 } };
}

async function digikeyStub(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
  const json = (value: unknown) =>
    new Response(JSON.stringify(value), { status: 200, headers: { "content-type": "application/json" } });

  recorded.push(url);

  if (url.includes("digikey.com") && url.includes("token")) {
    return json({ access_token: "digikey-access-token" });
  }

  if (url.includes("digikey.com")) {
    return json({ Products: digikeyProducts, ProductsCount: digikeyProducts.length, SearchLocaleUsed: { Currency: "USD" } });
  }

  if (url.startsWith("https://api.tme.eu/auth/token")) {
    const basic = new Headers(init?.headers).get("authorization")?.replace("Basic ", "") ?? "";
    return json({ access_token: `token-of-${Buffer.from(basic, "base64").toString("utf8").split(":")[0]}` });
  }

  if (url.startsWith("https://api.tme.eu/products/search") && new URL(url).searchParams.get("phrase") === "LM358DR") {
    // A manufacturer part number several manufacturers make (#541): TME's symbols differ, the
    // MPN is in `manufacturer_symbols`, for one of them as the second of two (#626).
    return json({
      status: "OK",
      data: {
        products: {
          elements: [
            { symbol: "LM358DR-ST", manufacturer_symbols: ["LM358DR"], manufacturer: "STMICROELECTRONICS", description: "IC: op-amp", category: { id: 1, name: "Timers" } },
            { symbol: "LM358DR-TI", manufacturer_symbols: ["LM358DRG4", "LM358DR"], manufacturer: "TEXAS INSTRUMENTS", description: "IC: op-amp", category: { id: 1, name: "Timers" } },
            { symbol: "LM358DT", manufacturer_symbols: ["LM358DT"], manufacturer: "STMICROELECTRONICS", description: "IC: op-amp", category: { id: 1, name: "Timers" } }
          ]
        },
        counters: { total: 3 }
      }
    });
  }

  if (url.startsWith("https://api.tme.eu/products/search")) {
    return json({
      status: "OK",
      data: {
        products: {
          elements: [
            { symbol: "NE555P", manufacturer_symbols: [], manufacturer: "TEXAS INSTRUMENTS", description: "IC: timer", category: { id: 1, name: "Timers" } },
            { symbol: "NE555PWR", manufacturer_symbols: [], manufacturer: "TEXAS INSTRUMENTS", description: "IC: timer", category: { id: 1, name: "Timers" } }
          ]
        },
        counters: { total: 2 }
      }
    });
  }

  if (url.startsWith("https://api.tme.eu/products/categories/list")) {
    return json({ status: "OK", data: { elements: [{ id: 1, parent_id: null, name: "Timers" }] } });
  }

  if (url.startsWith("https://api.tme.eu/products/data")) {
    // Prices of the symbols asked for that TME sells.
    const symbols = new URL(url).searchParams.getAll("symbols[]");
    return json({
      status: "OK",
      data: {
        elements: symbols
          .filter((symbol) => symbol in tmePrices)
          .map((symbol) => ({
            symbol,
            prices: { currency: "PLN", ...tmePriceKind(init, symbol), elements: tmePrices[symbol] }
          }))
      }
    });
  }

  return new Response("not stubbed", { status: 500 });
}

before(() => {
  globalThis.fetch = digikeyStub as typeof fetch;
});

after(() => {
  globalThis.fetch = realFetch;
});

type Prices = {
  partId: string;
  prices: Array<{
    supplierId: string;
    supplierName: string;
    source: string;
    currency: string;
    supplierSku: string | null;
    recordedAt: string;
    breaks: Array<{ minQuantity: string; unitPrice: string }>;
  }>;
  digikeyCheckedAt: string | null;
  tmeCheckedAt: string | null;
  asked?: boolean;
  notAskedAgain?: string[];
};

type ListDetail = {
  primaryCurrency: string;
  estimatedTotal: string;
  linesWithoutPrice: number;
  items: Array<{
    id: string;
    partId: string;
    estimateSupplierName: string | null;
    estimateUnitPrice: string | null;
    estimateCurrency: string | null;
    estimateLineCost: string | null;
    estimateRecordedAt: string | null;
    cheaperSupplierName: string | null;
    cheaperLineCost: string | null;
  }>;
};

function params(values: Record<string, string>) {
  return { params: Promise.resolve(values) };
}

function request(url: string, token: string, method = "GET", body?: unknown) {
  return new Request(url, {
    method,
    headers: { ...bearer(token), "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body)
  });
}

async function ok<T>(response: Response): Promise<T> {
  const body = await response.json();
  assert.equal(response.status, 200, JSON.stringify(body));
  return body as T;
}

async function errorCode(response: Response) {
  return ((await response.json()) as { error: { code: string } }).error.code;
}

async function fixture(label: string, digikey = true, tme = false, tmeAccount = "tme-client") {
  const { workspace, owner } = await createApiTestWorkspace(label);
  const suffix = uniqueSuffix();

  await prisma.workspace.update({ where: { id: workspace.id }, data: { primaryCurrency: "USD" } });

  if (digikey) {
    await upsertWorkspaceDigiKeyIntegration({
      workspaceId: workspace.id,
      clientId: "digikey-client",
      clientSecret: "digikey-secret"
    });
    await setWorkspaceActiveSupplierProvider({ workspaceId: workspace.id, provider: "digikey" });
  }

  if (tme) {
    await upsertWorkspaceTmeIntegration({
      workspaceId: workspace.id,
      clientId: tmeAccount,
      clientSecret: "tme-secret"
    });
  }

  const unit = await prisma.unit.create({
    data: { workspaceId: workspace.id, name: `pcs-${suffix}`, normalizedName: `pcs-${suffix}`, symbol: "pcs", allowsFraction: false }
  });
  const maker = await prisma.organization.create({
    data: {
      workspaceId: workspace.id,
      name: "Texas Instruments",
      normalizedName: "texas instruments",
      roles: { create: [{ role: "manufacturer" }] }
    }
  });
  const part = await prisma.part.create({
    data: { workspaceId: workspace.id, unitId: unit.id, manufacturerId: maker.id, catalogNumber: "NE555P" }
  });
  const other = await prisma.part.create({
    data: { workspaceId: workspace.id, unitId: unit.id, manufacturerId: maker.id, catalogNumber: "LM358P" }
  });
  const mouser = await prisma.organization.create({
    data: {
      workspaceId: workspace.id,
      name: "Mouser",
      normalizedName: "mouser",
      roles: { create: [{ role: "supplier" }] }
    }
  });
  const { value: token } = await createTestToken(owner.id, workspace.id, { access: "read-write" });
  const { value: readOnly } = await createTestToken(owner.id, workspace.id, { access: "read-only" });
  const actor = await resolveMemberActor({ userId: owner.id, workspace: { id: workspace.id } });
  assert.ok(actor);

  return { workspace, owner, part, other, mouser, token, readOnly, actor };
}

async function shoppingList(token: string, lines: Array<{ partId: string; quantity: string }>) {
  const list = await ok<{ id: string }>(
    await createList(request(`${base}/shopping-lists`, token, "POST", { name: `List ${uniqueSuffix()}` }))
  );

  for (const line of lines) {
    await ok(
      await addItem(
        request(`${base}/shopping-lists/${list.id}/items`, token, "POST", line),
        params({ listId: list.id })
      )
    );
  }

  return ok<ListDetail>(
    await getList(request(`${base}/shopping-lists/${list.id}`, token), params({ listId: list.id }))
  );
}

describe("supplier price list (#421)", () => {
  test("a DigiKey search saves the part's price breaks with their date, from the answer it already has", async () => {
    const ws = await fixture("prices-lookup");

    recorded.length = 0;
    const search = await ok<{ items: Array<Record<string, unknown>> }>(
      await searchSupplierParts(request(`${base}/supplier-parts?query=NE555P`, ws.token))
    );

    // Only the search itself: the token and one keyword search, nothing more.
    assert.equal(recorded.length, 2);
    assert.ok(!("prices" in search.items[0]), "search_supplier_parts does not grow a prices field");

    const prices = await ok<Prices>(
      await getPrices(request(`${base}/parts/${ws.part.id}/prices`, ws.token), params({ id: ws.part.id }))
    );

    assert.equal(prices.prices.length, 1);
    const [entry] = prices.prices;
    assert.equal(entry.supplierName, "DigiKey");
    assert.equal(entry.source, "DIGIKEY");
    assert.equal(entry.currency, "USD");
    // The cut-tape variation (from 1 piece), not the reel (from 2,000).
    assert.equal(entry.supplierSku, "296-1411-5-ND");
    assert.deepEqual(entry.breaks, [
      { minQuantity: "1", unitPrice: "0.5000" },
      { minQuantity: "10", unitPrice: "0.4200" },
      { minQuantity: "100", unitPrice: "0.3500" }
    ]);
    assert.ok(Date.now() - Date.parse(entry.recordedAt) < 60_000);
    assert.ok(prices.digikeyCheckedAt, "the lookup counts as asking for the part");

    // The DigiKey supplier is an organization with the supplier role.
    const supplier = await prisma.organization.findUniqueOrThrow({
      where: { id: entry.supplierId },
      select: { roles: { select: { role: true } } }
    });
    assert.deepEqual(supplier.roles.map((row) => row.role), ["supplier"]);

    // A part the answer does not name gets nothing.
    const other = await ok<Prices>(
      await getPrices(request(`${base}/parts/${ws.other.id}/prices`, ws.token), params({ id: ws.other.id }))
    );
    assert.deepEqual(other.prices, []);
  });

  test("a DigiKey price is saved only from a product of the part's manufacturer, by name or stored matching (#708)", async () => {
    const ws = await fixture("prices-maker");
    const by = (maker: string, price: number) => ({
      ...digikeyProduct,
      Manufacturer: { Name: maker },
      ProductVariations: [
        { DigiKeyProductNumber: `${maker}-ND`, StandardPricing: [{ BreakQuantity: 1, UnitPrice: price }] }
      ]
    });
    const search = async () =>
      ok(await searchSupplierParts(request(`${base}/supplier-parts?query=NE555P`, ws.token)));
    const skus = async () =>
      (
        await ok<Prices>(await getPrices(request(`${base}/parts/${ws.part.id}/prices`, ws.token), params({ id: ws.part.id })))
      ).prices.map((entry) => entry.supplierSku);

    try {
      // Only another manufacturer's product: nothing, by a search or by opening the part.
      digikeyProducts = [by("STMicroelectronics", 0.1)];
      await search();
      const opened = await getPartSupplierPricesOnOpen(ws.actor, ws.part.id);
      assert.equal(opened.asked, true);
      assert.deepEqual(await skus(), []);

      digikeyProducts = [by("STMicroelectronics", 0.1), by("Texas Instruments", 0.5)];
      await search();
      assert.deepEqual(await skus(), ["Texas Instruments-ND"]);

      // A later answer without the part's manufacturer leaves the stored price.
      digikeyProducts = [by("National Semiconductor", 0.2)];
      await search();
      assert.deepEqual(await skus(), ["Texas Instruments-ND"]);

      await prisma.supplierManufacturerMappingStat.create({
        data: {
          workspaceId: ws.workspace.id,
          provider: "digikey",
          sourceManufacturerKey: "national semiconductor",
          targetManufacturerId: ws.part.manufacturerId,
          score: 1
        }
      });
      await search();
      assert.deepEqual(await skus(), ["National Semiconductor-ND"]);
    } finally {
      digikeyProducts = [digikeyProduct];
    }
  });

  test("opening a part asks DigiKey at most once in 24 hours, never read-only, never without DigiKey set up", async () => {
    const ws = await fixture("prices-refresh");
    const start = new Date();

    // A read-only token may read prices but never makes DigiKey be asked (a search needs parts:write).
    recorded.length = 0;
    const readOnly = await ok<Prices>(
      await refreshPrices(
        request(`${base}/parts/${ws.part.id}/prices/refresh`, ws.readOnly, "POST"),
        params({ id: ws.part.id })
      )
    );
    assert.equal(readOnly.asked, false);
    assert.equal(recorded.length, 0);

    recorded.length = 0;
    const first = await getPartSupplierPricesOnOpen(ws.actor, ws.part.id, start);
    assert.equal(first.asked, true);
    assert.equal(recorded.filter((url) => !url.includes("token")).length, 1);
    assert.equal(first.prices[0]?.breaks.length, 3);

    recorded.length = 0;
    const again = await ok<Prices>(
      await refreshPrices(
        request(`${base}/parts/${ws.part.id}/prices/refresh`, ws.readOnly, "POST"),
        params({ id: ws.part.id })
      )
    );
    assert.equal(again.asked, false);
    assert.equal(recorded.length, 0);

    const nextDay = new Date(start.getTime() + PRICE_CHECK_INTERVAL_MS + 1000);
    recorded.length = 0;
    const later = await getPartSupplierPricesOnOpen(ws.actor, ws.part.id, nextDay);
    assert.equal(later.asked, true);
    assert.equal(recorded.filter((url) => !url.includes("token")).length, 1);
    assert.equal(later.prices[0]?.recordedAt, nextDay.toISOString());

    // A part DigiKey does not sell is still recorded as asked.
    recorded.length = 0;
    const unknown = await getPartSupplierPricesOnOpen(ws.actor, ws.other.id, start);
    assert.equal(unknown.asked, true);
    assert.deepEqual(unknown.prices, []);
    assert.ok(unknown.digikeyCheckedAt);
    assert.equal((await getPartSupplierPricesOnOpen(ws.actor, ws.other.id, start)).asked, false);

    const none = await fixture("prices-no-digikey", false);
    recorded.length = 0;
    const skipped = await getPartSupplierPricesOnOpen(none.actor, none.part.id);
    assert.equal(skipped.asked, false);
    assert.equal(recorded.length, 0);
  });

  test("prices typed in by hand are validated, replaced and removed", async () => {
    const ws = await fixture("prices-manual", false);
    const url = `${base}/parts/${ws.part.id}/prices`;
    const put = (token: string, body: unknown) =>
      setPrice(request(url, token, "PUT", body), params({ id: ws.part.id }));

    const bad = [
      [{ supplierId: ws.mouser.id, currency: "dollars", breaks: [{ minQuantity: "1", unitPrice: "1" }] }, "invalid-currency"],
      [{ supplierId: ws.mouser.id, currency: "USD", breaks: [{ minQuantity: "0", unitPrice: "1" }] }, "invalid-price-break"],
      [{ supplierId: ws.mouser.id, currency: "USD", breaks: [{ minQuantity: "1", unitPrice: "-1" }] }, "invalid-price-break"],
      [{ supplierId: ws.mouser.id, currency: "USD", breaks: [{ minQuantity: "1", unitPrice: "abc" }] }, "invalid-price-break"],
      [
        {
          supplierId: ws.mouser.id,
          currency: "USD",
          breaks: [
            { minQuantity: "10", unitPrice: "1" },
            { minQuantity: "10", unitPrice: "2" }
          ]
        },
        "invalid-price-break"
      ]
    ] as const;

    for (const [body, code] of bad) {
      const response = await put(ws.token, body);
      assert.equal(response.status, 400, JSON.stringify(body));
      assert.equal(await errorCode(response), code);
    }

    const missing = await put(ws.token, { supplierId: "nope", currency: "USD", breaks: [{ minQuantity: "1", unitPrice: "1" }] });
    assert.equal(missing.status, 404);
    assert.equal(await errorCode(missing), "organization-not-found");

    const denied = await put(ws.readOnly, { supplierId: ws.mouser.id, currency: "USD", breaks: [] });
    assert.equal(denied.status, 403);

    const saved = await ok<Prices>(
      await put(ws.token, {
        supplierId: ws.mouser.id,
        currency: "eur",
        supplierSku: "595-NE555P",
        breaks: [
          { minQuantity: "100", unitPrice: "0.3" },
          { minQuantity: "1", unitPrice: "0.45004" }
        ]
      })
    );
    assert.equal(saved.prices[0].source, "MANUAL");
    assert.equal(saved.prices[0].currency, "EUR");
    // Kept with 4 decimals (#414), smallest quantity first.
    assert.deepEqual(saved.prices[0].breaks, [
      { minQuantity: "1", unitPrice: "0.4500" },
      { minQuantity: "100", unitPrice: "0.3000" }
    ]);

    const replaced = await ok<Prices>(
      await put(ws.token, { supplierId: ws.mouser.id, currency: "USD", breaks: [{ minQuantity: "1", unitPrice: "0.4" }] })
    );
    assert.equal(replaced.prices.length, 1);
    assert.deepEqual(replaced.prices[0].breaks, [{ minQuantity: "1", unitPrice: "0.4000" }]);

    const removed = await ok<Prices>(await put(ws.token, { supplierId: ws.mouser.id, currency: "USD", breaks: [] }));
    assert.deepEqual(removed.prices, []);
  });

  test("price breaks take plain decimals only (#496)", async () => {
    const ws = await fixture("prices-plain", false);
    const url = `${base}/parts/${ws.part.id}/prices`;
    const put = (breaks: unknown) =>
      setPrice(
        request(url, ws.token, "PUT", { supplierId: ws.mouser.id, currency: "USD", breaks }),
        params({ id: ws.part.id })
      );

    for (const value of ["1e3", "0x10", "1e2", "1e70", "1e-40", "NaN", "Infinity", "+5", "1,5"]) {
      for (const breaks of [[{ minQuantity: value, unitPrice: "1" }], [{ minQuantity: "1", unitPrice: value }]]) {
        const response = await put(breaks);
        assert.equal(response.status, 400, JSON.stringify(breaks));
        assert.equal(await errorCode(response), "invalid-price-break", JSON.stringify(breaks));
      }
    }
    assert.equal(await prisma.partSupplierPrice.count({ where: { partId: ws.part.id } }), 0);

    for (const value of ["5", " 5 ", "1.5"]) {
      const saved = await ok<Prices>(await put([{ minQuantity: value, unitPrice: value }]));
      assert.deepEqual(saved.prices[0].breaks, [
        { minQuantity: value.trim(), unitPrice: new Prisma.Decimal(value.trim()).toFixed(4) }
      ]);
    }
  });

  test("reading a list asks the rate provider at most once a day per currency (#500)", async () => {
    const ws = await fixture("prices-rate-once", false);
    // A currency of its own: what the server remembers asking about is shared by every test.
    const currency = await uniqueCurrency();
    await ok(
      await setPrice(
        request(`${base}/parts/${ws.part.id}/prices`, ws.token, "PUT", {
          supplierId: ws.mouser.id,
          currency,
          breaks: [{ minQuantity: "1", unitPrice: "2" }]
        }),
        params({ id: ws.part.id })
      )
    );
    const providerCalls = () =>
      recorded.filter((url) => url.includes("frankfurter") && url.toLowerCase().includes(`/${currency.toLowerCase()}/`)).length;

    // The stub answers the provider with an error: no rate today.
    const first = await shoppingList(ws.token, [{ partId: ws.part.id, quantity: "3" }]);
    assert.equal(first.linesWithoutPrice, 1);
    assert.equal(providerCalls(), 1);

    const listId = (first as unknown as { id: string }).id;
    for (let read = 0; read < 2; read += 1) {
      const again = await ok<ListDetail>(
        await getList(request(`${base}/shopping-lists/${listId}`, ws.token), params({ listId }))
      );
      assert.equal(again.linesWithoutPrice, 1);
    }
    assert.equal(providerCalls(), 1);
  });

  test("a shopping list line of 150 is priced at the 100-piece break, and a cheaper supplier is pointed out", async () => {
    const ws = await fixture("prices-estimate");

    // DigiKey's breaks come from a lookup; Mouser's are typed in and cheaper from 100 pieces.
    await getPartSupplierPricesOnOpen(ws.actor, ws.part.id);
    await ok(
      await setPrice(
        request(`${base}/parts/${ws.part.id}/prices`, ws.token, "PUT", {
          supplierId: ws.mouser.id,
          currency: "USD",
          breaks: [
            { minQuantity: "1", unitPrice: "0.6" },
            { minQuantity: "100", unitPrice: "0.3" }
          ]
        }),
        params({ id: ws.part.id })
      )
    );

    // The part was last ordered from DigiKey, so DigiKey is the estimate's supplier.
    const digikey = await prisma.organization.findFirstOrThrow({
      where: { workspaceId: ws.workspace.id, name: "DigiKey" },
      select: { id: true }
    });
    await prisma.purchaseOrder.create({
      data: {
        workspaceId: ws.workspace.id,
        supplierId: digikey.id,
        status: "ORDERED",
        orderedAt: new Date(),
        currency: "USD",
        items: { create: [{ partId: ws.part.id, quantity: "10", unitPrice: "0.42" }] }
      }
    });

    const list = await shoppingList(ws.token, [
      { partId: ws.part.id, quantity: "150" },
      { partId: ws.other.id, quantity: "5" }
    ]);
    const line = list.items.find((item) => item.partId === ws.part.id);
    const unpriced = list.items.find((item) => item.partId === ws.other.id);

    assert.ok(line && unpriced);
    assert.equal(line.estimateSupplierName, "DigiKey");
    assert.equal(line.estimateUnitPrice, "0.35");
    assert.equal(line.estimateCurrency, "USD");
    assert.equal(line.estimateLineCost, "52.50");
    assert.ok(line.estimateRecordedAt);
    assert.equal(line.cheaperSupplierName, "Mouser");
    assert.equal(line.cheaperLineCost, "45.00");

    assert.equal(unpriced.estimateSupplierName, null);
    assert.equal(unpriced.estimateLineCost, null);

    assert.equal(list.primaryCurrency, "USD");
    assert.equal(list.estimatedTotal, "52.50");
    assert.equal(list.linesWithoutPrice, 1);
  });

  test("without an earlier order the cheapest supplier is the estimate; MCP reads and sets prices", async () => {
    const ws = await fixture("prices-mcp", false);
    const transport = new StreamableHTTPClientTransport(new URL("http://localhost/api/mcp"), {
      requestInit: { headers: bearer(ws.token) },
      fetch: async (input, init) => mcpPost(new Request(input, init))
    });
    const client = new Client({ name: "oso-prices-test", version: "1.0.0" });
    await client.connect(transport);
    // A client that has the tool list checks each result against the tool's output schema (#773).
    await client.listTools();

    try {
      const set = await client.callTool({
        name: "set_part_price",
        arguments: {
          id: ws.part.id,
          supplierId: ws.mouser.id,
          currency: "USD",
          breaks: [{ minQuantity: "1", unitPrice: "0.25" }]
        }
      });
      assert.ok(!set.isError, JSON.stringify(set.content));

      const read = await client.callTool({ name: "get_part_prices", arguments: { id: ws.part.id } });
      const body = read.structuredContent as Prices;
      assert.equal(body.prices[0].supplierName, "Mouser");

      const refreshed = await client.callTool({ name: "refresh_part_prices", arguments: { id: ws.part.id } });
      assert.equal((refreshed.structuredContent as Prices).asked, false, "no DigiKey set up");
      assert.deepEqual((refreshed.structuredContent as Prices).prices, body.prices);
    } finally {
      await client.close();
    }

    const list = await shoppingList(ws.token, [{ partId: ws.part.id, quantity: "4" }]);
    assert.equal(list.items[0].estimateSupplierName, "Mouser");
    assert.equal(list.items[0].estimateLineCost, "1.00");
    assert.equal(list.items[0].cheaperSupplierName, null);
    assert.equal(list.estimatedTotal, "1.00");
    assert.equal(list.linesWithoutPrice, 0);
  });
});

describe("TME prices (#483)", () => {
  const tmeRequests = () =>
    recorded.filter((url) => url.startsWith("https://api.tme.eu/") && !url.includes("/auth/token"));

  test("opening a part asks TME for the matching symbol's prices, at most once in 24 hours, never read-only", async () => {
    const ws = await fixture("prices-tme", false, true);
    const start = new Date();

    recorded.length = 0;
    const readOnly = await ok<Prices>(
      await refreshPrices(
        request(`${base}/parts/${ws.part.id}/prices/refresh`, ws.readOnly, "POST"),
        params({ id: ws.part.id })
      )
    );
    assert.equal(readOnly.asked, false);
    assert.equal(recorded.length, 0);

    recorded.length = 0;
    const first = await getPartSupplierPricesOnOpen(ws.actor, ws.part.id, start);
    assert.equal(first.asked, true);
    assert.ok(!recorded.some((url) => url.includes("digikey.com")), "DigiKey is not set up");

    // The dialog's search for the catalog number, then one price request for the symbol that is
    // the part's catalog number (not NE555PWR).
    const search = tmeRequests().filter((url) => url.includes("/products/search"));
    assert.equal(search.length, 1);
    const searchParams = new URL(search[0]).searchParams;
    assert.equal(searchParams.get("phrase"), "NE555P");
    assert.equal(searchParams.get("limit"), "10");

    const data = tmeRequests().filter((url) => url.startsWith("https://api.tme.eu/products/data"));
    assert.equal(data.length, 1);
    const dataParams = new URL(data[0]).searchParams;
    assert.deepEqual(dataParams.getAll("symbols[]"), ["NE555P"]);
    assert.deepEqual(dataParams.getAll("scope[]"), ["prices"]);
    assert.equal(dataParams.get("country"), "PL");
    assert.equal(dataParams.get("currency"), null);
    assert.deepEqual(
      [...dataParams.keys()].sort(),
      ["country", "scope[]", "symbols[]"],
      "nothing else is sent to TME"
    );

    assert.equal(first.prices.length, 1);
    const [entry] = first.prices;
    assert.equal(entry.supplierName, "TME");
    assert.equal(entry.source, "TME");
    assert.equal(entry.currency, "PLN");
    assert.equal(entry.supplierSku, "NE555P");
    assert.deepEqual(entry.breaks, [
      { minQuantity: "1", unitPrice: "1.2300" },
      { minQuantity: "10", unitPrice: "0.9800" },
      { minQuantity: "100", unitPrice: "0.8150" }
    ]);
    assert.equal(first.tmeCheckedAt, start.toISOString());
    assert.equal(first.digikeyCheckedAt, null);

    recorded.length = 0;
    const again = await getPartSupplierPricesOnOpen(ws.actor, ws.part.id, new Date(start.getTime() + 60_000));
    assert.equal(again.asked, false);
    assert.equal(recorded.length, 0);

    // A part TME has no product for is searched, never priced, and still counts as asked.
    recorded.length = 0;
    const unknown = await getPartSupplierPricesOnOpen(ws.actor, ws.other.id, start);
    assert.equal(unknown.asked, true);
    assert.deepEqual(unknown.prices, []);
    assert.equal(tmeRequests().filter((url) => url.includes("/products/data")).length, 0);
    assert.ok(unknown.tmeCheckedAt);

    const nextDay = new Date(start.getTime() + PRICE_CHECK_INTERVAL_MS + 1000);
    recorded.length = 0;
    const later = await getPartSupplierPricesOnOpen(ws.actor, ws.part.id, nextDay);
    assert.equal(later.asked, true);
    assert.equal(later.prices[0]?.recordedAt, nextDay.toISOString());
  });

  test("with both set up, each supplier is asked on its own 24-hour check", async () => {
    const ws = await fixture("prices-both", true, true);
    const start = new Date();

    recorded.length = 0;
    const first = await getPartSupplierPricesOnOpen(ws.actor, ws.part.id, start);
    assert.equal(first.asked, true);
    assert.deepEqual(
      first.prices.map((entry) => [entry.supplierName, entry.currency]),
      [
        ["DigiKey", "USD"],
        ["TME", "PLN"]
      ]
    );
    assert.ok(first.digikeyCheckedAt);
    assert.ok(first.tmeCheckedAt);

    // TME's check alone has expired: only TME is asked.
    await prisma.partSupplierPriceCheck.update({
      where: { partId_provider: { partId: ws.part.id, provider: "TME" } },
      data: { checkedAt: new Date(start.getTime() - PRICE_CHECK_INTERVAL_MS - 1000) }
    });
    recorded.length = 0;
    const second = await getPartSupplierPricesOnOpen(ws.actor, ws.part.id, start);
    assert.equal(second.asked, true);
    assert.ok(!recorded.some((url) => url.includes("digikey.com")));
    assert.equal(tmeRequests().filter((url) => url.includes("/products/data")).length, 1);
  });

  test("a part named by its manufacturer part number gets TME prices, by its own manufacturer's symbol (#541)", async () => {
    const ws = await fixture("prices-tme-mpn", false, true);
    const ti = await prisma.part.findUniqueOrThrow({ where: { id: ws.part.id }, select: { manufacturerId: true, unitId: true } });
    const part = await prisma.part.create({
      data: { workspaceId: ws.workspace.id, unitId: ti.unitId, manufacturerId: ti.manufacturerId, catalogNumber: "LM358DR" }
    });
    const start = new Date();

    recorded.length = 0;
    const first = await getPartSupplierPricesOnOpen(ws.actor, part.id, start);
    assert.equal(first.asked, true);

    // The dialog's search for the part's number, then one price request for the Texas Instruments
    // product with the part's number among its manufacturer's numbers: not STMicroelectronics', not LM358DT.
    const search = tmeRequests().filter((url) => url.includes("/products/search"));
    assert.equal(search.length, 1);
    assert.equal(new URL(search[0]).searchParams.get("phrase"), "LM358DR");
    const data = tmeRequests().filter((url) => url.includes("/products/data"));
    assert.equal(data.length, 1);
    const dataParams = new URL(data[0]).searchParams;
    assert.deepEqual(dataParams.getAll("symbols[]"), ["LM358DR-TI"]);
    assert.deepEqual([...dataParams.keys()].sort(), ["country", "scope[]", "symbols[]"], "nothing else is sent to TME");

    assert.equal(first.prices.length, 1);
    assert.equal(first.prices[0].supplierName, "TME");
    assert.equal(first.prices[0].supplierSku, "LM358DR-TI");
    assert.deepEqual(first.prices[0].breaks, [{ minQuantity: "1", unitPrice: "2.5000" }]);

    // A day later the symbol it was priced by is asked directly, without a search.
    const nextDay = new Date(start.getTime() + PRICE_CHECK_INTERVAL_MS + 1000);
    recorded.length = 0;
    const later = await getPartSupplierPricesOnOpen(ws.actor, part.id, nextDay);
    assert.equal(later.asked, true);
    assert.equal(tmeRequests().filter((url) => url.includes("/products/search")).length, 0);
    assert.deepEqual(
      tmeRequests().map((url) => new URL(url).searchParams.getAll("symbols[]")),
      [["LM358DR-TI"]]
    );
    assert.equal(later.prices[0]?.recordedAt, nextDay.toISOString());

    // A stored symbol TME no longer prices falls back to the search.
    await prisma.partSupplierPrice.updateMany({ where: { partId: part.id }, data: { supplierSku: "LM358DR-OLD" } });
    const dayAfter = new Date(nextDay.getTime() + PRICE_CHECK_INTERVAL_MS + 1000);
    recorded.length = 0;
    const fallback = await getPartSupplierPricesOnOpen(ws.actor, part.id, dayAfter);
    assert.equal(fallback.asked, true);
    assert.deepEqual(
      tmeRequests().map((url) => {
        const parsed = new URL(url);
        return [parsed.pathname, parsed.searchParams.getAll("symbols[]").join(",") || parsed.searchParams.get("phrase")];
      }),
      [
        ["/products/data", "LM358DR-OLD"],
        ["/products/search", "LM358DR"],
        ["/products/data", "LM358DR-TI"]
      ]
    );
    assert.equal(fallback.prices[0]?.supplierSku, "LM358DR-TI");
    assert.equal(fallback.prices[0]?.recordedAt, dayAfter.toISOString());
  });

  test("a TME manufacturer the stored matching maps to the part's counts as its manufacturer; several others price nothing (#541)", async () => {
    const ws = await fixture("prices-tme-mapped", false, true);
    const unitId = ws.part.unitId;
    const maker = async (name: string) =>
      prisma.organization.create({
        data: {
          workspaceId: ws.workspace.id,
          name,
          normalizedName: name.toLowerCase(),
          roles: { create: [{ role: "manufacturer" }] }
        }
      });
    const st = await maker("ST");
    const onsemi = await maker("Onsemi");
    await prisma.supplierManufacturerMappingStat.create({
      data: {
        workspaceId: ws.workspace.id,
        provider: "tme",
        sourceManufacturerKey: "stmicroelectronics",
        targetManufacturerId: st.id,
        score: 1
      }
    });
    const stPart = await prisma.part.create({
      data: { workspaceId: ws.workspace.id, unitId, manufacturerId: st.id, catalogNumber: "LM358DR" }
    });
    const onsemiPart = await prisma.part.create({
      data: { workspaceId: ws.workspace.id, unitId, manufacturerId: onsemi.id, catalogNumber: "LM358DR" }
    });

    recorded.length = 0;
    const mapped = await getPartSupplierPricesOnOpen(ws.actor, stPart.id, new Date());
    assert.deepEqual(
      tmeRequests()
        .filter((url) => url.includes("/products/data"))
        .map((url) => new URL(url).searchParams.getAll("symbols[]")),
      [["LM358DR-ST"]]
    );
    assert.equal(mapped.prices[0]?.supplierSku, "LM358DR-ST");

    // Neither TME manufacturer is Onsemi, and two make an LM358DR: no symbol is the part, so TME is
    // searched but not asked for prices.
    recorded.length = 0;
    const none = await getPartSupplierPricesOnOpen(ws.actor, onsemiPart.id, new Date());
    assert.equal(none.asked, true);
    assert.deepEqual(none.prices, []);
    assert.equal(tmeRequests().filter((url) => url.includes("/products/search")).length, 1);
    assert.equal(tmeRequests().filter((url) => url.includes("/products/data")).length, 0);
  });

  test("the account decides whether TME answers net or gross; the saved price is net either way (#875)", async () => {
    // The same product, as an account that sees gross prices and one that sees net ones get it.
    tmePrices["GROSS-NE555P"] = [
      { amount: 1, price: 5.7195 },
      { amount: 10, price: 3.075 },
      { amount: 100, price: 0.1 }
    ];
    tmePrices["NET-NE555P"] = [
      { amount: 1, price: 4.65 },
      { amount: 10, price: 2.5 },
      { amount: 100, price: 0.0813 }
    ];
    tmePriceKinds["gross-account"] = { type: "GROSS", tax: { type: "VAT", rate: 23 } };
    tmePriceKinds["net-account"] = { type: "NET", tax: { type: "VAT", rate: 23 } };

    const breaks = [
      { minQuantity: "1", unitPrice: "4.6500" },
      { minQuantity: "10", unitPrice: "2.5000" },
      { minQuantity: "100", unitPrice: "0.0813" }
    ];

    for (const [account, symbol] of [
      ["gross-account", "GROSS-NE555P"],
      ["net-account", "NET-NE555P"]
    ]) {
      const ws = await fixture(`prices-tme-${account}`, false, true, account);
      await storeTmePrice(ws, symbol);
      const answered = await refreshPartSupplierPrices(ws.actor, ws.part.id, new Date());
      assert.deepEqual(answered.prices[0]?.breaks, breaks, account);
      assert.equal(answered.prices[0]?.currency, "PLN");
    }
  });

  test("the tax rate is the answer's own, and the kind is read for each product (#875)", async () => {
    const ws = await fixture("prices-tme-rates", false, true, "rates-account");
    const netPrice = async (kind: TmePriceKind) => {
      tmePriceKinds["rates-account"] = kind;
      const prices = await fetchTmeProductPrices({ workspaceId: ws.workspace.id, symbols: ["NE555P"] });
      return prices.get("NE555P")?.breaks[0].unitPrice;
    };

    // 1.23 for one piece.
    assert.equal(await netPrice({ type: "GROSS", tax: { type: "VAT", rate: 23 } }), "1");
    assert.equal(await netPrice({ type: "GROSS", tax: { type: "VAT", rate: "23.00" } }), "1");
    assert.equal(await netPrice({ type: "GROSS", tax: { type: "VAT", rate: 8 } }), "1.1389");
    assert.equal(await netPrice({ type: "GROSS", tax: { type: "VAT", rate: 5.5 } }), "1.1659");
    assert.equal(await netPrice({ type: "GROSS", tax: { type: "RC", rate: 0 } }), "1.23");
    // A net price is taken as it is, whatever is said about tax.
    assert.equal(await netPrice({ type: "NET", tax: { type: "VAT", rate: 23 } }), "1.23");
    assert.equal(await netPrice({ type: "NET" }), "1.23");

    tmePriceKinds["rates-account"] = { type: "NET" };
    tmePriceKinds["rates-account/LM358DR-TI"] = { type: "GROSS", tax: { type: "VAT", rate: 25 } };
    tmePriceKinds["rates-account/LM358DR-ST"] = {};
    const mixed = await fetchTmeProductPrices({
      workspaceId: ws.workspace.id,
      symbols: ["NE555P", "LM358DR-TI", "LM358DR-ST"]
    });
    assert.equal(mixed.get("NE555P")?.breaks[0].unitPrice, "1.23");
    assert.equal(mixed.get("LM358DR-TI")?.breaks[0].unitPrice, "2");
    assert.equal(mixed.get("LM358DR-ST"), null);
  });

  test("an answer that does not say net or gross, or at what rate, saves nothing and asks no further (#875)", async () => {
    const unusable: TmePriceKind[] = [
      {},
      { type: null },
      { type: "OTHER", tax: { type: "VAT", rate: 23 } },
      { type: "GROSS" },
      { type: "GROSS", tax: { type: "VAT", rate: null } },
      { type: "GROSS", tax: { type: "VAT", rate: "" } },
      { type: "GROSS", tax: { type: "VAT", rate: "zw." } },
      { type: "GROSS", tax: { type: "VAT", rate: -23 } }
    ];
    const ws = await fixture("prices-tme-unknown", false, true, "unknown-account");
    let now = Date.now();
    const nextDay = () => new Date((now += PRICE_CHECK_INTERVAL_MS + 1000));

    // Never priced before: the search and one price request, as ever, and no price.
    tmePriceKinds["unknown-account"] = {};
    recorded.length = 0;
    const unpriced = await refreshPartSupplierPrices(ws.actor, ws.part.id, nextDay());
    assert.equal(unpriced.asked, true);
    assert.deepEqual(unpriced.prices, []);
    assert.equal(tmeRequests().filter((url) => url.includes("/products/data")).length, 1);

    // Priced before: the earlier price and its date stay, and the part counts as asked.
    const earlier = await storeTmePrice(ws, "NE555P");

    for (const kind of unusable) {
      tmePriceKinds["unknown-account"] = kind;
      recorded.length = 0;
      const at = nextDay();
      const answered = await refreshPartSupplierPrices(ws.actor, ws.part.id, at);
      assert.deepEqual(answered.prices, earlier, JSON.stringify(kind));
      assert.equal(answered.tmeCheckedAt, at.toISOString());
      assert.deepEqual(tmeRequests().map((url) => new URL(url).pathname), ["/products/data"], JSON.stringify(kind));
    }
  });

  test("a gross price saved before #875 becomes net when TME is next asked, on the part and in a shopping list", async () => {
    const ws = await fixture("prices-tme-heal", false, true, "heal-account");
    await prisma.workspace.update({ where: { id: ws.workspace.id }, data: { primaryCurrency: "PLN" } });
    tmePriceKinds["heal-account"] = { type: "GROSS", tax: { type: "VAT", rate: 23 } };
    const stored = await storeTmePrice(ws, "NE555P");
    assert.equal(stored[0].breaks[0].unitPrice, "1.2300", "as TME answered it, gross");

    await refreshPartSupplierPrices(ws.actor, ws.part.id, new Date());

    const read = await ok<Prices>(
      await getPrices(request(`${base}/parts/${ws.part.id}/prices`, ws.token), params({ id: ws.part.id }))
    );
    assert.equal(read.prices.length, 1);
    assert.deepEqual(
      read.prices[0].breaks.map((row) => row.unitPrice),
      ["1.0000", "0.7967", "0.6626"]
    );

    const list = await shoppingList(ws.token, [{ partId: ws.part.id, quantity: "3" }]);
    assert.equal(list.items[0].estimateUnitPrice, "1.00");
    assert.equal(list.estimatedTotal, "3.00");
  });
});

describe("refreshing prices by hand (#871)", () => {
  /** How often each supplier was asked for prices; DigiKey's are in its search answer. */
  const asks = () => ({
    digikey: recorded.filter((url) => url.includes("digikey.com") && !url.includes("token")).length,
    tme: recorded.filter((url) => url.startsWith("https://api.tme.eu/products/data")).length
  });

  test("each supplier is asked again after a minute, not before; opening waits a day from the last ask", async () => {
    const ws = await fixture("prices-manual-refresh", true, true);
    const start = new Date();
    const at = (ms: number) => new Date(start.getTime() + ms);

    recorded.length = 0;
    const opened = await getPartSupplierPricesOnOpen(ws.actor, ws.part.id, start);
    assert.deepEqual([opened.asked, opened.notAskedAgain, asks()], [true, [], { digikey: 1, tme: 1 }]);

    recorded.length = 0;
    const soon = await refreshPartSupplierPrices(ws.actor, ws.part.id, at(PRICE_REFRESH_INTERVAL_MS - 1));
    assert.deepEqual([soon.asked, soon.notAskedAgain, recorded.length], [false, ["DIGIKEY", "TME"], 0]);
    assert.equal(soon.digikeyCheckedAt, start.toISOString());

    const refreshedAt = at(PRICE_REFRESH_INTERVAL_MS);
    const refreshed = await refreshPartSupplierPrices(ws.actor, ws.part.id, refreshedAt);
    assert.deepEqual([refreshed.asked, refreshed.notAskedAgain, asks()], [true, [], { digikey: 1, tme: 1 }]);
    assert.deepEqual(
      refreshed.prices.map((entry) => entry.recordedAt),
      [refreshedAt.toISOString(), refreshedAt.toISOString()]
    );

    // The refresh restarted the day: a day after the first ask, opening asks nobody.
    recorded.length = 0;
    const nextDay = await getPartSupplierPricesOnOpen(ws.actor, ws.part.id, at(PRICE_CHECK_INTERVAL_MS));
    assert.deepEqual([nextDay.asked, recorded.length], [false, 0]);

    // One supplier asked a moment ago does not hold back the other.
    await prisma.partSupplierPriceCheck.update({
      where: { partId_provider: { partId: ws.part.id, provider: "TME" } },
      data: { checkedAt: start }
    });
    const onlyTme = await refreshPartSupplierPrices(ws.actor, ws.part.id, at(PRICE_REFRESH_INTERVAL_MS + 1));
    assert.deepEqual([onlyTme.asked, onlyTme.notAskedAgain, asks()], [true, ["DIGIKEY"], { digikey: 0, tme: 1 }]);
  });

  test("two asks at the same moment send one request to each supplier", async () => {
    const ws = await fixture("prices-refresh-twice", true, true);
    const start = new Date();

    for (const now of [start, new Date(start.getTime() + PRICE_REFRESH_INTERVAL_MS)]) {
      recorded.length = 0;
      const answers = await Promise.all(
        [1, 2, 3].map(() => refreshPartSupplierPrices(ws.actor, ws.part.id, now))
      );
      assert.deepEqual(asks(), { digikey: 1, tme: 1 });
      assert.equal(answers.flatMap((answer) => answer.notAskedAgain).length, 4);
    }
  });

  test("REST and MCP refresh by the same minute and name the supplier not asked again", async () => {
    const ws = await fixture("prices-refresh-api", true, true);
    const minuteAgo = () =>
      prisma.partSupplierPriceCheck.updateMany({
        where: { partId: ws.part.id },
        data: { checkedAt: new Date(Date.now() - PRICE_REFRESH_INTERVAL_MS) }
      });
    const rest = async (token = ws.token) =>
      ok<Prices>(
        await refreshPrices(
          request(`${base}/parts/${ws.part.id}/prices/refresh`, token, "POST"),
          params({ id: ws.part.id })
        )
      );

    recorded.length = 0;
    const first = await rest();
    assert.deepEqual([first.asked, first.notAskedAgain], [true, []]);
    const second = await rest();
    assert.deepEqual([second.asked, second.notAskedAgain], [false, ["DIGIKEY", "TME"]]);
    assert.deepEqual(asks(), { digikey: 1, tme: 1 });

    // Somebody who may not make a supplier be asked is not told to wait.
    await minuteAgo();
    const readOnly = await rest(ws.readOnly);
    assert.deepEqual([readOnly.asked, readOnly.notAskedAgain], [false, []]);
    assert.deepEqual(asks(), { digikey: 1, tme: 1 });

    const transport = new StreamableHTTPClientTransport(new URL("http://localhost/api/mcp"), {
      requestInit: { headers: bearer(ws.token) },
      fetch: async (input, init) => mcpPost(new Request(input, init))
    });
    const client = new Client({ name: "oso-prices-test", version: "1.0.0" });
    await client.connect(transport);
    await client.listTools();

    try {
      const call = async () =>
        (await client.callTool({ name: "refresh_part_prices", arguments: { id: ws.part.id } }))
          .structuredContent as Prices;
      const asked = await call();
      assert.deepEqual([asked.asked, asked.notAskedAgain], [true, []]);
      const again = await call();
      assert.deepEqual([again.asked, again.notAskedAgain], [false, ["DIGIKEY", "TME"]]);
      assert.deepEqual(asks(), { digikey: 2, tme: 2 });
    } finally {
      await client.close();
    }
  });
});

/** Stores the part's TME entry as a release before #875 did: TME's numbers, whatever their kind. */
async function storeTmePrice(ws: Awaited<ReturnType<typeof fixture>>, symbol: string) {
  const supplier = await prisma.organization.create({
    data: {
      workspaceId: ws.workspace.id,
      name: "TME",
      normalizedName: "tme",
      roles: { create: [{ role: "supplier" }] }
    }
  });
  await prisma.partSupplierPrice.create({
    data: {
      workspaceId: ws.workspace.id,
      partId: ws.part.id,
      supplierId: supplier.id,
      source: "TME",
      currency: "PLN",
      supplierSku: symbol,
      recordedAt: new Date(Date.now() - 2 * PRICE_CHECK_INTERVAL_MS),
      breaks: { create: tmePrices[symbol].map((row) => ({ minQuantity: row.amount, unitPrice: row.price })) }
    }
  });
  const { prices } = await ok<Prices>(
    await getPrices(request(`${base}/parts/${ws.part.id}/prices`, ws.token), params({ id: ws.part.id }))
  );
  return prices;
}
