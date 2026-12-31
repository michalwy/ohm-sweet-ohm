import assert from "node:assert/strict";
import { after, before, beforeEach, describe, test } from "node:test";

import { POST as fromSupplier } from "../../src/app/api/v1/parts/from-supplier/route";
import { GET as supplierItem } from "../../src/app/api/v1/parts/[id]/supplier-item/route";
import { POST as refreshPrices } from "../../src/app/api/v1/parts/[id]/prices/refresh/route";
import { GET as searchSupplierParts } from "../../src/app/api/v1/supplier-parts/route";
import type { PartLifecycleStatus } from "../../src/lib/partLifecycle";
import { resolveMemberActor } from "../../src/server/access-control/actor";
import { upsertWorkspaceDigiKeyIntegration } from "../../src/server/integrations/digikey";
import { setWorkspaceActiveSupplierProvider } from "../../src/server/integrations/providerSettings";
import { upsertWorkspaceTmeIntegration } from "../../src/server/integrations/tme";
import { PRICE_CHECK_INTERVAL_MS, getPartSupplierPricesOnOpen } from "../../src/server/parts/supplierPrices";
import { bearer, createApiTestWorkspace, createTestToken, uniqueSuffix } from "./apiFixtures";
import { prisma } from "./ownerPrisma";

/**
 * A part's empty lifecycle status filled in from DigiKey's answers (#630, the owner's decisions of
 * 2026-12-25): only an empty one, never one that is set, "Discontinued at Digi-Key" is unknown, and
 * nothing new is sent. DigiKey and TME are a stub of `fetch` that records every request.
 */

const base = "http://localhost/api/v1";
const realFetch = globalThis.fetch;

type Recorded = { url: string; method: string; headers: Record<string, string>; body: string | null };
type Product = Record<string, unknown>;

const recorded: Recorded[] = [];
let products: Product[] = [];

/** A product of DigiKey's keyword search answer. Without prices, as an obsolete one often is. */
function product(number: string, status: string | null, maker = "Texas Instruments"): Product {
  return {
    Manufacturer: { Name: maker },
    ManufacturerProductNumber: number,
    Description: { ProductDescription: `IC ${number}` },
    ...(status === null ? {} : { ProductStatus: { Id: 0, Status: status } }),
    ProductVariations: []
  };
}

async function supplierStub(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
  const json = (value: unknown) =>
    new Response(JSON.stringify(value), { status: 200, headers: { "content-type": "application/json" } });

  recorded.push({
    url,
    method: init?.method ?? "GET",
    headers: Object.fromEntries(new Headers(init?.headers).entries()),
    body: init?.body === undefined || init.body === null ? null : String(init.body)
  });

  if (url.includes("digikey.com")) {
    return url.includes("token")
      ? json({ access_token: "digikey-access-token" })
      : json({ Products: products, ProductsCount: products.length, SearchLocaleUsed: { Currency: "USD" } });
  }

  if (url.startsWith("https://api.tme.eu/auth/token")) {
    return json({ access_token: "tme-access-token" });
  }

  if (url.startsWith("https://api.tme.eu/products/search")) {
    return json({
      status: "OK",
      data: {
        products: {
          elements: [
            {
              symbol: "NE555P",
              manufacturer_symbols: ["NE555P"],
              manufacturer: "Texas Instruments",
              description: "IC: timer",
              category: { id: 1, name: "Timers" },
              product_status_list: ["AVAILABLE_WHILE_STOCKS_LAST"],
              ProductStatus: { Id: 1, Status: "Obsolete" }
            }
          ]
        },
        counters: { total: 1 }
      }
    });
  }

  if (url.startsWith("https://api.tme.eu/products/categories/list")) {
    return json({ status: "OK", data: { elements: [{ id: 1, parent_id: null, name: "Timers" }] } });
  }

  return new Response("not stubbed", { status: 500 });
}

before(() => {
  globalThis.fetch = supplierStub as typeof fetch;
});

after(() => {
  globalThis.fetch = realFetch;
});

beforeEach(() => {
  recorded.length = 0;
  products = [];
});

/** The two requests of the add-part dialog's search as they were before #630, in full. */
function dialogSearch(keywords: string, limit = 10): Recorded[] {
  return [
    {
      url: "https://api.digikey.com/v1/oauth2/token",
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: "client_id=digikey-client&client_secret=digikey-secret&grant_type=client_credentials"
    },
    {
      url: "https://api.digikey.com/products/v4/search/keyword",
      method: "POST",
      headers: {
        authorization: "Bearer digikey-access-token",
        "content-type": "application/json",
        "x-digikey-client-id": "digikey-client",
        "x-digikey-locale-currency": "USD",
        "x-digikey-locale-language": "en",
        "x-digikey-locale-site": "US"
      },
      body: JSON.stringify({
        Keywords: keywords,
        Limit: limit,
        Offset: 0,
        SearchOptions: ["ManufacturerPartSearch"]
      })
    }
  ];
}

