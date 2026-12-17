import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { afterEach, describe, test } from "node:test";

import { prisma } from "../../src/server/db/prisma";
import {
  calendarDay,
  dayToDate,
  findLatestStoredExchangeRate,
  resolveExchangeRate,
  saveManualExchangeRate
} from "../../src/server/currency/exchangeRates";
import { getPartInventoryHistory } from "../../src/server/inventory/entryMutations";
import {
  addOrderItem,
  createPurchaseOrder,
  getPurchaseOrderDetail,
  markOrdered,
  receiveItems,
  updateOrderItem
} from "../../src/server/purchase-orders/purchaseOrderMutations";

/**
 * Exchange rates (#411; the owner, 2026-12-16, audit question Q10): the receipt's day governs the
 * cost, the receipt keeps the rate it used, a manual rate belongs to its workspace, and a provider
 * that does not answer fails the receipt instead of holding it up.
 *
 * The provider is stubbed (`globalThis.fetch`). Its cache is shared by every workspace, so each
 * test uses a currency code of its own.
 */

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
  delete process.env.OSO_EXCHANGE_RATE_TIMEOUT_MS;
});

// UTC+14 and UTC−11: their calendar days always differ by one.
const EARLY_ZONE = "Pacific/Kiritimati";
const LATE_ZONE = "Pacific/Pago_Pago";

function randomCurrency() {
  const letters = "ABCDEFGHIJKLMNOPQRSTUVWXYZ";
  return Array.from(randomBytes(3), (byte) => letters[byte % 26]).join("");
}

type ProviderCall = { from: string; to: string; date: string };

/** The provider answers each requested day with `rateFor(day)`, dated as `dateFor(day)`. */
function stubProvider(rateFor: (day: string) => number, dateFor: (day: string) => string = (day) => day) {
  const calls: ProviderCall[] = [];
  globalThis.fetch = (async (input: string | URL | Request) => {
    const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
    const [, , , from, to] = url.pathname.split("/");
    const day = url.searchParams.get("date") ?? "";
    calls.push({ from: from!, to: to!, date: day });
    return new Response(JSON.stringify({ date: dateFor(day), base: from, quote: to, rate: rateFor(day) }), {
      status: 200,
      headers: { "content-type": "application/json" }
    });
  }) as typeof fetch;
  return calls;
}

async function createFixture(primaryCurrency = "PLN") {
  const suffix = randomBytes(4).toString("hex");
  const workspace = await prisma.workspace.create({
    data: { name: `Rates ${suffix}`, slug: `rates-${suffix}`, primaryCurrency }
  });
  const unit = await prisma.unit.create({
    data: { workspaceId: workspace.id, name: `pcs ${suffix}`, normalizedName: `pcs-${suffix}`, symbol: "pcs", allowsFraction: false }
  });
  const manufacturer = await prisma.organization.create({
    data: { workspaceId: workspace.id, name: `Maker ${suffix}`, normalizedName: `maker-${suffix}` }
  });
  const supplier = await prisma.organization.create({
    data: { workspaceId: workspace.id, name: `Supplier ${suffix}`, normalizedName: `supplier-${suffix}` }
  });
  const location = await prisma.storageLocation.create({
    data: { workspaceId: workspace.id, name: `Bin ${suffix}`, normalizedName: `bin-${suffix}`, isAssignable: true }
  });
  const user = await prisma.user.create({
    data: { email: `rates-${suffix}@example.com`, name: "Rates Tester", emailVerified: true }
  });
  const part = await prisma.part.create({
    data: { workspaceId: workspace.id, unitId: unit.id, manufacturerId: manufacturer.id, catalogNumber: `R-${suffix}` }
  });
  return {
    workspaceId: workspace.id,
    supplierId: supplier.id,
    locationId: location.id,
    userId: user.id,
    partId: part.id
  };
}

type Fixture = Awaited<ReturnType<typeof createFixture>>;

/**
 * A placed order of 10 × 2.00 in `currency`, marked as ordered in `timeZone`. The price is set once
 * the order is placed, so it is converted at the order's rate day (#501): a draft is priced at
 * today's UTC rate, which a test with a rate saved only for the user's day may not have.
 */
async function orderIn(f: Fixture, currency: string, timeZone?: string) {
  const order = await createPurchaseOrder({ workspaceId: f.workspaceId, supplierId: f.supplierId, currency });
  const item = await addOrderItem({ workspaceId: f.workspaceId, orderId: order.id, partId: f.partId, quantity: "10" });
  await markOrdered({ workspaceId: f.workspaceId, orderId: order.id, timeZone });
  await updateOrderItem({
    workspaceId: f.workspaceId,
    orderId: order.id,
    itemId: item.id,
    quantity: "10",
    unitPrice: "2",
    lineNetTotal: "20.00"
  });
  return { orderId: order.id, itemId: item.id };
}

