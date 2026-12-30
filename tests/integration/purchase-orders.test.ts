import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { randomBytes } from "node:crypto";

import { prisma } from "./ownerPrisma";
import {
  createPurchaseOrder,
  updatePurchaseOrder,
  deletePurchaseOrder,
  addOrderItem,
  addOrderItems,
  updateOrderItem,
  removeOrderItem,
  markOrdered,
  receiveItems,
  revertOrderToDraft,
  getPurchaseOrders,
  getPurchaseOrderDetail,
  getPurchaseOrderSummary,
  addAdditionalCost,
  updateAdditionalCost,
  deleteAdditionalCost
} from "../../src/server/purchase-orders/purchaseOrderMutations";
import {
  createShoppingList,
  addShoppingListItem,
  convertShoppingListToOrder
} from "../../src/server/shopping-lists/shoppingListMutations";

function uniqueSuffix(label: string) {
  return `${label}-${randomBytes(4).toString("hex")}`;
}

async function createFixture(suffix: string) {
  const normalized = suffix.toLowerCase().replace(/[^a-z0-9]+/g, "-");

  const workspace = await prisma.workspace.create({
    data: {
      name: `PO Workspace ${suffix}`,
      slug: `po-workspace-${normalized}`
    }
  });

  const unit = await prisma.unit.create({
    data: {
      workspaceId: workspace.id,
      name: `PO Unit ${suffix}`,
      normalizedName: `po-unit-${normalized}`,
      symbol: "pcs",
      allowsFraction: false
    }
  });

  const manufacturer = await prisma.organization.create({
    data: {
      workspaceId: workspace.id,
      name: `PO Manufacturer ${suffix}`,
      normalizedName: `po-manufacturer-${normalized}`
    }
  });

  const supplier = await prisma.organization.create({
    data: {
      workspaceId: workspace.id,
      name: `PO Supplier ${suffix}`,
      normalizedName: `po-supplier-${normalized}`
    }
  });

  const location = await prisma.storageLocation.create({
    data: {
      workspaceId: workspace.id,
      name: `PO Location ${suffix}`,
      normalizedName: `po-location-${normalized}`,
      isAssignable: true
    }
  });

  const part = await prisma.part.create({
    data: {
      workspaceId: workspace.id,
      unitId: unit.id,
      manufacturerId: manufacturer.id,
      catalogNumber: `PO-PART-${normalized}`
    }
  });

  const user = await prisma.user.create({
    data: {
      email: `po-user-${normalized}@example.com`,
      name: "PO Test User",
      emailVerified: true
    }
  });

  return {
    workspaceId: workspace.id,
    partId: part.id,
    supplierId: supplier.id,
    locationId: location.id,
    userId: user.id
  };
}

describe("purchase orders — CRUD", () => {
  test("creates, reads, updates, and deletes a draft order", async () => {
    const suffix = uniqueSuffix("crud");
    const { workspaceId, supplierId } = await createFixture(suffix);

    const order = await createPurchaseOrder({
      workspaceId,
      supplierId,
      orderNumber: "PO-2026-001",
      notes: "Urgent"
    });

    assert.equal(order.status, "DRAFT");
    assert.equal(order.orderNumber, "PO-2026-001");
    assert.equal(order.notes, "Urgent");

    const orders = await getPurchaseOrders(workspaceId);
    assert.equal(orders.items.length, 1);
    assert.equal(orders.items[0].supplierName.startsWith("PO Supplier"), true);
    assert.equal(orders.items[0].status, "DRAFT");

    await updatePurchaseOrder({
      workspaceId,
      orderId: order.id,
      orderNumber: "PO-2026-002",
      notes: null
    });

    const updated = await getPurchaseOrders(workspaceId);
    assert.equal(updated.items[0].orderNumber, "PO-2026-002");

    await deletePurchaseOrder({ workspaceId, orderId: order.id });

    const after = await getPurchaseOrders(workspaceId);
    assert.equal(after.items.length, 0);
  });

  test("rejects delete of received order", async () => {
    const suffix = uniqueSuffix("delete-received");
    const { workspaceId, supplierId, partId, locationId, userId } = await createFixture(suffix);

    const order = await createPurchaseOrder({ workspaceId, supplierId });
    const item = await addOrderItem({ workspaceId, orderId: order.id, partId, quantity: "2" });
    await markOrdered({ workspaceId, orderId: order.id });
    await receiveItems({
      workspaceId,
      orderId: order.id,
      createdByUserId: userId,
      items: [{ itemId: item.id, quantity: "2", locationId }]
    });

    await assert.rejects(
      () => deletePurchaseOrder({ workspaceId, orderId: order.id }),
      { message: "received-orders-cannot-be-deleted" }
    );
  });

  test("allows delete of ordered (non-received) order and restores quantities", async () => {
    const suffix = uniqueSuffix("delete-ordered");
    const { workspaceId, supplierId, partId } = await createFixture(suffix);

    const list = await createShoppingList({ workspaceId, name: "Del Ordered SL" });
    const slItem = await addShoppingListItem({ workspaceId, listId: list.id, partId, quantity: "3" });
    const poOrder = await convertShoppingListToOrder({
      workspaceId,
      listId: list.id,
      selectedItemIds: [slItem.id],
      supplierId
    });
    await addOrderItem({ workspaceId, orderId: poOrder.id, partId, quantity: "2" });
    await markOrdered({ workspaceId, orderId: poOrder.id });

    await deletePurchaseOrder({ workspaceId, orderId: poOrder.id });

    const { plannedQty, onOrderQty } = await getPartQtys(partId);
    // SL item still exists → its qty back in plannedQty; direct item gone
    assert.equal(plannedQty, 3);
    assert.equal(onOrderQty, 0);
  });

  test("does not return orders from another workspace", async () => {
    const suffixA = uniqueSuffix("iso-a");
    const suffixB = uniqueSuffix("iso-b");
    const { workspaceId: wsA, supplierId: supA } = await createFixture(suffixA);
    const { workspaceId: wsB } = await createFixture(suffixB);

    await createPurchaseOrder({ workspaceId: wsA, supplierId: supA });

    const ordersB = await getPurchaseOrders(wsB);
    assert.equal(ordersB.items.length, 0);
  });
});

