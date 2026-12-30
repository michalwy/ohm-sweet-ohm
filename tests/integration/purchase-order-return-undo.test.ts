import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { Prisma } from "../../src/generated/prisma/client";
import type { StockCondition } from "../../src/lib/stockConditions";
import { calendarDay, saveManualExchangeRate } from "../../src/server/currency/exchangeRates";
import { getPartInventoryHistory } from "../../src/server/inventory/entryMutations";
import { getStockValueReport } from "../../src/server/inventory/stockValue";
import {
  addAdditionalCost,
  addOrderItem,
  closeOrder,
  createPurchaseOrder,
  deleteAdditionalCost,
  deletePurchaseOrder,
  markOrdered,
  receiveItems,
  revertOrderToDraft
} from "../../src/server/purchase-orders/purchaseOrderMutations";
import { returnItem } from "../../src/server/purchase-orders/purchaseOrderReturns";
import { POST as mcpPost } from "../../src/app/api/mcp/route";
import { POST as undoRoute } from "../../src/app/api/v1/purchase-orders/[orderId]/returns/[returnId]/undo/route";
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
  undoSentBack,
  type Bought,
  type Scope
} from "./receiptFixtures";

/**
 * Undoing a return recorded by mistake (#748, ADR 0050; the owner, 2026-12-30): as long as nothing
 * followed it, the stock, the averages and the order go back to what they would be without it; else it
 * is refused with a reason, and nothing changes.
 */

const close = (scope: Scope, bought: Bought) => closeOrder({ workspaceId: scope.workspaceId, orderId: bought.orderId });

const addCost = (scope: Scope, bought: Bought, amount: string) =>
  addAdditionalCost({ workspaceId: scope.workspaceId, orderId: bought.orderId, label: "Customs", amount });

/** What the order's rows hold, also what the screen does not show; undone returns left out. */
async function record({ orderId }: Bought) {
  const { status, receivedAt, items } = await prisma.purchaseOrder.findUniqueOrThrow({
    where: { id: orderId },
    select: {
      status: true,
      receivedAt: true,
      items: {
        orderBy: { id: "asc" },
        select: {
          receivedQuantity: true,
          undeliveredQuantity: true,
          returns: {
            where: { undoneAt: null },
            orderBy: { id: "asc" },
            select: { id: true, awaitedQuantity: true, replacedQuantity: true, givenUpQuantity: true }
          }
        }
      }
    }
  });
  return JSON.parse(JSON.stringify({ status, receivedAt, items })) as unknown;
}

/** The part and the order, without returns that were undone. */
async function world(scope: Scope, bought: Bought) {
  const { returns, ...rest } = await detail(scope, bought);
  return {
    stock: await stock(scope),
    order: { ...rest, returns: returns.filter((row) => row.undoneAt === null), updatedAt: null },
    record: await record(bought)
  };
}

const everything = async (scope: Scope, bought: Bought) => ({
  ...(await world(scope, bought)),
  returns: (await detail(scope, bought)).returns,
  movements: await prisma.inventoryEntry.count({ where: { workspaceId: scope.workspaceId } })
});

type ReturnOptions = { replacement?: boolean; condition?: StockCondition; locationId?: string | null };

const giveBack = async (scope: Scope, bought: Bought, quantity: string, options: ReturnOptions = {}) =>
  (
    await returnItem({
      workspaceId: scope.workspaceId,
      orderId: bought.orderId,
      itemId: bought.itemId,
      createdByUserId: scope.userId,
      quantity,
      locationId: scope.a,
      ...options
    })
  ).returnId;

/** Returns and undoes, for money and for a replacement, and everything reads as before. */
async function assertUndoRestores(scope: Scope, bought: Bought, quantity: string, options: ReturnOptions = {}) {
  for (const replacement of [false, true]) {
    const before = await world(scope, bought);
    const returnId = await giveBack(scope, bought, quantity, { ...options, replacement });
    assert.notDeepEqual(await world(scope, bought), before);
    await undoSentBack(scope, bought, returnId);
    assert.deepEqual(await world(scope, bought), before, `replacement: ${replacement}`);
    await assertConsistent(scope);
  }
}

