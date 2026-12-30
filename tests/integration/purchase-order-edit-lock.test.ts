import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { randomBytes } from "node:crypto";

import { Prisma } from "../../src/generated/prisma/client";
import { prisma } from "./ownerPrisma";
import {
  addAdditionalCost,
  addOrderItem,
  addOrderItems,
  closeOrder,
  createPurchaseOrder,
  deletePurchaseOrder,
  getPurchaseOrderDetail,
  getPurchaseOrders,
  markOrdered,
  receiveItems,
  removeOrderItem,
  revertOrderToDraft,
  updateOrderItem,
  updatePurchaseOrder
} from "../../src/server/purchase-orders/purchaseOrderMutations";
import {
  addShoppingListItem,
  convertShoppingListToOrder,
  createShoppingList,
  updateShoppingListItem
} from "../../src/server/shopping-lists/shoppingListMutations";

// Edits to an ordered order keep On order and Planned right, and an order is locked once anything on
// it is received (#407, the owner's decision of 2026-12-16 on audit question Q3). The scenarios are
// the stock and pricing audit's experiments E3a–E3f, E17 and X14.

const LOCKED = { message: "order-locked-after-receipt" };

function uniqueSuffix(label: string) {
  return `${label}-${randomBytes(4).toString("hex")}`;
}

async function createFixture(label: string) {
  const suffix = uniqueSuffix(label);
  const normalized = suffix.toLowerCase().replace(/[^a-z0-9]+/g, "-");

  const workspace = await prisma.workspace.create({
    data: { name: `PO Lock ${suffix}`, slug: `po-lock-${normalized}` }
  });
  const unit = await prisma.unit.create({
    data: {
      workspaceId: workspace.id,
      name: `PO Lock Unit ${suffix}`,
      normalizedName: `po-lock-unit-${normalized}`,
      symbol: "pcs",
      allowsFraction: false
    }
  });
  const manufacturer = await prisma.organization.create({
    data: {
      workspaceId: workspace.id,
      name: `PO Lock Manufacturer ${suffix}`,
      normalizedName: `po-lock-manufacturer-${normalized}`
    }
  });
  const supplier = await prisma.organization.create({
    data: {
      workspaceId: workspace.id,
      name: `PO Lock Supplier ${suffix}`,
      normalizedName: `po-lock-supplier-${normalized}`
    }
  });
  const otherSupplier = await prisma.organization.create({
    data: {
      workspaceId: workspace.id,
      name: `PO Lock Other Supplier ${suffix}`,
      normalizedName: `po-lock-other-supplier-${normalized}`
    }
  });
  const location = await prisma.storageLocation.create({
    data: {
      workspaceId: workspace.id,
      name: `PO Lock Location ${suffix}`,
      normalizedName: `po-lock-location-${normalized}`,
      isAssignable: true
    }
  });
  const [partA, partB] = await Promise.all(
    ["A", "B"].map((letter) =>
      prisma.part.create({
        data: {
          workspaceId: workspace.id,
          unitId: unit.id,
          manufacturerId: manufacturer.id,
          catalogNumber: `PO-LOCK-${letter}-${normalized}`
        }
      })
    )
  );
  const user = await prisma.user.create({
    data: { email: `po-lock-${normalized}@example.com`, name: "PO Lock User", emailVerified: true }
  });

  return {
    workspaceId: workspace.id,
    supplierId: supplier.id,
    otherSupplierId: otherSupplier.id,
    locationId: location.id,
    partAId: partA.id,
    partBId: partB.id,
    userId: user.id
  };
}

type Fixture = Awaited<ReturnType<typeof createFixture>>;

async function counters(partId: string) {
  const part = await prisma.part.findUniqueOrThrow({
    where: { id: partId },
    select: { plannedQty: true, onOrderQty: true }
  });
  return { planned: part.plannedQty.toNumber(), onOrder: part.onOrderQty.toNumber() };
}

/**
 * What the part's counters must be, read from their sources: Planned is the draft orders' items and
 * the shopping list items no order item was made from; On order is what is still outstanding on
 * ordered orders. (No builds in these workspaces.)
 */