describe("purchase orders — items", () => {
  test("adds, updates, and removes an item", async () => {
    const suffix = uniqueSuffix("items");
    const { workspaceId, supplierId, partId } = await createFixture(suffix);

    const order = await createPurchaseOrder({ workspaceId, supplierId, currency: "EUR" });
    const item = await addOrderItem({
      workspaceId,
      orderId: order.id,
      partId,
      quantity: "10",
      supplierSku: "SKU-123",
      unitPrice: "1.50",
      currency: "EUR",
      notes: "Bulk"
    });

    const detail = await getPurchaseOrderDetail(workspaceId, order.id);
    assert.ok(detail);
    assert.equal(detail.items.length, 1);
    assert.equal(detail.items[0].quantity, "10");
    assert.equal(detail.items[0].supplierSku, "SKU-123");
    assert.equal(detail.items[0].unitPrice, "1.5");
    assert.equal(detail.items[0].currency, "EUR");
    assert.equal(detail.items[0].receivedQuantity, "0");

    const orders = await getPurchaseOrders(workspaceId);
    assert.equal(orders.items[0].itemCount, 1);

    await updateOrderItem({
      workspaceId,
      orderId: order.id,
      itemId: item.id,
      quantity: "20",
      supplierSku: "SKU-456",
      unitPrice: null,
      currency: null,
      notes: null
    });

    const detailAfterUpdate = await getPurchaseOrderDetail(workspaceId, order.id);
    assert.ok(detailAfterUpdate);
    assert.equal(detailAfterUpdate.items[0].quantity, "20");
    assert.equal(detailAfterUpdate.items[0].supplierSku, "SKU-456");
    assert.equal(detailAfterUpdate.items[0].unitPrice, null);

    await removeOrderItem({ workspaceId, orderId: order.id, itemId: item.id });

    const detailAfterRemove = await getPurchaseOrderDetail(workspaceId, order.id);
    assert.ok(detailAfterRemove);
    assert.equal(detailAfterRemove.items.length, 0);
  });

  test("back-calculates unit price when line total is edited directly", async () => {
    const suffix = uniqueSuffix("items-line-total");
    const { workspaceId, supplierId, partId } = await createFixture(suffix);

    const order = await createPurchaseOrder({ workspaceId, supplierId, currency: "EUR" });
    const item = await addOrderItem({
      workspaceId,
      orderId: order.id,
      partId,
      quantity: "10",
      unitPrice: "1.50",
      currency: "EUR",
      notes: null
    });

    // Editing the line total to 100 for a quantity of 10 should back-calculate unitPrice to 10.
    await updateOrderItem({
      workspaceId,
      orderId: order.id,
      itemId: item.id,
      quantity: "10",
      unitPrice: "10.0000000000",
      lineNetTotal: "100",
      currency: "EUR",
      notes: null
    });

    const detail = await getPurchaseOrderDetail(workspaceId, order.id);
    assert.ok(detail);
    assert.equal(detail.items[0].unitPrice, "10");
    assert.equal(detail.items[0].lineNetValue, "100.00");
  });

  test("rejects adding item to received order", async () => {
    const suffix = uniqueSuffix("item-received");
    const { workspaceId, supplierId, partId, locationId, userId } = await createFixture(suffix);

    const order = await createPurchaseOrder({ workspaceId, supplierId });
    const item = await addOrderItem({ workspaceId, orderId: order.id, partId, quantity: "1" });
    await markOrdered({ workspaceId, orderId: order.id });
    await receiveItems({
      workspaceId,
      orderId: order.id,
      createdByUserId: userId,
      items: [{ itemId: item.id, quantity: "1", locationId }]
    });

    await assert.rejects(
      () => addOrderItem({ workspaceId, orderId: order.id, partId, quantity: "1" }),
      { message: "order-already-received" }
    );
  });
});

describe("purchase orders — status transitions", () => {
  test("markOrdered sets status ORDERED and records orderedAt", async () => {
    const suffix = uniqueSuffix("mark-ordered");
    const { workspaceId, supplierId, partId } = await createFixture(suffix);

    const order = await createPurchaseOrder({ workspaceId, supplierId });
    await addOrderItem({ workspaceId, orderId: order.id, partId, quantity: "5" });
    await markOrdered({ workspaceId, orderId: order.id });

    const detail = await getPurchaseOrderDetail(workspaceId, order.id);
    assert.ok(detail);
    assert.equal(detail.status, "ORDERED");
    assert.ok(detail.orderedAt !== null);
  });

  test("rejects markOrdered on empty order", async () => {
    const suffix = uniqueSuffix("mark-empty");
    const { workspaceId, supplierId } = await createFixture(suffix);

    const order = await createPurchaseOrder({ workspaceId, supplierId });

    await assert.rejects(
      () => markOrdered({ workspaceId, orderId: order.id }),
      { message: "order-has-no-items" }
    );
  });

  test("rejects markOrdered when already ordered", async () => {
    const suffix = uniqueSuffix("mark-twice");
    const { workspaceId, supplierId, partId } = await createFixture(suffix);

    const order = await createPurchaseOrder({ workspaceId, supplierId });
    await addOrderItem({ workspaceId, orderId: order.id, partId, quantity: "1" });
    await markOrdered({ workspaceId, orderId: order.id });

    await assert.rejects(
      () => markOrdered({ workspaceId, orderId: order.id }),
      { message: "order-not-in-draft" }
    );
  });
});