/** Refused with `code` and `details`, and nothing changes. */
async function assertRefused(
  scope: Scope,
  bought: Bought,
  returnId: string,
  code: string,
  details?: Record<string, string>
) {
  const before = await everything(scope, bought);
  await assert.rejects(undoSentBack(scope, bought, returnId), (error: Error & { details?: unknown }) => {
    assert.equal(error.message, code);
    if (details) assert.deepEqual({ ...(error.details as object) }, details);
    return true;
  });
  assert.deepEqual(await everything(scope, bought), before);
}

describe("undoing a return puts everything back (#748)", () => {
  test("the value of the stock: 10 at 4.00 and 10 at 8.00, the second ten returned by mistake", async () => {
    const scope = await setup("unreturn-value");
    await receive(scope, await order(scope, "10", "4"), "10");
    const bought = await order(scope, "10", "8");
    await receive(scope, bought, "10");
    const value = async () => {
      const { avgNetCostPrimary, currentStock } = await prisma.part.findUniqueOrThrow({ where: { id: scope.partId } });
      const { totalValue } = await getStockValueReport({ workspaceId: scope.workspaceId, includeParts: false });
      return [avgNetCostPrimary?.toFixed(2), currentStock.toFixed(), Number(totalValue)];
    };
    assert.deepEqual(await value(), ["6.00", "20", 120]);
    const { returnId } = await sendBack(scope, bought, "10");
    assert.deepEqual(await value(), ["4.00", "10", 40]);
    await undoSentBack(scope, bought, returnId);
    assert.deepEqual(await value(), ["6.00", "20", 120]);
    await assertUndoRestores(scope, bought, "10");
  });

  test("on an order still waiting for the rest, received in full, and closed short", async () => {
    const scope = await setup("unreturn-states");
    await receive(scope, await order(scope, "3", "1.1111"), "3");
    const bought = await order(scope, "9", "7.7777", { shipping: "4", taxRate: "23" });
    await receive(scope, bought, "5");
    await assertUndoRestores(scope, bought, "2");
    await close(scope, bought);
    await assertUndoRestores(scope, bought, "2");
    const full = await order(scope, "7", "9.13");
    await receive(scope, full, "7");
    await assertUndoRestores(scope, full, "7");
  });

  test("the last pieces of the part, and pieces dearer than all that is left", async () => {
    const scope = await setup("unreturn-last");
    const bought = await order(scope, "5", "2.3456");
    await receive(scope, bought, "5");
    await assertUndoRestores(scope, bought, "5");
    await move(scope, { entryType: "ISSUE", quantity: "4", fromLocationId: scope.a });
    await receive(scope, await order(scope, "3", "0.1"), "3");
    await assertUndoRestores(scope, bought, "2");
  });

  test("pieces changed to another condition since they came, at another location", async () => {
    const scope = await setup("unreturn-condition");
    await receive(scope, await order(scope, "4", "3"), "4", { condition: "USED" });
    const bought = await order(scope, "6", "8");
    await receive(scope, bought, "6", { locationId: scope.b });
    await move(scope, {
      entryType: "TRANSFER", quantity: "3", fromLocationId: scope.b, condition: "NEW", toCondition: "USED"
    });
    await assertUndoRestores(scope, bought, "2", { locationId: scope.b, condition: "USED" });
  });

  test("an order in a foreign currency, without asking for a rate", async () => {
    const scope = await setup("unreturn-currency");
    await receive(scope, await order(scope, "2", "4"), "2");
    await saveManualExchangeRate({
      workspaceId: scope.workspaceId, userId: scope.userId, from: "XTS", to: "EUR", day: calendarDay(new Date()), rate: "0.9"
    });
    const bought = await order(scope, "10", "10", { currency: "XTS", shipping: "7" });
    await receive(scope, bought, "10");
    const before = await stock(scope);
    const returnId = await giveBack(scope, bought, "3");
    await prisma.workspaceExchangeRate.deleteMany({ where: { workspaceId: scope.workspaceId } });
    await undoSentBack(scope, bought, returnId);
    assert.deepEqual(await stock(scope), before);
    await assertConsistent(scope);
  });

  test("a line without a price, and a free-text line", async () => {
    const scope = await setup("unreturn-plain");
    const unpriced = await order(scope, "5", null);
    await receive(scope, unpriced, "5");
    await assertUndoRestores(scope, unpriced, "2");
    const text = await order(scope, "2", "5", { partId: null });
    await receive(scope, text, "2");
    await assertUndoRestores(scope, text, "1", { locationId: null });
  });

  test("a cost added after the delivery goes back onto the pieces, and can be removed as before", async () => {
    const scope = await setup("unreturn-late-cost");
    const bought = await order(scope, "10", "4");
    await receive(scope, bought, "10");
    await move(scope, { entryType: "ISSUE", quantity: "6", fromLocationId: scope.a });
    await addCost(scope, bought, "5");
    await receive(scope, await order(scope, "4", "4.5"), "4");
    await assertUndoRestores(scope, bought, "4");
    // What goes back afterwards leaves at the same as if the undone returns had never been.
    await giveBack(scope, bought, "4");
    const { avgNetCostPrimary } = await prisma.part.findUniqueOrThrow({ where: { id: scope.partId } });
    assert.equal(avgNetCostPrimary?.toFixed(4), "4.5000");

    const other = await setup("unreturn-late-cost-gone");
    const again = await order(other, "10", "4");
    await receive(other, again, "10");
    const before = await world(other, again);
    const late = await addCost(other, again, "5");
    await undoSentBack(other, again, await giveBack(other, again, "3"));
    await deleteAdditionalCost({ workspaceId: other.workspaceId, orderId: again.orderId, costId: late.id });
    assert.deepEqual(await world(other, again), before);
  });

  test("the receipt behind it can be undone again, and then the order is as free as a new one", async () => {
    const scope = await setup("unreturn-receipt");
    const bought = await order(scope, "5", "2");
    const before = await stock(scope);
    const receiptId = await receive(scope, bought, "5");
    const returnId = await giveBack(scope, bought, "2", { replacement: true });
    await assert.rejects(undo(scope, bought, receiptId), /receipt-pieces-used/);
    await undoSentBack(scope, bought, returnId);
    await undo(scope, bought, receiptId);
    assert.deepEqual(await stock(scope), before);
    await assertConsistent(scope);
    const ref = { workspaceId: scope.workspaceId, orderId: bought.orderId };
    await revertOrderToDraft(ref);
    await deletePurchaseOrder(ref);
    await assertConsistent(scope);
    await receive(scope, await order(scope, "1", "3"), "1");
  });

  test("the pieces can be returned again, up to all that was received", async () => {
    const scope = await setup("unreturn-again");
    const bought = await order(scope, "5", "2");
    await receive(scope, bought, "5");
    await undoSentBack(scope, bought, await giveBack(scope, bought, "5"));
    await giveBack(scope, bought, "5", { replacement: true });
    assert.equal((await detail(scope, bought)).items[0].returnedQuantity, "5");
    await receive(scope, bought, "5");
    await assertConsistent(scope);
  });
});

