import assert from "node:assert/strict";
import { describe, test } from "node:test";

import type { StockCondition } from "../../src/lib/stockConditions";
import { createBomLineItem } from "../../src/server/designs/bomLineItems";
import { createDesign } from "../../src/server/designs/designs";
import { createBuild, setBuildLineAllocations, startBuild } from "../../src/server/builds/builds";
import { calendarDay, saveManualExchangeRate } from "../../src/server/currency/exchangeRates";
import { createInventoryEntry, type CreateInventoryEntryInput } from "../../src/server/inventory/entryMutations";
import { getStockIntegrityReport } from "../../src/server/inventory/stockIntegrity";
import {
  addAdditionalCost,
  addOrderItem,
  closeOrder,
  createPurchaseOrder,
  deletePurchaseOrder,
  getPurchaseOrderDetail,
  markOrdered,
  receiveItems,
  revertOrderToDraft,
  updateOrderItem
} from "../../src/server/purchase-orders/purchaseOrderMutations";
import { undoReceipt } from "../../src/server/purchase-orders/purchaseOrderReceipts";
import { returnItem } from "../../src/server/purchase-orders/purchaseOrderReturns";
import { POST as mcpPost } from "../../src/app/api/mcp/route";
import { POST as undoRoute } from "../../src/app/api/v1/purchase-orders/[orderId]/receipts/[receiptId]/undo/route";
import { bearer, createApiTestWorkspace, createTestToken, uniqueSuffix } from "./apiFixtures";
import { prisma } from "./ownerPrisma";

/**
 * Undoing a delivery received by mistake (#713, ADR 0052; the owner, 2026-12-25): while its pieces are
 * in stock, the stock, the averages and the order go back to what they would be without it; once any
 * of them was used it is refused with a reason, and nothing changes.
 */

type Scope = Awaited<ReturnType<typeof setup>>;
type Bought = { orderId: string; itemId: string };

async function setup(label: string) {
  const { workspace, owner } = await createApiTestWorkspace(label);
  const workspaceId = workspace.id;
  const suffix = uniqueSuffix();
  const unit = await prisma.unit.create({
    data: { workspaceId, name: `pcs-${suffix}`, normalizedName: `pcs-${suffix}`, symbol: "pcs", allowsFraction: true }
  });
  const organization = (role: "manufacturer" | "supplier") =>
    prisma.organization.create({
      data: {
        workspaceId,
        name: `${role} ${suffix}`,
        normalizedName: `${role} ${suffix}`,
        roles: { create: [{ role }] }
      }
    });
  const [maker, supplier] = [await organization("manufacturer"), await organization("supplier")];
  const location = (name: string) =>
    prisma.storageLocation.create({
      data: { workspaceId, name: `${name} ${suffix}`, normalizedName: `${name.toLowerCase()} ${suffix}`, isAssignable: true }
    });
  const [a, b] = [await location("Bin A"), await location("Bin B")];
  const createPart = (name: string) =>
    prisma.part.create({
      data: { workspaceId, unitId: unit.id, manufacturerId: maker.id, catalogNumber: `${name}-${suffix}`, divisible: true }
    });
  const [part, twin] = [await createPart("UNDO"), await createPart("TWIN")];
  return {
    workspaceId,
    userId: owner.id,
    unitId: unit.id,
    supplierId: supplier.id,
    partId: part.id,
    partName: part.catalogNumber,
    /** Goes through the same history without the delivery that is undone. */
    twinId: twin.id,
    a: a.id,
    aName: a.name,
    b: b.id
  };
}

type OrderOptions = { currency?: string; partId?: string | null; shipping?: string; taxRate?: string };

