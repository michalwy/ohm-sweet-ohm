// First, before anything that imports `next/headers`.
import "./isolation/nextRuntime";

import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { addAdditionalCost, addOrderItem, createPurchaseOrder, markOrdered, receiveItems } from "../../src/server/purchase-orders/purchaseOrderMutations";
import { prisma } from "./ownerPrisma";
import { RECEIVERS } from "./receivers";
import {
  assertConsistent,
  detail,
  move,
  order,
  receive,
  sendBack,
  setup,
  stock,
  undo,
  undoSentBack,
  type Bought,
  type Scope
} from "./receiptFixtures";

/**
 * Pieces of an old delivery that are no longer there (#789; the owner, 2026-12-30): the order received
 * them, but they change neither the stock nor the average cost.
 */

type Stock = { currentStock: string; onOrderQty: string; avgNetCostPrimary: string | null; avgGrossCostPrimary: string | null };

const held = async (scope: Scope, partId = scope.partId) => {
  const { currentStock, onOrderQty, avgNetCostPrimary, avgGrossCostPrimary } = (await stock(scope, partId)) as Stock;
  return [currentStock, onOrderQty, avgNetCostPrimary, avgGrossCostPrimary];
};

const codeOf = (run: Promise<unknown>) => run.then(() => null, (error: Error) => error.message);

const lateCost = (scope: Scope, bought: Bought, amount: string) =>
  addAdditionalCost({ workspaceId: scope.workspaceId, orderId: bought.orderId, label: "Duty", amount });

