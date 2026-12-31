import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { Prisma } from "../../src/generated/prisma/client";
import { prisma } from "./ownerPrisma";
import { createBuild, setBuildLineAllocations, startBuild } from "../../src/server/builds/builds";
import { createBomLineItem } from "../../src/server/designs/bomLineItems";
import { createDesign } from "../../src/server/designs/designs";
import { createInventoryEntry } from "../../src/server/inventory/entryMutations";
import { addOrderItem, createPurchaseOrder } from "../../src/server/purchase-orders/purchaseOrderMutations";
import { addShoppingListItem } from "../../src/server/shopping-lists/shoppingListMutations";
import { createApiTestWorkspace, uniqueSuffix } from "./apiFixtures";
import { uniqueCurrency } from "./currencyCodes";

/**
 * The database's number rules (#467, migration `20261217090000_number_rules`): no stored quantity,
 * price, amount, rate or average cost is NaN, and the sign rules the application keeps hold in the
 * database too. Each violation is a fixed error code, never the database's text.
 */

/** One row of every covered table, made through the application where it can be. */
async function setup() {
  const { workspace, owner } = await createApiTestWorkspace("number-rules");
  const workspaceId = workspace.id;
  const userId = owner.id;
  const suffix = uniqueSuffix();
  const unit = await prisma.unit.create({
    data: { workspaceId, name: `u-${suffix}`, normalizedName: `u-${suffix}`, symbol: "u", allowsFraction: false }
  });
  const maker = await prisma.organization.create({
    data: { workspaceId, name: `Maker ${suffix}`, normalizedName: `maker ${suffix}`, roles: { create: [{ role: "manufacturer" }] } }
  });
  const supplier = await prisma.organization.create({
    data: { workspaceId, name: `Supplier ${suffix}`, normalizedName: `supplier ${suffix}`, roles: { create: [{ role: "supplier" }] } }
  });
  const part = await prisma.part.create({
    data: { workspaceId, unitId: unit.id, manufacturerId: maker.id, catalogNumber: `N-${suffix}` }
  });
  const location = await prisma.storageLocation.create({
    data: { workspaceId, name: `Drawer ${suffix}`, normalizedName: `drawer ${suffix}`, isAssignable: true }
  });
  const entry = await createInventoryEntry({
    workspaceId,
    partId: part.id,
    entryType: "RECEIPT",
    quantity: "20",
    toLocationId: location.id
  });

  const order = await createPurchaseOrder({ workspaceId, supplierId: supplier.id, currency: "EUR" });
  const orderItem = await addOrderItem({ workspaceId, orderId: order.id, partId: part.id, quantity: "2", unitPrice: "1.5" });
  const cost = await prisma.purchaseOrderAdditionalCost.create({
    data: { purchaseOrderId: order.id, label: "Shipping", amount: 5, grossAmount: 5 }
  });
  const list = await prisma.shoppingList.create({ data: { workspaceId, name: `List ${suffix}` } });
  const listItem = await addShoppingListItem({ workspaceId, listId: list.id, partId: part.id, quantity: "3" });
  const price = await prisma.partSupplierPrice.create({
    data: {
      workspaceId,
      partId: part.id,
      supplierId: supplier.id,
      source: "MANUAL",
      currency: "EUR",
      recordedAt: new Date(),
      breaks: { create: [{ minQuantity: 1, unitPrice: 2 }] }
    },
    include: { breaks: true }
  });
  const day = new Date(Date.UTC(2001, 0, 1 + (parseInt(suffix.slice(0, 4), 16) % 3000)));
  const rate = await prisma.exchangeRate.create({
    data: { baseCurrency: await uniqueCurrency(), quoteCurrency: "EUR", date: day, rate: 4 }
  });
  const workspaceRate = await prisma.workspaceExchangeRate.create({
    data: { workspaceId, baseCurrency: "USD", quoteCurrency: "EUR", date: day, rate: 0.9 }
  });

  const design = await createDesign({
    userId,
    workspaceId,
    workspaceName: workspace.name,
    name: "Board",
    catalogNumber: `BOARD-${suffix}`,
    unitId: unit.id,
    parameters: [{ name: "Length", symbol: "L", defaultValue: "1", minValue: "0.5", maxValue: "2" }]
  });
  assert.ok(design.ok, JSON.stringify(design));
  const parameter = await prisma.designParameter.findFirstOrThrow({ where: { designId: design.id } });
  const revision = await prisma.designRevision.findFirstOrThrow({ where: { designId: design.id } });
  const bomLine = await createBomLineItem({
    userId,
    workspaceId,
    revisionId: revision.id,
    input: { designators: "R1, R2", pinnedPartId: part.id, categoryId: null, matchers: [] }
  });
  assert.ok(bomLine.ok, JSON.stringify(bomLine));
  const buildWith = async () => {
    const build = await createBuild({ userId, workspaceId, designRevisionId: revision.id, targetQuantity: 1, outputLocationId: location.id });
    assert.ok(build.ok, JSON.stringify(build));
    const line = await prisma.buildLineItem.findFirstOrThrow({ where: { buildId: build.data.id } });
    const allocated = await setBuildLineAllocations({
      userId,
      workspaceId,
      buildLineItemId: line.id,
      entries: [{ partId: part.id, sourceLocationId: location.id, quantity: 2 }]
    });
    assert.ok(allocated.ok, JSON.stringify(allocated));
    return { buildId: build.data.id, lineId: line.id };
  };
  const allocating = await buildWith();
  const started = await buildWith();
  assert.ok((await startBuild({ userId, workspaceId, buildId: started.buildId })).ok);
  const allocation = await prisma.buildLineAllocation.findFirstOrThrow({ where: { buildLineItemId: allocating.lineId } });
  const assignment = await prisma.buildDesignatorAssignment.findFirstOrThrow({ where: { buildLineItemId: started.lineId } });
  const bomLineRow = await prisma.bomLineItem.findFirstOrThrow({ where: { revisionId: revision.id } });

  return {
    part,
    location,
    entry,
    order,
    orderItem,
    cost,
    listItem,
    priceBreak: price.breaks[0]!,
    rate,
    workspaceRate,
    allocation,
    assignment,
    buildLineId: allocating.lineId,
    bomLineId: bomLineRow.id,
    parameterId: parameter.id
  };
}