/** An ordered order of one item. */
async function order(scope: Scope, quantity: string, unitPrice: string | null, options: OrderOptions = {}) {
  const { currency = "EUR", partId = scope.partId, taxRate = "0" } = options;
  const ref = { workspaceId: scope.workspaceId };
  const created = await createPurchaseOrder({ ...ref, supplierId: scope.supplierId, currency, taxRate });
  const item = await addOrderItem({
    ...ref,
    orderId: created.id,
    ...(partId === null ? { description: "Shipping box" } : { partId }),
    quantity,
    unitPrice
  });
  if (options.shipping) await addAdditionalCost({ ...ref, orderId: created.id, label: "Shipping", amount: options.shipping });
  await markOrdered({ ...ref, orderId: created.id });
  return { orderId: created.id, itemId: item.id };
}

type ReceiveOptions = { locationId?: string; condition?: StockCondition };

/** Receives `quantity` and answers the delivery's id. */
async function receive(scope: Scope, bought: Bought, quantity: string, options: ReceiveOptions = {}) {
  await receiveItems({
    workspaceId: scope.workspaceId,
    orderId: bought.orderId,
    createdByUserId: scope.userId,
    items: [{ itemId: bought.itemId, quantity, locationId: scope.a, ...options }]
  });
  return (await detail(scope, bought)).receipts.at(-1)!.id;
}

const undo = (scope: Scope, bought: Bought, receiptId: string) =>
  undoReceipt({ workspaceId: scope.workspaceId, orderId: bought.orderId, receiptId, undoneByUserId: scope.userId });

const move = (
  scope: Scope,
  entry: Pick<CreateInventoryEntryInput, "entryType" | "quantity"> & Partial<CreateInventoryEntryInput>
) =>
  createInventoryEntry({
    workspaceId: scope.workspaceId,
    partId: scope.partId,
    createdByUserId: scope.userId,
    ...entry
  });

const sendBack = (scope: Scope, bought: Bought, quantity: string, replacement = false) =>
  returnItem({
    workspaceId: scope.workspaceId,
    orderId: bought.orderId,
    itemId: bought.itemId,
    createdByUserId: scope.userId,
    quantity,
    locationId: scope.a,
    replacement
  });

async function detail(scope: Scope, bought: Bought) {
  const found = await getPurchaseOrderDetail(scope.workspaceId, bought.orderId);
  assert.ok(found);
  return found;
}

/** What a part holds and costs: everything a delivery changes of it. */
async function stock(scope: Scope, partId = scope.partId) {
  const row = await prisma.part.findUniqueOrThrow({
    where: { id: partId },
    select: { currentStock: true, onOrderQty: true, avgNetCostPrimary: true, avgGrossCostPrimary: true }
  });
  const balances = await prisma.partLocationStock.findMany({
    where: { partId },
    omit: { partId: true, createdAt: true, updatedAt: true },
    orderBy: { locationId: "asc" }
  });
  const costs = await prisma.partConditionCost.findMany({
    where: { partId },
    select: { condition: true, avgNetCostPrimary: true, avgGrossCostPrimary: true },
    orderBy: { condition: "asc" }
  });
  return JSON.parse(
    JSON.stringify({ ...row, balances: balances.filter((balance) => !balance.quantity.isZero()), costs })
  ) as unknown;
}

/** The part and the order, without the list of deliveries (which keeps the undone one). */
async function world(scope: Scope, bought: Bought) {
  return { stock: await stock(scope), order: { ...(await detail(scope, bought)), receipts: null, updatedAt: null } };
}

const everything = async (scope: Scope, bought: Bought) => ({
  ...(await world(scope, bought)),
  receipts: (await detail(scope, bought)).receipts,
  movements: await prisma.inventoryEntry.count({ where: { workspaceId: scope.workspaceId } })
});

async function assertConsistent(scope: Scope) {
  const report = await getStockIntegrityReport({ workspaceId: scope.workspaceId });
  assert.equal(report.consistent, true, JSON.stringify(report));
}

