import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { Prisma } from "../../src/generated/prisma/client";
import { calendarDay, saveManualExchangeRate } from "../../src/server/currency/exchangeRates";
import { createBuild, setBuildLineAllocations, startBuild } from "../../src/server/builds/builds";
import { createBomLineItem } from "../../src/server/designs/bomLineItems";
import { createDesign } from "../../src/server/designs/designs";
import { createInventoryEntry, getPartInventoryHistory, getPartStockBreakdown } from "../../src/server/inventory/entryMutations";
import { getStockIntegrityReport } from "../../src/server/inventory/stockIntegrity";
import { getStockValueReport } from "../../src/server/inventory/stockValue";
import {
  addAdditionalCost,
  addOrderItem,
  cancelOrder,
  closeOrder,
  createPurchaseOrder,
  getPurchaseOrderDetail,
  markOrdered,
  receiveItems
} from "../../src/server/purchase-orders/purchaseOrderMutations";
import { returnItem, type ReturnItemInput } from "../../src/server/purchase-orders/purchaseOrderReturns";
import { POST as mcpPost } from "../../src/app/api/mcp/route";
import { POST as returnRoute } from "../../src/app/api/v1/purchase-orders/[orderId]/return/route";
import { bearer, createApiTestWorkspace, createTestToken, uniqueSuffix } from "./apiFixtures";
import { prisma } from "./ownerPrisma";

/**
 * Returning received items to the supplier (#423, ADR 0050; the owner, 2026-12-25): the pieces leave
 * stock at what they came in at, the received quantity stays, and either the money comes back or a
 * replacement is on order until it is received at the same price.
 */

type Scope = Awaited<ReturnType<typeof setup>>;

async function setup(label: string) {
  const { workspace, owner } = await createApiTestWorkspace(label);
  return { ...(await fill(workspace.id)), userId: owner.id };
}

async function fill(workspaceId: string) {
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
  const createPart = (name: string, divisible: boolean) =>
    prisma.part.create({
      data: { workspaceId, unitId: unit.id, manufacturerId: maker.id, catalogNumber: `${name}-${suffix}`, divisible }
    });
  return {
    workspaceId,
    unitId: unit.id,
    supplierId: supplier.id,
    partId: (await createPart("RET", false)).id,
    otherPartId: (await createPart("OTHER", true)).id,
    a: a.id,
    aName: a.name,
    b: b.id
  };
}

type OrderOptions = { currency?: string; partId?: string | null; shipping?: string; receive?: string };

/** An ordered order of one item without tax, with `receive` pieces of it received at A. */
async function order(scope: Scope, quantity: string, unitPrice: string | null, options: OrderOptions = {}) {
  const { currency = "EUR", partId = scope.partId, receive: received = quantity } = options;
  const ref = { workspaceId: scope.workspaceId };
  const created = await createPurchaseOrder({ ...ref, supplierId: scope.supplierId, currency, taxRate: "0" });
  const item = await addOrderItem({
    ...ref,
    orderId: created.id,
    ...(partId === null ? { description: "Shipping box" } : { partId }),
    quantity,
    unitPrice
  });
  if (options.shipping) await addAdditionalCost({ ...ref, orderId: created.id, label: "Shipping", amount: options.shipping });
  await markOrdered({ ...ref, orderId: created.id });
  const bought = { orderId: created.id, itemId: item.id };
  if (received !== "0") await receive(scope, bought, received);
  return bought;
}

type Bought = { orderId: string; itemId: string };

function receive(scope: Scope, bought: Bought, quantity: string) {
  return receiveItems({
    workspaceId: scope.workspaceId,
    orderId: bought.orderId,
    createdByUserId: scope.userId,
    items: [{ itemId: bought.itemId, quantity, locationId: scope.a }]
  });
}

function sendBack(scope: Scope, bought: Bought, quantity: string, options: Partial<ReturnItemInput> = {}) {
  return returnItem({
    workspaceId: scope.workspaceId,
    orderId: bought.orderId,
    itemId: bought.itemId,
    createdByUserId: scope.userId,
    quantity,
    locationId: scope.a,
    ...options
  });
}