type Rows = Awaited<ReturnType<typeof setup>>;

/** Every covered table and column, with the row to try it on. */
function coveredColumns(rows: Rows): Array<{ table: string; columns: string[]; where: Prisma.Sql }> {
  const byId = (id: string) => Prisma.sql`id = ${id}`;
  return [
    {
      table: "Part",
      columns: [
        "currentStock",
        "onOrderQty",
        "plannedQty",
        "allocatedQty",
        "reservedQty",
        "inProductionQty",
        "minimumStock",
        "avgNetCostPrimary",
        "avgGrossCostPrimary"
      ],
      where: byId(rows.part.id)
    },
    {
      table: "PartLocationStock",
      columns: ["quantity"],
      where: Prisma.sql`"partId" = ${rows.part.id} AND "locationId" = ${rows.location.id}`
    },
    {
      table: "InventoryEntry",
      columns: ["quantity", "unitCost", "unitCostPrimary", "unitGrossCostPrimary", "exchangeRate"],
      where: byId(rows.entry.id)
    },
    {
      table: "PurchaseOrder",
      columns: ["taxRate", "totalNetValue", "totalGrossValue", "totalNetValuePrimary", "totalGrossValuePrimary"],
      where: byId(rows.order.id)
    },
    {
      table: "PurchaseOrderItem",
      columns: [
        "quantity",
        "receivedQuantity",
        "unitPrice",
        "unitGrossPrice",
        "lineNetValue",
        "lineGrossValue",
        "lineNetValuePrimary",
        "lineGrossValuePrimary",
        "taxRate"
      ],
      where: byId(rows.orderItem.id)
    },
    {
      table: "PurchaseOrderAdditionalCost",
      columns: ["amount", "grossAmount", "amountPrimary", "grossAmountPrimary", "taxRate"],
      where: byId(rows.cost.id)
    },
    { table: "ShoppingListItem", columns: ["quantity"], where: byId(rows.listItem.id) },
    { table: "BuildLineAllocation", columns: ["quantity"], where: byId(rows.allocation.id) },
    { table: "BuildDesignatorAssignment", columns: ["quantity"], where: byId(rows.assignment.id) },
    { table: "BuildLineItem", columns: ["quantityPerDesignator"], where: byId(rows.buildLineId) },
    { table: "BomLineItem", columns: ["quantityPerDesignator"], where: byId(rows.bomLineId) },
    { table: "DesignParameter", columns: ["defaultValue", "minValue", "maxValue"], where: byId(rows.parameterId) },
    { table: "DesignVariantValue", columns: ["value"], where: Prisma.sql`"parameterId" = ${rows.parameterId}` },
    { table: "PartSupplierPriceBreak", columns: ["minQuantity", "unitPrice"], where: byId(rows.priceBreak.id) },
    { table: "ExchangeRate", columns: ["rate"], where: byId(rows.rate.id) },
    { table: "WorkspaceExchangeRate", columns: ["rate"], where: byId(rows.workspaceRate.id) }
  ];
}