async function countersFromSources(partId: string) {
  const orderItems = await prisma.purchaseOrderItem.findMany({
    where: { partId },
    select: { quantity: true, receivedQuantity: true, purchaseOrder: { select: { status: true } } }
  });
  const listItems = await prisma.shoppingListItem.findMany({
    where: { partId, purchaseOrderItems: { none: {} } },
    select: { quantity: true }
  });

  let planned = new Prisma.Decimal(0);
  let onOrder = new Prisma.Decimal(0);
  for (const item of orderItems) {
    if (item.purchaseOrder.status === "DRAFT") planned = planned.plus(item.quantity);
    if (item.purchaseOrder.status === "ORDERED") {
      onOrder = onOrder.plus(Prisma.Decimal.max(item.quantity.minus(item.receivedQuantity), 0));
    }
  }
  for (const item of listItems) planned = planned.plus(item.quantity);

  return { planned: planned.toNumber(), onOrder: onOrder.toNumber() };
}

async function assertCountersMatchSources(partId: string) {
  assert.deepEqual(await counters(partId), await countersFromSources(partId));
}

/** An ordered order of 10 × A at 1.00 (EUR, the workspace's primary currency). */
async function createOrderedOrder(fixture: Fixture) {
  const { workspaceId, supplierId, partAId } = fixture;
  const order = await createPurchaseOrder({ workspaceId, supplierId, currency: "EUR" });
  const item = await addOrderItem({ workspaceId, orderId: order.id, partId: partAId, quantity: "10", unitPrice: "1.00" });
  await markOrdered({ workspaceId, orderId: order.id });
  return { orderId: order.id, itemId: item.id };
}

/** The same order, with 6 of the 10 received. */
async function createPartlyReceivedOrder(fixture: Fixture) {
  const order = await createOrderedOrder(fixture);
  await receiveItems({
    workspaceId: fixture.workspaceId,
    orderId: order.orderId,
    createdByUserId: fixture.userId,
    items: [{ itemId: order.itemId, quantity: "6", locationId: fixture.locationId }]
  });
  return order;
}

describe("purchase orders — editing an ordered order with nothing received (#407)", () => {
  test("E3a: an item added to an ordered order counts as on order, and receiving it leaves nothing behind", async () => {
    const fixture = await createFixture("e3a");
    const { workspaceId, partBId, userId, locationId } = fixture;
    const { orderId } = await createOrderedOrder(fixture);

    const added = await addOrderItem({ workspaceId, orderId, partId: partBId, quantity: "7", unitPrice: "1.00" });
    assert.deepEqual(await counters(partBId), { planned: 0, onOrder: 7 });
    await assertCountersMatchSources(partBId);

    await receiveItems({
      workspaceId,
      orderId,
      createdByUserId: userId,
      items: [{ itemId: added.id, quantity: "7", locationId }]
    });
    assert.deepEqual(await counters(partBId), { planned: 0, onOrder: 0 });
    await assertCountersMatchSources(partBId);
  });

  test("E3b: changing an ordered item's quantity moves On order with it", async () => {
    const fixture = await createFixture("e3b");
    const { workspaceId, partAId } = fixture;
    const { orderId, itemId } = await createOrderedOrder(fixture);

    await updateOrderItem({ workspaceId, orderId, itemId, quantity: "4", unitPrice: "1.00" });
    assert.deepEqual(await counters(partAId), { planned: 0, onOrder: 4 });

    await updateOrderItem({ workspaceId, orderId, itemId, quantity: "12", unitPrice: "1.00" });
    assert.deepEqual(await counters(partAId), { planned: 0, onOrder: 12 });
    await assertCountersMatchSources(partAId);
  });

  test("adding a part already on an ordered order raises On order by what was added", async () => {
    const fixture = await createFixture("add-merge");
    const { workspaceId, partAId } = fixture;
    const { orderId } = await createOrderedOrder(fixture);

    await addOrderItems({ workspaceId, orderId, items: [{ partId: partAId, quantity: "5" }] });
    assert.deepEqual(await counters(partAId), { planned: 0, onOrder: 15 });
    await assertCountersMatchSources(partAId);
  });

  test("removing an ordered item that came from a shopping list gives the list item back to Planned", async () => {
    const fixture = await createFixture("rm-ordered-sl");
    const { workspaceId, supplierId, partAId } = fixture;

    const list = await createShoppingList({ workspaceId, name: "Lock SL" });
    const listItem = await addShoppingListItem({ workspaceId, listId: list.id, partId: partAId, quantity: "10" });
    const order = await convertShoppingListToOrder({ workspaceId, listId: list.id, selectedItemIds: [listItem.id], supplierId });
    const [orderItem] = await prisma.purchaseOrderItem.findMany({ where: { purchaseOrderId: order.id } });

    await updateOrderItem({ workspaceId, orderId: order.id, itemId: orderItem.id, quantity: "25" });
    await markOrdered({ workspaceId, orderId: order.id });
    assert.deepEqual(await counters(partAId), { planned: 0, onOrder: 25 });

    await removeOrderItem({ workspaceId, orderId: order.id, itemId: orderItem.id });
    assert.deepEqual(await counters(partAId), { planned: 10, onOrder: 0 });
    await assertCountersMatchSources(partAId);
  });

  test("deleting or reverting an ordered order with nothing received moves exactly its quantities", async () => {
    const fixture = await createFixture("del-revert");
    const { workspaceId, partAId } = fixture;

    const reverted = await createOrderedOrder(fixture);
    await revertOrderToDraft({ workspaceId, orderId: reverted.orderId });
    assert.deepEqual(await counters(partAId), { planned: 10, onOrder: 0 });
    await assertCountersMatchSources(partAId);

    const deleted = await createOrderedOrder(fixture);
    assert.deepEqual(await counters(partAId), { planned: 10, onOrder: 10 });
    await deletePurchaseOrder({ workspaceId, orderId: deleted.orderId });
    assert.deepEqual(await counters(partAId), { planned: 10, onOrder: 0 });
    await assertCountersMatchSources(partAId);
  });
});