describe("pieces that are no longer in stock (#789)", () => {
  for (const [label, connect] of Object.entries(RECEIVERS)) {
    test(`${label}: the examples of the issue, and what is refused`, async () => {
      for (const [gone, average, inStock] of [["10", "4", "4"], ["7", "2.7143", "7"], ["0", "1.8571", "14"]] as const) {
        const scope = await setup("gone-example");
        const { receive: receiveIt, close } = await connect(scope);
        await receive(scope, await order(scope, "4", "4"), "4");
        const old = await order(scope, "10", "1");
        const line = (goneQuantity: string, locationId: string | null = scope.a) => ({
          items: [{ itemId: old.itemId, quantity: "10", goneQuantity, locationId }]
        });
        const unchanged = { order: await detail(scope, old), stock: await stock(scope) };
        assert.equal(unchanged.order.items[0]!.partCurrentStock, "4");

        assert.equal(await receiveIt(old.orderId, line("10.5")), "invalid-gone-quantity");
        assert.ok(await receiveIt(old.orderId, line("-1")));
        assert.ok(await receiveIt(old.orderId, line("9", null)), "a piece that comes in needs a location");
        assert.deepEqual({ order: await detail(scope, old), stock: await stock(scope) }, unchanged);

        // With all of them gone there is nothing to put anywhere.
        assert.equal(await receiveIt(old.orderId, line(gone, gone === "10" ? null : scope.a)), null);
        assert.deepEqual(await held(scope), [inStock, "0", average, average]);
        const { items, receipts, status } = await detail(scope, old);
        assert.equal(status, "RECEIVED");
        assert.deepEqual([items[0]!.receivedQuantity, items[0]!.goneQuantity, items[0]!.outstandingQuantity], ["10", gone, "0"]);
        assert.deepEqual(
          receipts[0]!.lines.map((row) => [row.quantity, row.goneQuantity, row.locationName]),
          [["10", gone, gone === "10" ? null : scope.aName]]
        );
        const movements = await prisma.inventoryEntry.findMany({ where: { purchaseOrderItemId: old.itemId } });
        assert.deepEqual(movements.map((row) => row.quantity.toString()), gone === "10" ? [] : [String(10 - Number(gone))]);
        await assertConsistent(scope);
        await close();
      }
    });
  }

  test("those that come in cost what they do when only they arrive, whatever costs come before and after", async () => {
    // The other history receives the 3 pieces alone; what is still to come is all that may differ.
    const run = async (gone: boolean) => {
      const scope = await setup("gone-costs");
      const steps: unknown[] = [];
      const note = async () => {
        const [currentStock, , net, gross] = await held(scope);
        steps.push([currentStock, net, gross]);
        await assertConsistent(scope);
      };
      await receive(scope, await order(scope, "4", "4", { taxRate: "23" }), "4");
      const old = await order(scope, "10", "1", { shipping: "20", taxRate: "23" });
      if (gone) await receive(scope, old, "10", { goneQuantity: "7" });
      else await receive(scope, old, "3");
      await note();
      await lateCost(scope, old, "5");
      await note();
      const [{ afterReceipt }] = (await detail(scope, old)).additionalCosts.slice(-1);
      await sendBack(scope, old, "2");
      await note();
      const [issue] = await prisma.inventoryEntry.findMany({ where: { partId: scope.partId, entryType: "ISSUE" } });
      return { steps, afterReceipt, sentBackAt: issue!.unitCostPrimary!.toString() };
    };
    const [withGone, alone] = [await run(true), await run(false)];
    assert.deepEqual(withGone.steps, alone.steps);
    // 1.00, 2.00 of shipping and 0.50 of the later cost.
    assert.deepEqual([withGone.sentBackAt, alone.sentBackAt], ["3.5", "3.5"]);
    assert.deepEqual(withGone.afterReceipt, { inStock: "1.50", awaitingReceipt: "0.00", onOrderOnly: "3.50" });
  });

  test("a later delivery with pieces gone carries a cost added before it for the others only", async () => {
    const scope = await setup("gone-after-cost");
    const old = await order(scope, "10", "1");
    await receive(scope, old, "4");
    await lateCost(scope, old, "10");
    await receive(scope, old, "6", { goneQuantity: "2" });
    assert.deepEqual(await held(scope), ["8", "0", "2", "2"]);
    const [cost] = (await detail(scope, old)).additionalCosts;
    assert.deepEqual(cost!.afterReceipt, { inStock: "8.00", awaitingReceipt: "0.00", onOrderOnly: "2.00" });
    await sendBack(scope, old, "8");
    const [issue] = await prisma.inventoryEntry.findMany({ where: { partId: scope.partId, entryType: "ISSUE" } });
    assert.equal(issue!.unitCostPrimary!.toString(), "2");
    await assertConsistent(scope);
  });

  test("an over-delivery spreads the line's cost over the gone pieces too", async () => {
    const scope = await setup("gone-over");
    const old = await order(scope, "10", "1");
    const receipt = await receive(scope, old, "12", { goneQuantity: "3" });
    assert.deepEqual(await held(scope), ["9", "0", "0.8333", "0.8333"]);
    await undo(scope, old, receipt);
    assert.deepEqual(await held(scope), ["0", "10", null, null]);
    await assertConsistent(scope);
  });

  test("in a foreign currency, a line that brings nothing in needs no rate", async () => {
    const scope = await setup("gone-currency");
    const old = await order(scope, "10", "1");
    // Nobody quotes this currency.
    await prisma.purchaseOrder.update({ where: { id: old.orderId }, data: { currency: "XQQ" } });
    const realFetch = globalThis.fetch;
    globalThis.fetch = (async () => {
      throw new Error("provider unavailable");
    }) as typeof fetch;
    try {
      assert.equal(await codeOf(receive(scope, old, "5", { goneQuantity: "4" })), "exchange-rate-unavailable");
      await receive(scope, old, "5", { goneQuantity: "5" });
      await receiveItems({
        workspaceId: scope.workspaceId,
        orderId: old.orderId,
        createdByUserId: scope.userId,
        items: [{ itemId: old.itemId, quantity: "5", goneQuantity: "3", locationId: scope.a }],
        exchangeRate: "4"
      });
    } finally {
      globalThis.fetch = realFetch;
    }
    assert.deepEqual(await held(scope), ["2", "0", "4", "4"]);
    await assertConsistent(scope);
  });

  test("only a divisible part has a fraction gone", async () => {
    const scope = await setup("gone-fraction");
    await receive(scope, await order(scope, "10", "1"), "10", { goneQuantity: "2.5" });
    assert.deepEqual(await held(scope), ["7.5", "0", "1", "1"]);
    await prisma.part.update({ where: { id: scope.twinId }, data: { divisible: false } });
    const whole = await order(scope, "10", "1", { partId: scope.twinId });
    assert.equal(await codeOf(receive(scope, whole, "10", { goneQuantity: "2.5" })), "fractional-quantity-not-allowed");
  });

  test("several lines: each has its own, with two conditions, a free-text line and a part without a cost", async () => {
    const scope = await setup("gone-lines");
    const ref = { workspaceId: scope.workspaceId };
    // Counted in by hand, so without a cost.
    await move(scope, { partId: scope.twinId, entryType: "RECEIPT", quantity: "4", toLocationId: scope.a });
    const { id: orderId } = await createPurchaseOrder({ ...ref, supplierId: scope.supplierId, currency: "EUR", taxRate: "0" });
    const add = async (input: { partId?: string; description?: string }) =>
      (await addOrderItem({ ...ref, orderId, quantity: "10", unitPrice: "3", ...input })).id;
    const [fresh, used, uncosted, text] = [
      await add({ partId: scope.partId }),
      await add({ partId: scope.partId }),
      await add({ partId: scope.twinId }),
      await add({ description: "Cable drum" })
    ];
    await markOrdered({ ...ref, orderId });
    const before = [await stock(scope), await stock(scope, scope.twinId)];
    const receiveAll = (goneOfUncosted: string) =>
      receiveItems({
        ...ref,
        orderId,
        createdByUserId: scope.userId,
        items: [
          { itemId: fresh!, quantity: "10", goneQuantity: "8", locationId: scope.a },
          { itemId: used!, quantity: "10", goneQuantity: "5", locationId: scope.a, condition: "USED" },
          { itemId: uncosted!, quantity: "10", goneQuantity: goneOfUncosted, locationId: scope.b },
          { itemId: text!, quantity: "10", goneQuantity: "10", locationId: null }
        ]
      });
    await receiveAll("10");
    const bought = { orderId, itemId: fresh! };
    assert.equal((await detail(scope, bought)).status, "RECEIVED");
    assert.deepEqual(await held(scope), ["7", "0", "3", "3"]);
    const [balance] = await prisma.partLocationStock.findMany({ where: { partId: scope.partId } });
    assert.deepEqual([balance!.newQuantity.toString(), balance!.usedQuantity.toString()], ["2", "5"]);
    assert.deepEqual(await held(scope, scope.twinId), ["4", "0", null, null], "still nobody knows what they cost");
    await assertConsistent(scope);

    await undo(scope, bought, (await detail(scope, bought)).receipts[0]!.id);
    assert.deepEqual([await stock(scope), await stock(scope, scope.twinId)], before);
    // The first known cost prices the whole stock (#457), also when some of the delivery is gone.
    await receiveAll("9");
    assert.deepEqual(await held(scope, scope.twinId), ["5", "0", "3", "3"]);
    await assertConsistent(scope);
  });
});

