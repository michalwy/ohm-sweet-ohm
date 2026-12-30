import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { afterEach, describe, test } from "node:test";

import { itemPriceFields, itemPricesToSave } from "../../src/lib/purchaseOrderAmounts";
import { resolveTokenActor } from "../../src/server/api-tokens/apiTokenAccess";
import { executeOperation } from "../../src/server/api/execute";
import { calendarDay, saveManualExchangeRate } from "../../src/server/currency/exchangeRates";
import {
  updateAdditionalCostImplementation,
  updatePurchaseOrderImplementation,
  updatePurchaseOrderItemImplementation
} from "../../src/server/purchase-orders/purchaseOrderApi";
import {
  addAdditionalCost,
  addOrderItem,
  createPurchaseOrder,
  getPurchaseOrderDetail,
  markOrdered,
  receiveItems,
  updateOrderItem,
  updatePurchaseOrder
} from "../../src/server/purchase-orders/purchaseOrderMutations";
import { createApiTestWorkspace, createTestToken, uniqueSuffix } from "./apiFixtures";
import { prisma } from "./ownerPrisma";

/**
 * On a gross order a change of the tax rate, of the order or of one item, keeps the typed gross price
 * and works the net one out again; a net order keeps the net one (#746; the owner, 2026-12-30).
 */

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

/** The rate service never answers, so only a rate saved by hand is known. */
function providerFails() {
  globalThis.fetch = (async () => {
    throw new Error("provider unavailable");
  }) as typeof fetch;
}

function randomCurrency() {
  return Array.from(randomBytes(3), (byte) => String.fromCharCode(65 + (byte % 26))).join("");
}

type OrderOptions = { taxRate?: string | null; mode?: "net" | "gross"; currency?: string };

async function setup({ taxRate = null, mode = "gross", currency = "PLN" }: OrderOptions = {}) {
  const { workspace, owner } = await createApiTestWorkspace("po-gross-tax");
  const suffix = uniqueSuffix();
  const workspaceId = workspace.id;
  await prisma.workspace.update({ where: { id: workspaceId }, data: { primaryCurrency: "PLN" } });
  const unit = await prisma.unit.create({
    data: { workspaceId, name: `piece ${suffix}`, normalizedName: `piece-${suffix}`, symbol: "pcs", allowsFraction: false }
  });
  const maker = await prisma.organization.create({
    data: { workspaceId, name: `Maker ${suffix}`, normalizedName: `maker-${suffix}` }
  });
  const location = await prisma.storageLocation.create({
    data: { workspaceId, name: `Bin ${suffix}`, normalizedName: `bin-${suffix}`, isAssignable: true }
  });
  const part = await prisma.part.create({
    data: { workspaceId, unitId: unit.id, manufacturerId: maker.id, catalogNumber: `T-${suffix}` }
  });
  const setRate = (from: string, rate: string) =>
    saveManualExchangeRate({ workspaceId, userId: owner.id, from, to: "PLN", day: calendarDay(new Date()), rate });
  if (currency !== "PLN") {
    providerFails();
    await setRate(currency, "4");
  }
  const { id: orderId } = await createPurchaseOrder({ workspaceId, supplierId: maker.id, currency, taxRate, priceEntryMode: mode });
  const ref = { workspaceId, orderId };
  const detail = async () => (await getPurchaseOrderDetail(workspaceId, orderId))!;
  const token = await createTestToken(owner.id, workspaceId, { access: "read-write" });
  const actor = await resolveTokenActor(token.value);
  assert.ok(actor);

  return {
    ref,
    actor,
    detail,
    setRate,
    add: (quantity: string, unitGrossPrice: string, more: { lineGrossTotal?: string; taxRate?: string } = {}) =>
      addOrderItem({ ...ref, partId: part.id, quantity, unitGrossPrice, ...more }),
    addNet: (quantity: string, unitPrice: string) => addOrderItem({ ...ref, partId: part.id, quantity, unitPrice }),
    setTax: (rate: string | null) => updatePurchaseOrder({ ...ref, taxRate: rate }),
    /** Each line: unit net, unit gross, line net, line gross. */
    lines: async () =>
      (await detail()).items.map((item) => [item.unitPrice, item.unitGrossPrice, item.lineNetValue, item.lineGrossValue]),
    totals: async () => {
      const order = await detail();
      return [order.totalNetValue, order.totalGrossValue, order.totalNetValuePrimary, order.totalGrossValuePrimary];
    },
    averageAfterReceipt: async (itemId: string, quantity: string) => {
      await markOrdered(ref);
      await receiveItems({ ...ref, createdByUserId: owner.id, items: [{ itemId, quantity, locationId: location.id }] });
      const row = await prisma.part.findUniqueOrThrow({ where: { id: part.id } });
      return [row.avgNetCostPrimary?.toString(), row.avgGrossCostPrimary?.toString()];
    }
  };
}

