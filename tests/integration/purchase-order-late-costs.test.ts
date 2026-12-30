import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { calendarDay, saveManualExchangeRate } from "../../src/server/currency/exchangeRates";
import {
  addAdditionalCost,
  addOrderItem,
  closeOrder,
  createPurchaseOrder,
  deleteAdditionalCost,
  markOrdered,
  receiveItems,
  updateAdditionalCost,
  updatePurchaseOrder
} from "../../src/server/purchase-orders/purchaseOrderMutations";
import { POST as costsRoute } from "../../src/app/api/v1/purchase-orders/[orderId]/additional-costs/route";
import { DELETE as deleteCostRoute } from "../../src/app/api/v1/purchase-orders/[orderId]/additional-costs/[costId]/route";
import { bearer, createTestToken } from "./apiFixtures";
import { prisma } from "./ownerPrisma";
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
  type Bought,
  type Scope
} from "./receiptFixtures";

/**
 * Additional costs that come after the delivery, and in another currency (#714, ADR 0015; the owner,
 * 2026-12-25): they raise the average cost of the pieces still in stock, and the share of the pieces
 * already used stays only on the order.
 */

type CostInput = { currency?: string; taxRate?: string };

const addCost = (scope: Scope, bought: Bought, amount: string, options: CostInput = {}) =>
  addAdditionalCost({ workspaceId: scope.workspaceId, orderId: bought.orderId, label: "Customs", amount, ...options });

const removeCost = (scope: Scope, bought: Bought, costId: string) =>
  deleteAdditionalCost({ workspaceId: scope.workspaceId, orderId: bought.orderId, costId });

const setRate = (scope: Scope, from: string, rate: string) =>
  saveManualExchangeRate({
    workspaceId: scope.workspaceId, userId: scope.userId, from, to: "EUR", day: calendarDay(new Date()), rate
  });

async function average(scope: Scope, partId = scope.partId) {
  const row = await prisma.part.findUniqueOrThrow({ where: { id: partId } });
  return [Number(row.avgNetCostPrimary), Number(row.avgGrossCostPrimary)];
}

async function split(scope: Scope, bought: Bought) {
  const { afterReceipt } = (await detail(scope, bought)).additionalCosts.at(-1)!;
  return afterReceipt && [afterReceipt.inStock, afterReceipt.awaitingReceipt, afterReceipt.onOrderOnly];
}

const takeOut = (scope: Scope, quantity: string) =>
  move(scope, { entryType: "ISSUE", quantity, fromLocationId: scope.a });