async function part(scope: Scope, partId = scope.partId) {
  const row = await prisma.part.findUniqueOrThrow({
    where: { id: partId },
    select: { currentStock: true, onOrderQty: true, avgNetCostPrimary: true, avgGrossCostPrimary: true }
  });
  return {
    stock: row.currentStock.toString(),
    onOrder: row.onOrderQty.toString(),
    average: row.avgNetCostPrimary === null ? null : Number(row.avgNetCostPrimary),
    gross: row.avgGrossCostPrimary === null ? null : Number(row.avgGrossCostPrimary)
  };
}

async function detail(scope: Scope, bought: Bought) {
  const found = await getPurchaseOrderDetail(scope.workspaceId, bought.orderId);
  assert.ok(found);
  return found;
}

/** Status, and what the item reads: ordered, received, returned, still to come. */
async function progress(scope: Scope, bought: Bought) {
  const found = await detail(scope, bought);
  const item = found.items.find((candidate) => candidate.id === bought.itemId)!;
  return [found.status, item.quantity, item.receivedQuantity, item.returnedQuantity, item.outstandingQuantity];
}

async function receivedAt(bought: Bought) {
  return (await prisma.purchaseOrder.findUniqueOrThrow({ where: { id: bought.orderId } })).receivedAt;
}

async function lastMovement(scope: Scope, partId = scope.partId) {
  const row = await prisma.inventoryEntry.findFirstOrThrow({
    where: { workspaceId: scope.workspaceId, partId },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }]
  });
  const number = (value: Prisma.Decimal | null) => (value === null ? null : Number(value));
  return {
    type: row.entryType,
    quantity: row.quantity.toString(),
    condition: row.condition,
    unitCost: number(row.unitCost),
    currency: row.costCurrency,
    primary: number(row.unitCostPrimary)
  };
}

async function assertConsistent(scope: Scope) {
  const report = await getStockIntegrityReport({ workspaceId: scope.workspaceId });
  assert.equal(report.consistent, true, JSON.stringify(report));
}

/** Everything a refused return could have changed. */
async function snapshot(scope: Scope, bought: Bought) {
  return JSON.stringify([
    await part(scope),
    await detail(scope, bought),
    await prisma.inventoryEntry.count({ where: { workspaceId: scope.workspaceId } })
  ]);
}

