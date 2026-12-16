import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { randomBytes } from "node:crypto";

import { Prisma } from "../../src/generated/prisma/client";
import { prisma } from "../../src/server/db/prisma";
import {
  addOrderItem,
  createPurchaseOrder,
  deletePurchaseOrder,
  markOrdered,
  receiveItems,
  revertOrderToDraft
} from "../../src/server/purchase-orders/purchaseOrderMutations";

// Receiving an order and the order's status transitions apply exactly once (#370): a receive is all
// or nothing, and overlapping requests on one order run one after the other.

function uniqueSuffix(label: string) {
  return `${label}-${randomBytes(4).toString("hex")}`;
}

async function createFixture(label: string) {
  const suffix = uniqueSuffix(label);
  const normalized = suffix.toLowerCase().replace(/[^a-z0-9]+/g, "-");

  const workspace = await prisma.workspace.create({
    data: { name: `PO Once ${suffix}`, slug: `po-once-${normalized}` }
  });
  const unit = await prisma.unit.create({
    data: {
      workspaceId: workspace.id,
      name: `PO Once Unit ${suffix}`,
      normalizedName: `po-once-unit-${normalized}`,
      symbol: "pcs",
      allowsFraction: false
    }
  });
  const manufacturer = await prisma.organization.create({
    data: {
      workspaceId: workspace.id,
      name: `PO Once Manufacturer ${suffix}`,
      normalizedName: `po-once-manufacturer-${normalized}`
    }
  });
  const supplier = await prisma.organization.create({
    data: {
      workspaceId: workspace.id,
      name: `PO Once Supplier ${suffix}`,
      normalizedName: `po-once-supplier-${normalized}`
    }
  });
  const location = await prisma.storageLocation.create({
    data: {
      workspaceId: workspace.id,
      name: `PO Once Location ${suffix}`,
      normalizedName: `po-once-location-${normalized}`,
      isAssignable: true
    }
  });
  const archivedLocation = await prisma.storageLocation.create({
    data: {
      workspaceId: workspace.id,
      name: `PO Once Archived ${suffix}`,
      normalizedName: `po-once-archived-${normalized}`,
      isAssignable: true,
      isArchived: true
    }
  });
  const [partA, partB] = await Promise.all(
    ["A", "B"].map((letter) =>
      prisma.part.create({
        data: {
          workspaceId: workspace.id,
          unitId: unit.id,
          manufacturerId: manufacturer.id,
          catalogNumber: `PO-ONCE-${letter}-${normalized}`
        }
      })
    )
  );
  const user = await prisma.user.create({
    data: { email: `po-once-${normalized}@example.com`, name: "PO Once User", emailVerified: true }
  });

  return {
    workspaceId: workspace.id,
    supplierId: supplier.id,
    locationId: location.id,
    archivedLocationId: archivedLocation.id,
    partAId: partA.id,
    partBId: partB.id,
    userId: user.id
  };
}

type Fixture = Awaited<ReturnType<typeof createFixture>>;

/** An order of 10 × A and 10 × B in the workspace's primary currency, already marked as ordered. */
async function createOrderedOrder(fixture: Fixture) {
  const { workspaceId, supplierId, partAId, partBId } = fixture;
  const order = await createPurchaseOrder({ workspaceId, supplierId, currency: "EUR" });
  const itemA = await addOrderItem({ workspaceId, orderId: order.id, partId: partAId, quantity: "10", unitPrice: "2" });
  const itemB = await addOrderItem({ workspaceId, orderId: order.id, partId: partBId, quantity: "10", unitPrice: "3" });
  await markOrdered({ workspaceId, orderId: order.id });
  return { orderId: order.id, itemAId: itemA.id, itemBId: itemB.id };
}

async function partState(partId: string) {
  const part = await prisma.part.findUniqueOrThrow({
    where: { id: partId },
    select: { currentStock: true, plannedQty: true, onOrderQty: true, avgNetCostPrimary: true }
  });
  const receipts = await prisma.inventoryEntry.count({ where: { partId, entryType: "RECEIPT" } });
  return {
    stock: part.currentStock.toNumber(),
    planned: part.plannedQty.toNumber(),
    onOrder: part.onOrderQty.toNumber(),
    avgNetCost: part.avgNetCostPrimary?.toString() ?? null,
    receipts
  };
}

