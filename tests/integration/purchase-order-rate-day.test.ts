import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { afterEach, describe, test } from "node:test";

import { Prisma } from "../../src/generated/prisma/client";
import { calendarDay, ExchangeRateUnavailableError, saveManualExchangeRate } from "../../src/server/currency/exchangeRates";
import { prisma } from "../../src/server/db/prisma";
import {
  addAdditionalCost,
  addOrderItem,
  createPurchaseOrder,
  getPurchaseOrderDetail,
  markOrdered,
  updatePurchaseOrder
} from "../../src/server/purchase-orders/purchaseOrderMutations";

/**
 * An order's figures in the primary currency (#501): gross follows a tax change whether or not a
 * rate is available that day, and an ordered order has one rate day, its order day as the user saw
 * it, which every later edit uses. The provider is stubbed to fail; each test has a currency of its own.
 */

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

function providerFails() {
  globalThis.fetch = (async () => {
    throw new Error("provider unavailable");
  }) as typeof fetch;
}

function randomCurrency() {
  const letters = "ABCDEFGHIJKLMNOPQRSTUVWXYZ";
  return Array.from(randomBytes(3), (byte) => letters[byte % 26]).join("");
}

/** A time zone whose calendar day is not UTC's right now: one of the two always qualifies. */
function zoneWithAnotherDay() {
  const now = new Date();
  const utcDay = calendarDay(now);
  const timeZone = calendarDay(now, "Pacific/Kiritimati") !== utcDay ? "Pacific/Kiritimati" : "Pacific/Pago_Pago";
  const userDay = calendarDay(now, timeZone);
  assert.notEqual(userDay, utcDay);
  return { timeZone, userDay, utcDay };
}