describe("what returned pieces cost (#423)", () => {
  test("they leave at what they came in at, not at the average: 10 at 4 and 10 at 8 leave 4", async () => {
    const scope = await setup("ret-cost");
    await order(scope, "10", "4");
    const second = await order(scope, "10", "8");
    assert.deepEqual(await part(scope), { stock: "20", onOrder: "0", average: 6, gross: 6 });

    await sendBack(scope, second, "10");

    assert.deepEqual(await part(scope), { stock: "10", onOrder: "0", average: 4, gross: 4 });
    assert.deepEqual(await lastMovement(scope), {
      type: "ISSUE", quantity: "10", condition: "NEW", unitCost: 8, currency: "EUR", primary: 8
    });
    assert.equal((await getStockValueReport({ workspaceId: scope.workspaceId, includeParts: false })).totalValue, "40.00");
    await assertConsistent(scope);
  });

  test("a part of them moves the average by its own share", async () => {
    const scope = await setup("ret-share");
    await order(scope, "10", "4");
    const second = await order(scope, "10", "8");
    await sendBack(scope, second, "5");
    // (20 × 6 − 5 × 8) / 15.
    assert.equal((await part(scope)).average, 5.3333);
    await sendBack(scope, second, "5");
    assert.equal(Math.round((await part(scope)).average! * 100), 400);
    await assertConsistent(scope);
  });

  test("the share of the order's additional costs comes back with them", async () => {
    const scope = await setup("ret-shipping");
    const bought = await order(scope, "10", "4", { shipping: "10" });
    assert.equal((await part(scope)).average, 5);
    await sendBack(scope, bought, "4");
    assert.equal((await lastMovement(scope)).primary, 5);
    assert.equal((await part(scope)).average, 5);
    // What was ordered and paid stays as it was: the refund is not tracked.
    const found = await detail(scope, bought);
    assert.deepEqual([found.totalNetValue, found.status], ["50.00", "RECEIVED"]);
  });

  test("pieces used since cannot take the average below zero", async () => {
    const scope = await setup("ret-floor");
    const ref = { workspaceId: scope.workspaceId, partId: scope.partId };
    const dear = await order(scope, "10", "8");
    await createInventoryEntry({ ...ref, entryType: "ISSUE", quantity: "8", fromLocationId: scope.a });
    await order(scope, "8", "1");
    // 2 × 8 and 8 × 1 cost 2.4 each; six at 8 are worth more than all ten.
    assert.equal((await part(scope)).average, 2.4);
    await sendBack(scope, dear, "6");
    assert.deepEqual(await part(scope), { stock: "4", onOrder: "0", average: 0, gross: 0 });
    await assertConsistent(scope);
  });

  test("the last pieces leave the last known average behind", async () => {
    const scope = await setup("ret-last");
    const bought = await order(scope, "3", "7");
    await sendBack(scope, bought, "3");
    assert.deepEqual(await part(scope), { stock: "0", onOrder: "0", average: 7, gross: 7 });
  });

  test("a receipt without a known cost is returned at the average", async () => {
    const scope = await setup("ret-unknown");
    await order(scope, "10", "4");
    const unpriced = await order(scope, "10", null);
    const before = (await part(scope)).average;
    await sendBack(scope, unpriced, "10");
    assert.equal((await part(scope)).average, before);
    await assertConsistent(scope);
  });

  test("in another currency they leave at the rate of their receipt, and a replacement needs no new rate", async () => {
    const scope = await setup("ret-currency");
    await saveManualExchangeRate({
      workspaceId: scope.workspaceId, userId: scope.userId, from: "XTS", to: "EUR", day: calendarDay(new Date()), rate: "0.9"
    });
    const bought = await order(scope, "10", "10", { currency: "XTS" });
    // From here on nobody can give a rate.
    await prisma.workspaceExchangeRate.deleteMany({ where: { workspaceId: scope.workspaceId } });
    assert.equal((await part(scope)).average, 9);
    await sendBack(scope, bought, "4", { replacement: true });
    assert.deepEqual(await lastMovement(scope), {
      type: "ISSUE", quantity: "4", condition: "NEW", unitCost: 10, currency: "XTS", primary: 9
    });
    await receive(scope, bought, "4");
    assert.deepEqual(await lastMovement(scope), {
      type: "RECEIPT", quantity: "4", condition: "NEW", unitCost: 10, currency: "XTS", primary: 9
    });
    assert.deepEqual(await part(scope), { stock: "10", onOrder: "0", average: 9, gross: 9 });
    await assertConsistent(scope);
  });

  test("they leave the condition they are in now, at the cost of their receipt", async () => {
    const scope = await setup("ret-condition");
    const ref = { workspaceId: scope.workspaceId, partId: scope.partId };
    const bought = await order(scope, "10", "4");
    await createInventoryEntry({ ...ref, entryType: "TRANSFER", quantity: "3", fromLocationId: scope.a, toLocationId: scope.b });
    await createInventoryEntry({ ...ref, entryType: "TRANSFER", quantity: "3", fromLocationId: scope.b, toLocationId: scope.b, toCondition: "USED" });
    await sendBack(scope, bought, "2", { locationId: scope.b });
    assert.deepEqual(await lastMovement(scope), {
      type: "ISSUE", quantity: "2", condition: "USED", unitCost: 4, currency: "EUR", primary: 4
    });
    const { conditions } = await getPartStockBreakdown(ref);
    assert.deepEqual(conditions.map((held) => [held.condition, held.quantity]), [["NEW", "7"], ["USED", "1"]]);
    await assertConsistent(scope);
  });
});