async function receivedQuantity(itemId: string) {
  const item = await prisma.purchaseOrderItem.findUniqueOrThrow({
    where: { id: itemId },
    select: { receivedQuantity: true }
  });
  return item.receivedQuantity.toNumber();
}

function messages(results: PromiseSettledResult<unknown>[]) {
  return results
    .filter((result): result is PromiseRejectedResult => result.status === "rejected")
    .map((result) => (result.reason as Error).message);
}

describe("receiving a purchase order is all or nothing", () => {
  for (const [label, badItem] of [
    ["an archived location", { quantity: "10", location: "archived" }],
    // More than ordered is accepted since #408; a fraction of a part counted in whole units is not.
    ["a fraction of a whole-unit part", { quantity: "1.5", location: "ok" }]
  ] as const) {
    test(`a refused second item (${label}) leaves no trace of the first, and the retry books each once`, async () => {
      const fixture = await createFixture("receive-atomic");
      const { workspaceId, userId, locationId, archivedLocationId, partAId, partBId } = fixture;
      const { orderId, itemAId, itemBId } = await createOrderedOrder(fixture);

      await assert.rejects(
        () =>
          receiveItems({
            workspaceId,
            orderId,
            createdByUserId: userId,
            items: [
              { itemId: itemAId, quantity: "10", locationId },
              {
                itemId: itemBId,
                quantity: badItem.quantity,
                locationId: badItem.location === "archived" ? archivedLocationId : locationId
              }
            ]
          }),
        { message: badItem.location === "archived" ? "location-archived" : "fractional-quantity-not-allowed" }
      );

      assert.deepEqual(await partState(partAId), { stock: 0, planned: 0, onOrder: 10, avgNetCost: null, receipts: 0 });
      assert.equal(await receivedQuantity(itemAId), 0);
      assert.equal(await prisma.inventoryEntry.count({ where: { workspaceId } }), 0);

      await receiveItems({
        workspaceId,
        orderId,
        createdByUserId: userId,
        items: [
          { itemId: itemAId, quantity: "10", locationId },
          { itemId: itemBId, quantity: "10", locationId }
        ]
      });

      assert.deepEqual(await partState(partAId), { stock: 10, planned: 0, onOrder: 0, avgNetCost: "2", receipts: 1 });
      assert.deepEqual(await partState(partBId), { stock: 10, planned: 0, onOrder: 0, avgNetCost: "3", receipts: 1 });
      assert.equal(await receivedQuantity(itemAId), 10);
      assert.equal(await receivedQuantity(itemBId), 10);
      const order = await prisma.purchaseOrder.findUniqueOrThrow({ where: { id: orderId }, select: { status: true } });
      assert.equal(order.status, "RECEIVED");
    });
  }

  test("an item named twice in one receive is refused before anything is booked", async () => {
    const fixture = await createFixture("receive-duplicate");
    const { workspaceId, userId, locationId, partAId } = fixture;
    const { orderId, itemAId } = await createOrderedOrder(fixture);

    await assert.rejects(
      () =>
        receiveItems({
          workspaceId,
          orderId,
          createdByUserId: userId,
          items: [
            { itemId: itemAId, quantity: "6", locationId },
            { itemId: itemAId, quantity: "6", locationId }
          ]
        }),
      { message: "items-not-found" }
    );
    assert.equal((await partState(partAId)).stock, 0);
  });
});