describe("a cost added after a receipt (#714)", () => {
  test("raises the average of everything still in stock, and the order's totals", async () => {
    const scope = await setup("late-full");
    const bought = await order(scope, "10", "4");
    await receive(scope, bought, "10");
    await addCost(scope, bought, "5", { taxRate: "20" });
    assert.deepEqual(await average(scope), [4.5, 4.6]);
    assert.deepEqual(await split(scope, bought), ["5.00", "0.00", "0.00"]);
    const { status, totalNetValue, totalGrossValue } = await detail(scope, bought);
    assert.deepEqual([status, totalNetValue, totalGrossValue], ["RECEIVED", "45.00", "46.00"]);
    await assertConsistent(scope);
  });

  test("the share of the pieces used stays only on the order", async () => {
    const scope = await setup("late-used");
    const bought = await order(scope, "10", "4");
    await receive(scope, bought, "10");
    await takeOut(scope, "6");
    await addCost(scope, bought, "5");
    // Four pieces are left, each with its half euro.
    assert.deepEqual(await average(scope), [4.5, 4.5]);
    assert.deepEqual(await split(scope, bought), ["2.00", "0.00", "3.00"]);

    await takeOut(scope, "4");
    const before = await stock(scope);
    await addCost(scope, bought, "5");
    assert.deepEqual(await stock(scope), before);
    assert.deepEqual(await split(scope, bought), ["0.00", "0.00", "5.00"]);
    assert.equal((await detail(scope, bought)).totalNetValue, "50.00");
    await assertConsistent(scope);
  });

  test("other pieces of the part share the raised average", async () => {
    const scope = await setup("late-mixed");
    await receive(scope, await order(scope, "10", "2"), "10");
    const bought = await order(scope, "10", "4");
    await receive(scope, bought, "10");
    await addCost(scope, bought, "10");
    // 10 at 2 and 10 at 4 + 1.
    assert.deepEqual(await average(scope), [3.5, 3.5]);
    // Used pieces are taken to be the other ones as long as there are enough left.
    await takeOut(scope, "10");
    await addCost(scope, bought, "10");
    assert.deepEqual(await average(scope), [4.5, 4.5]);
    assert.deepEqual(await split(scope, bought), ["10.00", "0.00", "0.00"]);
  });

  test("pieces received later carry their share, as if the cost had been there before", async () => {
    const scope = await setup("late-partial");
    const bought = await order(scope, "10", "4");
    await receive(scope, bought, "4");
    await takeOut(scope, "1");
    await addCost(scope, bought, "5");
    assert.deepEqual(await split(scope, bought), ["1.50", "3.00", "0.50"]);
    await receive(scope, bought, "6");
    assert.deepEqual(await average(scope), [4.5, 4.5]);
    assert.deepEqual(await split(scope, bought), ["4.50", "0.00", "0.50"]);
    await assertConsistent(scope);
  });

  test("on an order closed short the share of what never came stays on the order", async () => {
    const scope = await setup("late-closed");
    const bought = await order(scope, "10", "4");
    await receive(scope, bought, "4");
    await closeOrder({ workspaceId: scope.workspaceId, orderId: bought.orderId });
    await addCost(scope, bought, "5");
    assert.deepEqual(await average(scope), [4.5, 4.5]);
    assert.deepEqual(await split(scope, bought), ["2.00", "0.00", "3.00"]);
    assert.equal((await detail(scope, bought)).status, "CLOSED");
  });

  test("over an over-delivery the pieces received share what the ordered ones carry", async () => {
    const scope = await setup("late-over");
    const bought = await order(scope, "10", "4");
    await receive(scope, bought, "20");
    assert.deepEqual(await average(scope), [2, 2]);
    await addCost(scope, bought, "10");
    assert.deepEqual(await average(scope), [2.5, 2.5]);
    assert.deepEqual(await split(scope, bought), ["10.00", "0.00", "0.00"]);
  });

  test("is spread over the lines by their value; a free-text line's share stays on the order", async () => {
    const scope = await setup("late-lines");
    const ref = { workspaceId: scope.workspaceId };
    const created = await createPurchaseOrder({ ...ref, supplierId: scope.supplierId, currency: "EUR", taxRate: "0" });
    const line = (input: { partId?: string; description?: string }, quantity: string, unitPrice: string) =>
      addOrderItem({ ...ref, orderId: created.id, ...input, quantity, unitPrice });
    const items = [
      await line({ partId: scope.partId }, "10", "2"),
      await line({ partId: scope.twinId }, "10", "6"),
      await line({ description: "Cable" }, "1", "20")
    ];
    await markOrdered({ ...ref, orderId: created.id });
    await receiveItems({
      ...ref,
      orderId: created.id,
      createdByUserId: scope.userId,
      items: items.map((item) => ({ itemId: item.id, quantity: item === items[2] ? "1" : "10", locationId: scope.a }))
    });
    const bought = { orderId: created.id, itemId: items[0].id };
    await addCost(scope, bought, "10");
    assert.deepEqual([(await average(scope))[0], (await average(scope, scope.twinId))[0]], [2.2, 6.6]);
    assert.deepEqual(await split(scope, bought), ["8.00", "0.00", "2.00"]);
    await assertConsistent(scope);
  });

  test("reaches the condition the pieces are in, also when it was changed since", async () => {
    const scope = await setup("late-condition");
    await receive(scope, await order(scope, "10", "1"), "10", { condition: "SALVAGED" });
    const bought = await order(scope, "10", "4");
    await receive(scope, bought, "10");
    await move(scope, {
      entryType: "TRANSFER", quantity: "4", condition: "NEW", toCondition: "USED", fromLocationId: scope.a, toLocationId: scope.a
    });
    await addCost(scope, bought, "10");
    const costs = await prisma.partConditionCost.findMany({ where: { partId: scope.partId } });
    const of = (condition: string) => Number(costs.find((row) => row.condition === condition)?.avgNetCostPrimary);
    assert.deepEqual([of("NEW"), of("USED"), of("SALVAGED")], [5, 5, 1]);
    // Six new pieces used: the others of the delivery are the used ones, never the salvaged.
    await move(scope, { entryType: "ISSUE", quantity: "6", condition: "NEW", fromLocationId: scope.a });
    await addCost(scope, bought, "10");
    assert.deepEqual(await split(scope, bought), ["4.00", "0.00", "6.00"]);
  });

  test("returned pieces carry nothing, and pieces returned afterwards leave with their share", async () => {
    const scope = await setup("late-return");
    await receive(scope, await order(scope, "10", "2"), "10");
    const bought = await order(scope, "10", "4");
    await receive(scope, bought, "10");
    await sendBack(scope, bought, "5");
    await addCost(scope, bought, "10");
    assert.deepEqual(await split(scope, bought), ["5.00", "0.00", "5.00"]);
    await sendBack(scope, bought, "5");
    // The other order's ten are what they were.
    assert.deepEqual(await average(scope), [2, 2]);
    await assertConsistent(scope);
  });
});