describe("purchase orders — receive flow", () => {
  test("partial receive: updates receivedQuantity and creates RECEIPT inventory entry", async () => {
    const suffix = uniqueSuffix("partial-receive");
    const { workspaceId, supplierId, partId, locationId, userId } = await createFixture(suffix);

    const order = await createPurchaseOrder({ workspaceId, supplierId });
    const item = await addOrderItem({ workspaceId, orderId: order.id, partId, quantity: "10" });
    await markOrdered({ workspaceId, orderId: order.id });

    await receiveItems({
      workspaceId,
      orderId: order.id,
      createdByUserId: userId,
      items: [{ itemId: item.id, quantity: "4", locationId }]
    });

    const detail = await getPurchaseOrderDetail(workspaceId, order.id);
    assert.ok(detail);
    assert.equal(detail.status, "ORDERED");
    assert.equal(detail.items[0].receivedQuantity, "4");

    const inventoryEntries = await prisma.inventoryEntry.findMany({
      where: { workspaceId, partId }
    });
    assert.equal(inventoryEntries.length, 1);
    assert.equal(inventoryEntries[0].entryType, "RECEIPT");
    assert.equal(inventoryEntries[0].quantity.toString(), "4");
    assert.equal(inventoryEntries[0].toLocationId, locationId);
  });

  test("full receive: auto-advances status to RECEIVED", async () => {
    const suffix = uniqueSuffix("full-receive");
    const { workspaceId, supplierId, partId, locationId, userId } = await createFixture(suffix);

    const order = await createPurchaseOrder({ workspaceId, supplierId });
    const item = await addOrderItem({ workspaceId, orderId: order.id, partId, quantity: "5" });
    await markOrdered({ workspaceId, orderId: order.id });

    await receiveItems({
      workspaceId,
      orderId: order.id,
      createdByUserId: userId,
      items: [{ itemId: item.id, quantity: "5", locationId }]
    });

    const detail = await getPurchaseOrderDetail(workspaceId, order.id);
    assert.ok(detail);
    assert.equal(detail.status, "RECEIVED");
    assert.equal(detail.items[0].receivedQuantity, "5");
  });

  test("two-step partial receive: RECEIPT created per step, auto-advances on completion", async () => {
    const suffix = uniqueSuffix("two-step");
    const { workspaceId, supplierId, partId, locationId, userId } = await createFixture(suffix);

    const order = await createPurchaseOrder({ workspaceId, supplierId });
    const item = await addOrderItem({ workspaceId, orderId: order.id, partId, quantity: "6" });
    await markOrdered({ workspaceId, orderId: order.id });

    await receiveItems({
      workspaceId,
      orderId: order.id,
      createdByUserId: userId,
      items: [{ itemId: item.id, quantity: "2", locationId }]
    });

    const afterFirst = await getPurchaseOrderDetail(workspaceId, order.id);
    assert.ok(afterFirst);
    assert.equal(afterFirst.status, "ORDERED");
    assert.equal(afterFirst.items[0].receivedQuantity, "2");

    await receiveItems({
      workspaceId,
      orderId: order.id,
      createdByUserId: userId,
      items: [{ itemId: item.id, quantity: "4", locationId }]
    });

    const afterSecond = await getPurchaseOrderDetail(workspaceId, order.id);
    assert.ok(afterSecond);
    assert.equal(afterSecond.status, "RECEIVED");
    assert.equal(afterSecond.items[0].receivedQuantity, "6");

    const entries = await prisma.inventoryEntry.findMany({
      where: { workspaceId, partId },
      orderBy: { createdAt: "asc" }
    });
    assert.equal(entries.length, 2);
    assert.equal(entries[0].quantity.toString(), "2");
    assert.equal(entries[1].quantity.toString(), "4");
  });

  test("receiving more than ordered books it all into stock and warns (#408)", async () => {
    const suffix = uniqueSuffix("exceed-qty");
    const { workspaceId, supplierId, partId, locationId, userId } = await createFixture(suffix);

    const order = await createPurchaseOrder({ workspaceId, supplierId });
    const item = await addOrderItem({ workspaceId, orderId: order.id, partId, quantity: "3" });
    await markOrdered({ workspaceId, orderId: order.id });

    const result = await receiveItems({
      workspaceId,
      orderId: order.id,
      createdByUserId: userId,
      items: [{ itemId: item.id, quantity: "10", locationId }]
    });

    assert.deepEqual(result.overDeliveries, [
      { itemId: item.id, orderedQuantity: "3", receivedQuantity: "10" }
    ]);
    const part = await prisma.part.findUniqueOrThrow({ where: { id: partId } });
    assert.equal(part.currentStock.toString(), "10");
    assert.equal(part.onOrderQty.toString(), "0");
    const detail = await getPurchaseOrderDetail(workspaceId, order.id);
    assert.equal(detail?.status, "RECEIVED");
    // The panel shows these two as the list does, also for an order that is not on the list (#802).
    const summary = await getPurchaseOrderSummary(workspaceId, order.id);
    assert.ok(detail?.receivedAt);
    assert.equal(detail.receivedAt, summary?.receivedAt);
    assert.equal(detail.createdByName, summary?.createdByName);
  });

  test("rejects receive to an archived location", async () => {
    const suffix = uniqueSuffix("archived-loc");
    const { workspaceId, supplierId, partId, userId } = await createFixture(suffix);

    const normalized = suffix.toLowerCase().replace(/[^a-z0-9]+/g, "-");
    const archivedLocation = await prisma.storageLocation.create({
      data: {
        workspaceId,
        name: `PO Archived Loc ${suffix}`,
        normalizedName: `po-archived-loc-${normalized}`,
        isAssignable: true,
        isArchived: true
      }
    });

    const order = await createPurchaseOrder({ workspaceId, supplierId });
    const item = await addOrderItem({ workspaceId, orderId: order.id, partId, quantity: "2" });
    await markOrdered({ workspaceId, orderId: order.id });

    await assert.rejects(
      () =>
        receiveItems({
          workspaceId,
          orderId: order.id,
          createdByUserId: userId,
          items: [{ itemId: item.id, quantity: "2", locationId: archivedLocation.id }]
        }),
      { message: "location-archived" }
    );
  });

  test("rejects receive on draft order", async () => {
    const suffix = uniqueSuffix("receive-draft");
    const { workspaceId, supplierId, partId, locationId, userId } = await createFixture(suffix);

    const order = await createPurchaseOrder({ workspaceId, supplierId });
    const item = await addOrderItem({ workspaceId, orderId: order.id, partId, quantity: "1" });

    await assert.rejects(
      () =>
        receiveItems({
          workspaceId,
          orderId: order.id,
          createdByUserId: userId,
          items: [{ itemId: item.id, quantity: "1", locationId }]
        }),
      { message: "order-not-ordered" }
    );
  });
});

async function createSecondPart(workspaceId: string, manufacturerId: string, unitId: string, suffix: string) {
  const normalized = `${suffix}-second`.toLowerCase().replace(/[^a-z0-9]+/g, "-");
  const part = await prisma.part.create({
    data: {
      workspaceId,
      unitId,
      manufacturerId,
      catalogNumber: `PO-PART-${normalized}`
    }
  });
  return part.id;
}

