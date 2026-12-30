import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { afterEach, describe, test } from "node:test";

import { GET as getList } from "../../src/app/api/v1/shopping-lists/[listId]/route";
import { calendarDay, dayToDate } from "../../src/server/currency/exchangeRates";
import {
  createPurchaseOrder,
  getPurchaseOrderDetail
} from "../../src/server/purchase-orders/purchaseOrderMutations";
import {
  addShoppingListItem,
  convertShoppingListToOrder,
  createShoppingList,
  getShoppingListDetail
} from "../../src/server/shopping-lists/shoppingListMutations";
import { bearer, createApiTestWorkspace, createTestToken, uniqueSuffix } from "./apiFixtures";
import { prisma } from "./ownerPrisma";

/**
 * How old an exchange rate a shopping list's estimate may use (#751): up to 7 days without asking;
 * past that the provider is asked, at most once a day, and the old rate is used and named only when
 * there is nothing newer. The provider is stubbed; what the server remembers asking about is shared
 * by every test, so each uses a currency of its own.
 */

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

const daysAgo = (days: number) => calendarDay(new Date(Date.now() - days * 24 * 60 * 60 * 1000));

function randomCurrency() {
  return Array.from(randomBytes(3), (byte) => String.fromCharCode(65 + (byte % 26))).join("");
}

/** The provider answers with `answer`, or with an error when it is null. Returns the pairs asked. */
function stubProvider(answer: { rate: number; date: string } | null) {
  const asked: string[] = [];
  globalThis.fetch = (async (input: string | URL | Request) => {
    const url = new URL(input instanceof Request ? input.url : input);
    const [, , , from, to] = url.pathname.split("/");
    asked.push(`${from}>${to}`.toUpperCase());
    return answer
      ? new Response(JSON.stringify(answer), { status: 200, headers: { "content-type": "application/json" } })
      : new Response("", { status: 503 });
  }) as typeof fetch;
  return asked;
}

/** A PLN workspace whose list has 10 pieces of a part priced at 2 in `currency` by its supplier. */
async function fixture(label: string) {
  const suffix = uniqueSuffix();
  const currency = randomCurrency();
  const { owner, workspace } = await createApiTestWorkspace(label);
  const workspaceId = workspace.id;
  await prisma.workspace.update({ where: { id: workspaceId }, data: { primaryCurrency: "PLN" } });
  const unit = await prisma.unit.create({
    data: { workspaceId, name: `Piece ${suffix}`, normalizedName: `piece-${suffix}`, symbol: "pcs", allowsFraction: false }
  });
  const shop = await prisma.organization.create({
    data: { workspaceId, name: "Shop", normalizedName: `shop-${suffix}` }
  });
  const part = await prisma.part.create({
    data: { workspaceId, unitId: unit.id, manufacturerId: shop.id, catalogNumber: `A-${suffix}` }
  });
  await prisma.partSupplierPrice.create({
    data: {
      workspaceId,
      partId: part.id,
      supplierId: shop.id,
      currency,
      source: "MANUAL",
      recordedAt: new Date(),
      breaks: { create: [{ minQuantity: 1, unitPrice: "2" }] }
    }
  });
  const list = await createShoppingList({ workspaceId, name: `List ${suffix}` });
  const item = await addShoppingListItem({ workspaceId, listId: list.id, partId: part.id, quantity: "10" });

  return {
    userId: owner.id,
    workspaceId,
    currency,
    shopId: shop.id,
    listId: list.id,
    itemId: item.id,
    provider: (day: string, rate: number, from = currency) =>
      prisma.exchangeRate.create({
        data: { baseCurrency: from, quoteCurrency: "PLN", date: dayToDate(day), providerDate: dayToDate(day), rate }
      }),
    manual: (day: string, rate: number) =>
      prisma.workspaceExchangeRate.create({
        data: { workspaceId, baseCurrency: currency, quoteCurrency: "PLN", date: dayToDate(day), rate }
      }),
    read: async () => {
      const detail = await getShoppingListDetail(workspaceId, list.id);
      assert.ok(detail);
      return { total: detail.estimatedTotal, old: detail.oldExchangeRates };
    }
  };
}

