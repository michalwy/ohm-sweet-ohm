import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { resolveTokenActor } from "../../src/server/api-tokens/apiTokenAccess";
import { executeOperation } from "../../src/server/api/execute";
import {
  updateAdditionalCostImplementation,
  updatePurchaseOrderItemImplementation
} from "../../src/server/purchase-orders/purchaseOrderApi";
import {
  addAdditionalCost,
  addOrderItem,
  addOrderItems,
  createPurchaseOrder,
  getPartPurchaseOrderHistory,
  getPurchaseOrderDetail,
  markOrdered,
  receiveItems,
  updateAdditionalCost,
  updateOrderItem,
  updatePurchaseOrder
} from "../../src/server/purchase-orders/purchaseOrderMutations";
import { createApiTestWorkspace, createTestToken, uniqueSuffix } from "./apiFixtures";
import { prisma } from "./ownerPrisma";

/** A gross amount typed on an order is stored and read back as typed; the net one follows it (#607). */

async function setup(taxRate: string | null = "23") {
  const { workspace, owner } = await createApiTestWorkspace("po-gross");
  const suffix = uniqueSuffix();
  const workspaceId = workspace.id;
  await prisma.workspace.update({ where: { id: workspaceId }, data: { primaryCurrency: "PLN" } });
  const unit = await prisma.unit.create({
    data: { workspaceId, name: `piece ${suffix}`, normalizedName: `piece-${suffix}`, symbol: "pcs", allowsFraction: false }
  });
  const organization = await prisma.organization.create({
    data: { workspaceId, name: `Maker ${suffix}`, normalizedName: `maker-${suffix}` }
  });
  const location = await prisma.storageLocation.create({
    data: { workspaceId, name: `Bin ${suffix}`, normalizedName: `bin-${suffix}`, isAssignable: true }
  });
  const part = await prisma.part.create({
    data: { workspaceId, unitId: unit.id, manufacturerId: organization.id, catalogNumber: `G-${suffix}` }
  });
  const { id: orderId } = await createPurchaseOrder({
    workspaceId, supplierId: organization.id, currency: "PLN", taxRate, priceEntryMode: "gross"
  });
  const detail = async () => (await getPurchaseOrderDetail(workspaceId, orderId))!;
  const add = (quantity: string, unitGrossPrice: string | null, lineGrossTotal?: string) =>
    addOrderItem({ workspaceId, orderId, partId: part.id, quantity, unitGrossPrice, lineGrossTotal });
  const line = async () => {
    const item = (await detail()).items[0]!;
    return [item.unitPrice, item.unitGrossPrice, item.lineNetValue, item.lineGrossValue];
  };
  const api = async () => {
    const token = await createTestToken(owner.id, workspaceId, { access: "read-write" });
    const actor = await resolveTokenActor(token.value);
    assert.ok(actor);
    return actor;
  };
  return { workspaceId, ownerId: owner.id, orderId, partId: part.id, locationId: location.id, detail, add, line, api };
}