async function fixture(label: string, provider: "digikey" | "tme" = "digikey") {
  const { workspace, owner } = await createApiTestWorkspace(label);
  const suffix = uniqueSuffix();

  if (provider === "digikey") {
    await upsertWorkspaceDigiKeyIntegration({
      workspaceId: workspace.id,
      clientId: "digikey-client",
      clientSecret: "digikey-secret"
    });
  } else {
    await upsertWorkspaceTmeIntegration({ workspaceId: workspace.id, clientId: "tme-client", clientSecret: "tme-secret" });
  }

  await setWorkspaceActiveSupplierProvider({ workspaceId: workspace.id, provider });

  const unit = await prisma.unit.create({
    data: { workspaceId: workspace.id, name: `pcs-${suffix}`, normalizedName: `pcs-${suffix}`, symbol: "pcs", allowsFraction: false }
  });
  const makers = new Map<string, string>();

  async function part(catalogNumber: string, lifecycleStatus: PartLifecycleStatus | null = null, maker = "Texas Instruments") {
    const manufacturerId =
      makers.get(maker) ??
      (
        await prisma.organization.create({
          data: {
            workspaceId: workspace.id,
            name: maker,
            normalizedName: maker.toLowerCase(),
            roles: { create: [{ role: "manufacturer" }] }
          }
        })
      ).id;
    makers.set(maker, manufacturerId);

    return (
      await prisma.part.create({
        data: { workspaceId: workspace.id, unitId: unit.id, manufacturerId, catalogNumber, lifecycleStatus }
      })
    ).id;
  }

  const { value: token } = await createTestToken(owner.id, workspace.id, { access: "read-write" });
  const { value: readOnly } = await createTestToken(owner.id, workspace.id, { access: "read-only" });
  const actor = await resolveMemberActor({ userId: owner.id, workspace: { id: workspace.id } });
  assert.ok(actor);

  return { workspace, unitId: unit.id, makers, part, token, readOnly, actor };
}

async function status(id: string) {
  return (await prisma.part.findUniqueOrThrow({ where: { id } })).lifecycleStatus;
}

async function ok<T>(response: Response): Promise<T> {
  const body = await response.json();
  assert.equal(response.status, 200, JSON.stringify(body));
  return body as T;
}

const get = (path: string, token: string) => new Request(`${base}${path}`, { headers: bearer(token) });

const post = (path: string, token: string, body: unknown = {}) =>
  new Request(`${base}${path}`, {
    method: "POST",
    headers: { ...bearer(token), "content-type": "application/json" },
    body: JSON.stringify(body)
  });

const withId = (id: string) => ({ params: Promise.resolve({ id }) });