describe("a cost after a receipt and pieces sent back (#736)", () => {
  const net = async (scope: Scope) => (await average(scope))[0];
  /** What the last return left stock at, net and gross. */
  const leftAt = async (scope: Scope) => {
    const row = await prisma.inventoryEntry.findFirstOrThrow({
      where: { partId: scope.partId, purchaseOrderReturnId: { not: null } },
      orderBy: { createdAt: "desc" }
    });
    return [Number(row.unitCostPrimary), Number(row.unitGrossCostPrimary)];
  };

  test("pieces used before the cost do not thin out the share of those that go back", async () => {
    const scope = await setup("late-return-used");
    const bought = await order(scope, "10", "4");
    await receive(scope, bought, "10");
    await takeOut(scope, "6");
    await addCost(scope, bought, "5", { taxRate: "20" });
    await receive(scope, await order(scope, "4", "4.5"), "4");
    await sendBack(scope, bought, "4");
    assert.deepEqual(await leftAt(scope), [4.5, 4.6]);
    assert.deepEqual(await average(scope), [4.5, 4.5]);
    await assertConsistent(scope);
  });

  test("the same in two returns, with a cost before and one after the first of them", async () => {
    const scope = await setup("late-return-twice");
    await receive(scope, await order(scope, "10", "2"), "10", { locationId: scope.b });
    const bought = await order(scope, "10", "4");
    await receive(scope, bought, "10");
    await takeOut(scope, "4");
    // The part still has as many pieces as the order brought, so all ten count as in stock.
    await addCost(scope, bought, "5");
    await sendBack(scope, bought, "2");
    assert.deepEqual(await leftAt(scope), [4.5, 4.5]);
    await addCost(scope, bought, "10");
    await sendBack(scope, bought, "4");
    assert.deepEqual(await leftAt(scope), [5.5, 5.5]);
    await assertConsistent(scope);
  });

  test("more pieces go back than carry the cost: they take all of it and no more", async () => {
    const scope = await setup("late-return-more");
    const bought = await order(scope, "10", "4");
    await receive(scope, bought, "10");
    await takeOut(scope, "6");
    await addCost(scope, bought, "5");
    await receive(scope, await order(scope, "6", "4"), "6");
    // Four with half a euro each among ten pieces at 4.
    await sendBack(scope, bought, "5");
    assert.deepEqual(await leftAt(scope), [4.4, 4.4]);
    assert.equal(await net(scope), 4);
    await sendBack(scope, bought, "1");
    assert.deepEqual(await leftAt(scope), [4, 4]);
  });

  test("a delivery that came after the cost brought its share along: every piece goes back with one", async () => {
    const scope = await setup("late-return-later-delivery");
    const bought = await order(scope, "10", "4");
    await receive(scope, bought, "4");
    await takeOut(scope, "3");
    await addCost(scope, bought, "5");
    await receive(scope, bought, "6");
    await sendBack(scope, bought, "1");
    assert.deepEqual(await leftAt(scope), [4.5, 4.5]);
    await sendBack(scope, bought, "5");
    assert.deepEqual(await leftAt(scope), [4.5, 4.5]);
    assert.equal(await net(scope), 4.5);
  });

  test("a cost, a return and its replacement end at the same average in every order", async () => {
    const steps = {
      cost: (scope: Scope, bought: Bought) => addCost(scope, bought, "5"),
      back: (scope: Scope, bought: Bought) => sendBack(scope, bought, "2", true),
      replacement: (scope: Scope, bought: Bought) => receive(scope, bought, "2")
    };
    for (const entries of [["back", "cost", "replacement"], ["back", "replacement", "cost"], ["cost", "back", "replacement"]] as const) {
      const scope = await setup("late-replacement");
      const bought = await order(scope, "10", "4");
      await receive(scope, bought, "10");
      for (const entry of entries) await steps[entry](scope, bought);
      const label = entries.join(", ");
      assert.deepEqual(await average(scope), [4.5, 4.5], label);
      assert.deepEqual(await split(scope, bought), ["5.00", "0.00", "0.00"], label);
      // The replacement carries its share like any other piece.
      await sendBack(scope, bought, "10");
      assert.deepEqual(await leftAt(scope), [4.5, 4.5], label);
      await assertConsistent(scope);
    }
  });

  test("the order shows the share of an awaited replacement as still to come, until it is given up", async () => {
    const scope = await setup("late-replacement-split");
    const bought = await order(scope, "10", "4");
    await receive(scope, bought, "10");
    await sendBack(scope, bought, "3", true);
    await receive(scope, bought, "1");
    await addCost(scope, bought, "5");
    assert.deepEqual(await split(scope, bought), ["4.00", "1.00", "0.00"]);
    await receive(scope, bought, "1");
    assert.deepEqual(await split(scope, bought), ["4.50", "0.50", "0.00"]);
    assert.deepEqual(await average(scope), [4.5, 4.5]);
    await closeOrder({ workspaceId: scope.workspaceId, orderId: bought.orderId });
    assert.deepEqual(await split(scope, bought), ["4.50", "0.00", "0.50"]);
  });

  test("a replacement that comes with extra pieces shares its cost with them", async () => {
    const scope = await setup("late-replacement-over");
    const bought = await order(scope, "10", "4");
    await receive(scope, bought, "10");
    await sendBack(scope, bought, "2", true);
    await addCost(scope, bought, "5");
    await receive(scope, bought, "5");
    // 13 pieces for the 45.00 the order cost.
    assert.equal(await net(scope), 3.4615);
    assert.deepEqual(await split(scope, bought), ["5.00", "0.00", "0.00"]);
    await sendBack(scope, bought, "13");
    assert.deepEqual(await leftAt(scope), [3.4615, 3.4615]);
  });

  test("the pieces of an over-delivery: the replacement carries what each of them does", async () => {
    const scope = await setup("late-replacement-spread");
    const bought = await order(scope, "10", "4");
    await receive(scope, bought, "20");
    await sendBack(scope, bought, "4", true);
    await addCost(scope, bought, "10");
    assert.deepEqual(await split(scope, bought), ["8.00", "2.00", "0.00"]);
    await receive(scope, bought, "4");
    assert.deepEqual(await average(scope), [2.5, 2.5]);
    assert.deepEqual(await split(scope, bought), ["10.00", "0.00", "0.00"]);
  });

  test("on an order in a foreign currency the replacement carries the cost at the cost's own rate", async () => {
    const scope = await setup("late-replacement-currency");
    await setRate(scope, "XTS", "0.5");
    const bought = await order(scope, "10", "4", { currency: "XTS" });
    await receive(scope, bought, "10");
    await sendBack(scope, bought, "2", true);
    await setRate(scope, "XTS", "0.8");
    await addCost(scope, bought, "10");
    await receive(scope, bought, "2");
    // 4 XTS at 0.5, and 1 XTS at 0.8.
    assert.deepEqual(await average(scope), [2.8, 2.8]);
    const row = await prisma.inventoryEntry.findFirstOrThrow({ where: { partId: scope.partId }, orderBy: { createdAt: "desc" } });
    assert.deepEqual([Number(row.unitCost), row.costCurrency], [5, "XTS"]);
  });

  test("undoing the replacement and removing the cost restore the averages exactly", async () => {
    const scope = await setup("late-replacement-undo");
    await receive(scope, await order(scope, "3", "1.1111"), "3");
    const bought = await order(scope, "7", "2.7");
    await receive(scope, bought, "7");
    await sendBack(scope, bought, "2", true);
    const withoutCost = await stock(scope);
    const cost = await addCost(scope, bought, "3.33");
    const withCost = [await stock(scope), await split(scope, bought)];
    const replacement = await receive(scope, bought, "2");
    await assert.rejects(removeCost(scope, bought, cost.id), /cost-followed-by-receipt/);
    await undo(scope, bought, replacement);
    assert.deepEqual([await stock(scope), await split(scope, bought)], withCost);
    await removeCost(scope, bought, cost.id);
    assert.deepEqual(await stock(scope), withoutCost);
    await assertConsistent(scope);
  });

  test("a replacement received before #736 carried nothing, and the order says so", async () => {
    const scope = await setup("late-replacement-before");
    const bought = await order(scope, "10", "4");
    await receive(scope, bought, "10");
    await sendBack(scope, bought, "2", true);
    await addCost(scope, bought, "5");
    await receive(scope, bought, "2");
    const { id } = await prisma.inventoryEntry.findFirstOrThrow({ where: { partId: scope.partId }, orderBy: { createdAt: "desc" } });
    await prisma.inventoryEntry.update({ where: { id }, data: { unitCost: 4, unitCostPrimary: 4, unitGrossCostPrimary: 4 } });
    await prisma.part.update({ where: { id: scope.partId }, data: { avgNetCostPrimary: 4.4, avgGrossCostPrimary: 4.4 } });
    await prisma.partConditionCost.updateMany({
      where: { partId: scope.partId },
      data: { avgNetCostPrimary: 4.4, avgGrossCostPrimary: 4.4 }
    });
    assert.deepEqual(await split(scope, bought), ["4.00", "0.00", "1.00"]);
    // All ten together leave with exactly what is on them.
    await sendBack(scope, bought, "10");
    assert.deepEqual(await leftAt(scope), [4.4, 4.4]);
  });
});