/** Receives and undoes, and everything reads as before the delivery. */
async function assertUndoRestores(scope: Scope, bought: Bought, quantity: string, options: ReceiveOptions = {}) {
  const before = await world(scope, bought);
  const receiptId = await receive(scope, bought, quantity, options);
  assert.notDeepEqual(await world(scope, bought), before);
  await undo(scope, bought, receiptId);
  assert.deepEqual(await world(scope, bought), before);
  await assertConsistent(scope);
}

/** Refused with `code` and `details`, and nothing changes. */
async function assertRefused(
  scope: Scope,
  bought: Bought,
  receiptId: string,
  code: string,
  details?: Record<string, string>
) {
  const before = await everything(scope, bought);
  await assert.rejects(undo(scope, bought, receiptId), (error: Error & { details?: unknown }) => {
    assert.equal(error.message, code);
    if (details) assert.deepEqual({ ...(error.details as object) }, details);
    return true;
  });
  assert.deepEqual(await everything(scope, bought), before);
}

describe("undoing a delivery puts everything back (#713)", () => {
  test("a full receipt, of a part that had stock at another cost", async () => {
    const scope = await setup("undo-full");
    await receive(scope, await order(scope, "3", "1.1111"), "3", { locationId: scope.b });
    await receive(scope, await order(scope, "4", "2.7"), "4");
    await assertUndoRestores(scope, await order(scope, "7", "9.13", { shipping: "4", taxRate: "23" }), "7");
  });

  test("a partial receipt, and the second one of two", async () => {
    const scope = await setup("undo-partial");
    const bought = await order(scope, "10", "3.3333");
    await assertUndoRestores(scope, bought, "4");
    await receive(scope, bought, "4");
    await assertUndoRestores(scope, bought, "6");
    assert.equal((await detail(scope, bought)).status, "ORDERED");
  });

  test("an over-delivery", async () => {
    const scope = await setup("undo-over");
    const bought = await order(scope, "5", "2");
    await assertUndoRestores(scope, bought, "8");
    assert.equal(((await stock(scope)) as { onOrderQty: string }).onOrderQty, "5");
  });

  test("an order in a foreign currency, without asking for a rate again", async () => {
    const scope = await setup("undo-currency");
    await receive(scope, await order(scope, "2", "4"), "2");
    await saveManualExchangeRate({
      workspaceId: scope.workspaceId, userId: scope.userId, from: "XTS", to: "EUR", day: calendarDay(new Date()), rate: "0.9"
    });
    const bought = await order(scope, "10", "10", { currency: "XTS", shipping: "7" });
    const before = await stock(scope);
    const receiptId = await receive(scope, bought, "10");
    await prisma.workspaceExchangeRate.deleteMany({ where: { workspaceId: scope.workspaceId } });
    await undo(scope, bought, receiptId);
    assert.deepEqual(await stock(scope), before);
    await assertConsistent(scope);
  });

  test("a free-text line", async () => {
    const scope = await setup("undo-free-text");
    await assertUndoRestores(scope, await order(scope, "2", "5", { partId: null }), "2");
    assert.equal(await prisma.inventoryEntry.count({ where: { workspaceId: scope.workspaceId } }), 0);
  });

  test("a first known cost: the part has none again", async () => {
    const scope = await setup("undo-first-cost");
    await move(scope, { entryType: "ADJUSTMENT", quantity: "5", toLocationId: scope.a, adjustmentReason: "FOUND" });
    await assertUndoRestores(scope, await order(scope, "5", "2"), "5");
    assert.equal(((await stock(scope)) as { avgNetCostPrimary: string | null }).avgNetCostPrimary, null);
  });

  test("a line without a price", async () => {
    const scope = await setup("undo-no-price");
    await receive(scope, await order(scope, "3", "2"), "3");
    await assertUndoRestores(scope, await order(scope, "5", null), "5");
  });

  test("pieces in a condition of their own", async () => {
    const scope = await setup("undo-condition");
    await receive(scope, await order(scope, "3", "2"), "3");
    await assertUndoRestores(scope, await order(scope, "5", "1"), "5", { condition: "USED" });
  });

  test("a delivery of several items at once", async () => {
    const scope = await setup("undo-several");
    await receive(scope, await order(scope, "4", "3"), "4");
    const created = await createPurchaseOrder({ workspaceId: scope.workspaceId, supplierId: scope.supplierId, currency: "EUR", taxRate: "0" });
    const lines = [];
    for (const [partId, unitPrice] of [[scope.partId, "3"], [scope.twinId, "5"], [scope.partId, "4"]]) {
      lines.push(await addOrderItem({ workspaceId: scope.workspaceId, orderId: created.id, partId, quantity: "4", unitPrice }));
    }
    await markOrdered({ workspaceId: scope.workspaceId, orderId: created.id });
    const before = [await stock(scope), await stock(scope, scope.twinId)];
    await receiveItems({
      workspaceId: scope.workspaceId,
      orderId: created.id,
      createdByUserId: scope.userId,
      items: lines.map((line, index) => ({ itemId: line.id, quantity: "4", locationId: index === 2 ? scope.b : scope.a }))
    });
    const several = { orderId: created.id, itemId: lines[0].id };
    const [receipt] = (await detail(scope, several)).receipts;
    assert.equal(receipt.lines.length, 3);
    await undo(scope, several, receipt.id);
    assert.deepEqual([await stock(scope), await stock(scope, scope.twinId)], before);
    await assertConsistent(scope);
  });

  test("a replacement: it is awaited again, on a received order and on one closed short", async () => {
    const scope = await setup("undo-replacement");
    const bought = await order(scope, "10", "4");
    await receive(scope, bought, "10");
    await receive(scope, await order(scope, "10", "8"), "10");
    await sendBack(scope, bought, "3", true);
    await assertUndoRestores(scope, bought, "2");
    await assertUndoRestores(scope, bought, "3");
    await assertUndoRestores(scope, bought, "5");

    const short = await order(scope, "10", "4");
    await receive(scope, short, "6");
    await closeOrder({ workspaceId: scope.workspaceId, orderId: short.orderId });
    await sendBack(scope, short, "2", true);
    const before = await world(scope, short);
    const receiptId = await receive(scope, short, "2");
    assert.equal((await detail(scope, short)).status, "CLOSED");
    await undo(scope, short, receiptId);
    assert.deepEqual(await world(scope, short), before);
    await assertConsistent(scope);
  });

  test("an order closed since is open again and waits for everything it has not received", async () => {
    const scope = await setup("undo-closed");
    const bought = await order(scope, "10", "4");
    const receiptId = await receive(scope, bought, "6");
    await closeOrder({ workspaceId: scope.workspaceId, orderId: bought.orderId });
    await undo(scope, bought, receiptId);
    const { status, items } = await detail(scope, bought);
    assert.deepEqual([status, items[0].receivedQuantity, items[0].outstandingQuantity], ["ORDERED", "0", "10"]);
    assert.equal(((await stock(scope)) as { onOrderQty: string }).onOrderQty, "10");
    await assertConsistent(scope);
    // And it can be received properly.
    await receive(scope, bought, "10");
    assert.equal((await detail(scope, bought)).status, "RECEIVED");
    await assertConsistent(scope);
  });
});