describe("a typed gross amount reads back as typed (#607)", () => {
  test("a unit price, a line total and an additional cost of 15.00 at 23 %, and the order's total", async () => {
    const s = await setup();
    const { workspaceId, orderId } = s;
    await s.add("1", "15.00", "15.00");
    await s.add("10", "1.50", "15.00");
    await s.add("3", null, "15.00");
    await addAdditionalCost({ workspaceId, orderId, label: "Shipping", grossAmount: "15.00" });

    const order = await s.detail();
    assert.deepEqual(
      order.items.map((item) => [item.unitPrice, item.unitGrossPrice, item.lineNetValue, item.lineGrossValue, item.lineGrossValuePrimary]),
      [
        ["12.1951", "15.00", "12.20", "15.00", "15.00"],
        ["1.2195", "1.50", "12.20", "15.00", "15.00"],
        ["4.065", "5.00", "12.20", "15.00", "15.00"]
      ]
    );
    assert.deepEqual([order.additionalCosts[0]!.amount, order.additionalCosts[0]!.grossAmount], ["12.20", "15.00"]);
    assert.deepEqual([order.totalNetValue, order.totalGrossValue], ["48.80", "60.00"]);
  });

  test("a unit price typed with four decimals, and a price of zero", async () => {
    const s = await setup();
    await s.add("3", "1.2345", "3.70");
    assert.deepEqual(await s.line(), ["1.0037", "1.2345", "3.01", "3.70"]);
    const free = await setup();
    await free.add("3", "0", "0.00");
    assert.deepEqual(await free.line(), ["0", "0.00", "0.00", "0.00"]);
  });

  test("a gross pair that disagrees is refused, and so is a cost of nothing", async () => {
    const s = await setup();
    await assert.rejects(s.add("10", "1.00", "100.00"), { message: "invalid-unit-price-line-total" });
    for (const grossAmount of ["0", "0.001", "x", null]) {
      await assert.rejects(
        addAdditionalCost({ workspaceId: s.workspaceId, orderId: s.orderId, label: "Shipping", grossAmount }),
        { message: "invalid-additional-cost-amount" }
      );
    }
  });
});

describe("saving something else keeps the typed gross amount (#607)", () => {
  test("a note on an item, through the screen's save and the API", async () => {
    const s = await setup();
    const item = await s.add("3", "1.2345", "3.70");
    const typed = await s.line();
    const [unitPrice, , lineNetTotal] = typed;
    await updateOrderItem({
      workspaceId: s.workspaceId, orderId: s.orderId, itemId: item.id, quantity: "3", unitPrice, lineNetTotal, taxRate: null, notes: "a"
    });
    assert.deepEqual(await s.line(), typed);
    const input = { orderId: s.orderId, itemId: item.id };
    const saved = await executeOperation(await s.api(), updatePurchaseOrderItemImplementation, { ...input, notes: "b" });
    assert.equal(saved.ok, true, JSON.stringify(saved));
    assert.deepEqual(await s.line(), typed);
    assert.equal((await s.detail()).items[0]!.notes, "b");
  });

  test("a note on an item whose order changed its tax rate, however its prices were rounded", async () => {
    const s = await setup();
    const item = await s.add("3", "1.2345", "3.70");
    await updatePurchaseOrder({ workspaceId: s.workspaceId, orderId: s.orderId, taxRate: "8" });
    const before = await s.line();
    assert.deepEqual(before, ["1.1431", "1.2345", "3.43", "3.70"]);
    const saved = await executeOperation(await s.api(), updatePurchaseOrderItemImplementation, {
      orderId: s.orderId, itemId: item.id, notes: "b"
    });
    assert.equal(saved.ok, true, JSON.stringify(saved));
    assert.deepEqual(await s.line(), before);
  });

  test("the label of an additional cost, through the API; a new net amount replaces it", async () => {
    const s = await setup();
    const cost = await addAdditionalCost({ workspaceId: s.workspaceId, orderId: s.orderId, label: "Shipping", grossAmount: "15.00" });
    const input = { orderId: s.orderId, costId: cost.id };
    const amounts = async () => {
      const row = (await s.detail()).additionalCosts[0]!;
      return [row.label, row.amount, row.grossAmount];
    };
    const actor = await s.api();
    assert.equal((await executeOperation(actor, updateAdditionalCostImplementation, { ...input, label: "Courier" })).ok, true);
    assert.deepEqual(await amounts(), ["Courier", "12.20", "15.00"]);
    assert.equal((await executeOperation(actor, updateAdditionalCostImplementation, { ...input, taxRate: "8" })).ok, true);
    assert.deepEqual(await amounts(), ["Courier", "13.89", "15.00"]);
    await updateAdditionalCost({ workspaceId: s.workspaceId, ...input, label: "Courier", grossAmount: "16.00", taxRate: "8" });
    assert.deepEqual(await amounts(), ["Courier", "14.81", "16.00"]);
    assert.equal((await executeOperation(actor, updateAdditionalCostImplementation, { ...input, amount: "10" })).ok, true);
    assert.deepEqual(await amounts(), ["Courier", "10.00", "10.80"]);
  });
});

