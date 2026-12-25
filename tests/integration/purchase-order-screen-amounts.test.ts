import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { describe, test } from "node:test";

import { resolveTokenActor } from "../../src/server/api-tokens/apiTokenAccess";
import { executeOperation } from "../../src/server/api/execute";
import {
  additionalCostToSave,
  inlineLineTotalChange,
  inlineUnitPriceChange,
  itemPriceFields,
  itemPricesToSave,
  lineTotalFor,
  outstandingQuantity
} from "../../src/lib/purchaseOrderAmounts";
import { calendarDay, saveManualExchangeRate } from "../../src/server/currency/exchangeRates";
import { updatePurchaseOrderItemImplementation } from "../../src/server/purchase-orders/purchaseOrderApi";
import {
  addAdditionalCost,
  addOrderItem,
  createPurchaseOrder,
  getPurchaseOrderCreateDefaults,
  getPurchaseOrderDetail,
  markOrdered,
  receiveItems,
  updateOrderItem,
  updatePurchaseOrder
} from "../../src/server/purchase-orders/purchaseOrderMutations";
import { createApiTestWorkspace, createTestToken, uniqueSuffix } from "./apiFixtures";
import { prisma } from "./ownerPrisma";

/**
 * What the purchase order screen saves, end to end: the amounts its dialogs and inline cells work
 * out (`src/lib/purchaseOrderAmounts.ts`) go to the functions they call, and are read back.
 */

async function setup() {
  const { workspace, owner } = await createApiTestWorkspace("po-screen");
  const suffix = uniqueSuffix();
  const workspaceId = workspace.id;
  await prisma.workspace.update({
    where: { id: workspaceId },
    data: { primaryCurrency: "PLN", defaultTaxRate: "23", defaultPriceEntryMode: "gross" }
  });
  const unit = await prisma.unit.create({
    data: { workspaceId, name: `metre ${suffix}`, normalizedName: `metre-${suffix}`, symbol: "m", allowsFraction: true }
  });
  const manufacturer = await prisma.organization.create({
    data: { workspaceId, name: `Maker ${suffix}`, normalizedName: `maker-${suffix}` }
  });
  const supplier = await prisma.organization.create({
    data: { workspaceId, name: `Supplier ${suffix}`, normalizedName: `supplier-${suffix}`, defaultTaxRate: "0" }
  });
  const location = await prisma.storageLocation.create({
    data: { workspaceId, name: `Bin ${suffix}`, normalizedName: `bin-${suffix}`, isAssignable: true }
  });
  const part = await prisma.part.create({
    data: { workspaceId, unitId: unit.id, manufacturerId: manufacturer.id, catalogNumber: `W-${suffix}`, divisible: true }
  });

  const order = async (taxRate: string | null, priceEntryMode: "net" | "gross" = "gross", currency = "PLN") =>
    (await createPurchaseOrder({ workspaceId, supplierId: supplier.id, currency, taxRate, priceEntryMode })).id;
  const detail = async (orderId: string) => {
    const found = await getPurchaseOrderDetail(workspaceId, orderId);
    assert.ok(found);
    return found;
  };
  const pricing = async (orderId: string) => {
    const { priceEntryMode, taxRate } = await detail(orderId);
    return { grossMode: priceEntryMode === "gross", orderTaxRate: taxRate };
  };
  /** The item dialog: a unit price typed for a quantity, then Add item. */
  const addTyped = async (orderId: string, typed: { quantity?: string; unitPrice: string; taxRate?: string }) => {
    const { quantity = "1", unitPrice, taxRate = "" } = typed;
    const fields = { quantity, unitPrice, lineTotal: lineTotalFor(quantity, unitPrice), taxRate };
    const read = itemPricesToSave(fields, await pricing(orderId));
    assert.ok(read.ok);
    return addOrderItem({ workspaceId, orderId, partId: part.id, quantity, ...read.prices, taxRate: taxRate || null });
  };
  /** The item dialog on an existing item: opened, a note typed, saved. */
  const saveNote = async (orderId: string, itemId: string, notes: string) => {
    const item = (await detail(orderId)).items.find((candidate) => candidate.id === itemId)!;
    const order = await pricing(orderId);
    const fields = itemPriceFields(item, order);
    // Both ways of saving: as opened, and as if the fields had been typed again.
    for (const edited of [item, null]) {
      const read = itemPricesToSave(fields, order, edited);
      assert.ok(read.ok);
      await updateOrderItem({
        workspaceId, orderId, itemId, quantity: fields.quantity, ...read.prices, currency: item.currency, taxRate: fields.taxRate || null, notes
      });
    }
  };
  const amounts = async (orderId: string) =>
    (await detail(orderId)).items.map((item) => [item.unitPrice, item.lineNetValue, item.lineGrossValue]);

  return {
    workspaceId, ownerId: owner.id, supplierId: supplier.id, partId: part.id, locationId: location.id,
    order, detail, pricing, addTyped, saveNote, amounts
  };
}