describe("costs in another currency (#714)", () => {
  test("before a receipt: kept at their own day's rate, whatever the receipt's is", async () => {
    const scope = await setup("cost-currency");
    await setRate(scope, "XTS", "0.5");
    const ref = { workspaceId: scope.workspaceId };
    const created = await createPurchaseOrder({ ...ref, supplierId: scope.supplierId, currency: "EUR", taxRate: "0" });
    const item = await addOrderItem({ ...ref, orderId: created.id, partId: scope.partId, quantity: "10", unitPrice: "4" });
    const bought = { orderId: created.id, itemId: item.id };
    const cost = await addCost(scope, bought, "20", { currency: "XTS" });
    const read = async () => (await detail(scope, bought)).additionalCosts[0];
    assert.deepEqual(
      [(await read()).amount, (await read()).amountPrimary, (await read()).entered, (await read()).exchangeRate?.rate],
      ["10.00", "10.00", { currency: "XTS", amount: "20.00", grossAmount: "20.00" }, "0.5"]
    );
    await setRate(scope, "XTS", "0.9");
    await updateAdditionalCost({ ...ref, orderId: created.id, costId: cost.id, label: "Duty", amount: "30" });
    assert.deepEqual([(await read()).label, (await read()).amount, (await read()).entered?.amount], ["Duty", "15.00", "30.00"]);
    await updatePurchaseOrder({ ...ref, orderId: created.id, taxRate: "20" });
    assert.deepEqual([(await read()).grossAmount, (await read()).entered?.grossAmount], ["18.00", "36.00"]);
    await markOrdered({ ...ref, orderId: created.id });
    assert.equal((await read()).amountPrimary, "15.00");
    await receive(scope, bought, "10");
    assert.deepEqual(await average(scope), [5.5, 6.6]);
    await assertConsistent(scope);
  });

  test("on an order in a foreign currency, in the primary and in a third one, before and after a receipt", async () => {
    const scope = await setup("cost-currencies");
    await setRate(scope, "XTS", "0.5");
    await setRate(scope, "XXX", "2");
    const ref = { workspaceId: scope.workspaceId };
    const created = await createPurchaseOrder({ ...ref, supplierId: scope.supplierId, currency: "XTS", taxRate: "0" });
    const item = await addOrderItem({ ...ref, orderId: created.id, partId: scope.partId, quantity: "10", unitPrice: "4" });
    const bought = { orderId: created.id, itemId: item.id };
    await addCost(scope, bought, "5", { currency: "EUR" });
    await markOrdered({ ...ref, orderId: created.id });
    // 4 XTS are 2 EUR, and half a euro of the cost, which no rate touches.
    await receive(scope, bought, "5");
    assert.deepEqual(await average(scope), [2.5, 2.5]);

    await addCost(scope, bought, "5", { currency: "XXX" });
    assert.deepEqual(await average(scope), [3.5, 3.5]);
    await addCost(scope, bought, "10");
    assert.deepEqual(await average(scope), [4, 4]);
    const costs = (await detail(scope, bought)).additionalCosts;
    assert.deepEqual(costs.map((cost) => [cost.amount, cost.amountPrimary]), [["10.00", "5.00"], ["20.00", "10.00"], ["10.00", "5.00"]]);
    await receive(scope, bought, "5");
    assert.deepEqual(await average(scope), [4, 4]);
    const { totalNetValue, totalNetValuePrimary } = await detail(scope, bought);
    assert.deepEqual([totalNetValue, totalNetValuePrimary], ["80.00", "40.00"]);
    await assertConsistent(scope);
  });

  test("without a rate it is refused, and nothing is added", async () => {
    const scope = await setup("cost-no-rate");
    const bought = await order(scope, "10", "4");
    await assert.rejects(addCost(scope, bought, "5", { currency: "XTS" }), /exchange-rate-unavailable/);
    await receive(scope, bought, "10");
    const before = [await stock(scope), await detail(scope, bought)];
    await assert.rejects(addCost(scope, bought, "5", { currency: "XTS" }), /exchange-rate-unavailable/);
    await assert.rejects(addCost(scope, bought, "5", { currency: "usd" }), /invalid-currency/);
    assert.deepEqual([await stock(scope), await detail(scope, bought)], before);
  });
});

