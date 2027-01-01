import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { describe, test } from "node:test";

import { Prisma } from "../../src/generated/prisma/client";
import { prisma } from "./ownerPrisma";
import { createInventoryEntry } from "../../src/server/inventory/entryMutations";
import { getStockValueReport } from "../../src/server/inventory/stockValue";
import { getPartsListPage } from "../../src/server/parts/getParts";
import {
  addOrderItem,
  createPurchaseOrder,
  getPartPurchaseOrderHistory,
  getPurchaseOrderDetail,
  markOrdered,
  receiveItems
} from "../../src/server/purchase-orders/purchaseOrderMutations";
import { createApiTestWorkspace } from "./apiFixtures";

/**
 * Prices below one cent (#414; the owner, 2026-12-16, audit question Q17): unit prices, unit costs
 * and average costs keep 4 decimals and show 2 to 4; line values and totals keep 2.
 */

async function createFixture() {
  const suffix = randomBytes(4).toString("hex");
  const { workspace, owner } = await createApiTestWorkspace(`precision-${suffix}`);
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
  const createPart = async (catalogNumber: string) =>
    (
      await prisma.part.create({
        data: { workspaceId: workspace.id, unitId: unit.id, manufacturerId: manufacturer.id, catalogNumber: `${catalogNumber}-${suffix}` }
      })
    ).id;
  return {
    suffix,
    workspace,
    workspaceId: workspace.id,
    userId: owner.id,
    supplierId: supplier.id,
    locationId: location.id,
    createPart
  };
}

type Fixture = Awaited<ReturnType<typeof createFixture>>;

async function listedCosts(f: Fixture, partId: string) {
  const page = await getPartsListPage(
    { user: { id: f.userId }, workspace: { id: f.workspaceId }, permissions: new Set(["admin"] as const) },
    { searchQuery: f.suffix, pageSize: 50 }
  );
  const row = page.items.find((item) => item.id === partId);
  return { net: row?.avgNetCost ?? null, gross: row?.avgGrossCost ?? null };
}

describe("prices below one cent (#414)", () => {
  test("5 × 0.0012 net at 23 % is received at a gross unit cost of 0.0015, not 0.002", async () => {
    const f = await createFixture();
    const partId = await f.createPart("R");
    const order = await createPurchaseOrder({ workspaceId: f.workspaceId, supplierId: f.supplierId, currency: "EUR", taxRate: "23" });
    const item = await addOrderItem({ workspaceId: f.workspaceId, orderId: order.id, partId, quantity: "5", unitPrice: "0.0012" });
    await markOrdered({ workspaceId: f.workspaceId, orderId: order.id });

    const detail = await getPurchaseOrderDetail(f.workspaceId, order.id);
    const line = detail?.items.find((row) => row.id === item.id);
    assert.equal(line?.unitPrice, "0.0012");
    assert.equal(line?.lineNetValue, "0.01", "a line value keeps 2 decimals");
    assert.equal(detail?.totalNetValue, "0.01");

    await receiveItems({
      workspaceId: f.workspaceId,
      orderId: order.id,
      createdByUserId: f.userId,
      items: [{ itemId: item.id, quantity: "5", locationId: f.locationId }]
    });

    const entry = await prisma.inventoryEntry.findFirstOrThrow({ where: { workspaceId: f.workspaceId, partId } });
    assert.equal(entry.unitCostPrimary?.toString(), "0.0012");
    assert.equal(entry.unitGrossCostPrimary?.toString(), "0.0015");
    assert.deepEqual(await listedCosts(f, partId), { net: "0.0012", gross: "0.0015" });

    const [history] = await getPartPurchaseOrderHistory({ workspaceId: f.workspaceId, partId });
    assert.equal(history?.unitPriceNet, "0.0012");
    assert.equal(history?.unitPriceGross, "0.0015");
  });

  test("unit prices keep 4 decimals; a line total typed for an item stays as typed", async () => {
    const f = await createFixture();
    const partId = await f.createPart("C");
    const order = await createPurchaseOrder({ workspaceId: f.workspaceId, supplierId: f.supplierId, currency: "EUR" });
    const rounded = await addOrderItem({
      workspaceId: f.workspaceId,
      orderId: order.id,
      partId,
      quantity: "10",
      unitPrice: "0.00123456"
    });
    const fromTotal = await addOrderItem({
      workspaceId: f.workspaceId,
      orderId: order.id,
      description: "Reel",
      quantity: "3000",
      unitPrice: "0.0333333333",
      lineNetTotal: "100.00"
    });

    const detail = await getPurchaseOrderDetail(f.workspaceId, order.id);
    const rows = new Map(detail?.items.map((row) => [row.id, row]));
    assert.equal(rows.get(rounded.id)?.unitPrice, "0.0012");
    assert.equal(rows.get(rounded.id)?.lineNetValue, "0.01");
    assert.equal(rows.get(fromTotal.id)?.unitPrice, "0.0333");
    assert.equal(rows.get(fromTotal.id)?.lineNetValue, "100.00");
    assert.equal(detail?.totalNetValue, "100.01");
  });

  test("an average cost shows as many decimals as it needs, 2 to 4; values keep 2", async () => {
    const f = await createFixture();
    const tiny = await f.createPart("T");
    const half = await f.createPart("H");
    const third = await f.createPart("D");
    const book = async (partId: string, quantity: string, cost: string) => {
      await createInventoryEntry({
        workspaceId: f.workspaceId,
        partId,
        entryType: "RECEIPT",
        quantity,
        toLocationId: f.locationId,
        createdByUserId: f.userId,
        unitCost: new Prisma.Decimal(cost),
        costCurrency: "EUR",
        unitCostPrimary: new Prisma.Decimal(cost),
        unitGrossCostPrimary: new Prisma.Decimal(cost)
      });
    };
    await book(tiny, "1000", "0.0042");
    await book(half, "2", "0.5");
    // 1 at 1.00 and 2 at 0.00001 (kept as 0.0000): the average is 1/3, kept as 0.3333.
    await book(third, "1", "1");
    await book(third, "2", "0.00001");

    assert.deepEqual(await listedCosts(f, tiny), { net: "0.0042", gross: "0.0042" });
    assert.deepEqual(await listedCosts(f, half), { net: "0.50", gross: "0.50" });
    assert.deepEqual(await listedCosts(f, third), { net: "0.3333", gross: "0.3333" });
    const stored = await prisma.part.findUniqueOrThrow({ where: { id: third } });
    assert.equal(stored.avgNetCostPrimary?.toString(), "0.3333");

    const report = await getStockValueReport({ workspaceId: f.workspaceId, includeParts: true });
    // 1000 × 0.0042 + 2 × 0.5 + 3 × 0.3333 = 4.20 + 1.00 + 0.9999
    assert.equal(report.totalValue, "6.20");
  });
});
