import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { describe, test } from "node:test";

import { Prisma } from "../../src/generated/prisma/client";
import { prisma } from "../../src/server/db/prisma";
import {
  addAdditionalCost,
  addOrderItem,
  createPurchaseOrder,
  getPurchaseOrderDetail,
  markOrdered,
  receiveItems
} from "../../src/server/purchase-orders/purchaseOrderMutations";
import { createInventoryEntry } from "../../src/server/inventory/entryMutations";

/**
 * Additional costs of an order whose priced lines are all free are spread by ordered quantity, and
 * lines without a price stay without a cost (#493).
 */

async function createFixture() {
  const suffix = randomBytes(4).toString("hex");
  const workspace = await prisma.workspace.create({
    data: { name: `Free ${suffix}`, slug: `free-${suffix}`, primaryCurrency: "EUR" }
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
    data: { email: `free-${suffix}@example.com`, name: "Free Tester", emailVerified: true }
  });
  let n = 0;
  const createPart = async () =>
    (
      await prisma.part.create({
        data: { workspaceId: workspace.id, unitId: unit.id, manufacturerId: manufacturer.id, catalogNumber: `F${n++}-${suffix}` }
      })
    ).id;
  return { workspaceId: workspace.id, supplierId: supplier.id, locationId: location.id, userId: user.id, createPart };
}

type Fixture = Awaited<ReturnType<typeof createFixture>>;

async function receiveAll(f: Fixture, orderId: string) {
  const detail = await getPurchaseOrderDetail(f.workspaceId, orderId);
  await receiveItems({
    workspaceId: f.workspaceId,
    orderId,
    createdByUserId: f.userId,
    items: detail!.items.map((item) => ({ itemId: item.id, quantity: item.quantity, locationId: f.locationId }))
  });
}

describe("additional costs of an order without valued lines (#493)", () => {
  test("lines priced at zero share the costs by quantity, and the order's net total is booked", async () => {
    const f = await createFixture();
    const partA = await f.createPart();
    const partB = await f.createPart();
    const order = await createPurchaseOrder({ workspaceId: f.workspaceId, supplierId: f.supplierId, currency: "EUR" });
    await addOrderItem({ workspaceId: f.workspaceId, orderId: order.id, partId: partA, quantity: "10", unitPrice: "0" });
    await addOrderItem({ workspaceId: f.workspaceId, orderId: order.id, partId: partB, quantity: "30", unitPrice: "0" });
    await addAdditionalCost({ workspaceId: f.workspaceId, orderId: order.id, label: "Shipping", amount: "40" });
    await markOrdered({ workspaceId: f.workspaceId, orderId: order.id });
    await receiveAll(f, order.id);

    const receipts = await prisma.inventoryEntry.findMany({
      where: { workspaceId: f.workspaceId, entryType: "RECEIPT" },
      select: { quantity: true, unitCostPrimary: true }
    });
    assert.equal(receipts.length, 2);
    for (const receipt of receipts) {
      assert.equal(receipt.unitCostPrimary?.toString(), "1");
    }
    const booked = receipts.reduce((sum, r) => sum.plus(r.quantity.mul(r.unitCostPrimary!)), new Prisma.Decimal(0));
    const detail = await getPurchaseOrderDetail(f.workspaceId, order.id);
    assert.equal(booked.toFixed(2), detail?.totalNetValue);
    assert.equal(detail?.totalNetValue, "40.00");
  });

  test("lines without a price take no cost, and the parts' averages do not change", async () => {
    const f = await createFixture();
    const partA = await f.createPart();
    // The part has stock at a known cost before the order.
    await createInventoryEntry({
      workspaceId: f.workspaceId,
      partId: partA,
      entryType: "RECEIPT",
      quantity: "5",
      toLocationId: f.locationId,
      unitCost: new Prisma.Decimal(2),
      costCurrency: "EUR",
      unitCostPrimary: new Prisma.Decimal(2),
      unitGrossCostPrimary: new Prisma.Decimal(2)
    });
    const before = await prisma.part.findUniqueOrThrow({ where: { id: partA }, select: { avgNetCostPrimary: true } });

    const order = await createPurchaseOrder({ workspaceId: f.workspaceId, supplierId: f.supplierId, currency: "EUR" });
    await addOrderItem({ workspaceId: f.workspaceId, orderId: order.id, partId: partA, quantity: "10" });
    await addAdditionalCost({ workspaceId: f.workspaceId, orderId: order.id, label: "Shipping", amount: "40" });
    await markOrdered({ workspaceId: f.workspaceId, orderId: order.id });
    await receiveAll(f, order.id);

    const receipt = await prisma.inventoryEntry.findFirstOrThrow({
      where: { workspaceId: f.workspaceId, purchaseOrderItem: { purchaseOrderId: order.id } },
      select: { unitCost: true }
    });
    assert.equal(receipt.unitCost, null);
    const after = await prisma.part.findUniqueOrThrow({ where: { id: partA }, select: { avgNetCostPrimary: true } });
    assert.equal(after.avgNetCostPrimary?.toString(), before.avgNetCostPrimary?.toString());
  });
});