describe("purchase orders — additional costs", () => {
  test("adds, updates, and deletes an additional cost, folding it into order totals", async () => {
    const suffix = uniqueSuffix("addl-crud");
    const { workspaceId, supplierId, partId } = await createFixture(suffix);

    const order = await createPurchaseOrder({ workspaceId, supplierId, currency: "EUR" });
    await addOrderItem({ workspaceId, orderId: order.id, partId, quantity: "10", unitPrice: "1.00", currency: "EUR" });

    const cost = await addAdditionalCost({ workspaceId, orderId: order.id, label: "Shipping", amount: "12.00" });

    const detail = await getPurchaseOrderDetail(workspaceId, order.id);
    assert.ok(detail);
    assert.equal(detail.additionalCosts.length, 1);
    assert.equal(detail.additionalCosts[0].label, "Shipping");
    assert.equal(detail.additionalCosts[0].amount, "12.00");
    // lineNetValue is 10.00, plus 12.00 shipping = 22.00
    assert.equal(detail.totalNetValue, "22.00");
    assert.equal(detail.totalGrossValue, "22.00");
    assert.equal(detail.totalNetValuePrimary, "22.00");

    await updateAdditionalCost({ workspaceId, orderId: order.id, costId: cost.id, label: "Customs", amount: "5.00" });
    const afterUpdate = await getPurchaseOrderDetail(workspaceId, order.id);
    assert.equal(afterUpdate?.additionalCosts[0].label, "Customs");
    assert.equal(afterUpdate?.totalNetValue, "15.00");

    await deleteAdditionalCost({ workspaceId, orderId: order.id, costId: cost.id });
    const afterDelete = await getPurchaseOrderDetail(workspaceId, order.id);
    assert.equal(afterDelete?.additionalCosts.length, 0);
    assert.equal(afterDelete?.totalNetValue, "10.00");
  });

  test("locks the additional costs there are once any item on the order has been received", async () => {
    const suffix = uniqueSuffix("addl-locked");
    const { workspaceId, supplierId, partId, locationId, userId } = await createFixture(suffix);

    const order = await createPurchaseOrder({ workspaceId, supplierId, currency: "EUR" });
    const item = await addOrderItem({ workspaceId, orderId: order.id, partId, quantity: "2", unitPrice: "1.00", currency: "EUR" });
    const cost = await addAdditionalCost({ workspaceId, orderId: order.id, label: "Shipping", amount: "4.00" });
    await markOrdered({ workspaceId, orderId: order.id });

    await receiveItems({
      workspaceId,
      orderId: order.id,
      createdByUserId: userId,
      items: [{ itemId: item.id, quantity: "1", locationId }]
    });

    // A cost that comes later is added, not refused (the owner, 2026-12-25, #714): purchase-order-late-costs.
    await addAdditionalCost({ workspaceId, orderId: order.id, label: "Customs", amount: "1.00" });
    await assert.rejects(
      () => updateAdditionalCost({ workspaceId, orderId: order.id, costId: cost.id, label: "Shipping", amount: "9.00" }),
      { message: "additional-costs-locked-after-receive" }
    );
    await assert.rejects(
      () => deleteAdditionalCost({ workspaceId, orderId: order.id, costId: cost.id }),
      { message: "additional-costs-locked-after-receive" }
    );
  });

  test("allocates additional costs proportionally by line net value, stable across partial receives", async () => {
    const suffix = uniqueSuffix("addl-allocate");
    const { workspaceId, supplierId, partId: partAId, locationId, userId } = await createFixture(suffix);

    const part = await prisma.part.findUniqueOrThrow({ where: { id: partAId }, select: { manufacturerId: true, unitId: true } });
    const partBId = await createSecondPart(workspaceId, part.manufacturerId, part.unitId, suffix);

    const order = await createPurchaseOrder({ workspaceId, supplierId, currency: "EUR" });
    // Part A: 3 units @ 10.00 net => lineNetValue 30.00
    const itemA = await addOrderItem({
      workspaceId, orderId: order.id, partId: partAId, quantity: "3", unitPrice: "10.00", currency: "EUR"
    });
    // Part B: 7 units @ 10.00 net => lineNetValue 70.00
    const itemB = await addOrderItem({
      workspaceId, orderId: order.id, partId: partBId, quantity: "7", unitPrice: "10.00", currency: "EUR"
    });
    await addAdditionalCost({ workspaceId, orderId: order.id, label: "Shipping", amount: "12.00" });
    await markOrdered({ workspaceId, orderId: order.id });

    // Receive part A fully in one shot, part B split across two partial receives.
    await receiveItems({
      workspaceId,
      orderId: order.id,
      createdByUserId: userId,
      items: [{ itemId: itemA.id, quantity: "3", locationId }]
    });
    await receiveItems({
      workspaceId,
      orderId: order.id,
      createdByUserId: userId,
      items: [{ itemId: itemB.id, quantity: "2", locationId }]
    });
    await receiveItems({
      workspaceId,
      orderId: order.id,
      createdByUserId: userId,
      items: [{ itemId: itemB.id, quantity: "5", locationId }]
    });

    const entriesA = await prisma.inventoryEntry.findMany({ where: { workspaceId, partId: partAId } });
    const entriesB = await prisma.inventoryEntry.findMany({ where: { workspaceId, partId: partBId }, orderBy: { createdAt: "asc" } });

    // Part A: share = 12 * (30/100) = 3.6, per unit = 3.6 / 3 = 1.2 → unitCost 10 + 1.2 = 11.2
    assert.equal(entriesA.length, 1);
    assert.equal(entriesA[0].unitCost?.toString(), "11.2");
    assert.equal(entriesA[0].unitCostPrimary?.toString(), "11.2");

    // Part B: share = 12 * (70/100) = 8.4, per unit = 8.4 / 7 = 1.2 → unitCost 10 + 1.2 = 11.2
    // Stable across both partial receives (2 units then 5 units).
    assert.equal(entriesB.length, 2);
    assert.equal(entriesB[0].unitCost?.toString(), "11.2");
    assert.equal(entriesB[1].unitCost?.toString(), "11.2");
    assert.equal(entriesB[0].unitCostPrimary?.toString(), "11.2");
    assert.equal(entriesB[1].unitCostPrimary?.toString(), "11.2");
  });

  test("additional cost lines carry their own tax rate, same as regular PO items", async () => {
    const suffix = uniqueSuffix("addl-tax");
    const { workspaceId, supplierId, partId, locationId, userId } = await createFixture(suffix);

    const order = await createPurchaseOrder({ workspaceId, supplierId, currency: "EUR" });
    // Tax-free item: qty 1 @ 100.00 net (no order/item tax rate).
    const item = await addOrderItem({
      workspaceId, orderId: order.id, partId, quantity: "1", unitPrice: "100.00", currency: "EUR"
    });
    // Shipping cost with its own 20% tax override.
    await addAdditionalCost({ workspaceId, orderId: order.id, label: "Shipping", amount: "10.00", taxRate: "20" });

    const detail = await getPurchaseOrderDetail(workspaceId, order.id);
    assert.ok(detail);
    assert.equal(detail.additionalCosts[0].amount, "10.00");
    assert.equal(detail.additionalCosts[0].grossAmount, "12.00");
    // Net total: 100 (item) + 10 (cost) = 110. Gross total: 100 (item, 0% tax) + 12 (cost, 20% tax) = 112.
    assert.equal(detail.totalNetValue, "110.00");
    assert.equal(detail.totalGrossValue, "112.00");
    assert.equal(detail.totalNetValuePrimary, "110.00");
    assert.equal(detail.totalGrossValuePrimary, "112.00");

    await markOrdered({ workspaceId, orderId: order.id });
    await receiveItems({
      workspaceId,
      orderId: order.id,
      createdByUserId: userId,
      items: [{ itemId: item.id, quantity: "1", locationId }]
    });

    const entries = await prisma.inventoryEntry.findMany({ where: { workspaceId, partId } });
    assert.equal(entries.length, 1);
    // Net unit cost: 100 (item) + 10 (full shipping share, single item) = 110.
    assert.equal(entries[0].unitCost?.toString(), "110");
    assert.equal(entries[0].unitCostPrimary?.toString(), "110");
    // Gross unit cost: 100 (item base, 0% tax) + 12 (shipping share, 20% tax) = 112.
    assert.equal(entries[0].unitGrossCostPrimary?.toString(), "112");
  });
});