async function createFixture() {
  const suffix = randomBytes(4).toString("hex");
  const workspace = await prisma.workspace.create({
    data: { name: `Rate day ${suffix}`, slug: `rate-day-${suffix}`, primaryCurrency: "PLN" }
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
  const user = await prisma.user.create({
    data: { email: `rate-day-${suffix}@example.com`, name: "Rate Day Tester", emailVerified: true }
  });
  const part = await prisma.part.create({
    data: { workspaceId: workspace.id, unitId: unit.id, manufacturerId: manufacturer.id, catalogNumber: `RD-${suffix}` }
  });
  return { workspaceId: workspace.id, supplierId: supplier.id, userId: user.id, partId: part.id };
}

function plusTax(net: string | null, percent: string) {
  assert.ok(net !== null);
  return new Prisma.Decimal(net).mul(new Prisma.Decimal(1).plus(new Prisma.Decimal(percent).div(100))).toDecimalPlaces(2).toFixed(2);
}

describe("an order's primary-currency figures (#501)", () => {
  test("gross in the primary currency follows a tax change made while no rate is available", async () => {
    providerFails();
    const f = await createFixture();
    const currency = randomCurrency();
    const today = calendarDay(new Date());
    await saveManualExchangeRate({ workspaceId: f.workspaceId, userId: f.userId, from: currency, to: "PLN", day: today, rate: "4" });

    const order = await createPurchaseOrder({ workspaceId: f.workspaceId, supplierId: f.supplierId, currency });
    await addOrderItem({ workspaceId: f.workspaceId, orderId: order.id, partId: f.partId, quantity: "10", unitPrice: "12" });
    await addAdditionalCost({ workspaceId: f.workspaceId, orderId: order.id, label: "Shipping", amount: "5" });
    await markOrdered({ workspaceId: f.workspaceId, orderId: order.id });

    // The day's rate goes away; the tax change finds none.
    await prisma.workspaceExchangeRate.deleteMany({ where: { workspaceId: f.workspaceId } });
    await updatePurchaseOrder({ workspaceId: f.workspaceId, orderId: order.id, taxRate: "23" });

    const detail = await getPurchaseOrderDetail(f.workspaceId, order.id);
    assert.ok(detail);
    const item = detail.items[0]!;
    assert.equal(item.lineNetValue, "120.00");
    assert.equal(item.lineGrossValue, "147.60");
    assert.equal(item.lineNetValuePrimary, "480.00");
    assert.equal(item.lineGrossValuePrimary, plusTax(item.lineNetValuePrimary, "23"));
    const cost = detail.additionalCosts[0]!;
    assert.equal(cost.amountPrimary, "20.00");
    assert.equal(cost.grossAmountPrimary, plusTax(cost.amountPrimary, "23"));
    assert.equal(detail.totalNetValuePrimary, "500.00");
    assert.equal(detail.totalGrossValuePrimary, "615.00");
  });

  test("an order marked as ordered in the user's day keeps that day for later edits", async () => {
    providerFails();
    const f = await createFixture();
    const currency = randomCurrency();
    const now = new Date();
    // One of the two always has a calendar day other than UTC's.
    const timeZone = calendarDay(now, "Pacific/Kiritimati") !== calendarDay(now) ? "Pacific/Kiritimati" : "Pacific/Pago_Pago";
    const userDay = calendarDay(now, timeZone);
    assert.notEqual(userDay, calendarDay(now));
    await saveManualExchangeRate({ workspaceId: f.workspaceId, userId: f.userId, from: currency, to: "PLN", day: userDay, rate: "4" });

    const order = await createPurchaseOrder({ workspaceId: f.workspaceId, supplierId: f.supplierId, currency });
    await addOrderItem({ workspaceId: f.workspaceId, orderId: order.id, partId: f.partId, quantity: "1" });
    await markOrdered({ workspaceId: f.workspaceId, orderId: order.id, timeZone });

    const item = await addOrderItem({ workspaceId: f.workspaceId, orderId: order.id, partId: f.partId, quantity: "2", unitPrice: "3" });
    await addAdditionalCost({ workspaceId: f.workspaceId, orderId: order.id, label: "Shipping", amount: "5" });

    const detail = await getPurchaseOrderDetail(f.workspaceId, order.id);
    assert.equal(detail?.items.find((line) => line.id === item.id)?.lineNetValuePrimary, "24.00");
    assert.equal(detail?.additionalCosts[0]?.amountPrimary, "20.00");
    assert.equal(detail?.estimatedExchangeRate?.date, userDay);
    const stored = await prisma.purchaseOrder.findUniqueOrThrow({ where: { id: order.id }, select: { rateDay: true } });
    assert.equal(stored.rateDay?.toISOString().slice(0, 10), userDay);
  });

  test("a new order date becomes the rate day", async () => {
    providerFails();
    const f = await createFixture();
    const currency = randomCurrency();
    const yesterday = calendarDay(new Date(Date.now() - 24 * 60 * 60 * 1000));
    await saveManualExchangeRate({ workspaceId: f.workspaceId, userId: f.userId, from: currency, to: "PLN", day: calendarDay(new Date()), rate: "4" });
    await saveManualExchangeRate({ workspaceId: f.workspaceId, userId: f.userId, from: currency, to: "PLN", day: yesterday, rate: "5" });

    const order = await createPurchaseOrder({ workspaceId: f.workspaceId, supplierId: f.supplierId, currency });
    await addOrderItem({ workspaceId: f.workspaceId, orderId: order.id, partId: f.partId, quantity: "1", unitPrice: "1" });
    await markOrdered({ workspaceId: f.workspaceId, orderId: order.id });
    await updatePurchaseOrder({ workspaceId: f.workspaceId, orderId: order.id, orderedAt: new Date(`${yesterday}T12:00:00.000Z`) });

    const stored = await prisma.purchaseOrder.findUniqueOrThrow({ where: { id: order.id }, select: { rateDay: true } });
    assert.equal(stored.rateDay?.toISOString().slice(0, 10), yesterday);
    await addAdditionalCost({ workspaceId: f.workspaceId, orderId: order.id, label: "Shipping", amount: "1" });
    const detail = await getPurchaseOrderDetail(f.workspaceId, order.id);
    assert.equal(detail?.items[0]?.lineNetValuePrimary, "5.00");
    assert.equal(detail?.additionalCosts[0]?.amountPrimary, "5.00");
  });

  test("an edit that sends the order date back unchanged keeps the rate day and the figures (#520)", async () => {
    providerFails();
    const f = await createFixture();
    const currency = randomCurrency();
    const { timeZone, userDay, utcDay } = zoneWithAnotherDay();
    await saveManualExchangeRate({ workspaceId: f.workspaceId, userId: f.userId, from: currency, to: "PLN", day: userDay, rate: "4" });
    await saveManualExchangeRate({ workspaceId: f.workspaceId, userId: f.userId, from: currency, to: "PLN", day: utcDay, rate: "5" });

    const order = await createPurchaseOrder({ workspaceId: f.workspaceId, supplierId: f.supplierId, currency });
    await addOrderItem({ workspaceId: f.workspaceId, orderId: order.id, partId: f.partId, quantity: "1", unitPrice: "10" });
    await markOrdered({ workspaceId: f.workspaceId, orderId: order.id, timeZone });
    const ordered = await prisma.purchaseOrder.findUniqueOrThrow({ where: { id: order.id }, select: { orderedAt: true } });
    assert.ok(ordered.orderedAt);

    // What a caller does that reads the order and sends it back with new notes.
    await updatePurchaseOrder({ workspaceId: f.workspaceId, orderId: order.id, orderedAt: ordered.orderedAt, notes: "Paid by card" });

    const stored = await prisma.purchaseOrder.findUniqueOrThrow({ where: { id: order.id }, select: { rateDay: true, orderedAt: true } });
    assert.equal(stored.rateDay?.toISOString().slice(0, 10), userDay);
    assert.equal(stored.orderedAt?.toISOString(), ordered.orderedAt.toISOString());

    // An item priced afterwards converts at the same day's rate as the first one.
    const later = await addOrderItem({ workspaceId: f.workspaceId, orderId: order.id, partId: f.partId, quantity: "1", unitPrice: "10" });
    const detail = await getPurchaseOrderDetail(f.workspaceId, order.id);
    assert.equal(detail?.notes, "Paid by card");
    assert.deepEqual(detail?.items.map((line) => line.lineNetValuePrimary), ["40.00", "40.00"]);
    assert.ok(detail?.items.some((line) => line.id === later.id));
    assert.equal(detail?.estimatedExchangeRate?.date, userDay);
  });

  test("an order date moved within its day keeps the rate day; another day prices the order again (#520)", async () => {
    providerFails();
    const f = await createFixture();
    const currency = randomCurrency();
    const { timeZone, userDay } = zoneWithAnotherDay();
    // Only the user's day has a rate: a lookup for any other day fails.
    await saveManualExchangeRate({ workspaceId: f.workspaceId, userId: f.userId, from: currency, to: "PLN", day: userDay, rate: "4" });

    const order = await createPurchaseOrder({ workspaceId: f.workspaceId, supplierId: f.supplierId, currency });
    await addOrderItem({ workspaceId: f.workspaceId, orderId: order.id, partId: f.partId, quantity: "1" });
    await markOrdered({ workspaceId: f.workspaceId, orderId: order.id, timeZone });
    const priced = await addOrderItem({ workspaceId: f.workspaceId, orderId: order.id, partId: f.partId, quantity: "1", unitPrice: "10" });
    const pricedValue = async () =>
      (await getPurchaseOrderDetail(f.workspaceId, order.id))?.items.find((line) => line.id === priced.id)?.lineNetValuePrimary;
    const ordered = await prisma.purchaseOrder.findUniqueOrThrow({ where: { id: order.id }, select: { orderedAt: true } });
    assert.ok(ordered.orderedAt);

    // The same minute without its seconds: what a date field to the minute sends.
    const sameMinute = new Date(Math.floor(ordered.orderedAt.getTime() / 60_000) * 60_000);
    await updatePurchaseOrder({ workspaceId: f.workspaceId, orderId: order.id, orderedAt: sameMinute, timeZone });
    let stored = await prisma.purchaseOrder.findUniqueOrThrow({ where: { id: order.id }, select: { rateDay: true, orderedAt: true } });
    assert.equal(stored.orderedAt?.toISOString(), sameMinute.toISOString());
    assert.equal(stored.rateDay?.toISOString().slice(0, 10), userDay);
    assert.equal(await pricedValue(), "40.00");

    // The day before, as the user sees it: the order's rate day follows and the order is priced again.
    const dayBefore = new Date(sameMinute.getTime() - 24 * 60 * 60 * 1000);
    const movedDay = calendarDay(dayBefore, timeZone);
    assert.notEqual(movedDay, userDay);
    await assert.rejects(
      updatePurchaseOrder({ workspaceId: f.workspaceId, orderId: order.id, orderedAt: dayBefore, timeZone }),
      (error: unknown) => error instanceof ExchangeRateUnavailableError && error.date === movedDay
    );
    await saveManualExchangeRate({ workspaceId: f.workspaceId, userId: f.userId, from: currency, to: "PLN", day: movedDay, rate: "6" });
    await updatePurchaseOrder({ workspaceId: f.workspaceId, orderId: order.id, orderedAt: dayBefore, timeZone });

    stored = await prisma.purchaseOrder.findUniqueOrThrow({ where: { id: order.id }, select: { rateDay: true, orderedAt: true } });
    assert.equal(stored.rateDay?.toISOString().slice(0, 10), movedDay);
    assert.equal(await pricedValue(), "60.00");
  });

  test("an order ordered before the rate day was kept gets its day written down on the next date edit (#520)", async () => {
    providerFails();
    const f = await createFixture();
    const currency = randomCurrency();
    const utcDay = calendarDay(new Date());
    await saveManualExchangeRate({ workspaceId: f.workspaceId, userId: f.userId, from: currency, to: "PLN", day: utcDay, rate: "4" });

    const order = await createPurchaseOrder({ workspaceId: f.workspaceId, supplierId: f.supplierId, currency });
    await addOrderItem({ workspaceId: f.workspaceId, orderId: order.id, partId: f.partId, quantity: "1", unitPrice: "10" });
    await markOrdered({ workspaceId: f.workspaceId, orderId: order.id });
    const ordered = await prisma.purchaseOrder.update({ where: { id: order.id }, data: { rateDay: null }, select: { orderedAt: true } });
    assert.ok(ordered.orderedAt);

    await updatePurchaseOrder({ workspaceId: f.workspaceId, orderId: order.id, orderedAt: ordered.orderedAt });

    const stored = await prisma.purchaseOrder.findUniqueOrThrow({ where: { id: order.id }, select: { rateDay: true } });
    assert.equal(stored.rateDay?.toISOString().slice(0, 10), calendarDay(ordered.orderedAt));
    const detail = await getPurchaseOrderDetail(f.workspaceId, order.id);
    assert.equal(detail?.items[0]?.lineNetValuePrimary, "40.00");
  });

  test("an update whose rate was chosen before the order's rate day changed is sent again (#520)", async () => {
    const f = await createFixture();
    const currency = randomCurrency();
    const today = calendarDay(new Date());
    const yesterday = calendarDay(new Date(Date.now() - 24 * 60 * 60 * 1000));
    providerFails();
    await saveManualExchangeRate({ workspaceId: f.workspaceId, userId: f.userId, from: currency, to: "PLN", day: today, rate: "4" });

    const order = await createPurchaseOrder({ workspaceId: f.workspaceId, supplierId: f.supplierId, currency });
    await addOrderItem({ workspaceId: f.workspaceId, orderId: order.id, partId: f.partId, quantity: "1", unitPrice: "10" });
    await markOrdered({ workspaceId: f.workspaceId, orderId: order.id });
    // Today's rate goes away, so the tax change below asks the provider; yesterday has one.
    await prisma.workspaceExchangeRate.deleteMany({ where: { workspaceId: f.workspaceId } });
    await saveManualExchangeRate({ workspaceId: f.workspaceId, userId: f.userId, from: currency, to: "PLN", day: yesterday, rate: "5" });

    // While the tax change waits for the provider, another request moves the order to yesterday.
    let moved = false;
    globalThis.fetch = (async () => {
      if (!moved) {
        moved = true;
        await updatePurchaseOrder({ workspaceId: f.workspaceId, orderId: order.id, orderedAt: new Date(`${yesterday}T12:00:00.000Z`) });
      }
      throw new Error("provider unavailable");
    }) as typeof fetch;

    await assert.rejects(
      updatePurchaseOrder({ workspaceId: f.workspaceId, orderId: order.id, taxRate: "23" }),
      /concurrent-change-try-again/
    );
    assert.equal(moved, true);

    // Nothing of the refused update was saved; sent again, it uses the order's day as it is now.
    let detail = await getPurchaseOrderDetail(f.workspaceId, order.id);
    assert.equal(detail?.taxRate, null);
    assert.equal(detail?.items[0]?.lineNetValuePrimary, "50.00");
    await updatePurchaseOrder({ workspaceId: f.workspaceId, orderId: order.id, taxRate: "23" });
    detail = await getPurchaseOrderDetail(f.workspaceId, order.id);
    assert.equal(detail?.items[0]?.lineNetValuePrimary, "50.00");
    assert.equal(detail?.items[0]?.lineGrossValuePrimary, "61.50");
  });
});