const ok = (result: { ok: boolean }) => assert.equal(result.ok, true, JSON.stringify(result));

describe("the tax rate of a gross order (#746)", () => {
  test("filled in later: 123.00 stays what was paid, and the stock costs 10.00", async () => {
    const s = await setup();
    const item = await s.add("10", "12.30", { lineGrossTotal: "123.00" });
    await s.setTax("23");
    assert.deepEqual(await s.lines(), [["10", "12.30", "100.00", "123.00"]]);
    assert.deepEqual(await s.totals(), ["100.00", "123.00", "100.00", "123.00"]);
    assert.deepEqual(await s.averageAfterReceipt(item.id, "10"), ["10", "12.3"]);
  });

  test("corrected from 23 % to 8 %, through the API: 1000 at 0.10 stay 100.00", async () => {
    const s = await setup({ taxRate: "23" });
    const item = await s.add("1000", "0.10", { lineGrossTotal: "100.00" });
    ok(await executeOperation(s.actor, updatePurchaseOrderImplementation, { orderId: s.ref.orderId, taxRate: "8" }));
    assert.deepEqual(await s.lines(), [["0.0926", "0.10", "92.59", "100.00"]]);
    assert.deepEqual(await s.averageAfterReceipt(item.id, "1000"), ["0.0926", "0.1"]);
  });

  test("changed there and back, and cleared, it gives the same figures again", async () => {
    const s = await setup({ taxRate: "23" });
    await s.add("3", "1.2345", { lineGrossTotal: "3.70" });
    await addAdditionalCost({ ...s.ref, label: "Shipping", grossAmount: "15.00" });
    const before = [await s.lines(), await s.totals()];
    for (const rate of ["8", null, "23"]) await s.setTax(rate);
    assert.deepEqual([await s.lines(), await s.totals()], before);
    await s.setTax(null);
    assert.deepEqual(await s.totals(), ["18.70", "18.70", "18.70", "18.70"]);
  });

  test("a line and a cost with a rate of their own are not touched", async () => {
    const s = await setup({ taxRate: "23" });
    await s.add("1", "10.50", { taxRate: "5" });
    await addAdditionalCost({ ...s.ref, label: "Shipping", grossAmount: "10.50", taxRate: "5" });
    await s.setTax("8");
    assert.deepEqual(await s.lines(), [["10", "10.50", "10.00", "10.50"]]);
    const [cost] = (await s.detail()).additionalCosts;
    assert.deepEqual([cost!.amount, cost!.grossAmount], ["10.00", "10.50"]);
  });

  test("a line priced net on a gross order keeps its net price", async () => {
    const s = await setup({ taxRate: "23" });
    await s.addNet("10", "1");
    await s.setTax("8");
    assert.deepEqual(await s.lines(), [["1", "1.08", "10.00", "10.80"]]);
  });

  test("a net order keeps the net amounts, as before", async () => {
    const s = await setup({ taxRate: "23", mode: "net" });
    const item = await s.addNet("10", "1");
    const cost = await addAdditionalCost({ ...s.ref, label: "Shipping", amount: "10" });
    const input = { orderId: s.ref.orderId };
    await s.setTax("8");
    assert.deepEqual(await s.lines(), [["1", "1.08", "10.00", "10.80"]]);
    assert.deepEqual(await s.totals(), ["20.00", "21.60", "20.00", "21.60"]);
    ok(await executeOperation(s.actor, updatePurchaseOrderItemImplementation, { ...input, itemId: item.id, taxRate: "5" }));
    ok(await executeOperation(s.actor, updateAdditionalCostImplementation, { ...input, costId: cost.id, taxRate: "5" }));
    assert.deepEqual(await s.totals(), ["20.00", "21.00", "20.00", "21.00"]);
  });
});