describe("purchase orders — changing the order's tax rate (#374)", () => {
  test("gross amounts that take the order's rate follow it; rows with their own rate do not", async () => {
    const suffix = uniqueSuffix("tax-change");
    const { workspaceId, supplierId, partId, locationId, userId } = await createFixture(suffix);
    const part = await prisma.part.findUniqueOrThrow({ where: { id: partId }, select: { manufacturerId: true, unitId: true } });
    const partBId = await createSecondPart(workspaceId, part.manufacturerId, part.unitId, suffix);

    const order = await createPurchaseOrder({ workspaceId, supplierId, currency: "EUR", taxRate: "23" });
    const item = await addOrderItem({
      workspaceId, orderId: order.id, partId, quantity: "1", unitPrice: "100.00", currency: "EUR"
    });
    await addOrderItem({
      workspaceId, orderId: order.id, partId: partBId, quantity: "1", unitPrice: "50.00", currency: "EUR", taxRate: "5"
    });
    await addAdditionalCost({ workspaceId, orderId: order.id, label: "Shipping", amount: "10.00" });
    await addAdditionalCost({ workspaceId, orderId: order.id, label: "Own", amount: "10.00", taxRate: "0" });

    const before = await getPurchaseOrderDetail(workspaceId, order.id);
    // 123 + 52.50 + 12.30 + 10 = 197.80
    assert.equal(before?.totalGrossValue, "197.80");

    await updatePurchaseOrder({ workspaceId, orderId: order.id, currency: "EUR", taxRate: "8" });

    const after = await getPurchaseOrderDetail(workspaceId, order.id);
    assert.ok(after);
    const byPart = new Map(after.items.map((i) => [i.partId, i]));
    assert.equal(byPart.get(partId)?.lineGrossValue, "108.00");
    assert.equal(byPart.get(partId)?.lineGrossValuePrimary, "108.00");
    assert.equal(byPart.get(partBId)?.lineGrossValue, "52.50");
    const costs = new Map(after.additionalCosts.map((c) => [c.label, c]));
    assert.equal(costs.get("Shipping")?.grossAmount, "10.80");
    assert.equal(costs.get("Shipping")?.grossAmountPrimary, "10.80");
    assert.equal(costs.get("Own")?.grossAmount, "10.00");
    // 108 + 52.50 + 10.80 + 10 = 181.30
    assert.equal(after.totalGrossValue, "181.30");
    assert.equal(after.totalGrossValuePrimary, "181.30");

    await markOrdered({ workspaceId, orderId: order.id });
    await receiveItems({
      workspaceId, orderId: order.id, createdByUserId: userId,
      items: [{ itemId: item.id, quantity: "1", locationId }]
    });
    const entries = await prisma.inventoryEntry.findMany({ where: { workspaceId, partId } });
    // 108 (line) + 10.80 (shipping share, 8 %) + 10 * 100/150 share of the 0 % cost... shipping and own
    // costs are allocated by net value: item 100 of 150.
    const expected = 108 + (10.8 + 10) * (100 / 150);
    assert.ok(Math.abs(Number(entries[0].unitGrossCostPrimary) - expected) < 0.01);
  });
});

async function getPartQtys(partId: string) {
  const part = await prisma.part.findUniqueOrThrow({
    where: { id: partId },
    select: { plannedQty: true, onOrderQty: true }
  });
  return {
    plannedQty: part.plannedQty.toNumber(),
    onOrderQty: part.onOrderQty.toNumber()
  };
}

describe("plannedQty / onOrderQty maintenance — purchase orders", () => {
  test("addOrderItem without source increments plannedQty", async () => {
    const suffix = uniqueSuffix("poq-add-direct");
    const { workspaceId, partId, supplierId } = await createFixture(suffix);

    const order = await createPurchaseOrder({ workspaceId, supplierId });
    await addOrderItem({ workspaceId, orderId: order.id, partId, quantity: "4" });

    const { plannedQty, onOrderQty } = await getPartQtys(partId);
    assert.equal(plannedQty, 4);
    assert.equal(onOrderQty, 0);
  });

  test("addOrderItem with sourceShoppingListItemId does not change plannedQty", async () => {
    const suffix = uniqueSuffix("poq-add-src");
    const { workspaceId, partId, supplierId } = await createFixture(suffix);

    const list = await createShoppingList({ workspaceId, name: "PO SL Source" });
    const slItem = await addShoppingListItem({ workspaceId, listId: list.id, partId, quantity: "5" });

    const qtyBefore = await getPartQtys(partId);

    const order = await createPurchaseOrder({ workspaceId, supplierId });
    await addOrderItem({
      workspaceId,
      orderId: order.id,
      partId,
      quantity: "5",
      sourceShoppingListItemId: slItem.id
    });

    const { plannedQty } = await getPartQtys(partId);
    assert.equal(plannedQty, qtyBefore.plannedQty);
  });

  test("updateOrderItem (DRAFT, no source) adjusts plannedQty", async () => {
    const suffix = uniqueSuffix("poq-upd-direct");
    const { workspaceId, partId, supplierId } = await createFixture(suffix);

    const order = await createPurchaseOrder({ workspaceId, supplierId });
    const item = await addOrderItem({ workspaceId, orderId: order.id, partId, quantity: "4" });
    await updateOrderItem({ workspaceId, orderId: order.id, itemId: item.id, quantity: "7" });

    const { plannedQty } = await getPartQtys(partId);
    assert.equal(plannedQty, 7);
  });

  test("updateOrderItem (DRAFT, from SL) moves plannedQty to the order item's own quantity (#407)", async () => {
    const suffix = uniqueSuffix("poq-upd-src");
    const { workspaceId, partId, supplierId } = await createFixture(suffix);

    const list = await createShoppingList({ workspaceId, name: "PO SL Upd" });
    const slItem = await addShoppingListItem({ workspaceId, listId: list.id, partId, quantity: "5" });
    const poOrder = await convertShoppingListToOrder({
      workspaceId,
      listId: list.id,
      selectedItemIds: [slItem.id],
      supplierId
    });

    const detail = await prisma.purchaseOrder.findUniqueOrThrow({
      where: { id: poOrder.id },
      select: { items: { select: { id: true } } }
    });
    const poItemId = detail.items[0].id;

    await updateOrderItem({ workspaceId, orderId: poOrder.id, itemId: poItemId, quantity: "10" });

    // Once an order item is made from the list item, the order item counts with its own quantity
    // (the audit's E3f: counting the list's 5 made planned go to -5 when the order was marked ordered).
    const { plannedQty } = await getPartQtys(partId);
    assert.equal(plannedQty, 10);

    await markOrdered({ workspaceId, orderId: poOrder.id });
    const afterOrdered = await getPartQtys(partId);
    assert.equal(afterOrdered.plannedQty, 0);
    assert.equal(afterOrdered.onOrderQty, 10);
  });

  test("removeOrderItem (DRAFT, no source) decrements plannedQty", async () => {
    const suffix = uniqueSuffix("poq-rm-direct");
    const { workspaceId, partId, supplierId } = await createFixture(suffix);

    const order = await createPurchaseOrder({ workspaceId, supplierId });
    const item = await addOrderItem({ workspaceId, orderId: order.id, partId, quantity: "4" });
    await removeOrderItem({ workspaceId, orderId: order.id, itemId: item.id });

    const { plannedQty } = await getPartQtys(partId);
    assert.equal(plannedQty, 0);
  });

  test("removeOrderItem (DRAFT, from SL) does not change plannedQty", async () => {
    const suffix = uniqueSuffix("poq-rm-src");
    const { workspaceId, partId, supplierId } = await createFixture(suffix);

    const list = await createShoppingList({ workspaceId, name: "PO SL Rm" });
    const slItem = await addShoppingListItem({ workspaceId, listId: list.id, partId, quantity: "5" });
    const poOrder = await convertShoppingListToOrder({
      workspaceId,
      listId: list.id,
      selectedItemIds: [slItem.id],
      supplierId
    });

    const detail = await prisma.purchaseOrder.findUniqueOrThrow({
      where: { id: poOrder.id },
      select: { items: { select: { id: true } } }
    });
    const poItemId = detail.items[0].id;

    await removeOrderItem({ workspaceId, orderId: poOrder.id, itemId: poItemId });

    const { plannedQty } = await getPartQtys(partId);
    assert.equal(plannedQty, 5);
  });

  test("deletePurchaseOrder decrements plannedQty for direct items only", async () => {
    const suffix = uniqueSuffix("poq-del-po");
    const { workspaceId, partId, supplierId } = await createFixture(suffix);

    const list = await createShoppingList({ workspaceId, name: "PO Del SL" });
    const slItem = await addShoppingListItem({ workspaceId, listId: list.id, partId, quantity: "5" });
    const poOrder = await convertShoppingListToOrder({
      workspaceId,
      listId: list.id,
      selectedItemIds: [slItem.id],
      supplierId
    });

    await addOrderItem({ workspaceId, orderId: poOrder.id, partId, quantity: "4" });

    await deletePurchaseOrder({ workspaceId, orderId: poOrder.id });

    const { plannedQty } = await getPartQtys(partId);
    assert.equal(plannedQty, 5);
  });

  test("markOrdered moves plannedQty to onOrderQty", async () => {
    const suffix = uniqueSuffix("poq-mark-ordered");
    const { workspaceId, partId, supplierId } = await createFixture(suffix);

    const list = await createShoppingList({ workspaceId, name: "PO Mark Ordered SL" });
    const slItem = await addShoppingListItem({ workspaceId, listId: list.id, partId, quantity: "5" });
    const poOrder = await convertShoppingListToOrder({
      workspaceId,
      listId: list.id,
      selectedItemIds: [slItem.id],
      supplierId
    });

    await addOrderItem({ workspaceId, orderId: poOrder.id, partId, quantity: "4" });

    await markOrdered({ workspaceId, orderId: poOrder.id });

    const { plannedQty, onOrderQty } = await getPartQtys(partId);
    assert.equal(plannedQty, 0);
    assert.equal(onOrderQty, 9);
  });

  test("receiveItems decrements onOrderQty", async () => {
    const suffix = uniqueSuffix("poq-receive");
    const { workspaceId, partId, supplierId, locationId, userId } = await createFixture(suffix);

    const order = await createPurchaseOrder({ workspaceId, supplierId });
    const item = await addOrderItem({ workspaceId, orderId: order.id, partId, quantity: "4" });
    await markOrdered({ workspaceId, orderId: order.id });

    await receiveItems({
      workspaceId,
      orderId: order.id,
      createdByUserId: userId,
      items: [{ itemId: item.id, quantity: "4", locationId }]
    });

    const { plannedQty, onOrderQty } = await getPartQtys(partId);
    assert.equal(plannedQty, 0);
    assert.equal(onOrderQty, 0);
  });

  test("removeOrderItem (ORDERED) decrements onOrderQty", async () => {
    const suffix = uniqueSuffix("poq-rm-ordered-direct");
    const { workspaceId, partId, supplierId } = await createFixture(suffix);

    const order = await createPurchaseOrder({ workspaceId, supplierId });
    const item = await addOrderItem({ workspaceId, orderId: order.id, partId, quantity: "6" });
    await markOrdered({ workspaceId, orderId: order.id });

    await removeOrderItem({ workspaceId, orderId: order.id, itemId: item.id });

    const { plannedQty, onOrderQty } = await getPartQtys(partId);
    assert.equal(plannedQty, 0);
    assert.equal(onOrderQty, 0);
  });

  test("removeOrderItem (ORDERED, SL-sourced) decrements onOrderQty and restores plannedQty", async () => {
    const suffix = uniqueSuffix("poq-rm-ordered-sl");
    const { workspaceId, partId, supplierId } = await createFixture(suffix);

    const list = await createShoppingList({ workspaceId, name: "PO RM Ordered SL" });
    const slItem = await addShoppingListItem({ workspaceId, listId: list.id, partId, quantity: "5" });
    const poOrder = await convertShoppingListToOrder({
      workspaceId,
      listId: list.id,
      selectedItemIds: [slItem.id],
      supplierId
    });

    const detail = await prisma.purchaseOrder.findUniqueOrThrow({
      where: { id: poOrder.id },
      select: { items: { select: { id: true } } }
    });
    const poItemId = detail.items[0].id;

    await markOrdered({ workspaceId, orderId: poOrder.id });
    await removeOrderItem({ workspaceId, orderId: poOrder.id, itemId: poItemId });

    // onOrderQty should be 0; plannedQty should be restored to 5 (SL item still exists)
    const { plannedQty, onOrderQty } = await getPartQtys(partId);
    assert.equal(onOrderQty, 0);
    assert.equal(plannedQty, 5);
  });
});