describe("an order whose only delivery was undone (#713)", () => {
  test("is as free as one that never received anything: back to draft, changed, received, deleted", async () => {
    const scope = await setup("undo-then-edit");
    const ref = { workspaceId: scope.workspaceId };
    const bought = await order(scope, "5", "2");
    await undo(scope, bought, await receive(scope, bought, "5"));
    await revertOrderToDraft({ ...ref, orderId: bought.orderId });
    await updateOrderItem({ ...ref, orderId: bought.orderId, itemId: bought.itemId, quantity: "4", unitPrice: "3" });
    await markOrdered({ ...ref, orderId: bought.orderId });
    const again = await receive(scope, bought, "4");
    assert.equal(((await stock(scope)) as { avgNetCostPrimary: string }).avgNetCostPrimary, "3");
    await undo(scope, bought, again);
    await deletePurchaseOrder({ ...ref, orderId: bought.orderId });
    assert.equal(await prisma.purchaseOrderReceipt.count({ where: ref }), 0);
    assert.equal(await prisma.inventoryEntry.count({ where: ref }), 4);
    await assertConsistent(scope);
  });
});

describe("other movements of the part in between (#713)", () => {
  /** Runs one history on the part with the delivery to undo, and on its twin without it. */
  async function assertAsNeverReceived(
    label: string,
    before: (scope: Scope, partId: string) => Promise<unknown>,
    after: (scope: Scope, partId: string) => Promise<unknown>
  ) {
    const scope = await setup(label);
    await before(scope, scope.partId);
    const wrong = await order(scope, "7", "19.99");
    const receiptId = await receive(scope, wrong, "7");
    await after(scope, scope.partId);
    await undo(scope, wrong, receiptId);

    await before(scope, scope.twinId);
    await order(scope, "7", "19.99", { partId: scope.twinId });
    await after(scope, scope.twinId);
    assert.deepEqual(await stock(scope), await stock(scope, scope.twinId));
    await assertConsistent(scope);
  }
  const bring = (quantity: string, price: string, condition?: StockCondition) => async (scope: Scope, partId: string) =>
    receive(scope, await order(scope, quantity, price, { partId }), quantity, { condition });

  test("later receipts keep their own weight, to the last decimal", () =>
    assertAsNeverReceived("undo-between", bring("3", "1.3333"), async (scope, partId) => {
      await bring("11", "2.7182")(scope, partId);
      await bring("13", "3.1415")(scope, partId);
    }));

  test("on a part that had nothing", () =>
    assertAsNeverReceived("undo-between-first", async () => undefined, bring("11", "2.7182")));

  test("pieces found later, booked at the average there was, take the right one", () =>
    assertAsNeverReceived("undo-between-found", bring("3", "2"), async (scope, partId) => {
      await move(scope, { partId, entryType: "ADJUSTMENT", quantity: "4", toLocationId: scope.b, adjustmentReason: "FOUND" });
      await bring("5", "6")(scope, partId);
    }));

  test("moves and conditions of other pieces", () =>
    assertAsNeverReceived("undo-between-condition", bring("6", "2"), async (scope, partId) => {
      await bring("2", "1", "USED")(scope, partId);
      await move(scope, { partId, entryType: "TRANSFER", quantity: "3", condition: "NEW", fromLocationId: scope.a, toLocationId: scope.b });
      await bring("5", "4")(scope, partId);
    }));

  test("two deliveries undone, in either order", async () => {
    for (const firstToGo of [0, 1]) {
      const scope = await setup(`undo-two-${firstToGo}`);
      await receive(scope, await order(scope, "3", "1.7"), "3");
      const before = await stock(scope);
      const wrong = [await order(scope, "7", "5.55"), await order(scope, "9", "7.77")];
      const onOrder = await stock(scope);
      const receipts = [await receive(scope, wrong[0], "7"), await receive(scope, wrong[1], "9")];
      for (const index of [firstToGo, 1 - firstToGo]) await undo(scope, wrong[index], receipts[index]);
      assert.deepEqual(await stock(scope), onOrder);
      assert.notDeepEqual(onOrder, before);
      await assertConsistent(scope);
    }
  });

  test("a delivery undone since does not count as pieces used", async () => {
    const scope = await setup("undo-after-undo");
    const bought = await order(scope, "10", "3");
    const before = await world(scope, bought);
    const first = await receive(scope, bought, "4");
    const second = await receive(scope, bought, "4");
    await undo(scope, bought, second);
    await undo(scope, bought, first);
    assert.deepEqual(await world(scope, bought), before);
    await assertConsistent(scope);
  });
});