describe("the order around an undone return (#748)", () => {
  /** An order of 10 for each of `count` lines, all received. */
  async function lines(scope: Scope, count: number, received = "10") {
    const ref = { workspaceId: scope.workspaceId };
    const { id: orderId } = await createPurchaseOrder({ ...ref, supplierId: scope.supplierId, currency: "EUR" });
    const bought: Bought[] = [];
    for (let line = 0; line < count; line += 1) {
      const partId = line === 0 ? scope.partId : line === 1 ? scope.twinId : undefined;
      const item = await addOrderItem({
        ...ref, orderId, ...(partId ? { partId } : { description: `Line ${line}` }), quantity: "10", unitPrice: "2"
      });
      bought.push({ orderId, itemId: item.id });
    }
    await markOrdered({ ...ref, orderId });
    await receiveItems({
      ...ref, orderId, createdByUserId: scope.userId,
      items: bought.map(({ itemId }) => ({ itemId, quantity: received, locationId: scope.a }))
    });
    return bought;
  }

  test("closed since: a received order is received again, one closed with other pieces missing stays closed", async () => {
    const scope = await setup("unreturn-closed");
    const [first] = await lines(scope, 2);
    const before = await world(scope, first);
    const returnId = await giveBack(scope, first, "2", { replacement: true });
    await close(scope, first);
    await undoSentBack(scope, first, returnId);
    assert.deepEqual(await world(scope, first), before);

    const [short] = await lines(scope, 2, "6");
    const mistake = await giveBack(scope, short, "2", { replacement: true });
    await close(scope, short);
    const closed = await world(scope, short);
    await undoSentBack(scope, short, mistake);
    const after = await world(scope, short);
    assert.equal(after.order.status, "CLOSED");
    assert.equal(after.order.items[0].returnedQuantity, "0");
    assert.deepEqual((after.record as { receivedAt: string }).receivedAt, (closed.record as { receivedAt: string }).receivedAt);
    await assertConsistent(scope);
  });

  test("replacements an earlier closing gave up, and pieces it dropped, stay as they were", async () => {
    const scope = await setup("unreturn-given-up");
    const [first] = await lines(scope, 2, "8");
    await giveBack(scope, first, "3", { replacement: true });
    await close(scope, first);
    await assertUndoRestores(scope, first, "1");
  });

  test("everything else came since: the order is finished with its last delivery", async () => {
    const scope = await setup("unreturn-rest-came");
    const [first, second] = await lines(scope, 2, "8");
    await receive(scope, first, "2");
    const returnId = await giveBack(scope, first, "1", { replacement: true });
    const lastId = await receive(scope, second, "2");
    assert.equal((await detail(scope, first)).status, "ORDERED");
    await undoSentBack(scope, first, returnId);
    const last = await prisma.purchaseOrderReceipt.findUniqueOrThrow({ where: { id: lastId } });
    const { status, receivedAt } = await prisma.purchaseOrder.findUniqueOrThrow({ where: { id: first.orderId } });
    assert.deepEqual([status, receivedAt], ["RECEIVED", last.createdAt]);
    await assertConsistent(scope);
  });

  test("two returns for replacements, undone in either order, lead back to the closed order", async () => {
    for (const oldestFirst of [true, false]) {
      for (const closeBetween of [false, true]) {
        const scope = await setup(`unreturn-two-${oldestFirst}-${closeBetween}`);
        const [first, second] = await lines(scope, 3, "8");
        await close(scope, first);
        const before = await world(scope, first);
        const one = await giveBack(scope, first, "2", { replacement: true });
        if (closeBetween) await close(scope, first);
        const two = await giveBack(scope, second, "3", { replacement: true });

        const [now, then] = oldestFirst ? [one, two] : [two, one];
        await undoSentBack(scope, first, now);
        assert.equal((await detail(scope, first)).status, closeBetween && !oldestFirst ? "CLOSED" : "ORDERED");
        await assertConsistent(scope);
        await undoSentBack(scope, first, then);
        assert.deepEqual(await world(scope, first), before, JSON.stringify({ oldestFirst, closeBetween }));
        await assertConsistent(scope);
      }
    }
  });

  test("the replacement of another line came since: only that one had opened the order", async () => {
    const scope = await setup("unreturn-other-came");
    const [first, second] = await lines(scope, 3, "8");
    await close(scope, first);
    const before = await world(scope, first);
    const mistake = await giveBack(scope, first, "2", { replacement: true });
    const other = await giveBack(scope, second, "3", { replacement: true });
    const receiptId = await receive(scope, second, "3");
    await undoSentBack(scope, first, mistake);
    assert.equal((await detail(scope, first)).status, "CLOSED");
    await assertConsistent(scope);
    await undo(scope, first, receiptId);
    await undoSentBack(scope, first, other);
    assert.deepEqual({ ...(await world(scope, first)).record as object }, before.record);
    assert.deepEqual(await stock(scope), before.stock);
    await assertConsistent(scope);
  });
});

