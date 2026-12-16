import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { randomBytes } from "node:crypto";

import { prisma } from "../../src/server/db/prisma";
import {
  addOrderItem,
  createPurchaseOrder,
  markOrdered,
  receiveItems
} from "../../src/server/purchase-orders/purchaseOrderMutations";

// Receiving a long delivery in one call runs in one transaction (#370) whose work grows with the
// number of items. It had Prisma's default 5 s limit, which a delivery of about 500 items reached
// on a cloud VM and fewer on slower hardware; it now has the longer limit of the other large
// transactions (#379). The time is printed for the pull request only.

const ITEMS = 600;

describe("receiving a long purchase order (#379)", () => {
  test(`a delivery of ${ITEMS} items is received in one call`, async () => {
    const suffix = randomBytes(4).toString("hex");
    const workspace = await prisma.workspace.create({
      data: { name: `Large receive ${suffix}`, slug: `large-receive-${suffix}` }
    });
    const workspaceId = workspace.id;
    const unit = await prisma.unit.create({
      data: { workspaceId, name: "Piece", normalizedName: "piece", symbol: "pcs", allowsFraction: false }
    });
    const manufacturer = await prisma.organization.create({
      data: { workspaceId, name: "ACME", normalizedName: "acme" }
    });
    const supplier = await prisma.organization.create({
      data: { workspaceId, name: "Supplier", normalizedName: "supplier" }
    });
    const location = await prisma.storageLocation.create({
      data: { workspaceId, name: "Shelf", normalizedName: "shelf", isAssignable: true }
    });
    const user = await prisma.user.create({
      data: { email: `large-receive-${suffix}@example.com`, name: "Receiver", emailVerified: true }
    });

    await prisma.part.createMany({
      data: Array.from({ length: ITEMS }, (_, index) => ({
        workspaceId,
        unitId: unit.id,
        manufacturerId: manufacturer.id,
        catalogNumber: `LR-${String(index).padStart(4, "0")}`
      }))
    });
    const parts = await prisma.part.findMany({ where: { workspaceId }, select: { id: true } });

    const order = await createPurchaseOrder({ workspaceId, supplierId: supplier.id, currency: "EUR" });
    const itemIds: string[] = [];
    for (const part of parts) {
      const item = await addOrderItem({
        workspaceId,
        orderId: order.id,
        partId: part.id,
        quantity: "5",
        unitPrice: "0.10"
      });
      itemIds.push(item.id);
    }
    await markOrdered({ workspaceId, orderId: order.id });

    const started = performance.now();
    await receiveItems({
      workspaceId,
      orderId: order.id,
      createdByUserId: user.id,
      items: itemIds.map((itemId) => ({ itemId, quantity: "5", locationId: location.id }))
    });
    console.log(`#379 receive ${ITEMS} order items in one call: ${Math.round(performance.now() - started)} ms`);

    const received = await prisma.purchaseOrder.findUniqueOrThrow({
      where: { id: order.id },
      select: { status: true }
    });
    assert.equal(received.status, "RECEIVED");
    assert.equal(await prisma.inventoryEntry.count({ where: { workspaceId, entryType: "RECEIPT" } }), ITEMS);
    const stock = await prisma.part.aggregate({
      where: { workspaceId },
      _sum: { currentStock: true, onOrderQty: true }
    });
    assert.equal(stock._sum.currentStock?.toString(), String(ITEMS * 5));
    assert.equal(stock._sum.onOrderQty?.toString(), "0");
  });
});