describe("the age of the exchange rate a shopping list is estimated at (#751)", () => {
  test("a stored rate of 7 days is used without asking; one of 8 days is replaced by the provider's", async () => {
    const week = await fixture("rate-age-7");
    const older = await fixture("rate-age-8");
    await week.provider(daysAgo(7), 3);
    await older.provider(daysAgo(8), 3);
    // Nothing published for the last days, as over a holiday: the newest figure is 3 days old.
    const asked = stubProvider({ rate: 4, date: daysAgo(3) });

    assert.deepEqual(await week.read(), { total: "60.00", old: [] });
    assert.deepEqual(asked, []);

    assert.deepEqual(await older.read(), { total: "80.00", old: [] });
    assert.deepEqual(await older.read(), { total: "80.00", old: [] });
    assert.deepEqual(asked, [`${older.currency}>PLN`]);
  });

  test("a provider that fails leaves the old rate in use, named with its day, and is asked once that day", async () => {
    const f = await fixture("rate-age-down");
    await f.provider(daysAgo(300), 3);
    const asked = stubProvider(null);
    const expected = {
      total: "60.00",
      old: [{ currency: f.currency, rate: "3", source: "PROVIDER", date: daysAgo(300) }]
    };

    assert.deepEqual(await f.read(), expected);
    assert.deepEqual(await f.read(), expected);
    assert.equal(asked.length, 1);

    const token = await createTestToken(f.userId, f.workspaceId, { access: "read-only" });
    const response = await getList(
      new Request(`http://localhost/api/v1/shopping-lists/${f.listId}`, { headers: bearer(token.value) }),
      { params: Promise.resolve({ listId: f.listId }) }
    );
    assert.equal(response.status, 200);
    assert.deepEqual(((await response.json()) as { oldExchangeRates: unknown }).oldExchangeRates, expected.old);
  });

  test("a rate typed by hand counts by its day: recent it is kept, old it gives way only to a newer one", async () => {
    const recent = await fixture("rate-age-manual-recent");
    const replaced = await fixture("rate-age-manual-old");
    const kept = await fixture("rate-age-manual-kept");
    await recent.manual(daysAgo(5), 5);
    await replaced.manual(daysAgo(30), 5);
    await kept.manual(daysAgo(30), 5);

    const asked = stubProvider({ rate: 4, date: daysAgo(1) });
    assert.deepEqual(await recent.read(), { total: "100.00", old: [] });
    assert.deepEqual(asked, []);
    assert.deepEqual(await replaced.read(), { total: "80.00", old: [] });

    // A currency the provider no longer quotes: its last figure is older than the typed one.
    const askedOld = stubProvider({ rate: 4, date: daysAgo(900) });
    const expected = {
      total: "100.00",
      old: [{ currency: kept.currency, rate: "5", source: "MANUAL", date: daysAgo(30) }]
    };
    assert.deepEqual(await kept.read(), expected);
    assert.deepEqual(await kept.read(), expected);
    assert.equal(askedOld.length, 1);
  });

  test("an item goes into an order at the same rates: a fresh one, or the old one without an answer", async () => {
    for (const [answer, unitPrice] of [
      [{ rate: 4, date: daysAgo(1) }, "8"],
      [null, "6"]
    ] as const) {
      const f = await fixture("rate-age-order");
      await f.provider(daysAgo(300), 3);
      stubProvider(answer);
      const draft = await createPurchaseOrder({ workspaceId: f.workspaceId, supplierId: f.shopId, currency: "PLN" });
      const order = await convertShoppingListToOrder({
        workspaceId: f.workspaceId,
        listId: f.listId,
        selectedItemIds: [f.itemId],
        existingOrderId: draft.id
      });
      const line = (await getPurchaseOrderDetail(f.workspaceId, order.id))?.items[0];
      assert.deepEqual([line?.unitPrice, line?.priceEstimated], [unitPrice, true]);
      // Nothing left to estimate, so no old rate is named.
      assert.deepEqual(await f.read(), { total: "0.00", old: [] });
    }
  });

  test("the order's own currency is refreshed as well", async () => {
    const f = await fixture("rate-age-order-currency");
    const orderCurrency = randomCurrency();
    await f.provider(daysAgo(1), 3);
    await f.provider(daysAgo(300), 1, orderCurrency);
    stubProvider({ rate: 2, date: daysAgo(1) });
    const draft = await createPurchaseOrder({
      workspaceId: f.workspaceId,
      supplierId: f.shopId,
      currency: orderCurrency
    });
    const order = await convertShoppingListToOrder({
      workspaceId: f.workspaceId,
      listId: f.listId,
      selectedItemIds: [f.itemId],
      existingOrderId: draft.id
    });
    assert.equal((await getPurchaseOrderDetail(f.workspaceId, order.id))?.items[0]?.unitPrice, "3");
  });
});