describe("purchase orders — revert to draft", () => {
  test("revertOrderToDraft moves onOrderQty back to plannedQty", async () => {
    const suffix = uniqueSuffix("revert-draft");
    const { workspaceId, partId, supplierId } = await createFixture(suffix);

    const order = await createPurchaseOrder({ workspaceId, supplierId });
    await addOrderItem({ workspaceId, orderId: order.id, partId, quantity: "7" });
    await markOrdered({ workspaceId, orderId: order.id });

    const before = await getPartQtys(partId);
    assert.equal(before.onOrderQty, 7);
    assert.equal(before.plannedQty, 0);

    await revertOrderToDraft({ workspaceId, orderId: order.id });

    const after = await getPartQtys(partId);
    assert.equal(after.onOrderQty, 0);
    assert.equal(after.plannedQty, 7);

    const reverted = await getPurchaseOrderDetail(workspaceId, order.id);
    assert.equal(reverted?.status, "DRAFT");
    assert.equal(reverted?.orderedAt, null);
  });

  test("revertOrderToDraft rejects non-ordered status", async () => {
    const suffix = uniqueSuffix("revert-reject");
    const { workspaceId, supplierId } = await createFixture(suffix);

    const order = await createPurchaseOrder({ workspaceId, supplierId });

    await assert.rejects(
      () => revertOrderToDraft({ workspaceId, orderId: order.id }),
      { message: "order-not-ordered" }
    );
  });
});

describe("purchase orders — quick-add part flow", () => {
  test("getDraftPurchaseOrders returns only DRAFT orders", async () => {
    const { getDraftPurchaseOrders } = await import("../../src/server/purchase-orders/purchaseOrderMutations");
    const suffix = uniqueSuffix("qa-po-draft-filter");
    const { workspaceId, partId, supplierId } = await createFixture(suffix);

    const draft = await createPurchaseOrder({ workspaceId, supplierId });
    const ordered = await createPurchaseOrder({ workspaceId, supplierId });
    await addOrderItem({ workspaceId, orderId: ordered.id, partId, quantity: "1" });
    await markOrdered({ workspaceId, orderId: ordered.id });

    const drafts = await getDraftPurchaseOrders(workspaceId);
    const ids = drafts.map((po) => po.id);
    assert.ok(ids.includes(draft.id), "draft PO should appear");
    assert.ok(!ids.includes(ordered.id), "ordered PO should not appear");
  });

  test("createPurchaseOrder + addOrderItem creates PO with part in history", async () => {
    const suffix = uniqueSuffix("qa-po-create-add");
    const { workspaceId, partId, supplierId } = await createFixture(suffix);

    const order = await createPurchaseOrder({ workspaceId, supplierId });
    await addOrderItem({ workspaceId, orderId: order.id, partId, quantity: "3" });

    const detail = await getPurchaseOrderDetail(workspaceId, order.id);
    assert.ok(detail, "PO detail should exist");
    assert.equal(detail.items.length, 1);
    assert.equal(detail.items[0].partId, partId);
    assert.equal(detail.items[0].quantity, "3");
  });

  test("updateOrderItem merges quantity on existing PO line", async () => {
    const suffix = uniqueSuffix("qa-po-update-qty");
    const { workspaceId, partId, supplierId } = await createFixture(suffix);

    const order = await createPurchaseOrder({ workspaceId, supplierId });
    const item = await addOrderItem({ workspaceId, orderId: order.id, partId, quantity: "5" });
    await updateOrderItem({ workspaceId, orderId: order.id, itemId: item.id, quantity: "8" });

    const detail = await getPurchaseOrderDetail(workspaceId, order.id);
    assert.equal(detail?.items[0].quantity, "8");
  });
});