function receive(f: Fixture, orderId: string, itemId: string, extra: { timeZone?: string; exchangeRate?: string } = {}) {
  return receiveItems({
    workspaceId: f.workspaceId,
    orderId,
    createdByUserId: f.userId,
    items: [{ itemId, quantity: "10", locationId: f.locationId }],
    ...extra
  });
}

describe("receipts in a foreign currency (#411)", () => {
  test("are costed at the receipt day's rate, which the receipt keeps with its source and day", async () => {
    const f = await createFixture();
    const currency = randomCurrency();
    const orderDay = calendarDay(new Date(), EARLY_ZONE);
    const receiptDay = calendarDay(new Date(), LATE_ZONE);
    assert.notEqual(orderDay, receiptDay);
    stubProvider((day) => (day === orderDay ? 4 : day === receiptDay ? 5 : 99));

    const { orderId, itemId } = await orderIn(f, currency, EARLY_ZONE);
    const ordered = await getPurchaseOrderDetail(f.workspaceId, orderId);
    assert.equal(ordered?.totalNetValuePrimary, "80.00", "the order is priced at its own day's rate");

    await receive(f, orderId, itemId, { timeZone: LATE_ZONE });

    const stored = await prisma.inventoryEntry.findFirstOrThrow({ where: { workspaceId: f.workspaceId } });
    assert.equal(stored.unitCost?.toString(), "2");
    assert.equal(stored.unitCostPrimary?.toString(), "10", "2.00 at the receipt day's 5, not the order's 4");
    assert.equal(stored.exchangeRateSource, "PROVIDER");
    const [entry] = await getPartInventoryHistory({ workspaceId: f.workspaceId, partId: f.partId });
    assert.deepEqual(entry?.exchangeRate, { rate: "5", currency, source: "PROVIDER", date: receiptDay });
    const part = await prisma.part.findUniqueOrThrow({ where: { id: f.partId } });
    assert.equal(part.avgNetCostPrimary?.toString(), "10");
  });

  test("a rate typed for the receipt is kept as manual and is not saved as the workspace's rate", async () => {
    const f = await createFixture();
    const currency = randomCurrency();
    const calls = stubProvider(() => 4);
    const { orderId, itemId } = await orderIn(f, currency);
    const before = calls.length;

    await receive(f, orderId, itemId, { exchangeRate: "4.5" });

    assert.equal(calls.length, before, "a typed rate needs no provider");
    const stored = await prisma.inventoryEntry.findFirstOrThrow({ where: { workspaceId: f.workspaceId } });
    assert.equal(stored.unitCostPrimary?.toString(), "9");
    const [entry] = await getPartInventoryHistory({ workspaceId: f.workspaceId, partId: f.partId });
    assert.deepEqual(entry?.exchangeRate, {
      rate: "4.5",
      currency,
      source: "MANUAL",
      date: calendarDay(new Date())
    });
    assert.equal(await prisma.workspaceExchangeRate.count({ where: { workspaceId: f.workspaceId } }), 0);
  });

  test("a typed rate is refused on an order in the primary currency, and a bad one is refused", async () => {
    const f = await createFixture();
    const primary = await orderIn(f, "PLN");
    await assert.rejects(receive(f, primary.orderId, primary.itemId, { exchangeRate: "4" }), {
      message: "exchange-rate-not-needed"
    });

    stubProvider(() => 4);
    const foreign = await orderIn(f, randomCurrency());
    await assert.rejects(receive(f, foreign.orderId, foreign.itemId, { exchangeRate: "0" }), {
      message: "invalid-exchange-rate"
    });
    assert.equal(await prisma.inventoryEntry.count({ where: { workspaceId: f.workspaceId } }), 0);
  });

  test("a provider that does not answer fails the whole receipt, which receives nothing", async () => {
    const f = await createFixture();
    const currency = randomCurrency();
    // The order day's rate is the workspace's own; the receipt day has none.
    const orderDay = calendarDay(new Date(), EARLY_ZONE);
    await saveManualExchangeRate({ workspaceId: f.workspaceId, userId: f.userId, from: currency, to: "PLN", day: orderDay, rate: "4" });
    const { orderId, itemId } = await orderIn(f, currency, EARLY_ZONE);

    process.env.OSO_EXCHANGE_RATE_TIMEOUT_MS = "50";
    let aborted = false;
    globalThis.fetch = ((_input: unknown, init?: RequestInit) =>
      new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => {
          aborted = true;
          reject(init.signal?.reason);
        });
      })) as typeof fetch;

    await assert.rejects(receive(f, orderId, itemId, { timeZone: LATE_ZONE }), (error: Error & { details?: unknown }) => {
      assert.equal(error.message, "exchange-rate-unavailable");
      assert.deepEqual(error.details, { from: currency, to: "PLN", date: calendarDay(new Date(), LATE_ZONE) });
      return true;
    });

    assert.equal(aborted, true, "the request was given up after the time limit");
    assert.equal(await prisma.inventoryEntry.count({ where: { workspaceId: f.workspaceId } }), 0);
    const item = await prisma.purchaseOrderItem.findUniqueOrThrow({ where: { id: itemId } });
    assert.equal(item.receivedQuantity.toString(), "0");
    const part = await prisma.part.findUniqueOrThrow({ where: { id: f.partId } });
    assert.equal(part.onOrderQty.toString(), "10");
  });
});