describe("removing a cost added after a receipt (#714)", () => {
  test("puts the averages back exactly, also with other deliveries and costs in between", async () => {
    const scope = await setup("late-remove");
    await receive(scope, await order(scope, "3", "1.1111"), "3");
    const bought = await order(scope, "7", "2.7");
    await receive(scope, bought, "7");
    const before = await stock(scope);
    const cost = await addCost(scope, bought, "3.33");
    assert.notDeepEqual(await stock(scope), before);
    await removeCost(scope, bought, cost.id);
    assert.deepEqual(await stock(scope), before);

    // The same with another order's delivery and its own late cost afterwards, against a twin.
    const again = await addCost(scope, bought, "3.33");
    const other = await order(scope, "11", "5.1234");
    await receive(scope, other, "11");
    const kept = await addCost(scope, other, "7.77");
    await removeCost(scope, bought, again.id);
    const after = await stock(scope);

    const twin = { ...scope, partId: scope.twinId };
    await receive(twin, await order(twin, "3", "1.1111"), "3");
    await receive(twin, await order(twin, "7", "2.7"), "7");
    const twinOther = await order(twin, "11", "5.1234");
    await receive(twin, twinOther, "11");
    await addCost(twin, twinOther, "7.77");
    assert.deepEqual(after, await stock(twin));

    await removeCost(scope, other, kept.id);
    assert.equal((await detail(scope, other)).additionalCosts.length, 0);
    assert.equal((await detail(scope, other)).totalNetValue, "56.36");
    await assertConsistent(scope);
  });

  test("is refused once pieces were used or more was received, and nothing changes", async () => {
    const scope = await setup("late-remove-refused");
    const bought = await order(scope, "10", "4");
    await receive(scope, bought, "4");
    const cost = await addCost(scope, bought, "5");
    const second = await receive(scope, bought, "6");
    const refused = async (code: RegExp) => {
      const before = [await stock(scope), await detail(scope, bought)];
      await assert.rejects(removeCost(scope, bought, cost.id), code);
      assert.deepEqual([await stock(scope), await detail(scope, bought)], before);
    };
    await refused(/cost-followed-by-receipt/);
    await undo(scope, bought, second);
    await takeOut(scope, "1");
    await refused(/cost-pieces-used/);
  });

  test("a cost entered before the receipt stays locked, and a later one is not edited", async () => {
    const scope = await setup("late-locked");
    const bought = await order(scope, "10", "4", { shipping: "5" });
    await receive(scope, bought, "10");
    const early = (await detail(scope, bought)).additionalCosts[0].id;
    const late = await addCost(scope, bought, "5");
    const edit = (costId: string) =>
      updateAdditionalCost({ workspaceId: scope.workspaceId, orderId: bought.orderId, costId, label: "X", amount: "1" });
    for (const attempt of [() => removeCost(scope, bought, early), () => edit(early), () => edit(late.id)]) {
      await assert.rejects(attempt(), /additional-costs-locked-after-receive/);
    }
  });
});

