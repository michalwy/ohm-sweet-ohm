import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { describe, test } from "node:test";

import { Prisma } from "../../src/generated/prisma/client";
import { getStockIntegrityReport } from "../../src/server/inventory/stockIntegrity";
import { prisma } from "./ownerPrisma";
import {
  addOrderItem,
  cancelOrder,
  closeOrder,
  createPurchaseOrder,
  deletePurchaseOrder,
  getPurchaseOrderDetail,
  markOrdered,
  receiveItems,
  revertOrderToDraft,
  updatePurchaseOrder
} from "../../src/server/purchase-orders/purchaseOrderMutations";

/**
 * Closing an order short, cancelling one, and receiving more than ordered (#408; the owner,
 * 2026-12-16, audit questions Q1 and Q2).
 */

async function createFixture() {
  const suffix = randomBytes(4).toString("hex");
  const workspace = await prisma.workspace.create({
    data: { name: `Close ${suffix}`, slug: `close-${suffix}` }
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
    data: { email: `close-${suffix}@example.com`, name: "Close Tester", emailVerified: true }
  });
  const createPart = (catalogNumber: string) =>
    prisma.part.create({
      data: { workspaceId: workspace.id, unitId: unit.id, manufacturerId: manufacturer.id, catalogNumber }
    });

  return {
    workspaceId: workspace.id,
    supplierId: supplier.id,
    locationId: location.id,
    userId: user.id,
    partA: (await createPart(`A-${suffix}`)).id,
    partB: (await createPart(`B-${suffix}`)).id
  };
}

async function onOrder(partId: string) {
  return (await prisma.part.findUniqueOrThrow({ where: { id: partId } })).onOrderQty.toString();
}

async function orderedOrder(
  f: Awaited<ReturnType<typeof createFixture>>,
  lines: Array<{ partId: string; quantity: string; unitPrice?: string; lineNetTotal?: string }>
) {
  const order = await createPurchaseOrder({ workspaceId: f.workspaceId, supplierId: f.supplierId });
  const items = [];
  for (const line of lines) {
    items.push(await addOrderItem({ workspaceId: f.workspaceId, orderId: order.id, ...line }));
  }
  await markOrdered({ workspaceId: f.workspaceId, orderId: order.id });
  return { orderId: order.id, itemIds: items.map((item) => item.id) };
}

async function assertConsistent(workspaceId: string) {
  const report = await getStockIntegrityReport({ workspaceId });
  assert.deepEqual(report.partQuantities.rows, []);
  assert.equal(report.consistent, true);
}

describe("closing a purchase order short (#408)", () => {
  test("drops exactly the undelivered remainder from On order and ends the order", async () => {
    const f = await createFixture();
    // Another ordered order of part A keeps its 7 on order throughout.
    await orderedOrder(f, [{ partId: f.partA, quantity: "7" }]);
    const { orderId, itemIds } = await orderedOrder(f, [
      { partId: f.partA, quantity: "10" },
      { partId: f.partB, quantity: "5" }
    ]);
    await receiveItems({
      workspaceId: f.workspaceId,
      orderId,
      createdByUserId: f.userId,
      items: [{ itemId: itemIds[0]!, quantity: "4", locationId: f.locationId }]
    });
    assert.equal(await onOrder(f.partA), "13");
    assert.equal(await onOrder(f.partB), "5");

    await closeOrder({ workspaceId: f.workspaceId, orderId });

    assert.equal(await onOrder(f.partA), "7");
    assert.equal(await onOrder(f.partB), "0");
    const detail = await getPurchaseOrderDetail(f.workspaceId, orderId);
    assert.equal(detail?.status, "CLOSED");
    assert.equal(detail?.items.find((item) => item.id === itemIds[0])?.receivedQuantity, "4");
    await assertConsistent(f.workspaceId);

    // Final: nothing more is received, edited, reverted, deleted or closed twice.
    await assert.rejects(
      receiveItems({
        workspaceId: f.workspaceId,
        orderId,
        createdByUserId: f.userId,
        items: [{ itemId: itemIds[1]!, quantity: "1", locationId: f.locationId }]
      }),
      { message: "order-closed" }
    );
    // Its number, unlike its notes (#739), stays as it is.
    await assert.rejects(updatePurchaseOrder({ workspaceId: f.workspaceId, orderId, orderNumber: "PO-X" }), {
      message: "order-closed"
    });
    await assert.rejects(revertOrderToDraft({ workspaceId: f.workspaceId, orderId }), {
      message: "order-not-ordered"
    });
    await assert.rejects(deletePurchaseOrder({ workspaceId: f.workspaceId, orderId }), {
      message: "received-orders-cannot-be-deleted"
    });
    await assert.rejects(closeOrder({ workspaceId: f.workspaceId, orderId }), { message: "order-closed" });
    assert.equal(await onOrder(f.partA), "7");
  });

  test("is refused while nothing is received: such an order is cancelled", async () => {
    const f = await createFixture();
    const { orderId } = await orderedOrder(f, [{ partId: f.partA, quantity: "3" }]);

    await assert.rejects(closeOrder({ workspaceId: f.workspaceId, orderId }), {
      message: "order-nothing-received"
    });
    assert.equal(await onOrder(f.partA), "3");
  });
});