describe("exchange rate sources (#411)", () => {
  test("a manual rate applies to its own workspace only", async () => {
    const a = await createFixture();
    const b = await createFixture();
    const currency = randomCurrency();
    const today = calendarDay(new Date());
    stubProvider(() => 4);

    await saveManualExchangeRate({ workspaceId: a.workspaceId, userId: a.userId, from: currency, to: "PLN", day: today, rate: "3.75" });

    const inA = await resolveExchangeRate(a.workspaceId, currency, "PLN", today);
    const inB = await resolveExchangeRate(b.workspaceId, currency, "PLN", today);
    assert.equal(inA?.rate.toString(), "3.75");
    assert.equal(inA?.source, "MANUAL");
    assert.equal(inB?.rate.toString(), "4");
    assert.equal(inB?.source, "PROVIDER");

    // The latest stored rate (an order's estimate): the workspace's manual one wins a tie.
    assert.equal((await findLatestStoredExchangeRate(a.workspaceId, currency, "PLN", today))?.source, "MANUAL");
    assert.equal((await findLatestStoredExchangeRate(b.workspaceId, currency, "PLN", today))?.source, "PROVIDER");
  });

  test("an order shows the latest stored rate as its estimate", async () => {
    const f = await createFixture();
    const currency = randomCurrency();
    const today = calendarDay(new Date());
    await saveManualExchangeRate({ workspaceId: f.workspaceId, userId: f.userId, from: currency, to: "PLN", day: today, rate: "4.25" });

    const { orderId } = await orderIn(f, currency);
    const detail = await getPurchaseOrderDetail(f.workspaceId, orderId);
    assert.deepEqual(detail?.estimatedExchangeRate, { rate: "4.25", source: "MANUAL", date: today });

    const primary = await orderIn(f, "PLN");
    assert.equal((await getPurchaseOrderDetail(f.workspaceId, primary.orderId))?.estimatedExchangeRate, null);
  });

  test("an earlier day's figure is cached under a day only once that day is over", async () => {
    const f = await createFixture();
    const currency = randomCurrency();
    const today = calendarDay(new Date());
    const yesterday = calendarDay(new Date(Date.now() - 24 * 60 * 60 * 1000));
    // Today's rate is not published yet: the provider answers with yesterday's.
    stubProvider(() => 4, (day) => (day === today ? yesterday : day));

    const resolved = await resolveExchangeRate(f.workspaceId, currency, "PLN", today);
    assert.equal(resolved?.date, yesterday);
    const cachedDays = async () =>
      (await prisma.exchangeRate.findMany({ where: { baseCurrency: currency }, orderBy: { date: "asc" } })).map((row) =>
        row.date.toISOString().slice(0, 10)
      );
    assert.deepEqual(await cachedDays(), [yesterday], "today is still open: its own rate may come later");

    // A Saturday long past: the provider answers with Friday's figure, kept under both days.
    stubProvider(() => 4, (day) => (day === "2026-01-03" ? "2026-01-02" : day));
    const saturday = await resolveExchangeRate(f.workspaceId, currency, "PLN", "2026-01-03");
    assert.equal(saturday?.date, "2026-01-02");
    assert.deepEqual(await cachedDays(), ["2026-01-02", "2026-01-03", yesterday]);
    const kept = await prisma.exchangeRate.findUniqueOrThrow({
      where: { baseCurrency_quoteCurrency_date: { baseCurrency: currency, quoteCurrency: "PLN", date: dayToDate("2026-01-03") } }
    });
    assert.equal(kept.providerDate?.toISOString().slice(0, 10), "2026-01-02");
  });
});