describe("purchase orders — draft items made from a shopping list (#407)", () => {
  test("E3f: a list item raised on the draft order and then ordered moves exactly its own quantity", async () => {
    const fixture = await createFixture("e3f");
    const { workspaceId, supplierId, partAId } = fixture;

    const list = await createShoppingList({ workspaceId, name: "E3f" });
    const listItem = await addShoppingListItem({ workspaceId, listId: list.id, partId: partAId, quantity: "10" });
    const order = await convertShoppingListToOrder({ workspaceId, listId: list.id, selectedItemIds: [listItem.id], supplierId });
    const [orderItem] = await prisma.purchaseOrderItem.findMany({ where: { purchaseOrderId: order.id } });
    assert.deepEqual(await counters(partAId), { planned: 10, onOrder: 0 });

    await updateOrderItem({ workspaceId, orderId: order.id, itemId: orderItem.id, quantity: "25" });
    assert.deepEqual(await counters(partAId), { planned: 25, onOrder: 0 });
    await assertCountersMatchSources(partAId);

    // The list item no longer counts once an order item was made from it.
    await updateShoppingListItem({ workspaceId, listId: list.id, itemId: listItem.id, quantity: "12" });
    assert.deepEqual(await counters(partAId), { planned: 25, onOrder: 0 });

    await markOrdered({ workspaceId, orderId: order.id });
    assert.deepEqual(await counters(partAId), { planned: 0, onOrder: 25 });
    await assertCountersMatchSources(partAId);
  });

  test("removing a changed draft item, or deleting its order, gives the list item's quantity back to Planned", async () => {
    const fixture = await createFixture("e3f-undo");
    const { workspaceId, supplierId, partAId } = fixture;

    const list = await createShoppingList({ workspaceId, name: "E3f undo" });
    const first = await addShoppingListItem({ workspaceId, listId: list.id, partId: partAId, quantity: "10" });
    const removedFrom = await convertShoppingListToOrder({ workspaceId, listId: list.id, selectedItemIds: [first.id], supplierId });
    const [removedItem] = await prisma.purchaseOrderItem.findMany({ where: { purchaseOrderId: removedFrom.id } });
    await updateOrderItem({ workspaceId, orderId: removedFrom.id, itemId: removedItem.id, quantity: "3" });
    assert.deepEqual(await counters(partAId), { planned: 3, onOrder: 0 });

    await removeOrderItem({ workspaceId, orderId: removedFrom.id, itemId: removedItem.id });
    assert.deepEqual(await counters(partAId), { planned: 10, onOrder: 0 });
    await assertCountersMatchSources(partAId);

    const deleted = await convertShoppingListToOrder({ workspaceId, listId: list.id, selectedItemIds: [first.id], supplierId });
    const [deletedItem] = await prisma.purchaseOrderItem.findMany({ where: { purchaseOrderId: deleted.id } });
    await updateOrderItem({ workspaceId, orderId: deleted.id, itemId: deletedItem.id, quantity: "40" });
    assert.deepEqual(await counters(partAId), { planned: 40, onOrder: 0 });

    await deletePurchaseOrder({ workspaceId, orderId: deleted.id });
    assert.deepEqual(await counters(partAId), { planned: 10, onOrder: 0 });
    await assertCountersMatchSources(partAId);
  });
});