describe("other movements of the part in between (#748)", () => {
  /** Runs one history on the part with a return to undo, and on its twin without it. */
  async function assertAsNeverReturned(
    label: string,
    after: (scope: Scope, partId: string) => Promise<unknown>,
    condition?: StockCondition
  ) {
    const scope = await setup(label);
    const start = async (partId: string) => {
      await receive(scope, await order(scope, "3", "1.3333", { partId }), "3");
      const bought = await order(scope, "7", "19.99", { partId });
      await receive(scope, bought, "7", { condition });
      return bought;
    };
    const bought = await start(scope.partId);
    const returnId = await giveBack(scope, bought, "4", { condition: condition ?? "NEW" });
    await after(scope, scope.partId);
    await undoSentBack(scope, bought, returnId);

    await start(scope.twinId);
    await after(scope, scope.twinId);
    assert.deepEqual(await stock(scope), await stock(scope, scope.twinId));
    await assertConsistent(scope);
  }

  test("receipts of other orders, one of them undone, and pieces found", () =>
    assertAsNeverReturned("unreturn-between", async (scope, partId) => {
      await receive(scope, await order(scope, "11", "2.7182", { partId }), "11");
      const wrong = await order(scope, "5", "100", { partId });
      await undo(scope, wrong, await receive(scope, wrong, "5"));
      await prisma.part.update({ where: { id: partId }, data: { onOrderQty: { decrement: 5 } } });
      await prisma.purchaseOrder.update({ where: { id: wrong.orderId }, data: { status: "CANCELLED" } });
      await move(scope, { partId, entryType: "ADJUSTMENT", quantity: "2", toLocationId: scope.a, condition: "NEW" });
      await receive(scope, await order(scope, "13", "3.1415", { partId }), "13");
    }));

  test("moves and changes of condition", () =>
    assertAsNeverReturned(
      "unreturn-moves",
      async (scope, partId) => {
        await move(scope, {
          partId, entryType: "TRANSFER", quantity: "2", fromLocationId: scope.a, toLocationId: scope.b, condition: "NEW"
        });
        await move(scope, {
          partId, entryType: "TRANSFER", quantity: "1", fromLocationId: scope.a, condition: "USED", toCondition: "NEW"
        });
      },
      "USED"
    ));

  test("another order's cost added since keeps its share, and a later receipt can still be undone", async () => {
    const scope = await setup("unreturn-other-cost");
    const run = async (partId: string, mistake: boolean) => {
      const bought = await order(scope, "6", "3", { partId });
      await receive(scope, bought, "6");
      const other = await order(scope, "4", "5", { partId });
      await receive(scope, other, "4");
      const returnId = mistake ? await giveBack(scope, bought, "2") : null;
      await addCost(scope, other, "2");
      const wrong = await order(scope, "9", "50", { partId });
      const receiptId = await receive(scope, wrong, "9");
      if (returnId) await undoSentBack(scope, bought, returnId);
      await undo(scope, wrong, receiptId);
      return stock(scope, partId);
    };
    assert.deepEqual(await run(scope.partId, true), await run(scope.twinId, false));
    await assertConsistent(scope);
  });
});