describe("a part's empty lifecycle status from DigiKey (#630)", () => {
  test("a search fills in the empty ones, changes none that is set, and leaves unknown texts empty", async () => {
    const ws = await fixture("dk-lifecycle-search");
    const active = await ws.part("NE555A");
    const nrnd = await ws.part("ne555n");
    const lastTimeBuy = await ws.part("NE555L");
    const obsolete = await ws.part("NE555O");
    const discontinued = await ws.part("NE555D");
    const unknownText = await ws.part("NE555U");
    const noStatus = await ws.part("NE555X");
    const setByUser = await ws.part("NE555S", "ACTIVE");
    const notInAnswer = await ws.part("NE555");
    const elsewhere = await (await fixture("dk-lifecycle-elsewhere")).part("NE555O");

    products = [
      product("NE555A", "Active"),
      product("NE555N", "Not For New Designs"),
      product("NE555L", "Last Time Buy"),
      product("NE555O", "Obsolete"),
      product("NE555D", "Discontinued at Digi-Key"),
      product("NE555U", "Preliminary"),
      product("NE555X", null),
      product("NE555S", "Obsolete")
    ];

    const answer = await ok<{ items: Array<Record<string, unknown>> }>(
      await searchSupplierParts(get("/supplier-parts?query=NE555", ws.token))
    );

    // The search itself, exactly as before, and nothing after it.
    assert.deepEqual(recorded, dialogSearch("NE555"));
    assert.ok(!("lifecycleStatus" in answer.items[0]));

    assert.equal(await status(active), "ACTIVE");
    assert.equal(await status(nrnd), "NRND");
    assert.equal(await status(lastTimeBuy), "LAST_TIME_BUY");
    assert.equal(await status(obsolete), "OBSOLETE");
    assert.equal(await status(discontinued), null);
    assert.equal(await status(unknownText), null);
    assert.equal(await status(noStatus), null);
    assert.equal(await status(setByUser), "ACTIVE");
    assert.equal(await status(notInAnswer), null);
    assert.equal(await status(elsewhere), null, "another workspace's part");
  });

  test("the product must be the part's manufacturer's, by name or by the stored matching", async () => {
    const ws = await fixture("dk-lifecycle-maker");
    const other = await ws.part("LM358", null, "Acme");
    const mapped = await ws.part("LM358", null, "TI");

    products = [product("LM358", "Obsolete", "STMicroelectronics"), product("LM358", "Active")];
    await ok(await searchSupplierParts(get("/supplier-parts?query=LM358", ws.token)));
    assert.deepEqual([await status(other), await status(mapped)], [null, null]);

    await prisma.supplierManufacturerMappingStat.create({
      data: {
        workspaceId: ws.workspace.id,
        provider: "digikey",
        sourceManufacturerKey: "texas instruments",
        targetManufacturerId: ws.makers.get("TI")!,
        score: 1
      }
    });
    await ok(await searchSupplierParts(get("/supplier-parts?query=LM358", ws.token)));
    assert.deepEqual([await status(other), await status(mapped)], [null, "ACTIVE"]);
  });

  test("opening a part fills it in with the price request it already makes; a later change at DigiKey does not", async () => {
    const ws = await fixture("dk-lifecycle-refresh");
    const id = await ws.part("NE555P");
    const start = new Date();

    products = [product("NE555P", "Active")];
    const first = await getPartSupplierPricesOnOpen(ws.actor, id, start);
    assert.equal(first.lifecycleStatusFilled, true);
    assert.equal(await status(id), "ACTIVE");
    assert.deepEqual(recorded, dialogSearch("NE555P"));

    // Within 24 hours nothing is asked, even for a part whose status is empty again.
    recorded.length = 0;
    await prisma.part.update({ where: { id }, data: { lifecycleStatus: null } });
    const soon = await getPartSupplierPricesOnOpen(ws.actor, id, new Date(start.getTime() + 60_000));
    assert.deepEqual([soon.asked, soon.lifecycleStatusFilled, recorded.length], [false, false, 0]);
    assert.equal(await status(id), null);

    // DigiKey says obsolete a day later: the status that is set stays.
    await prisma.part.update({ where: { id }, data: { lifecycleStatus: "ACTIVE" } });
    products = [product("NE555P", "Obsolete")];
    const later = await getPartSupplierPricesOnOpen(ws.actor, id, new Date(start.getTime() + PRICE_CHECK_INTERVAL_MS + 1000));
    assert.deepEqual([later.asked, later.lifecycleStatusFilled], [true, false]);
    assert.equal(await status(id), "ACTIVE");
    assert.deepEqual(recorded, dialogSearch("NE555P"));

    // Over REST too, whose answer stays as it was.
    const other = await ws.part("LM358P");
    products = [product("LM358P", "Last Time Buy")];
    const rest = await ok<Record<string, unknown>>(
      await refreshPrices(post(`/parts/${other}/prices/refresh`, ws.token), withId(other))
    );
    assert.equal(rest.asked, true);
    assert.ok(!("lifecycleStatusFilled" in rest));
    assert.equal(await status(other), "LAST_TIME_BUY");
  });

  test("looking up a supplier SKU fills it in, but not for someone who may not change parts", async () => {
    const ws = await fixture("dk-lifecycle-sku");
    const id = await ws.part("NE555P");
    products = [product("NE555P", "Not For New Designs")];

    // Reading orders is not enough to ask the supplier (#707).
    const refused = await supplierItem(get(`/parts/${id}/supplier-item`, ws.readOnly), withId(id));
    assert.equal(refused.status, 403);
    assert.deepEqual(recorded, []);

    const { value: ordersOnly } = await createTestToken(ws.actor.user.id, ws.workspace.id, {
      access: "custom",
      permissions: ["purchase-orders:write"]
    });
    await ok(await supplierItem(get(`/parts/${id}/supplier-item`, ordersOnly), withId(id)));
    assert.deepEqual(recorded, dialogSearch("NE555P", 1));
    assert.equal(await status(id), null);

    recorded.length = 0;
    await ok(await supplierItem(get(`/parts/${id}/supplier-item`, ws.token), withId(id)));
    assert.deepEqual(recorded, dialogSearch("NE555P", 1));
    assert.equal(await status(id), "NRND");
  });

  test("a part created from a DigiKey number takes the status of the same answer", async () => {
    const ws = await fixture("dk-lifecycle-create");
    const create = async (catalogNumber: string, dryRun: boolean) =>
      ok<{ partId: string | null; part: { lifecycleStatus: string | null } }>(
        await fromSupplier(post("/parts/from-supplier", ws.token, { catalogNumber, unitId: ws.unitId, dryRun }))
      );

    products = [product("NE555P", "Obsolete"), product("NE555D", "Discontinued at Digi-Key")];

    const dry = await create("NE555P", true);
    assert.deepEqual([dry.partId, dry.part.lifecycleStatus], [null, "OBSOLETE"]);
    assert.deepEqual(recorded, dialogSearch("NE555P"));

    const created = await create("NE555P", false);
    assert.equal(created.part.lifecycleStatus, "OBSOLETE");
    assert.equal(await status(created.partId!), "OBSOLETE");

    const unknown = await create("NE555D", false);
    assert.equal(unknown.part.lifecycleStatus, null);
    assert.equal(await status(unknown.partId!), null);
  });

  test("TME's answers fill in nothing", async () => {
    const ws = await fixture("dk-lifecycle-tme", "tme");
    const id = await ws.part("NE555P");

    await ok(await searchSupplierParts(get("/supplier-parts?query=NE555P", ws.token)));
    assert.ok(recorded.some((request) => request.url.includes("/products/search")));
    assert.equal(await status(id), null);
  });
});