describe("cancelling a purchase order (#408)", () => {
  test("drops its whole quantity from On order; the order is final and can be deleted", async () => {
    const f = await createFixture();
    await orderedOrder(f, [{ partId: f.partA, quantity: "7" }]);
    const { orderId, itemIds } = await orderedOrder(f, [
      { partId: f.partA, quantity: "10" },
      { partId: f.partB, quantity: "5" }
    ]);

    await cancelOrder({ workspaceId: f.workspaceId, orderId });

    assert.equal(await onOrder(f.partA), "7");
    assert.equal(await onOrder(f.partB), "0");
    assert.equal((await getPurchaseOrderDetail(f.workspaceId, orderId))?.status, "CANCELLED");
    await assertConsistent(f.workspaceId);

    await assert.rejects(
      receiveItems({
        workspaceId: f.workspaceId,
        orderId,
        createdByUserId: f.userId,
        items: [{ itemId: itemIds[0]!, quantity: "1", locationId: f.locationId }]
      }),
      { message: "order-cancelled" }
    );
    await assert.rejects(updatePurchaseOrder({ workspaceId: f.workspaceId, orderId, notes: "x" }), {
      message: "order-cancelled"
    });
    await assert.rejects(cancelOrder({ workspaceId: f.workspaceId, orderId }), { message: "order-cancelled" });

    // Deleting it moves nothing: its quantities left On order when it was cancelled.
    await deletePurchaseOrder({ workspaceId: f.workspaceId, orderId });
    assert.equal(await onOrder(f.partA), "7");
    assert.equal(await onOrder(f.partB), "0");
  });

  test("is refused once anything is received", async () => {
    const f = await createFixture();
    const { orderId, itemIds } = await orderedOrder(f, [{ partId: f.partA, quantity: "10" }]);
    await receiveItems({
      workspaceId: f.workspaceId,
      orderId,
      createdByUserId: f.userId,
      items: [{ itemId: itemIds[0]!, quantity: "1", locationId: f.locationId }]
    });

    await assert.rejects(cancelOrder({ workspaceId: f.workspaceId, orderId }), {
      message: "order-locked-after-receipt"
    });
    assert.equal(await onOrder(f.partA), "9");
    assert.equal((await getPurchaseOrderDetail(f.workspaceId, orderId))?.status, "ORDERED");
  });
});

describe("receiving more than ordered (#408)", () => {
  test("12 of an ordered 10 at a line cost of 10.00 books 12 at 0.8333 each and warns", async () => {
    const f = await createFixture();
    const { orderId, itemIds } = await orderedOrder(f, [
      { partId: f.partA, quantity: "10", unitPrice: "1", lineNetTotal: "10.00" }
    ]);

    const result = await receiveItems({
      workspaceId: f.workspaceId,
      orderId,
      createdByUserId: f.userId,
      items: [{ itemId: itemIds[0]!, quantity: "12", locationId: f.locationId }]
    });

    assert.deepEqual(result.overDeliveries, [
      { itemId: itemIds[0], orderedQuantity: "10", receivedQuantity: "12" }
    ]);
    const entry = await prisma.inventoryEntry.findFirstOrThrow({ where: { partId: f.partA } });
    assert.equal(entry.quantity.toString(), "12");
    assert.equal(entry.unitCost?.toDecimalPlaces(4).toString(), "0.8333");
    assert.equal(entry.unitCostPrimary?.toDecimalPlaces(4).toString(), "0.8333");
    const part = await prisma.part.findUniqueOrThrow({ where: { id: f.partA } });
    assert.equal(part.currentStock.toString(), "12");
    assert.equal(part.onOrderQty.toString(), "0");
    assert.equal(part.avgNetCostPrimary?.toDecimalPlaces(4).toString(), "0.8333");
    assert.equal((await getPurchaseOrderDetail(f.workspaceId, orderId))?.status, "RECEIVED");
    await assertConsistent(f.workspaceId);
  });

  test("an extra arriving after the ordered quantity comes at no cost: the line's cost is booked once", async () => {
    const f = await createFixture();
    const { orderId, itemIds } = await orderedOrder(f, [
      { partId: f.partA, quantity: "10", unitPrice: "1", lineNetTotal: "10.00" },
      { partId: f.partB, quantity: "1" }
    ]);
    const receive = (quantity: string) =>
      receiveItems({
        workspaceId: f.workspaceId,
        orderId,
        createdByUserId: f.userId,
        items: [{ itemId: itemIds[0]!, quantity, locationId: f.locationId }]
      });

    assert.deepEqual((await receive("8")).overDeliveries, []);
    // 2 still outstanding, 4 arrive: the 2 outstanding carry 2.00, shared by the 4.
    assert.deepEqual((await receive("4")).overDeliveries, [
      { itemId: itemIds[0], orderedQuantity: "10", receivedQuantity: "12" }
    ]);
    assert.deepEqual((await receive("1")).overDeliveries, [
      { itemId: itemIds[0], orderedQuantity: "10", receivedQuantity: "13" }
    ]);

    const entries = await prisma.inventoryEntry.findMany({
      where: { partId: f.partA },
      orderBy: { createdAt: "asc" }
    });
    assert.deepEqual(
      entries.map((entry) => [entry.quantity.toString(), entry.unitCost?.toDecimalPlaces(4).toString()]),
      [
        ["8", "1"],
        ["4", "0.5"],
        ["1", "0"]
      ]
    );
    const booked = entries.reduce(
      (sum, entry) => sum.plus(entry.quantity.mul(entry.unitCost ?? 0)),
      new Prisma.Decimal(0)
    );
    assert.equal(booked.toDecimalPlaces(4).toString(), "10");
    assert.equal(await onOrder(f.partA), "0");
    // Part B is still outstanding, so the order stays open.
    assert.equal((await getPurchaseOrderDetail(f.workspaceId, orderId))?.status, "ORDERED");
    await assertConsistent(f.workspaceId);
  });
});