describe("when a return cannot be undone (#748)", () => {
  test("pieces of the part were issued, adjusted down or sent back since", async () => {
    const scope = await setup("unreturn-used");
    const bought = await order(scope, "10", "2");
    await receive(scope, bought, "10");
    const other = await order(scope, "3", "2");
    await receive(scope, other, "3");
    const details = { item: scope.partName };

    const beforeOther = await giveBack(scope, bought, "1");
    const fromOther = await giveBack(scope, other, "1");
    await assertRefused(scope, bought, beforeOther, "return-pieces-used", details);
    // Undoing the later one clears the way.
    await undoSentBack(scope, other, fromOther);
    await undoSentBack(scope, bought, beforeOther);

    const beforeCount = await giveBack(scope, bought, "1");
    await move(scope, { entryType: "ADJUSTMENT", quantity: "-1", toLocationId: scope.a });
    await assertRefused(scope, bought, beforeCount, "return-pieces-used", details);
    const beforeIssue = await giveBack(scope, bought, "1", { replacement: true });
    await move(scope, { entryType: "ISSUE", quantity: "1", fromLocationId: scope.a });
    await assertRefused(scope, bought, beforeIssue, "return-pieces-used", details);
  });

  test("a replacement or more of the item was received since: that receipt is undone first", async () => {
    const scope = await setup("unreturn-received");
    const bought = await order(scope, "10", "2");
    await receive(scope, bought, "6");
    const before = await world(scope, bought);
    const returnId = await giveBack(scope, bought, "2", { replacement: true });
    const receiptId = await receive(scope, bought, "6");
    assert.equal((await detail(scope, bought)).returns[0].replacedQuantity, "2");
    await assertRefused(scope, bought, returnId, "return-followed-by-receipt", { item: scope.partName });
    await undo(scope, bought, receiptId);
    await undoSentBack(scope, bought, returnId);
    const after = await world(scope, bought);
    assert.deepEqual({ ...after, order: { ...after.order, receipts: [] } }, { ...before, order: { ...before.order, receipts: [] } });
    await assertConsistent(scope);
  });

  test("more of the item was returned since, also of a free-text one: that return is undone first", async () => {
    const scope = await setup("unreturn-returned");
    for (const partId of [scope.partId, null]) {
      const bought = await order(scope, "5", "2", { partId });
      await receive(scope, bought, "5");
      const first = await giveBack(scope, bought, "1", { replacement: true });
      const second = await giveBack(scope, bought, "1");
      const item = partId ? scope.partName : "Shipping box";
      await assertRefused(scope, bought, first, "return-followed-by-return", { item });
      await undoSentBack(scope, bought, second);
      await undoSentBack(scope, bought, first);
    }
    await assertConsistent(scope);
  });

  test("a cost was added to the order since: it is removed first", async () => {
    const scope = await setup("unreturn-cost");
    const bought = await order(scope, "5", "2");
    await receive(scope, bought, "5");
    const before = await world(scope, bought);
    const returnId = await giveBack(scope, bought, "2");
    const cost = await addCost(scope, bought, "3");
    await assertRefused(scope, bought, returnId, "return-followed-by-cost", { cost: "Customs" });
    await deleteAdditionalCost({ workspaceId: scope.workspaceId, orderId: bought.orderId, costId: cost.id });
    await undoSentBack(scope, bought, returnId);
    assert.deepEqual(await world(scope, bought), before);
  });

  test("the location was archived since", async () => {
    const scope = await setup("unreturn-archived");
    const bought = await order(scope, "5", "2");
    await receive(scope, bought, "5");
    const returnId = await giveBack(scope, bought, "5");
    await prisma.storageLocation.update({ where: { id: scope.a }, data: { isArchived: true } });
    await assertRefused(scope, bought, returnId, "location-archived");
  });

  test("it was recorded before returns could be undone", async () => {
    const scope = await setup("unreturn-old");
    const bought = await order(scope, "5", "2");
    await receive(scope, bought, "5");
    const returnId = await giveBack(scope, bought, "1");
    assert.equal((await detail(scope, bought)).returns[0].undoable, true);
    await prisma.purchaseOrderReturn.update({
      where: { id: returnId },
      data: { orderBefore: Prisma.DbNull, stockBefore: Prisma.DbNull }
    });
    assert.equal((await detail(scope, bought)).returns[0].undoable, false);
    await assertRefused(scope, bought, returnId, "return-cannot-be-undone", { item: scope.partName });
  });

  test("it is undone already, unknown, or another order's", async () => {
    const scope = await setup("unreturn-twice");
    const bought = await order(scope, "5", "2");
    await receive(scope, bought, "5");
    const returnId = await giveBack(scope, bought, "1");
    await assertRefused(scope, bought, "nowhere", "purchase-order-return-not-found");
    await assert.rejects(undoSentBack(scope, await order(scope, "5", "2"), returnId), /purchase-order-return-not-found/);
    await undoSentBack(scope, bought, returnId);
    await assertRefused(scope, bought, returnId, "return-already-undone");
  });

  test("two requests at once undo it once", async () => {
    const scope = await setup("unreturn-race");
    const bought = await order(scope, "5", "2");
    await receive(scope, bought, "5");
    const before = await world(scope, bought);
    const returnId = await giveBack(scope, bought, "2", { replacement: true });
    const results = await Promise.allSettled([undoSentBack(scope, bought, returnId), undoSentBack(scope, bought, returnId)]);
    const refused = results.filter((result) => result.status === "rejected");
    assert.equal(refused.length, 1);
    assert.match(String(refused[0].reason), /return-already-undone/);
    assert.deepEqual(await world(scope, bought), before);
    await assertConsistent(scope);
  });
});