describe("undoing and returning when pieces were gone (#789)", () => {
  test("undone, everything is exactly as before; once others were used it is refused", async () => {
    const scope = await setup("gone-undo");
    await receive(scope, await order(scope, "7", "4", { taxRate: "23" }), "7");
    const old = await order(scope, "10", "1.3333", { shipping: "3", taxRate: "8" });
    const before = { order: await detail(scope, old), stock: await stock(scope) };
    const some = await receive(scope, old, "10", { goneQuantity: "7" });
    await undo(scope, old, some);
    const after = await detail(scope, old);
    assert.deepEqual({ ...after, receipts: [], updatedAt: before.order.updatedAt }, before.order);
    assert.deepEqual(await stock(scope), before.stock);
    await assertConsistent(scope);

    const again = await receive(scope, old, "10", { goneQuantity: "7" });
    await move(scope, { entryType: "ISSUE", quantity: "1", fromLocationId: scope.a });
    assert.equal(await codeOf(undo(scope, old, again)), "receipt-pieces-used");
  });

  test("a delivery that brought nothing in can be undone whatever was used since", async () => {
    const scope = await setup("gone-undo-all");
    const first = await order(scope, "20", "4");
    const inStock = await receive(scope, first, "10");
    const gone = await receive(scope, first, "10", { goneQuantity: "10", locationId: null });
    await move(scope, { entryType: "ISSUE", quantity: "3", fromLocationId: scope.a });
    await sendBack(scope, first, "2");
    const before = await held(scope);
    await undo(scope, first, gone);
    const [currentStock, , net, gross] = before;
    assert.deepEqual(await held(scope), [currentStock, "10", net, gross]);
    const { items, status } = await detail(scope, first);
    assert.deepEqual([status, items[0]!.receivedQuantity, items[0]!.goneQuantity], ["ORDERED", "10", "0"]);
    assert.equal(await codeOf(undo(scope, first, inStock)), "receipt-pieces-used");
    await assertConsistent(scope);
  });

  test("an earlier delivery is undone as if the later one with pieces gone had come alone", async () => {
    const scope = await setup("gone-undo-earlier");
    const first = await order(scope, "10", "4");
    const receipt = await receive(scope, first, "10");
    await receive(scope, await order(scope, "10", "1"), "10", { goneQuantity: "7" });
    await receive(scope, await order(scope, "5", "9"), "5", { goneQuantity: "5" });
    await undo(scope, first, receipt);
    assert.deepEqual(await held(scope), ["3", "10", "1", "1"]);
    await assertConsistent(scope);
  });

  test("pieces that are gone cannot be sent back; a replacement can be gone as well", async () => {
    const scope = await setup("gone-return");
    const old = await order(scope, "10", "2");
    await receive(scope, old, "10", { goneQuantity: "7" });
    // More of the part is in stock than the order brought.
    await receive(scope, await order(scope, "10", "2"), "10");
    assert.equal(await codeOf(sendBack(scope, old, "4")), "return-exceeds-received");
    await sendBack(scope, old, "3", true);
    const before = { order: await detail(scope, old), stock: await stock(scope) };
    assert.equal(before.order.status, "ORDERED");

    const replacement = await receive(scope, old, "3", { goneQuantity: "2" });
    assert.deepEqual(await held(scope), ["11", "0", "2", "2"]);
    const { items, status } = await detail(scope, old);
    assert.deepEqual([status, items[0]!.receivedQuantity, items[0]!.returnedQuantity, items[0]!.goneQuantity], ["RECEIVED", "13", "3", "9"]);
    assert.equal(await codeOf(sendBack(scope, old, "2")), "return-exceeds-received");
    await assertConsistent(scope);

    await undo(scope, old, replacement);
    const after = await detail(scope, old);
    assert.deepEqual({ ...after, receipts: before.order.receipts, updatedAt: before.order.updatedAt }, before.order);
    assert.deepEqual(await stock(scope), before.stock);
    await undoSentBack(scope, old, before.order.returns[0]!.id);
    assert.deepEqual(await held(scope), ["13", "0", "2", "2"]);
    await assertConsistent(scope);
  });
});