describe("purchase orders — adding a part already on the order (#310)", () => {
  test("adds to the line's quantity and keeps its price, SKU, currency, tax rate and notes", async () => {
    const suffix = uniqueSuffix("qa-po-merge-keeps");
    const { workspaceId, partId, supplierId } = await createFixture(suffix);

    const order = await createPurchaseOrder({ workspaceId, supplierId });
    const item = await addOrderItem({
      workspaceId,
      orderId: order.id,
      partId,
      quantity: "4",
      supplierSku: "SKU-1",
      unitPrice: "0.25",
      taxRate: "23",
      notes: "reel"
    });
    const before = (await getPurchaseOrderDetail(workspaceId, order.id))?.items[0];

    const result = await addOrderItems({ workspaceId, orderId: order.id, items: [{ partId, quantity: "6" }] });

    assert.equal(result.addedCount, 1);
    const detail = await getPurchaseOrderDetail(workspaceId, order.id);
    assert.equal(detail?.items.length, 1, "merged into the existing line");
    const merged = detail?.items[0];
    assert.equal(merged?.id, item.id);
    assert.equal(merged?.quantity, "10");
    assert.equal(merged?.supplierSku, "SKU-1");
    assert.equal(merged?.unitPrice, "0.25");
    assert.equal(merged?.currency, before?.currency);
    assert.equal(merged?.taxRate, "23");
    assert.equal(merged?.notes, "reel");
    assert.equal(merged?.lineNetValue, "2.50", "line total follows the kept unit price");
    assert.equal(merged?.lineGrossValue, "3.08");
    assert.equal(detail?.totalNetValue, "2.50");

    const part = await prisma.part.findUniqueOrThrow({ where: { id: partId }, select: { plannedQty: true } });
    assert.equal(part.plannedQty.toString(), "10", "planned quantity grows by the added amount");
  });

  test("adds decimal quantities exactly", async () => {
    const suffix = uniqueSuffix("qa-po-merge-decimal");
    const { workspaceId, partId, supplierId } = await createFixture(suffix);
    // Fractions need a divisible part (#461).
    await prisma.part.update({ where: { id: partId }, data: { divisible: true } });

    const order = await createPurchaseOrder({ workspaceId, supplierId });
    await addOrderItem({ workspaceId, orderId: order.id, partId, quantity: "0.1" });
    await addOrderItems({ workspaceId, orderId: order.id, items: [{ partId, quantity: "0.2" }] });

    const detail = await getPurchaseOrderDetail(workspaceId, order.id);
    assert.equal(detail?.items[0].quantity, "0.3");
  });
});

describe("purchase orders — non-inventory items", () => {
  test("adds a non-inventory item with description and null partId", async () => {
    const suffix = uniqueSuffix("ni-add");
    const { workspaceId, supplierId } = await createFixture(suffix);

    const order = await createPurchaseOrder({ workspaceId, supplierId });
    const item = await addOrderItem({
      workspaceId,
      orderId: order.id,
      description: "Oscilloscope XYZ-1000",
      quantity: "1",
      unitPrice: "450.00"
    });

    assert.equal(item.partId, null);

    const detail = await getPurchaseOrderDetail(workspaceId, order.id);
    assert.ok(detail);
    assert.equal(detail.items.length, 1);
    assert.equal(detail.items[0].partId, null);
    assert.equal(detail.items[0].description, "Oscilloscope XYZ-1000");
    assert.equal(detail.items[0].partCatalogNumber, null);
    assert.equal(detail.items[0].manufacturerName, null);
    assert.equal(detail.items[0].quantity, "1");
  });

  test("rejects non-inventory item with neither partId nor description", async () => {
    const suffix = uniqueSuffix("ni-reject");
    const { workspaceId, supplierId } = await createFixture(suffix);

    const order = await createPurchaseOrder({ workspaceId, supplierId });
    await assert.rejects(
      () => addOrderItem({ workspaceId, orderId: order.id, quantity: "1" }),
      { message: "missing-required-fields" }
    );
  });

  test("receiving a non-inventory item does not create an InventoryEntry", async () => {
    const suffix = uniqueSuffix("ni-receive");
    const { workspaceId, supplierId, userId } = await createFixture(suffix);

    const order = await createPurchaseOrder({ workspaceId, supplierId });
    const item = await addOrderItem({
      workspaceId,
      orderId: order.id,
      description: "USB hub",
      quantity: "2"
    });
    await markOrdered({ workspaceId, orderId: order.id });

    const entriesBefore = await prisma.inventoryEntry.count({ where: { workspaceId } });

    await receiveItems({
      workspaceId,
      orderId: order.id,
      createdByUserId: userId,
      items: [{ itemId: item.id, quantity: "2", locationId: null }]
    });

    const entriesAfter = await prisma.inventoryEntry.count({ where: { workspaceId } });
    assert.equal(entriesAfter, entriesBefore, "no InventoryEntry should be created for non-inventory item");

    const detail = await getPurchaseOrderDetail(workspaceId, order.id);
    assert.equal(detail?.items[0].receivedQuantity, "2");
    assert.equal(detail?.status, "RECEIVED");
  });

  test("non-inventory item absorbs its share of additional costs, reducing allocation to tracked parts", async () => {
    const suffix = uniqueSuffix("ni-alloc");
    const { workspaceId, supplierId, partId, locationId, userId } = await createFixture(suffix);

    // Order: tracked part €10, non-inventory item €90 → total €100
    // Additional cost: €10 shipping
    // Tracked part should absorb 10% = €1 allocated; non-inventory absorbs €9
    const order = await createPurchaseOrder({ workspaceId, supplierId, currency: "EUR" });
    const trackedItem = await addOrderItem({
      workspaceId,
      orderId: order.id,
      partId,
      quantity: "1",
      unitPrice: "10.00"
    });
    await addOrderItem({
      workspaceId,
      orderId: order.id,
      description: "Oscilloscope",
      quantity: "1",
      unitPrice: "90.00"
    });
    await addAdditionalCost({ workspaceId, orderId: order.id, label: "Shipping", amount: "10.00" });
    await markOrdered({ workspaceId, orderId: order.id });

    await receiveItems({
      workspaceId,
      orderId: order.id,
      createdByUserId: userId,
      items: [{ itemId: trackedItem.id, quantity: "1", locationId }]
    });

    // The tracked part should have received unitCost = 10 (base) + 1 (allocated) = 11
    const entry = await prisma.inventoryEntry.findFirst({
      where: { workspaceId, partId },
      select: { unitCost: true }
    });
    assert.ok(entry, "InventoryEntry should exist for tracked part");
    // unitCost is in the item's currency (EUR); base=10 + allocated share of 10 = 1 → 11
    const unitCostNum = parseFloat(entry.unitCost!.toString());
    assert.ok(Math.abs(unitCostNum - 11) < 0.01, `Expected unitCost ~11, got ${unitCostNum}`);
  });

  test("deleting a PO with non-inventory items does not crash and restores tracked part quantities", async () => {
    const suffix = uniqueSuffix("ni-delete");
    const { workspaceId, supplierId, partId } = await createFixture(suffix);

    const order = await createPurchaseOrder({ workspaceId, supplierId });
    await addOrderItem({ workspaceId, orderId: order.id, partId, quantity: "5" });
    await addOrderItem({ workspaceId, orderId: order.id, description: "Multimeter", quantity: "1" });

    const { plannedQty: plannedBefore } = await getPartQtys(partId);
    assert.equal(plannedBefore, 5);

    await deletePurchaseOrder({ workspaceId, orderId: order.id });

    const { plannedQty: plannedAfter } = await getPartQtys(partId);
    assert.equal(plannedAfter, 0, "tracked part plannedQty should be restored after PO deletion");
  });

  test("reverting a PO with non-inventory items to draft restores tracked part quantities", async () => {
    const suffix = uniqueSuffix("ni-revert");
    const { workspaceId, supplierId, partId } = await createFixture(suffix);

    const order = await createPurchaseOrder({ workspaceId, supplierId });
    await addOrderItem({ workspaceId, orderId: order.id, partId, quantity: "3" });
    await addOrderItem({ workspaceId, orderId: order.id, description: "Power supply", quantity: "1" });
    await markOrdered({ workspaceId, orderId: order.id });

    const { onOrderQty } = await getPartQtys(partId);
    assert.equal(onOrderQty, 3);

    await revertOrderToDraft({ workspaceId, orderId: order.id });

    const { plannedQty, onOrderQty: onOrderAfter } = await getPartQtys(partId);
    assert.equal(plannedQty, 3);
    assert.equal(onOrderAfter, 0);
  });
});