describe("a tax rate of 0 % is a rate (#590)", () => {
  const cases = [
    { name: "a 0 % order", orderRate: "0", itemRate: "", expected: ["100", "100.00", "100.00"] },
    { name: "a 0 % line of a 23 % order", orderRate: "23", itemRate: "0", expected: ["100", "100.00", "100.00"] },
    { name: "a line without a rate on a 23 % order", orderRate: "23", itemRate: "", expected: ["81.3008", "81.30", "100.00"] },
    { name: "an order without a tax rate", orderRate: null, itemRate: "", expected: ["100", "100.00", "100.00"] }
  ];
  for (const { name, orderRate, itemRate, expected } of cases) {
    test(`${name}: a gross price of 100.00, then opened and saved unchanged`, async () => {
      const s = await setup();
      const orderId = await s.order(orderRate);
      const item = await s.addTyped(orderId, { unitPrice: "100.00", taxRate: itemRate });
      assert.deepEqual(await s.amounts(orderId), [expected]);

      await s.saveNote(orderId, item.id, "x");
      assert.deepEqual(await s.amounts(orderId), [expected]);

      const row = (await s.detail(orderId)).items[0]!;
      const order = await s.pricing(orderId);
      const shown = itemPriceFields(row, order);
      assert.deepEqual([shown.unitPrice, shown.lineTotal], ["100.00", "100.00"]);
      assert.deepEqual(inlineUnitPriceChange(shown.unitPrice, row, order), { kind: "unchanged" });
      assert.deepEqual(inlineLineTotalChange(shown.lineTotal, row, order), { kind: "unchanged" });
    });
  }

  test("a new order takes a supplier's default rate of 0, not the workspace's 23", async () => {
    const s = await setup();
    const defaults = await getPurchaseOrderCreateDefaults(s.workspaceId, s.supplierId);
    assert.equal(defaults.taxRate, "0");
    const orderId = await s.order(defaults.taxRate, defaults.priceEntryMode);
    await s.addTyped(orderId, { quantity: "2", unitPrice: "100" });
    assert.deepEqual(await s.amounts(orderId), [["100", "200.00", "200.00"]]);
  });

  test("an additional cost of 20.00 on a 0 % order is 20.00", async () => {
    const s = await setup();
    const orderId = await s.order("0");
    const cost = additionalCostToSave({ amount: "20.00", taxRate: "" }, await s.pricing(orderId));
    assert.ok(cost.ok);
    await addAdditionalCost({ workspaceId: s.workspaceId, orderId, label: "Shipping", ...cost.cost });
    const saved = (await s.detail(orderId)).additionalCosts[0]!;
    assert.deepEqual([saved.amount, saved.grossAmount], ["20.00", "20.00"]);
  });
});