describe("with undoing a receipt (#713)", () => {
  test("the later cost is removed first, then the receipt can go", async () => {
    const scope = await setup("late-undo");
    await receive(scope, await order(scope, "3", "1.7"), "3");
    const bought = await order(scope, "10", "4");
    const before = await stock(scope);
    const receiptId = await receive(scope, bought, "10");
    const cost = await addCost(scope, bought, "5");
    await assert.rejects(undo(scope, bought, receiptId), /receipt-followed-by-cost/);
    await removeCost(scope, bought, cost.id);
    await undo(scope, bought, receiptId);
    assert.deepEqual(await stock(scope), before);
    await assertConsistent(scope);
  });

  test("another order's later cost keeps what it would have put on stock without the receipt", async () => {
    const scope = await setup("late-undo-other");
    const history = async (partId: string, withMistake: boolean) => {
      const own = { ...scope, partId };
      const first = await order(own, "10", "3.3333");
      await receive(own, first, "10");
      await takeOut(own, "5");
      const wrong = await order(own, "20", "9.99");
      const receiptId = withMistake ? await receive(own, wrong, "20") : null;
      await addCost(own, first, "7");
      await receive(own, await order(own, "3", "2.2"), "3");
      if (receiptId) await undo(own, wrong, receiptId);
      return { stock: await stock(own), split: await split(own, first) };
    };
    const undone = await history(scope.partId, true);
    assert.deepEqual(undone, await history(scope.twinId, false));
    assert.deepEqual(undone.split, ["3.50", "0.00", "3.50"]);
    await assertConsistent(scope);
  });
});