describe("in the primary currency (#746)", () => {
  test("the net figures follow at the order's rate", async () => {
    const s = await setup({ currency: randomCurrency() });
    await s.add("10", "12.30", { lineGrossTotal: "123.00" });
    await addAdditionalCost({ ...s.ref, label: "Shipping", grossAmount: "24.60" });
    await s.setTax("23");
    assert.deepEqual(await s.totals(), ["120.00", "147.60", "480.00", "590.40"]);
  });

  test("and without a rate from the gross ones", async () => {
    const s = await setup({ currency: randomCurrency() });
    await s.add("10", "12.30", { lineGrossTotal: "123.00" });
    await addAdditionalCost({ ...s.ref, label: "Shipping", grossAmount: "24.60" });
    await markOrdered(s.ref);
    await prisma.workspaceExchangeRate.deleteMany({ where: { workspaceId: s.ref.workspaceId } });
    await s.setTax("23");
    assert.deepEqual(await s.totals(), ["120.00", "147.60", "480.00", "590.40"]);
  });

  test("a cost in another currency keeps its gross amount and its own rate", async () => {
    const s = await setup();
    providerFails();
    const currency = randomCurrency();
    await s.setRate(currency, "4");
    await addAdditionalCost({ ...s.ref, label: "Customs", grossAmount: "24.60", currency });
    await s.setTax("23");
    const [cost] = (await s.detail()).additionalCosts;
    assert.deepEqual(cost!.entered, { currency, amount: "20.00", grossAmount: "24.60" });
    assert.deepEqual([cost!.amount, cost!.grossAmount, cost!.amountPrimary, cost!.grossAmountPrimary], ["80.00", "98.40", "80.00", "98.40"]);
  });
});

describe("the tax rate of one item or cost, through the API (#746)", () => {
  test("keeps the typed gross price, with another quantity too", async () => {
    const s = await setup();
    const item = await s.add("3", "4.10", { lineGrossTotal: "12.30" });
    const input = { orderId: s.ref.orderId, itemId: item.id };
    ok(await executeOperation(s.actor, updatePurchaseOrderItemImplementation, { ...input, taxRate: "23" }));
    assert.deepEqual(await s.lines(), [["3.3333", "4.10", "10.00", "12.30"]]);
    ok(await executeOperation(s.actor, updatePurchaseOrderItemImplementation, { ...input, taxRate: null, quantity: "10" }));
    assert.deepEqual(await s.lines(), [["4.1", "4.10", "41.00", "41.00"]]);
  });

  test("a net price sent along is taken as net", async () => {
    const s = await setup();
    const item = await s.add("10", "12.30");
    ok(
      await executeOperation(s.actor, updatePurchaseOrderItemImplementation, {
        orderId: s.ref.orderId, itemId: item.id, taxRate: "23", unitPrice: "12.30"
      })
    );
    assert.deepEqual(await s.lines(), [["12.3", "15.129", "123.00", "151.29"]]);
  });

  test("an additional cost keeps its gross amount; an amount sent is net", async () => {
    const s = await setup();
    const cost = await addAdditionalCost({ ...s.ref, label: "Shipping", grossAmount: "12.30" });
    const input = { orderId: s.ref.orderId, costId: cost.id };
    const amounts = async () => {
      const [row] = (await s.detail()).additionalCosts;
      return [row!.amount, row!.grossAmount];
    };
    ok(await executeOperation(s.actor, updateAdditionalCostImplementation, { ...input, taxRate: "23" }));
    assert.deepEqual(await amounts(), ["10.00", "12.30"]);
    ok(await executeOperation(s.actor, updateAdditionalCostImplementation, { ...input, taxRate: "8", amount: "10" }));
    assert.deepEqual(await amounts(), ["10.00", "10.80"]);
  });

  test("an item without a price takes a rate and stays without one", async () => {
    const s = await setup();
    const { id } = await prisma.purchaseOrderItem.create({
      data: { purchaseOrderId: s.ref.orderId, description: "Sample", quantity: 1 }
    });
    ok(await executeOperation(s.actor, updatePurchaseOrderItemImplementation, { orderId: s.ref.orderId, itemId: id, taxRate: "23" }));
    assert.deepEqual(await s.lines(), [[null, null, null, null]]);
  });
});

describe("an item dialog opened before the order's tax rate changed (#746)", () => {
  for (const mode of ["gross", "net"] as const) {
    test(`saving a note keeps the ${mode} price the item has now`, async () => {
      const s = await setup({ mode });
      const item = mode === "gross" ? await s.add("10", "12.30") : await s.addNet("10", "12.30");
      const opened = (await s.detail()).items[0]!;
      await s.setTax("23");
      const now = await s.lines();
      const pricing = { grossMode: mode === "gross", orderTaxRate: null };
      const read = itemPricesToSave(itemPriceFields(opened, pricing), pricing, opened);
      assert.ok(read.ok);
      await updateOrderItem({ ...s.ref, itemId: item.id, quantity: "10", ...read.prices, taxRate: null, notes: "a" });
      assert.deepEqual(await s.lines(), now);
      assert.equal((await s.detail()).items[0]!.notes, "a");
    });
  }
});
