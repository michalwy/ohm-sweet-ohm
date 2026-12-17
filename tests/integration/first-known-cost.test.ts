import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { prisma } from "../../src/server/db/prisma";
import { createInventoryEntry } from "../../src/server/inventory/entryMutations";
import { getStockValueReport } from "../../src/server/inventory/stockValue";
import {
  addOrderItem,
  createPurchaseOrder,
  markOrdered,
  receiveItems
} from "../../src/server/purchase-orders/purchaseOrderMutations";
import { createApiTestWorkspace, uniqueSuffix } from "./apiFixtures";

/**
 * Stock without a known cost is valued at the first known cost (#457, ADR 0015): a part's first
 * costed receipt sets the average of its whole stock, instead of averaging the unpriced stock in at
 * zero. A part that already has an average keeps the moving average.
 */

async function setup(label: string) {
  const { workspace, owner } = await createApiTestWorkspace(label);
  const suffix = uniqueSuffix();
  const unit = await prisma.unit.create({
    data: { workspaceId: workspace.id, name: `pcs-${suffix}`, normalizedName: `pcs-${suffix}`, symbol: "pcs", allowsFraction: false }
  });
  const maker = await prisma.organization.create({
    data: {
      workspaceId: workspace.id,
      name: `Maker ${suffix}`,
      normalizedName: `maker ${suffix}`,
      roles: { create: [{ role: "manufacturer" }] }
    }
  });
  const supplier = await prisma.organization.create({
    data: {
      workspaceId: workspace.id,
      name: `Supplier ${suffix}`,
      normalizedName: `supplier ${suffix}`,
      roles: { create: [{ role: "supplier" }] }
    }
  });
  const part = await prisma.part.create({
    data: { workspaceId: workspace.id, unitId: unit.id, manufacturerId: maker.id, catalogNumber: `FKC-${suffix}` }
  });
  const location = await prisma.storageLocation.create({
    data: { workspaceId: workspace.id, name: `Bin ${suffix}`, normalizedName: `bin ${suffix}`, isAssignable: true }
  });

  return {
    workspaceId: workspace.id,
    userId: owner.id,
    supplierId: supplier.id,
    partId: part.id,
    locationId: location.id
  };
}

/** A purchase order of `quantity` at `unitPrice` net, 23 % tax, ordered and received in full. */
async function buyAndReceive(scope: Awaited<ReturnType<typeof setup>>, quantity: string, unitPrice: string) {
  const order = await createPurchaseOrder({
    workspaceId: scope.workspaceId,
    supplierId: scope.supplierId,
    currency: "EUR",
    taxRate: "23"
  });
  const item = await addOrderItem({
    workspaceId: scope.workspaceId,
    orderId: order.id,
    partId: scope.partId,
    quantity,
    unitPrice
  });
  await markOrdered({ workspaceId: scope.workspaceId, orderId: order.id });
  await receiveItems({
    workspaceId: scope.workspaceId,
    orderId: order.id,
    createdByUserId: scope.userId,
    items: [{ itemId: item.id, quantity, locationId: scope.locationId }]
  });
}

async function averages(partId: string) {
  const part = await prisma.part.findUniqueOrThrow({
    where: { id: partId },
    select: { currentStock: true, avgNetCostPrimary: true, avgGrossCostPrimary: true }
  });
  return {
    stock: part.currentStock.toString(),
    net: part.avgNetCostPrimary?.toString() ?? null,
    gross: part.avgGrossCostPrimary?.toString() ?? null
  };
}

describe("the first known cost of a part becomes the average of its whole stock (#457)", () => {
  test("100 entered by hand, then 10 bought at 5.00: the average is 5.00 and all 110 are valued", async () => {
    const scope = await setup("first-cost");
    await createInventoryEntry({
      workspaceId: scope.workspaceId,
      partId: scope.partId,
      entryType: "RECEIPT",
      quantity: "100",
      toLocationId: scope.locationId
    });

    const unpriced = await getStockValueReport({ workspaceId: scope.workspaceId, includeParts: false });
    assert.deepEqual(
      unpriced.partsWithoutCost.map((part) => [part.partId, part.quantity]),
      [[scope.partId, "100"]]
    );

    await buyAndReceive(scope, "10", "5.00");

    // 5.00 net at 23 %: 6.15 gross.
    assert.deepEqual(await averages(scope.partId), { stock: "110", net: "5", gross: "6.15" });

    const report = await getStockValueReport({ workspaceId: scope.workspaceId, includeParts: false });
    assert.equal(report.totalValue, "550.00");
    assert.deepEqual(report.partsWithoutCost, []);
  });

  test("a part that already has an average keeps the moving average", async () => {
    const scope = await setup("first-cost-avg");
    await buyAndReceive(scope, "100", "2.00");
    await buyAndReceive(scope, "10", "5.00");

    // (100 × 2.00 + 10 × 5.00) / 110 = 2.2727; gross (100 × 2.46 + 10 × 6.15) / 110 = 2.7955.
    assert.deepEqual(await averages(scope.partId), { stock: "110", net: "2.2727", gross: "2.7955" });
  });
});