describe("money back or a replacement (#423)", () => {
  test("money back: the order keeps its state, its totals and what it received", async () => {
    const scope = await setup("ret-money");
    const bought = await order(scope, "10", "4");
    await sendBack(scope, bought, "3", { reason: "  Bent pins " });
    assert.deepEqual(await progress(scope, bought), ["RECEIVED", "10", "10", "3", "0"]);
    const found = await detail(scope, bought);
    assert.equal(found.totalNetValue, "40.00");
    assert.deepEqual(
      found.returns.map(({ itemId, quantity, replacement, awaitedQuantity, reason, locationName, condition }) => ({
        itemId, quantity, replacement, awaitedQuantity, reason, locationName, condition
      })),
      [{
        itemId: bought.itemId, quantity: "3", replacement: false, awaitedQuantity: "0", reason: "Bent pins",
        locationName: scope.aName, condition: "NEW"
      }]
    );
    assert.equal((await part(scope)).onOrder, "0");
    await assertConsistent(scope);
  });

  test("a replacement opens a received order until it comes, at the same price", async () => {
    const scope = await setup("ret-replace");
    const bought = await order(scope, "10", "4");
    await order(scope, "10", "8");
    await sendBack(scope, bought, "3", { replacement: true });
    assert.deepEqual(await progress(scope, bought), ["ORDERED", "10", "10", "3", "3"]);
    assert.equal(await receivedAt(bought), null);
    assert.deepEqual(await part(scope), { stock: "17", onOrder: "3", average: 6.3529, gross: 6.3529 });
    await assertConsistent(scope);

    await receive(scope, bought, "2");
    assert.deepEqual(await progress(scope, bought), ["ORDERED", "10", "12", "3", "1"]);
    await assertConsistent(scope);

    await receive(scope, bought, "1");
    assert.deepEqual(await progress(scope, bought), ["RECEIVED", "10", "13", "3", "0"]);
    assert.notEqual(await receivedAt(bought), null);
    assert.equal((await lastMovement(scope)).primary, 4);
    const after = await part(scope);
    assert.deepEqual([after.stock, after.onOrder], ["20", "0"]);
    assert.ok(Math.abs(after.average! - 6) < 0.001, String(after.average));
    const [row] = (await detail(scope, bought)).returns;
    assert.deepEqual([row.quantity, row.awaitedQuantity, row.replacedQuantity], ["3", "0", "3"]);
    await assertConsistent(scope);
  });

  test("ordered pieces come before replacements, each at its own cost, and an extra one is free", async () => {
    const scope = await setup("ret-partial");
    const bought = await order(scope, "10", "4", { receive: "6" });
    await sendBack(scope, bought, "2", { replacement: true });
    assert.deepEqual(await progress(scope, bought), ["ORDERED", "10", "6", "2", "6"]);
    assert.equal((await part(scope)).onOrder, "6");
    await assertConsistent(scope);

    // Four ordered, two replacements, and one nobody ordered.
    await receive(scope, bought, "7");
    assert.deepEqual(await progress(scope, bought), ["RECEIVED", "10", "13", "2", "0"]);
    const receipts = await prisma.inventoryEntry.findMany({
      where: { purchaseOrderItemId: bought.itemId },
      orderBy: { createdAt: "asc" },
      select: { quantity: true, unitCostPrimary: true }
    });
    assert.deepEqual(
      receipts.map((row) => [row.quantity.toString(), Number(row.unitCostPrimary)]),
      [["6", 4], ["4", 4], ["3", 2.6667]]
    );
    assert.deepEqual([(await part(scope)).stock, (await part(scope)).onOrder], ["11", "0"]);
    await assertConsistent(scope);
  });

  test("an order closed short is open for the replacement only, and closed again after it", async () => {
    const scope = await setup("ret-closed");
    const bought = await order(scope, "10", "4", { receive: "6" });
    await closeOrder({ workspaceId: scope.workspaceId, orderId: bought.orderId });
    await sendBack(scope, bought, "2", { replacement: true });
    assert.deepEqual(await progress(scope, bought), ["ORDERED", "10", "6", "2", "2"]);
    assert.equal((await part(scope)).onOrder, "2");
    await assertConsistent(scope);
    await receive(scope, bought, "2");
    assert.deepEqual(await progress(scope, bought), ["CLOSED", "10", "8", "2", "0"]);
    assert.equal((await part(scope)).onOrder, "0");
    await assertConsistent(scope);

    // And once more: what was dropped stays dropped.
    await sendBack(scope, bought, "1", { replacement: true });
    assert.deepEqual(await progress(scope, bought), ["ORDERED", "10", "8", "3", "1"]);
    await assertConsistent(scope);
  });

  test("closing an order gives up a replacement that never came", async () => {
    const scope = await setup("ret-giveup");
    const bought = await order(scope, "10", "4");
    await sendBack(scope, bought, "3", { replacement: true });
    await closeOrder({ workspaceId: scope.workspaceId, orderId: bought.orderId });
    assert.deepEqual(await progress(scope, bought), ["CLOSED", "10", "10", "3", "0"]);
    assert.equal((await part(scope)).onOrder, "0");
    const [row] = (await detail(scope, bought)).returns;
    assert.deepEqual([row.replacement, row.awaitedQuantity, row.replacedQuantity], [true, "0", "0"]);
    await assertConsistent(scope);
  });

  test("a replacement can be returned again, up to all that arrived", async () => {
    const scope = await setup("ret-again");
    const bought = await order(scope, "2", "4");
    await sendBack(scope, bought, "2", { replacement: true });
    await assert.rejects(sendBack(scope, bought, "1"), /return-exceeds-received/);
    await receive(scope, bought, "2");
    await sendBack(scope, bought, "2");
    assert.deepEqual(await progress(scope, bought), ["RECEIVED", "2", "4", "4", "0"]);
    assert.equal((await part(scope)).stock, "0");
    await assertConsistent(scope);
  });

  test("a free-text item is returned without a stock movement", async () => {
    const scope = await setup("ret-free");
    const bought = await order(scope, "2", "4", { partId: null });
    await sendBack(scope, bought, "1", { locationId: null, replacement: true });
    assert.deepEqual(await progress(scope, bought), ["ORDERED", "2", "2", "1", "1"]);
    assert.equal(await prisma.inventoryEntry.count({ where: { workspaceId: scope.workspaceId } }), 0);
    const [row] = (await detail(scope, bought)).returns;
    assert.deepEqual([row.locationName, row.condition], [null, null]);
    await receive(scope, bought, "1");
    assert.deepEqual(await progress(scope, bought), ["RECEIVED", "2", "3", "1", "0"]);
    await assertConsistent(scope);
  });
});