describe("when a delivery cannot be undone (#713)", () => {
  test("pieces of the part were issued, adjusted down or sent back since", async () => {
    const scope = await setup("undo-used");
    await receive(scope, await order(scope, "20", "1"), "20", { locationId: scope.b });
    const used = { item: scope.partName };

    const issued = await order(scope, "5", "2");
    const issuedReceipt = await receive(scope, issued, "5");
    // Even pieces of another location: they are not told apart.
    await move(scope, { entryType: "ISSUE", quantity: "1", fromLocationId: scope.b });
    await assertRefused(scope, issued, issuedReceipt, "receipt-pieces-used", used);

    const adjusted = await order(scope, "5", "2");
    const adjustedReceipt = await receive(scope, adjusted, "5");
    await move(scope, { entryType: "ADJUSTMENT", quantity: "-1", toLocationId: scope.b, adjustmentReason: "LOST" });
    await assertRefused(scope, adjusted, adjustedReceipt, "receipt-pieces-used", used);

    const returned = await order(scope, "5", "2");
    const returnedReceipt = await receive(scope, returned, "5");
    await sendBack(scope, returned, "1");
    await assertRefused(scope, returned, returnedReceipt, "receipt-pieces-used", used);
  });

  test("its pieces are elsewhere or in another condition, until they are put back", async () => {
    const scope = await setup("undo-moved");
    const bought = await order(scope, "5", "2");
    const before = await world(scope, bought);
    const receiptId = await receive(scope, bought, "5");
    await move(scope, { entryType: "TRANSFER", quantity: "2", fromLocationId: scope.a, toLocationId: scope.b });
    await assertRefused(scope, bought, receiptId, "receipt-pieces-moved", {
      item: scope.partName, locationName: scope.aName, condition: "NEW", neededQuantity: "5", heldQuantity: "3"
    });
    await move(scope, { entryType: "TRANSFER", quantity: "2", fromLocationId: scope.b, toLocationId: scope.a });
    await undo(scope, bought, receiptId);
    assert.deepEqual(await world(scope, bought), before);
    await assertConsistent(scope);
  });

  test("the item was received again: that delivery is undone first", async () => {
    const scope = await setup("undo-order");
    const bought = await order(scope, "10", "2");
    const first = await receive(scope, bought, "4");
    await receive(scope, bought, "4");
    await assertRefused(scope, bought, first, "receipt-followed-by-receipt", { item: scope.partName });
  });

  test("a started build holds the pieces", async () => {
    const scope = await setup("undo-reserved");
    const bought = await order(scope, "5", "2");
    const receiptId = await receive(scope, bought, "5");
    const { userId, workspaceId } = scope;
    const design = await createDesign({
      userId, workspaceId, workspaceName: "Undo", name: "Board", catalogNumber: `BOARD-${uniqueSuffix()}`, unitId: scope.unitId
    });
    assert.ok(design.ok, JSON.stringify(design));
    const revision = await prisma.designRevision.findFirstOrThrow({ where: { workspaceId, designId: design.id } });
    const line = await createBomLineItem({
      userId, workspaceId, revisionId: revision.id,
      input: { designators: "R1, R2", pinnedPartId: scope.partId, categoryId: null, matchers: [] }
    });
    assert.ok(line.ok, JSON.stringify(line));
    const build = await createBuild({
      userId, workspaceId, designRevisionId: revision.id, targetQuantity: 1, outputLocationId: scope.b
    });
    assert.ok(build.ok, JSON.stringify(build));
    const buildId = build.data.id;
    const buildLine = await prisma.buildLineItem.findFirstOrThrow({ where: { buildId } });
    const allocated = await setBuildLineAllocations({
      userId, workspaceId, buildLineItemId: buildLine.id,
      entries: [{ partId: scope.partId, sourceLocationId: scope.a, quantity: 2 }]
    });
    assert.ok(allocated.ok, JSON.stringify(allocated));
    const started = await startBuild({ userId, workspaceId, buildId });
    assert.ok(started.ok, JSON.stringify(started));
    await assertRefused(scope, bought, receiptId, "stock-reserved-by-build");
  });

  test("it is undone already, unknown, or another order's", async () => {
    const scope = await setup("undo-again");
    const bought = await order(scope, "5", "2");
    const receiptId = await receive(scope, bought, "5");
    await assertRefused(scope, bought, "nowhere", "purchase-order-receipt-not-found");
    const other = await order(scope, "5", "2");
    await assert.rejects(undo(scope, other, receiptId), /purchase-order-receipt-not-found/);
    await undo(scope, bought, receiptId);
    await assertRefused(scope, bought, receiptId, "receipt-already-undone");
  });

  test("two requests at once undo it once", async () => {
    const scope = await setup("undo-twice");
    await receive(scope, await order(scope, "3", "1"), "3");
    const bought = await order(scope, "5", "2");
    const before = await world(scope, bought);
    const receiptId = await receive(scope, bought, "5");
    const results = await Promise.allSettled([undo(scope, bought, receiptId), undo(scope, bought, receiptId)]);
    const refused = results.filter((result) => result.status === "rejected");
    assert.equal(refused.length, 1);
    assert.match(String(refused[0].reason), /receipt-already-undone/);
    assert.deepEqual(await world(scope, bought), before);
    await assertConsistent(scope);
  });
});