describe("a decimal comma is read in full (#591)", () => {
  for (const mode of ["gross", "net"] as const) {
    test(`${mode} mode: a price, a line total and an additional cost`, async () => {
      const s = await setup();
      const orderId = await s.order("23", mode);
      const expected = mode === "gross" ? ["1.2195", "12.20", "15.00"] : ["1.5", "15.00", "18.45"];

      await s.addTyped(orderId, { quantity: "10", unitPrice: "1,50" });
      await s.addTyped(orderId, { quantity: "10", unitPrice: "1.50" });
      const byTotal = itemPricesToSave({ quantity: "10", unitPrice: "1.50", lineTotal: "15,00", taxRate: "" }, await s.pricing(orderId));
      assert.ok(byTotal.ok);
      await addOrderItem({ workspaceId: s.workspaceId, orderId, partId: s.partId, quantity: "10", ...byTotal.prices });
      assert.deepEqual(await s.amounts(orderId), [expected, expected, expected]);

      const cost = additionalCostToSave({ amount: "12,50", taxRate: "" }, await s.pricing(orderId));
      assert.ok(cost.ok);
      await addAdditionalCost({ workspaceId: s.workspaceId, orderId, label: "Shipping", ...cost.cost });
      const saved = (await s.detail(orderId)).additionalCosts[0]!;
      assert.equal(mode === "gross" ? saved.grossAmount : saved.amount, "12.50");
    });
  }
});

describe("the receive dialog's outstanding quantity completes the order (#593)", () => {
  for (const [ordered, first] of [["1", "0.9"], ["5", "4.8"], ["2.5", "2.3"], ["1.1", "0.7"]] as const) {
    test(`${ordered} ordered, ${first} received`, async () => {
      const s = await setup();
      const orderId = await s.order("0");
      const item = await s.addTyped(orderId, { quantity: ordered, unitPrice: "1" });
      await markOrdered({ workspaceId: s.workspaceId, orderId });
      const receive = (quantity: string) =>
        receiveItems({
          workspaceId: s.workspaceId,
          orderId,
          createdByUserId: s.ownerId,
          items: [{ itemId: item.id, quantity, locationId: s.locationId }]
        });
      await receive(first);
      const { overDeliveries } = await receive(outstandingQuantity((await s.detail(orderId)).items[0]!));
      assert.deepEqual(overDeliveries, []);
      const done = await s.detail(orderId);
      assert.equal(done.status, "RECEIVED");
      assert.equal(done.items[0]!.receivedQuantity, ordered);
      const part = await prisma.part.findUniqueOrThrow({ where: { id: s.partId }, select: { onOrderQty: true } });
      assert.equal(part.onOrderQty.toFixed(), "0");
    });
  }
});

describe("the supplier SKU in the item dialog (#711)", () => {
  test("is saved with a new line, changed, cleared and kept, for a part and a free-text item", async () => {
    const s = await setup();
    const orderId = await s.order("0");
    for (const target of [{ partId: s.partId }, { description: "Cable reel" }]) {
      const item = await addOrderItem({ workspaceId: s.workspaceId, orderId, ...target, quantity: "2", supplierSku: " ABC-1 " });
      const save = async (input: { supplierSku?: string | null; notes?: string }) => {
        await updateOrderItem({ workspaceId: s.workspaceId, orderId, itemId: item.id, quantity: "2", ...input });
        return (await s.detail(orderId)).items.find((row) => row.id === item.id)!.supplierSku;
      };
      assert.equal(await save({ supplierSku: "ABC-1", notes: "only the note changed" }), "ABC-1");
      assert.equal(await save({ supplierSku: "ABC-2" }), "ABC-2");
      // The dialog sends an emptied field as null.
      assert.equal(await save({ supplierSku: null }), null);
    }
  });
});