describe("what a return refuses (#423)", () => {
  test("a refused return changes nothing", async () => {
    const scope = await setup("ret-refuse");
    const bought = await order(scope, "10", "4", { receive: "6" });
    const elsewhere = await order(scope, "1", "4", { partId: scope.otherPartId });
    await createInventoryEntry({
      workspaceId: scope.workspaceId, partId: scope.partId, entryType: "TRANSFER", quantity: "1",
      fromLocationId: scope.a, toLocationId: scope.a, condition: "NEW", toCondition: "USED"
    });
    const before = await snapshot(scope, bought);
    const cases: Array<[string, Partial<ReturnItemInput>, RegExp]> = [
      ["7", { condition: "NEW" }, /return-exceeds-received/],
      ["0", { condition: "NEW" }, /invalid-quantity/],
      ["-1", { condition: "NEW" }, /invalid-quantity/],
      ["1.5", { condition: "NEW" }, /fractional-quantity-not-allowed/],
      ["1", {}, /stock-condition-required/],
      ["6", { condition: "NEW" }, /insufficient-stock/],
      ["1", { condition: "NEW", locationId: scope.b }, /insufficient-stock/],
      ["1", { itemId: elsewhere.itemId, condition: "NEW" }, /purchase-order-item-not-found/]
    ];
    for (const [quantity, options, error] of cases) {
      await assert.rejects(sendBack(scope, bought, quantity, options), error, `${quantity} ${JSON.stringify(options)}`);
    }
    await assert.rejects(sendBack(scope, bought, "1", { locationId: null, condition: "NEW" }));
    assert.equal(await snapshot(scope, bought), before);
  });

  test("pieces a started build has reserved cannot go back", async () => {
    const scope = await setup("ret-reserved");
    const { workspaceId, userId } = scope;
    const bought = await order(scope, "5", "4");
    const design = await createDesign({
      userId, workspaceId, workspaceName: "Returns", name: "Board", catalogNumber: `BOARD-${uniqueSuffix()}`, unitId: scope.unitId
    });
    assert.ok(design.ok, JSON.stringify(design));
    const revision = await prisma.designRevision.findFirstOrThrow({ where: { workspaceId, designId: design.id } });
    const line = await createBomLineItem({
      userId, workspaceId, revisionId: revision.id,
      input: { designators: "R1, R2, R3", pinnedPartId: scope.partId, categoryId: null, matchers: [] }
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
      entries: [{ partId: scope.partId, sourceLocationId: scope.a, quantity: 3 }]
    });
    assert.ok(allocated.ok, JSON.stringify(allocated));
    const started = await startBuild({ userId, workspaceId, buildId });
    assert.ok(started.ok, JSON.stringify(started));

    const before = await snapshot(scope, bought);
    await assert.rejects(sendBack(scope, bought, "3"), /stock-reserved-by-build/);
    assert.equal(await snapshot(scope, bought), before);
    await sendBack(scope, bought, "2");
    assert.equal((await part(scope)).stock, "3");
    await assertConsistent(scope);
  });

  test("a draft and a cancelled order have nothing to return", async () => {
    const scope = await setup("ret-status");
    const draft = await createPurchaseOrder({ workspaceId: scope.workspaceId, supplierId: scope.supplierId, currency: "EUR" });
    const item = await addOrderItem({ workspaceId: scope.workspaceId, orderId: draft.id, partId: scope.partId, quantity: "1" });
    await assert.rejects(sendBack(scope, { orderId: draft.id, itemId: item.id }, "1"), /order-not-ordered/);
    const cancelled = await order(scope, "1", "4", { receive: "0" });
    await assert.rejects(sendBack(scope, cancelled, "1"), /return-exceeds-received/);
    await cancelOrder({ workspaceId: scope.workspaceId, orderId: cancelled.orderId });
    await assert.rejects(sendBack(scope, cancelled, "1"), /order-cancelled/);
  });

  test("two returns at once never send back more than was received", async () => {
    const scope = await setup("ret-race");
    await order(scope, "10", "4");
    const bought = await order(scope, "3", "4");
    const results = await Promise.allSettled([1, 2, 3].map(() => sendBack(scope, bought, "2")));
    assert.equal(results.filter((result) => result.status === "fulfilled").length, 1);
    assert.deepEqual(await progress(scope, bought), ["RECEIVED", "3", "3", "2", "0"]);
    await assertConsistent(scope);
  });

  test("the same request id books one return", async () => {
    const scope = await setup("ret-once");
    const bought = await order(scope, "10", "4");
    const once = { operation: "return" as const, requestId: "one", request: { quantity: "2" } };
    const send = () =>
      returnItem({
        workspaceId: scope.workspaceId, orderId: bought.orderId, itemId: bought.itemId,
        createdByUserId: scope.userId, quantity: "2", locationId: scope.a, once
      });
    assert.deepEqual(await send(), await send());
    assert.equal((await part(scope)).stock, "8");
  });
});