describe("purchase orders — orders without a currency (#373)", () => {
  test("receiving an order with no currency records the net cost in the primary currency", async () => {
    const suffix = uniqueSuffix("no-currency-receive");
    const { workspaceId, supplierId, partId, locationId, userId } = await createFixture(suffix);

    const order = await createPurchaseOrder({ workspaceId, supplierId, taxRate: "23" });
    assert.equal(order.currency, null);
    const item = await addOrderItem({ workspaceId, orderId: order.id, partId, quantity: "10", unitPrice: "2.50" });
    await markOrdered({ workspaceId, orderId: order.id });
    await receiveItems({
      workspaceId,
      orderId: order.id,
      createdByUserId: userId,
      items: [{ itemId: item.id, quantity: "10", locationId }]
    });

    const receipt = await prisma.inventoryEntry.findFirstOrThrow({
      where: { partId, entryType: "RECEIPT" }
    });
    assert.equal(receipt.unitCostPrimary?.toString(), "2.5");
    assert.equal(receipt.costCurrency, "EUR");
    assert.equal(receipt.unitGrossCostPrimary?.toString(), "3.075");

    const part = await prisma.part.findUniqueOrThrow({ where: { id: partId } });
    assert.equal(part.avgNetCostPrimary?.toString(), "2.5");
    assert.equal(part.avgGrossCostPrimary?.toString(), "3.075");
  });

  test("an order made from a shopping list gets the supplier's defaults, a number and its creator", async () => {
    const suffix = uniqueSuffix("convert-defaults");
    const { workspaceId, supplierId, partId, userId } = await createFixture(suffix);
    await prisma.workspace.update({ where: { id: workspaceId }, data: { primaryCurrency: "PLN" } });
    await prisma.organization.update({
      where: { id: supplierId },
      data: { currency: "USD", defaultTaxRate: "8", defaultPriceEntryMode: "gross" }
    });

    const list = await createShoppingList({ workspaceId, name: "Defaults" });
    const slItem = await addShoppingListItem({ workspaceId, listId: list.id, partId, quantity: "4" });
    const order = await convertShoppingListToOrder({
      workspaceId,
      listId: list.id,
      selectedItemIds: [slItem.id],
      supplierId,
      createdByUserId: userId
    });

    assert.equal(order.currency, "USD");
    assert.equal(order.taxRate?.toString(), "8");
    assert.equal(order.priceEntryMode, "gross");
    assert.match(order.orderNumber ?? "", /^PO-\d{4}-\d{3}$/);
    assert.equal(order.createdByUserId, userId);
  });

  test("an order made from a shopping list falls back to the workspace's defaults", async () => {
    const suffix = uniqueSuffix("convert-workspace-defaults");
    const { workspaceId, supplierId, partId } = await createFixture(suffix);
    await prisma.workspace.update({
      where: { id: workspaceId },
      data: { primaryCurrency: "PLN", defaultTaxRate: "23", defaultPriceEntryMode: "net" }
    });

    const list = await createShoppingList({ workspaceId, name: "Workspace defaults" });
    const slItem = await addShoppingListItem({ workspaceId, listId: list.id, partId, quantity: "1" });
    const order = await convertShoppingListToOrder({
      workspaceId,
      listId: list.id,
      selectedItemIds: [slItem.id],
      supplierId
    });

    assert.equal(order.currency, "PLN");
    assert.equal(order.taxRate?.toString(), "23");
    assert.equal(order.priceEntryMode, "net");
    assert.equal(order.orderNumber, "PO-" + new Date().getFullYear() + "-001");
  });

  test("updating an order leaves the fields it is not given unchanged", async () => {
    const suffix = uniqueSuffix("partial-update");
    const { workspaceId, supplierId } = await createFixture(suffix);

    const order = await createPurchaseOrder({
      workspaceId,
      supplierId,
      orderNumber: "PO-KEEP",
      currency: "USD",
      notes: "Keep me"
    });
    await updatePurchaseOrder({ workspaceId, orderId: order.id, supplierOrderNumber: "S-1" });

    const after = await prisma.purchaseOrder.findUniqueOrThrow({ where: { id: order.id } });
    assert.equal(after.orderNumber, "PO-KEEP");
    assert.equal(after.currency, "USD");
    assert.equal(after.notes, "Keep me");
    assert.equal(after.supplierOrderNumber, "S-1");

    await updatePurchaseOrder({ workspaceId, orderId: order.id, notes: null });
    const cleared = await prisma.purchaseOrder.findUniqueOrThrow({ where: { id: order.id } });
    assert.equal(cleared.notes, null);
    assert.equal(cleared.currency, "USD");
  });
});