describe("editing an item keeps what its caller does not send (#594)", () => {
  test("the supplier SKU stays after an edit of quantity, price and note; null clears it", async () => {
    const s = await setup();
    const orderId = await s.order("0");
    const item = await addOrderItem({
      workspaceId: s.workspaceId, orderId, partId: s.partId, quantity: "1", unitPrice: "2", supplierSku: "ABC-123"
    });
    const sku = async () => (await s.detail(orderId)).items[0]!.supplierSku;
    // As an API call may send it: no supplierSku at all.
    await updateOrderItem({ workspaceId: s.workspaceId, orderId, itemId: item.id, quantity: "3", unitPrice: "2.5", lineNetTotal: "7.50", notes: "n" });
    assert.equal(await sku(), "ABC-123");

    const token = await createTestToken(s.ownerId, s.workspaceId, { access: "read-write" });
    const actor = await resolveTokenActor(token.value);
    assert.ok(actor);
    const viaApi = async (input: object) => {
      const result = await executeOperation(actor, updatePurchaseOrderItemImplementation, { orderId, itemId: item.id, ...input });
      assert.equal(result.ok, true, JSON.stringify(result));
    };
    await viaApi({ quantity: "4" });
    assert.equal(await sku(), "ABC-123");
    await viaApi({ supplierSku: null });
    assert.equal(await sku(), null);
  });

  test("a free-text item keeps a description: clearing it is refused, in the service and the API", async () => {
    const s = await setup();
    const orderId = await s.order("0");
    const item = await addOrderItem({ workspaceId: s.workspaceId, orderId, description: "Cable reel", quantity: "1", unitPrice: "2" });
    const before = await s.detail(orderId);
    for (const description of [null, "", "  "]) {
      await assert.rejects(
        updateOrderItem({ workspaceId: s.workspaceId, orderId, itemId: item.id, quantity: "5", description, unitPrice: "2" }),
        { message: "missing-required-fields" }
      );
    }
    const token = await createTestToken(s.ownerId, s.workspaceId, { access: "read-write" });
    const actor = await resolveTokenActor(token.value);
    assert.ok(actor);
    const refused = await executeOperation(actor, updatePurchaseOrderItemImplementation, {
      orderId, itemId: item.id, quantity: "5", description: null
    });
    assert.equal(refused.ok, false);
    assert.equal(refused.ok === false && refused.error.code, "missing-required-fields");
    assert.deepEqual(await s.detail(orderId), before);

    await updateOrderItem({ workspaceId: s.workspaceId, orderId, itemId: item.id, quantity: "5", unitPrice: "2" });
    assert.equal((await s.detail(orderId)).items[0]!.description, "Cable reel");
  });
});

describe("a price cell left unchanged (#595)", () => {
  for (const mode of ["net", "gross"] as const) {
    test(`${mode} mode: 5,000 pieces for a typed total of 1.70 keep it; a changed price is saved`, async () => {
      const s = await setup();
      const orderId = await s.order("23", mode);
      const order = await s.pricing(orderId);
      const read = itemPricesToSave({ quantity: "5000", unitPrice: "0.0003", lineTotal: "1.70", taxRate: "" }, order);
      assert.ok(read.ok);
      const item = await addOrderItem({ workspaceId: s.workspaceId, orderId, partId: s.partId, quantity: "5000", ...read.prices });
      const row = (await s.detail(orderId)).items[0]!;
      const shown = itemPriceFields(row, order);
      assert.equal(shown.lineTotal, "1.70");
      assert.deepEqual(inlineUnitPriceChange(shown.unitPrice, row, order), { kind: "unchanged" });
      await s.saveNote(orderId, item.id, "x");
      assert.equal(itemPriceFields((await s.detail(orderId)).items[0]!, order).lineTotal, "1.70");

      const change = inlineUnitPriceChange("0,0123", row, order);
      assert.ok(change.kind === "save");
      await updateOrderItem({ workspaceId: s.workspaceId, orderId, itemId: item.id, quantity: "5000", ...change.prices });
      assert.equal(itemPriceFields((await s.detail(orderId)).items[0]!, order).lineTotal, "61.50");
    });
  }
});