describe("overlapping requests on one purchase order apply once", () => {
  test("two concurrent receives of the whole order: one succeeds, stock rises by the ordered quantity", async () => {
    const fixture = await createFixture("receive-concurrent");
    const { workspaceId, userId, locationId, partAId, partBId } = fixture;
    const { orderId, itemAId, itemBId } = await createOrderedOrder(fixture);

    const receiveAll = () =>
      receiveItems({
        workspaceId,
        orderId,
        createdByUserId: userId,
        items: [
          { itemId: itemAId, quantity: "10", locationId },
          { itemId: itemBId, quantity: "10", locationId }
        ]
      });
    const results = await Promise.allSettled([receiveAll(), receiveAll()]);

    assert.equal(results.filter((result) => result.status === "fulfilled").length, 1);
    assert.deepEqual(messages(results), ["order-already-received"]);
    assert.deepEqual(await partState(partAId), { stock: 10, planned: 0, onOrder: 0, avgNetCost: "2", receipts: 1 });
    assert.deepEqual(await partState(partBId), { stock: 10, planned: 0, onOrder: 0, avgNetCost: "3", receipts: 1 });
    assert.equal(await receivedQuantity(itemAId), 10);
    assert.equal(await receivedQuantity(itemBId), 10);
  });

  test("two concurrent partial receives that together exceed the order: the second sees the first (an over-delivery, #408)", async () => {
    const fixture = await createFixture("receive-partial-concurrent");
    const { workspaceId, userId, locationId, partAId } = fixture;
    const { orderId, itemAId } = await createOrderedOrder(fixture);

    const receiveSix = () =>
      receiveItems({
        workspaceId,
        orderId,
        createdByUserId: userId,
        items: [{ itemId: itemAId, quantity: "6", locationId }]
      });
    const results = await Promise.allSettled([receiveSix(), receiveSix()]);

    // Both are booked; the second sees the first's 6, so only 4 of its 6 were outstanding: it alone
    // reports the over-delivery, takes only 4 off On order, and spreads the line's remaining 8.00
    // over its 6 units. The line's 20.00 is booked once in all.
    assert.deepEqual(messages(results), []);
    const overDeliveries = results.map((result) =>
      result.status === "fulfilled" ? result.value.overDeliveries.length : -1
    );
    assert.deepEqual(overDeliveries.sort(), [0, 1]);
    const state = await partState(partAId);
    assert.equal(state.stock, 12);
    assert.equal(state.onOrder, 0);
    assert.equal(state.receipts, 2);
    assert.equal(new Prisma.Decimal(state.avgNetCost!).toDecimalPlaces(4).toString(), "1.6667");
    assert.equal(await receivedQuantity(itemAId), 12);
  });

  test("two concurrent \"mark as ordered\" move planned to on-order once", async () => {
    const { workspaceId, supplierId, partAId } = await createFixture("mark-ordered-concurrent");
    const order = await createPurchaseOrder({ workspaceId, supplierId });
    await addOrderItem({ workspaceId, orderId: order.id, partId: partAId, quantity: "10" });

    const results = await Promise.allSettled([
      markOrdered({ workspaceId, orderId: order.id }),
      markOrdered({ workspaceId, orderId: order.id })
    ]);

    assert.deepEqual(messages(results), ["order-not-in-draft"]);
    const state = await partState(partAId);
    assert.equal(state.planned, 0);
    assert.equal(state.onOrder, 10);
  });

  test("two concurrent reverts to draft move on-order back to planned once", async () => {
    const fixture = await createFixture("revert-concurrent");
    const { workspaceId, partAId } = fixture;
    const { orderId } = await createOrderedOrder(fixture);

    const results = await Promise.allSettled([
      revertOrderToDraft({ workspaceId, orderId }),
      revertOrderToDraft({ workspaceId, orderId })
    ]);

    assert.deepEqual(messages(results), ["order-not-ordered"]);
    const state = await partState(partAId);
    assert.equal(state.planned, 10);
    assert.equal(state.onOrder, 0);
  });

  test("two concurrent deletes of an ordered order take on-order back once", async () => {
    const fixture = await createFixture("delete-concurrent");
    const { workspaceId, partAId } = fixture;
    const { orderId } = await createOrderedOrder(fixture);

    const results = await Promise.allSettled([
      deletePurchaseOrder({ workspaceId, orderId }),
      deletePurchaseOrder({ workspaceId, orderId })
    ]);

    assert.deepEqual(messages(results), ["purchase-order-not-found"]);
    const state = await partState(partAId);
    assert.equal(state.planned, 0);
    assert.equal(state.onOrder, 0);
  });
});