describe("purchase orders — locked once anything is received (#407)", () => {
  test("E3c: removing a partly received item is refused and On order stays right", async () => {
    const fixture = await createFixture("e3c");
    const { orderId, itemId } = await createPartlyReceivedOrder(fixture);

    await assert.rejects(() => removeOrderItem({ workspaceId: fixture.workspaceId, orderId, itemId }), LOCKED);
    assert.deepEqual(await counters(fixture.partAId), { planned: 0, onOrder: 4 });
    await assertCountersMatchSources(fixture.partAId);
  });

  test("E3d: reverting a partly received order to draft is refused", async () => {
    const fixture = await createFixture("e3d");
    const { orderId } = await createPartlyReceivedOrder(fixture);

    await assert.rejects(() => revertOrderToDraft({ workspaceId: fixture.workspaceId, orderId }), LOCKED);
    const order = await prisma.purchaseOrder.findUniqueOrThrow({ where: { id: orderId }, select: { status: true } });
    assert.equal(order.status, "ORDERED");
    assert.deepEqual(await counters(fixture.partAId), { planned: 0, onOrder: 4 });
    await assertCountersMatchSources(fixture.partAId);
  });

  test("E3e: deleting a partly received order is refused", async () => {
    const fixture = await createFixture("e3e");
    const { orderId } = await createPartlyReceivedOrder(fixture);

    await assert.rejects(() => deletePurchaseOrder({ workspaceId: fixture.workspaceId, orderId }), LOCKED);
    assert.equal(await prisma.purchaseOrder.count({ where: { id: orderId } }), 1);
    assert.deepEqual(await counters(fixture.partAId), { planned: 0, onOrder: 4 });
  });

  test("E17: an item's quantity can no longer change, neither to what was received nor below it", async () => {
    const fixture = await createFixture("e17");
    const { workspaceId } = fixture;
    const { orderId, itemId } = await createPartlyReceivedOrder(fixture);

    await assert.rejects(() => updateOrderItem({ workspaceId, orderId, itemId, quantity: "6", unitPrice: "1.00" }), LOCKED);
    await assert.rejects(() => updateOrderItem({ workspaceId, orderId, itemId, quantity: "3", unitPrice: "1.00" }), LOCKED);
    await assert.rejects(() => updateOrderItem({ workspaceId, orderId, itemId, quantity: "10", unitPrice: "2.00" }), LOCKED);

    const item = await prisma.purchaseOrderItem.findUniqueOrThrow({ where: { id: itemId } });
    assert.equal(item.quantity.toString(), "10");
    assert.equal(item.unitPrice?.toString(), "1");
    assert.deepEqual(await counters(fixture.partAId), { planned: 0, onOrder: 4 });
  });

  test("no item can be added to a partly received order, also not by merging into a line", async () => {
    const fixture = await createFixture("add-locked");
    const { workspaceId, partAId, partBId } = fixture;
    const { orderId } = await createPartlyReceivedOrder(fixture);

    await assert.rejects(() => addOrderItem({ workspaceId, orderId, partId: partBId, quantity: "7" }), LOCKED);
    await assert.rejects(() => addOrderItems({ workspaceId, orderId, items: [{ partId: partAId, quantity: "5" }] }), LOCKED);
    assert.deepEqual(await counters(partBId), { planned: 0, onOrder: 0 });
    assert.deepEqual(await counters(partAId), { planned: 0, onOrder: 4 });
  });

  test("only the notes, the supplier's order number and the platform of a partly received order can still change", async () => {
    const fixture = await createFixture("order-fields");
    const { workspaceId, otherSupplierId } = fixture;
    const { orderId } = await createPartlyReceivedOrder(fixture);
    const before = await prisma.purchaseOrder.findUniqueOrThrow({ where: { id: orderId } });

    await updatePurchaseOrder({ workspaceId, orderId, notes: "Second parcel next week" });
    // Sending the other fields back unchanged, as the API does, is not a change.
    await updatePurchaseOrder({
      workspaceId,
      orderId,
      orderNumber: before.orderNumber,
      supplierOrderNumber: before.supplierOrderNumber,
      currency: before.currency,
      notes: "Second parcel on Monday"
    });
    // The supplier's order number stays editable (the owner, 2026-12-16, #407).
    await updatePurchaseOrder({ workspaceId, orderId, supplierOrderNumber: "S-1" });
    // So does the platform, which only describes where it was bought (#435).
    await updatePurchaseOrder({ workspaceId, orderId, platform: "Allegro" });

    await assert.rejects(() => updatePurchaseOrder({ workspaceId, orderId, supplierId: otherSupplierId }), LOCKED);
    await assert.rejects(() => updatePurchaseOrder({ workspaceId, orderId, orderNumber: "PO-OTHER" }), LOCKED);
    await assert.rejects(() => updatePurchaseOrder({ workspaceId, orderId, taxRate: "23" }), LOCKED);
    await assert.rejects(
      () => updatePurchaseOrder({ workspaceId, orderId, orderedAt: new Date("2026-01-02T00:00:00Z") }),
      LOCKED
    );

    const after = await prisma.purchaseOrder.findUniqueOrThrow({ where: { id: orderId } });
    assert.equal(after.notes, "Second parcel on Monday");
    assert.equal(after.supplierId, before.supplierId);
    assert.equal(after.orderNumber, before.orderNumber);
    assert.equal(after.supplierOrderNumber, "S-1");
    assert.equal(after.platform, "Allegro");
    assert.equal(after.taxRate, before.taxRate);
    assert.equal(after.orderedAt?.getTime(), before.orderedAt?.getTime());
  });

  for (const [status, refusal] of [["RECEIVED", "order-already-received"], ["CLOSED", "order-closed"]] as const) {
    test(`a ${status.toLowerCase()} order takes the notes, the supplier's order number and the platform, nothing else (#739)`, async () => {
      const fixture = await createFixture(`finished-${status.toLowerCase()}`);
      const { workspaceId, userId, locationId, partAId, otherSupplierId } = fixture;
      const { orderId, itemId } = await createPartlyReceivedOrder(fixture);
      if (status === "CLOSED") {
        await closeOrder({ workspaceId, orderId });
      } else {
        await receiveItems({
          workspaceId,
          orderId,
          createdByUserId: userId,
          items: [{ itemId, quantity: "4", locationId }]
        });
      }
      const before = await prisma.purchaseOrder.findUniqueOrThrow({ where: { id: orderId } });
      assert.equal(before.status, status);
      const countersBefore = await counters(partAId);

      // A whole order sent back with the three fields changed, as the API and the dialog may.
      await updatePurchaseOrder({
        workspaceId,
        orderId,
        supplierId: before.supplierId,
        orderNumber: before.orderNumber,
        currency: before.currency,
        supplierOrderNumber: "INV-7",
        platform: "Allegro",
        notes: "Invoice arrived"
      });

      const refused = { message: refusal };
      await assert.rejects(() => updatePurchaseOrder({ workspaceId, orderId, supplierId: otherSupplierId }), refused);
      await assert.rejects(() => updatePurchaseOrder({ workspaceId, orderId, orderNumber: "PO-OTHER" }), refused);
      await assert.rejects(() => updatePurchaseOrder({ workspaceId, orderId, taxRate: "23" }), refused);
      await assert.rejects(
        () => updatePurchaseOrder({ workspaceId, orderId, orderedAt: new Date("2026-01-02T00:00:00Z") }),
        refused
      );
      await assert.rejects(() => updatePurchaseOrder({ workspaceId, orderId, pricesChecked: true }), refused);
      await assert.rejects(() => updatePurchaseOrder({ workspaceId, orderId, notes: "y", taxRate: "23" }), refused);

      const after = await prisma.purchaseOrder.findUniqueOrThrow({ where: { id: orderId } });
      assert.deepEqual(
        { ...after, supplierOrderNumber: null, platform: null, notes: null, updatedAt: null },
        { ...before, supplierOrderNumber: null, platform: null, notes: null, updatedAt: null }
      );
      assert.equal(after.supplierOrderNumber, "INV-7");
      assert.equal(after.platform, "Allegro");
      assert.equal(after.notes, "Invoice arrived");
      assert.deepEqual(await counters(partAId), countersBefore);
    });
  }

  test("the order says it is locked, in its detail and in the list", async () => {
    const fixture = await createFixture("flag");
    const { workspaceId } = fixture;
    const open = await createOrderedOrder(fixture);
    const received = await createPartlyReceivedOrder(fixture);

    assert.equal((await getPurchaseOrderDetail(workspaceId, open.orderId))?.lockedAfterReceipt, false);
    assert.equal((await getPurchaseOrderDetail(workspaceId, received.orderId))?.lockedAfterReceipt, true);

    const page = await getPurchaseOrders(workspaceId);
    const byId = new Map(page.items.map((order) => [order.id, order.lockedAfterReceipt]));
    assert.equal(byId.get(open.orderId), false);
    assert.equal(byId.get(received.orderId), true);
  });

  test("X14: the additional costs booked into stock add up to the order once its lines are locked", async () => {
    const fixture = await createFixture("x14");
    const { workspaceId, supplierId, partAId, partBId, userId, locationId } = fixture;

    const order = await createPurchaseOrder({ workspaceId, supplierId, currency: "EUR" });
    const itemA = await addOrderItem({ workspaceId, orderId: order.id, partId: partAId, quantity: "10", unitPrice: "1.00" });
    const itemB = await addOrderItem({ workspaceId, orderId: order.id, partId: partBId, quantity: "10", unitPrice: "1.00" });
    await addAdditionalCost({ workspaceId, orderId: order.id, label: "Shipping", amount: "10.00" });
    await markOrdered({ workspaceId, orderId: order.id });

    await receiveItems({
      workspaceId,
      orderId: order.id,
      createdByUserId: userId,
      items: [{ itemId: itemA.id, quantity: "10", locationId }]
    });

    await assert.rejects(
      () => updateOrderItem({ workspaceId, orderId: order.id, itemId: itemB.id, quantity: "30", unitPrice: "1.00" }),
      LOCKED
    );

    await receiveItems({
      workspaceId,
      orderId: order.id,
      createdByUserId: userId,
      items: [{ itemId: itemB.id, quantity: "10", locationId }]
    });

    const receipts = await prisma.inventoryEntry.findMany({
      where: { workspaceId, entryType: "RECEIPT" },
      select: { partId: true, quantity: true, unitCost: true }
    });
    assert.equal(receipts.length, 2);
    for (const receipt of receipts) assert.equal(receipt.unitCost?.toString(), "1.5");

    const booked = receipts.reduce(
      (sum, receipt) => sum.plus(receipt.quantity.mul(receipt.unitCost ?? 0)),
      new Prisma.Decimal(0)
    );
    const detail = await getPurchaseOrderDetail(workspaceId, order.id);
    assert.equal(detail?.status, "RECEIVED");
    assert.equal(booked.toFixed(2), "30.00");
    assert.equal(detail?.totalNetValue, "30.00");
  });
});