describe("an item saved while its order changes fits the order as it is then (#597)", () => {
  const ROUNDS = 20;
  const TRY_AGAIN = "concurrent-change-try-again";

  function assertSavedOrTryAgain(result: PromiseSettledResult<unknown>) {
    if (result.status === "rejected") assert.equal((result.reason as Error).message, TRY_AGAIN);
    return result.status === "fulfilled";
  }

  function assertTotals(detail: NonNullable<Awaited<ReturnType<typeof getPurchaseOrderDetail>>>) {
    const sum = (values: Array<string | null>) => values.reduce((acc, value) => acc + Number(value), 0).toFixed(2);
    assert.equal(detail.totalNetValue, sum([...detail.items.map((i) => i.lineNetValue), ...detail.additionalCosts.map((c) => c.amount)]));
    assert.equal(detail.totalGrossValue, sum([...detail.items.map((i) => i.lineGrossValue), ...detail.additionalCosts.map((c) => c.grossAmount)]));
  }

  for (const action of ["added", "edited"] as const) {
    test(`an item ${action} while the order's tax rate goes from 8 to 23 %`, async () => {
      const s = await setup();
      for (let round = 0; round < ROUNDS; round++) {
        const orderId = await s.order("8", "net");
        const base = await addOrderItem({ workspaceId: s.workspaceId, orderId, partId: s.partId, quantity: "1", unitPrice: "50" });
        await addAdditionalCost({ workspaceId: s.workspaceId, orderId, label: "Shipping", amount: "10" });
        const [changed, saved] = await Promise.allSettled([
          updatePurchaseOrder({ workspaceId: s.workspaceId, orderId, taxRate: "23" }),
          action === "added"
            ? addOrderItem({ workspaceId: s.workspaceId, orderId, partId: s.partId, quantity: "1", unitPrice: "100" })
            : updateOrderItem({ workspaceId: s.workspaceId, orderId, itemId: base.id, quantity: "1", unitPrice: "100" })
        ]);
        assert.equal(changed!.status, "fulfilled");
        const ok = assertSavedOrTryAgain(saved!);
        const detail = await s.detail(orderId);
        const expected = action === "added" ? (ok ? ["61.50", "123.00"] : ["61.50"]) : ok ? ["123.00"] : ["61.50"];
        assert.deepEqual(detail.items.map((item) => item.lineGrossValue), expected);
        assertTotals(detail);
      }
    });

    test(`an item ${action} while a foreign-currency order is marked as ordered on a day with another rate`, async () => {
      const s = await setup();
      const letters = Array.from(randomBytes(3), (byte) => String.fromCharCode(65 + (byte % 26))).join("");
      const now = new Date();
      const utcDay = calendarDay(now);
      const timeZone = calendarDay(now, "Pacific/Kiritimati") !== utcDay ? "Pacific/Kiritimati" : "Pacific/Pago_Pago";
      const orderDay = calendarDay(now, timeZone);
      assert.notEqual(orderDay, utcDay);
      for (const [day, rate] of [[utcDay, "4"], [orderDay, "5"]] as const) {
        await saveManualExchangeRate({ workspaceId: s.workspaceId, userId: s.ownerId, from: letters, to: "PLN", day, rate });
      }
      for (let round = 0; round < ROUNDS; round++) {
        const orderId = await s.order("23", "net", letters);
        const base = await addOrderItem({ workspaceId: s.workspaceId, orderId, partId: s.partId, quantity: "1", unitPrice: "50" });
        const [ordered, saved] = await Promise.allSettled([
          markOrdered({ workspaceId: s.workspaceId, orderId, timeZone }),
          action === "added"
            ? addOrderItem({ workspaceId: s.workspaceId, orderId, partId: s.partId, quantity: "1", unitPrice: "100" })
            : updateOrderItem({ workspaceId: s.workspaceId, orderId, itemId: base.id, quantity: "1", unitPrice: "100" })
        ]);
        assert.equal(ordered!.status, "fulfilled");
        const ok = assertSavedOrTryAgain(saved!);
        const detail = await s.detail(orderId);
        const expected = action === "added" ? (ok ? ["250.00", "500.00"] : ["250.00"]) : ok ? ["500.00"] : ["250.00"];
        assert.deepEqual(detail.items.map((item) => item.lineNetValuePrimary), expected);
        assertTotals(detail);
      }
    });
  }
});
