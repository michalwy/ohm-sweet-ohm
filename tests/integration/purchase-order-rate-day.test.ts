import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { afterEach, describe, test } from "node:test";

import { Prisma } from "../../src/generated/prisma/client";
import { calendarDay, saveManualExchangeRate } from "../../src/server/currency/exchangeRates";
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
});