describe("what is kept, REST and MCP (#713)", () => {
  test("the order lists its deliveries, and the history both movements", async () => {
    const scope = await setup("undo-history");
    const bought = await order(scope, "5", "2");
    const receiptId = await receive(scope, bought, "5");
    await undo(scope, bought, receiptId);
    const { receipts } = await detail(scope, bought);
    assert.equal(receipts.length, 1);
    assert.ok(receipts[0].undoneAt && receipts[0].authorName && receipts[0].undoneByName);
    assert.deepEqual(receipts[0].lines, [
      { itemId: bought.itemId, quantity: "5", replacement: false, locationName: scope.aName, condition: "NEW" }
    ]);
    const movements = await prisma.inventoryEntry.findMany({
      where: { partId: scope.partId },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }]
    });
    assert.deepEqual(movements.map((row) => [row.entryType, row.quantity.toFixed()]), [["RECEIPT", "5"], ["ISSUE", "5"]]);
    assert.equal(movements[1].undoesEntryId, movements[0].id);
    assert.equal(movements[1].purchaseOrderItemId, bought.itemId);
  });

  test("needs the permission to change orders; a refusal says which part", async () => {
    const scope = await setup("undo-api");
    const bought = await order(scope, "5", "2");
    const receiptId = await receive(scope, bought, "5");
    const readOnly = await createTestToken(scope.userId, scope.workspaceId, { access: "read-only" });
    const readWrite = await createTestToken(scope.userId, scope.workspaceId, { access: "read-write" });
    const post = (token: string) =>
      undoRoute(
        new Request(`http://localhost/api/v1/purchase-orders/${bought.orderId}/receipts/${receiptId}/undo`, {
          method: "POST",
          headers: bearer(token)
        }),
        { params: Promise.resolve({ orderId: bought.orderId, receiptId }) }
      );
    assert.equal((await post(readOnly.value)).status, 403);

    await move(scope, { entryType: "ISSUE", quantity: "1", fromLocationId: scope.a });
    const refused = await post(readWrite.value);
    assert.equal(refused.status, 409);
    const body = JSON.stringify(await refused.json());
    assert.match(body, /receipt-pieces-used/);
    assert.ok(body.includes(scope.partName));

    const second = await order(scope, "5", "2");
    const secondReceipt = await receive(scope, second, "5");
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
          params: {
            name: "undo_purchase_order_receipt",
            arguments: { orderId: second.orderId, receiptId: secondReceipt }
          }
        })
      })
    );
    assert.equal(call.status, 200);
    assert.ok(!(await call.text()).includes('"isError":true'));
    assert.equal((await detail(scope, second)).status, "ORDERED");
  });
});