describe("where a return shows (#423)", () => {
  test("the part's history names the order of the return", async () => {
    const scope = await setup("ret-history");
    const bought = await order(scope, "10", "4");
    await sendBack(scope, bought, "3", { reason: "Bent pins" });
    const found = (await getPartInventoryHistory({ workspaceId: scope.workspaceId, partId: scope.partId })).find(
      (entry) => entry.entryType === "ISSUE"
    )!;
    assert.deepEqual([found.purchaseOrder?.id, found.purchaseOrder?.itemId, found.note], [bought.orderId, bought.itemId, "Bent pins"]);
  });

  test("REST and MCP return items as the interface does, with the permission to change orders", async () => {
    const scope = await setup("ret-api");
    const bought = await order(scope, "10", "4");
    const readWrite = await createTestToken(scope.userId, scope.workspaceId, { access: "read-write" });
    const readOnly = await createTestToken(scope.userId, scope.workspaceId, { access: "read-only" });
    const post = (token: string, body: Record<string, unknown>) =>
      returnRoute(
        new Request(`http://localhost/api/v1/purchase-orders/${bought.orderId}/return`, {
          method: "POST",
          headers: { ...bearer(token), "content-type": "application/json" },
          body: JSON.stringify(body)
        }),
        { params: Promise.resolve({ orderId: bought.orderId }) }
      );
    const body = { itemId: bought.itemId, quantity: "2", locationId: scope.a, requestId: "rest-1" };

    assert.equal((await post(readOnly.value, body)).status, 403);
    const response = await post(readWrite.value, body);
    assert.equal(response.status, 200);
    const returned = (await response.json()) as { items: Array<{ returnedQuantity: string }>; returns: unknown[] };
    assert.deepEqual([returned.items[0].returnedQuantity, returned.returns.length], ["2", 1]);
    assert.equal((await post(readWrite.value, body)).status, 200);
    assert.equal((await part(scope)).stock, "8");
    const tooMany = await post(readWrite.value, { ...body, quantity: "9", requestId: "rest-2" });
    assert.equal(tooMany.status, 409);
    assert.match(await tooMany.text(), /return-exceeds-received/);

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
            name: "return_purchase_order_item",
            arguments: { orderId: bought.orderId, itemId: bought.itemId, quantity: "1", locationId: scope.a, replacement: true }
          }
        })
      })
    );
    const text = await call.text();
    assert.equal(call.status, 200, text);
    assert.deepEqual(await progress(scope, bought), ["ORDERED", "10", "10", "3", "1"], text);
    await assertConsistent(scope);
  });
});