describe("what is kept, REST and MCP (#748)", () => {
  test("the order lists the return as undone, and the history both movements with the order", async () => {
    const scope = await setup("unreturn-history");
    const bought = await order(scope, "5", "2");
    await receive(scope, bought, "5");
    const returnId = await giveBack(scope, bought, "2", { replacement: true });
    await undoSentBack(scope, bought, returnId);
    const { returns } = await detail(scope, bought);
    assert.equal(returns.length, 1);
    const [row] = returns;
    assert.ok(row.undoneAt && row.undoneByName && row.authorName);
    assert.deepEqual(
      [row.quantity, row.awaitedQuantity, row.locationName, row.condition, row.undoable],
      ["2", "0", scope.aName, "NEW", false]
    );
    const items = await getPartInventoryHistory({ workspaceId: scope.workspaceId, partId: scope.partId });
    const [back, gone] = items;
    assert.deepEqual([back.entryType, gone.entryType], ["RECEIPT", "ISSUE"]);
    assert.equal(back.undoesEntryId, gone.id);
    assert.equal(back.purchaseOrder?.id, bought.orderId);
    assert.equal(gone.purchaseOrder?.id, bought.orderId);
  });

  test("needs the permission to change orders; a refusal says which part", async () => {
    const scope = await setup("unreturn-api");
    const bought = await order(scope, "5", "2");
    await receive(scope, bought, "5");
    const first = await giveBack(scope, bought, "1");
    const readOnly = await createTestToken(scope.userId, scope.workspaceId, { access: "read-only" });
    const readWrite = await createTestToken(scope.userId, scope.workspaceId, { access: "read-write" });
    const post = (token: string, returnId: string) =>
      undoRoute(
        new Request(`http://localhost/api/v1/purchase-orders/${bought.orderId}/returns/${returnId}/undo`, {
          method: "POST",
          headers: bearer(token)
        }),
        { params: Promise.resolve({ orderId: bought.orderId, returnId }) }
      );
    assert.equal((await post(readOnly.value, first)).status, 403);
    const done = await post(readWrite.value, first);
    assert.equal(done.status, 200);
    assert.equal(((await done.json()) as { items: { returnedQuantity: string }[] }).items[0].returnedQuantity, "0");

    const second = await giveBack(scope, bought, "1");
    const call = await mcpPost(
      new Request("http://localhost/api/mcp", {
        method: "POST",
        headers: {
          ...bearer(readWrite.value),
          "content-type": "application/json",
          accept: "application/json, text/event-stream"
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: { name: "undo_purchase_order_return", arguments: { orderId: bought.orderId, returnId: second } }
        })
      })
    );
    assert.equal(call.status, 200);
    assert.ok(!(await call.text()).includes('"isError":true'));
    assert.equal((await detail(scope, bought)).items[0].returnedQuantity, "0");

    const third = await giveBack(scope, bought, "1");
    await move(scope, { entryType: "ISSUE", quantity: "1", fromLocationId: scope.a });
    const refused = await post(readWrite.value, third);
    assert.equal(refused.status, 409);
    const body = JSON.stringify(await refused.json());
    assert.match(body, /return-pieces-used/);
    assert.ok(body.includes(scope.partName));
  });
});