async function refusal(write: Promise<unknown>) {
  try {
    await write;
  } catch (error) {
    return (error as Error).message;
  }
  return null;
}

describe("the database refuses NaN and broken signs (#467)", () => {
  test("a NaN written directly into any covered column is refused with value-not-a-number", async () => {
    const rows = await setup();
    for (const { table, columns, where } of coveredColumns(rows)) {
      for (const column of columns) {
        const update = Prisma.sql`UPDATE ${Prisma.raw(`"${table}"`)} SET ${Prisma.raw(`"${column}"`)} = 'NaN' WHERE ${where}`;
        assert.equal(await refusal(prisma.$executeRaw(update)), "value-not-a-number", `${table}.${column}`);
      }
    }

    // Through the client too, as any code of the application would write it.
    assert.equal(
      await refusal(prisma.part.update({ where: { id: rows.part.id }, data: { minimumStock: new Prisma.Decimal(NaN) } })),
      "value-not-a-number"
    );
    const part = await prisma.part.findUniqueOrThrow({ where: { id: rows.part.id } });
    assert.equal(part.minimumStock, null);
    assert.equal(part.currentStock.toString(), "20");
  });

  test("the sign rules: no zero movement, positive item quantities, no negative prices or amounts", async () => {
    const rows = await setup();
    const cases: Array<[string, Promise<unknown>, string]> = [
      ["zero movement", prisma.inventoryEntry.update({ where: { id: rows.entry.id }, data: { quantity: 0 } }), "movement-quantity-zero"],
      ["zero order item", prisma.purchaseOrderItem.update({ where: { id: rows.orderItem.id }, data: { quantity: 0 } }), "quantity-not-positive"],
      ["negative order item", prisma.purchaseOrderItem.update({ where: { id: rows.orderItem.id }, data: { quantity: -1 } }), "quantity-not-positive"],
      ["zero list item", prisma.shoppingListItem.update({ where: { id: rows.listItem.id }, data: { quantity: 0 } }), "quantity-not-positive"],
      ["negative unit price", prisma.purchaseOrderItem.update({ where: { id: rows.orderItem.id }, data: { unitPrice: -1 } }), "amount-below-zero"],
      ["negative received", prisma.purchaseOrderItem.update({ where: { id: rows.orderItem.id }, data: { receivedQuantity: -1 } }), "amount-below-zero"],
      ["negative line value", prisma.purchaseOrderItem.update({ where: { id: rows.orderItem.id }, data: { lineNetValue: -3 } }), "amount-below-zero"],
      ["negative additional cost", prisma.purchaseOrderAdditionalCost.update({ where: { id: rows.cost.id }, data: { amount: -5 } }), "amount-below-zero"],
      ["negative average cost", prisma.part.update({ where: { id: rows.part.id }, data: { avgNetCostPrimary: -1 } }), "amount-below-zero"]
    ];
    for (const [name, write, code] of cases) {
      assert.equal(await refusal(write), code, name);
    }

    // A negative adjustment is still a movement, and nothing above changed a row.
    const item = await prisma.purchaseOrderItem.findUniqueOrThrow({ where: { id: rows.orderItem.id } });
    assert.deepEqual([item.quantity.toString(), item.unitPrice?.toString(), item.receivedQuantity.toString()], ["2", "1.5", "0"]);
    await createInventoryEntry({
      workspaceId: rows.part.workspaceId,
      partId: rows.part.id,
      entryType: "ADJUSTMENT",
      quantity: "-1",
      toLocationId: rows.location.id,
      adjustmentReason: "LOST"
    });
  });
});