describe("what follows a typed gross price (#607)", () => {
  test("another quantity, through the API or a bulk add, is worked out from the gross unit price", async () => {
    const s = await setup();
    const item = await s.add("1", "0.07", "0.07");
    const saved = await executeOperation(await s.api(), updatePurchaseOrderItemImplementation, {
      orderId: s.orderId, itemId: item.id, quantity: "100"
    });
    assert.equal(saved.ok, true, JSON.stringify(saved));
    assert.deepEqual(await s.line(), ["0.0569", "0.07", "5.69", "7.00"]);
    await addOrderItems({ workspaceId: s.workspaceId, orderId: s.orderId, items: [{ partId: s.partId, quantity: "900" }] });
    // From the net unit price it would be 0.0569 × 1000 = 56.90 net and 69.99 gross.
    assert.deepEqual(await s.line(), ["0.0569", "0.07", "56.91", "70.00"]);
  });

  test("a net price sent through the API replaces it", async () => {
    const s = await setup();
    const item = await s.add("10", "1.50", "15.00");
    const saved = await executeOperation(await s.api(), updatePurchaseOrderItemImplementation, {
      orderId: s.orderId, itemId: item.id, unitPrice: "2"
    });
    assert.equal(saved.ok, true, JSON.stringify(saved));
    assert.deepEqual(await s.line(), ["2", "2.46", "20.00", "24.60"]);
    assert.equal((await prisma.purchaseOrderItem.findUniqueOrThrow({ where: { id: item.id } })).unitGrossPrice, null);
  });

  test("a change of the order's tax rate keeps it and works the net amounts out again (#746)", async () => {
    const s = await setup();
    const item = await s.add("10", "1.50", "15.00");
    await updatePurchaseOrder({ workspaceId: s.workspaceId, orderId: s.orderId, taxRate: "8" });
    assert.deepEqual(await s.line(), ["1.3889", "1.50", "13.89", "15.00"]);
    assert.equal((await prisma.purchaseOrderItem.findUniqueOrThrow({ where: { id: item.id } })).unitGrossPrice?.toString(), "1.5");
  });

  test("a net price changed by a release without the column is not shown with the old gross one", async () => {
    const s = await setup();
    const item = await s.add("10", "1.50", "15.00");
    await prisma.purchaseOrderItem.update({
      where: { id: item.id },
      data: { unitPrice: "2", lineNetValue: "20", lineGrossValue: "24.60" }
    });
    assert.deepEqual(await s.line(), ["2", "2.46", "20.00", "24.60"]);
  });

  test("the receipt's gross unit cost and the part's purchase history use it", async () => {
    const s = await setup();
    // 0.05 at 23 % is 0.0407 net, whose gross would be 0.0501.
    const item = await s.add("10", "0.05", "0.50");
    await markOrdered({ workspaceId: s.workspaceId, orderId: s.orderId });
    await receiveItems({
      workspaceId: s.workspaceId,
      orderId: s.orderId,
      createdByUserId: s.ownerId,
      items: [{ itemId: item.id, quantity: "10", locationId: s.locationId }]
    });
    const entry = await prisma.inventoryEntry.findFirstOrThrow({ where: { purchaseOrderItemId: item.id } });
    assert.deepEqual([entry.unitCostPrimary?.toString(), entry.unitGrossCostPrimary?.toString()], ["0.0407", "0.05"]);
    const [history] = await getPartPurchaseOrderHistory({ workspaceId: s.workspaceId, partId: s.partId });
    assert.deepEqual([history!.unitPriceNet, history!.unitPriceGross], ["0.0407", "0.05"]);
  });
});