test("a cost and a receipt of one order at once: whichever is first, each piece carries its share once (#714)", async () => {
  for (let round = 0; round < 6; round += 1) {
    const scope = await setup(`late-race-${round}`);
    const bought = await order(scope, "10", "4");
    await receive(scope, bought, "5");
    const results = await Promise.allSettled([addCost(scope, bought, "5"), receive(scope, bought, "5")]);
    assert.deepEqual(results.map((result) => result.status), ["fulfilled", "fulfilled"]);
    assert.deepEqual(await average(scope), [4.5, 4.5]);
    assert.deepEqual(await split(scope, bought), ["5.00", "0.00", "0.00"]);
    await assertConsistent(scope);
  }
});

test("REST: a cost in another currency after the receipt, and its removal (#714)", async () => {
  const scope = await setup("late-rest");
  await setRate(scope, "XTS", "0.5");
  const bought = await order(scope, "10", "4");
  await receive(scope, bought, "10");
  const token = await createTestToken(scope.userId, scope.workspaceId, { access: "read-write" });
  const headers = { ...bearer(token.value), "content-type": "application/json" };
  const base = `http://localhost/api/v1/purchase-orders/${bought.orderId}/additional-costs`;
  const created = await costsRoute(
    new Request(base, { method: "POST", headers, body: JSON.stringify({ label: "Customs", amount: "10", currency: "XTS" }) }),
    { params: Promise.resolve({ orderId: bought.orderId }) }
  );
  assert.ok(created.ok, String(created.status));
  const { costId, purchaseOrder } = (await created.json()) as {
    costId: string;
    purchaseOrder: { additionalCosts: Array<Record<string, unknown>> };
  };
  assert.deepEqual(purchaseOrder.additionalCosts[0].afterReceipt, { inStock: "5.00", awaitingReceipt: "0.00", onOrderOnly: "0.00" });
  const remove = () =>
    deleteCostRoute(new Request(`${base}/${costId}`, { method: "DELETE", headers }), {
      params: Promise.resolve({ orderId: bought.orderId, costId })
    });
  await takeOut(scope, "1");
  const refused = await remove();
  assert.equal(refused.status, 409);
  const body = JSON.stringify(await refused.json());
  assert.ok(body.includes("cost-pieces-used") && body.includes(scope.partName), body);
});
