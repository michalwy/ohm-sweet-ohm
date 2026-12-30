// Must come first: it installs the query-counting client the app's Prisma module then uses.
import { countQueries, queryCountingPrisma } from "./queryCounter";

import assert from "node:assert/strict";
import { after, describe, test } from "node:test";

import { Prisma } from "../../src/generated/prisma/client";
import type { StockCondition } from "../../src/lib/stockConditions";
import { createInventoryEntryWithinTx } from "../../src/server/inventory/entryMutations";
import { receiveQuantitiesWithinTx, type QuantityReceipt } from "../../src/server/inventory/receiveQuantities";
import {
  addAdditionalCost,
  addOrderItem,
  createPurchaseOrder,
  markOrdered,
  receiveItems
} from "../../src/server/purchase-orders/purchaseOrderMutations";
import { workspaceDb } from "../../src/server/db/prisma";
import { prisma } from "./ownerPrisma";
import { assertConsistent, setup, type Scope } from "./receiptFixtures";

/**
 * Receiving books a delivery in batches (#799): the number of statements does not grow with the
 * number of items. Asserted by counting, never by timing (see `testing.md`).
 */

const decimal = (value: string) => new Prisma.Decimal(value);

/** What a part holds and costs, and its movements in the order an undo goes through them. */
async function readPart(partId: string) {
  const part = await prisma.part.findUniqueOrThrow({
    where: { id: partId },
    select: {
      currentStock: true,
      avgNetCostPrimary: true,
      avgGrossCostPrimary: true,
      locationStock: {
        orderBy: { locationId: "asc" },
        select: {
          locationId: true,
          quantity: true,
          newQuantity: true,
          nosQuantity: true,
          usedQuantity: true,
          salvagedQuantity: true
        }
      }
    }
  });
  const costs = await prisma.partConditionCost.findMany({
    where: { partId },
    orderBy: { condition: "asc" },
    select: { condition: true, avgNetCostPrimary: true, avgGrossCostPrimary: true }
  });
  const movements = await prisma.inventoryEntry.findMany({
    where: { partId },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    omit: { id: true, partId: true, createdAt: true }
  });
  return JSON.parse(JSON.stringify({ part, costs, movements }));
}

const CONDITIONS: StockCondition[] = ["NEW", "USED", "NOT_STATED"];

async function createParts(scope: Scope, count: number, prefix: string) {
  const { manufacturerId } = await prisma.part.findUniqueOrThrow({ where: { id: scope.partId } });
  await prisma.part.createMany({
    data: Array.from({ length: count }, (_, index) => ({
      workspaceId: scope.workspaceId,
      unitId: scope.unitId,
      manufacturerId,
      catalogNumber: `${prefix}-${String(index).padStart(4, "0")}`,
      divisible: true
    }))
  });
  return prisma.part.findMany({
    where: { workspaceId: scope.workspaceId, catalogNumber: { startsWith: `${prefix}-` } },
    orderBy: { catalogNumber: "asc" },
    select: { id: true }
  });
}

describe("receiving a delivery in batches (#799)", () => {
  after(async () => {
    await queryCountingPrisma.$disconnect();
  });

  test("a delivery of 60 items sends as many statements as one of 6", async () => {
    const receiveLong = async (items: number) => {
      const scope = await setup(`receive-batch-${items}`);
      const parts = await createParts(scope, items, "BATCH");
      const ref = { workspaceId: scope.workspaceId };
      const order = await createPurchaseOrder({ ...ref, supplierId: scope.supplierId, currency: "EUR", taxRate: "0.23" });
      const itemIds: string[] = [];
      for (const [index, part] of parts.entries()) {
        const item = await addOrderItem({
          ...ref,
          orderId: order.id,
          partId: part.id,
          // Every quantity is another one, so that grouping equal amounts would not be enough.
          quantity: String(index + 1),
          unitPrice: "0.10"
        });
        itemIds.push(item.id);
      }
      await addAdditionalCost({ ...ref, orderId: order.id, label: "Shipping", amount: "5" });
      await markOrdered({ ...ref, orderId: order.id });

      return countQueries(() =>
        receiveItems({
          ...ref,
          orderId: order.id,
          createdByUserId: scope.userId,
          items: itemIds.map((itemId, index) => ({
            itemId,
            quantity: String(index + 1),
            locationId: index % 2 ? scope.a : scope.b,
            condition: CONDITIONS[index % CONDITIONS.length]
          }))
        })
      );
    };

    const short = await receiveLong(6);
    const long = await receiveLong(60);
    console.log(`receive: ${short.queries} statements for 6 items, ${long.queries} for 60`);
    assert.equal(long.queries, short.queries);
    assert.equal(long.roundTrips, short.roundTrips);
  });

  test("leaves the stock, averages and movements that the same receipts leave one by one", async () => {
    const scope = await setup("receive-batch-same");
    const { workspaceId } = scope;
    const costOf = (net: string | null, gross: string | null) => ({
      unitCost: net === null ? null : decimal(net),
      costCurrency: net === null ? null : "PLN",
      unitCostPrimary: net === null ? null : decimal(net),
      unitGrossCostPrimary: gross === null ? null : decimal(gross)
    });
    type Row = [quantity: string, condition: StockCondition, net: string | null, gross: string | null, inB?: boolean];
    // Per part: what it holds first, then what the batch brings.
    const histories: Array<{ held: Row[]; brought: Row[] }> = [
      // Nothing held, one condition, thirds that round after every receipt.
      { held: [], brought: [["3", "NEW", "0.3333", "0.4099"], ["7", "NEW", "0.1111", null], ["0.5", "NEW", "9.9999", "12.3"]] },
      // Never a stated condition: the part's own average is the only one.
      { held: [["3", "NOT_STATED", "1.0001", "1.2301"]], brought: [["7", "NOT_STATED", "2.0002", "2.4602"], ["11", "NOT_STATED", null, null, true]] },
      // Stock without a cost takes the first known one; new and not stated stand in for each other.
      { held: [["4", "NOT_STATED", null, null]], brought: [["2", "NEW", "5", "6.15"], ["3", "NOT_STATED", null, null], ["3", "NEW", null, null, true]] },
      // The first stated condition comes in the middle of the batch.
      { held: [["4", "NOT_STATED", "1", "1.23"]], brought: [["2", "NOT_STATED", "3", "3.69"], ["5", "USED", "0.7", "0.861"], ["2", "NOT_STATED", "4", null], ["1", "NOS", null, "2"]] },
      // Salvaged pieces without a cost cost nothing.
      { held: [["6", "SALVAGED", "2", "2.46"], ["1", "NEW", "3", "3.69", true]], brought: [["3", "SALVAGED", null, null], ["3", "SALVAGED", "1", "1.23"], ["1", "NEW", "3.5", "4.305"]] }
    ];
    const batch = await createParts(scope, histories.length, "TOGETHER");
    const single = await createParts(scope, histories.length, "SINGLE");
    const toReceipt = (partId: string, [quantity, condition, net, gross, inB]: Row): QuantityReceipt => ({
      partId,
      toLocationId: inB ? scope.b : scope.a,
      quantity: decimal(quantity),
      condition,
      ...costOf(net, gross)
    });
    const bookOne = (receipt: QuantityReceipt) =>
      workspaceDb(workspaceId).$transaction((tx) =>
        createInventoryEntryWithinTx(tx, {
          ...receipt,
          workspaceId,
          createdByUserId: scope.userId,
          entryType: "RECEIPT",
          quantity: receipt.quantity.toFixed()
        })
      );
    for (const parts of [batch, single]) {
      for (const [index, { held }] of histories.entries()) {
        for (const row of held) await bookOne(toReceipt(parts[index]!.id, row));
      }
    }

    // The parts' receipts alternate, as the items of an order do.
    const rounds = Math.max(...histories.map(({ brought }) => brought.length));
    const receiptsOf = (parts: Array<{ id: string }>) =>
      Array.from({ length: rounds }, (_, round) =>
        histories.flatMap(({ brought }, index) => {
          const row = brought[round];
          return row ? [toReceipt(parts[index]!.id, row)] : [];
        })
      ).flat();
    const receipts = receiptsOf(batch);
    const ids = await workspaceDb(workspaceId).$transaction((tx) =>
      receiveQuantitiesWithinTx(tx, { workspaceId, createdByUserId: scope.userId, receipts })
    );
    for (const receipt of receiptsOf(single)) await bookOne(receipt);

    for (const index of histories.keys()) {
      assert.deepEqual(await readPart(batch[index]!.id), await readPart(single[index]!.id), `part ${index}`);
    }
    const entries = await prisma.inventoryEntry.findMany({ where: { id: { in: ids } } });
    const byId = new Map(entries.map((entry) => [entry.id, entry]));
    assert.deepEqual(
      ids.map((id) => [byId.get(id)!.partId, byId.get(id)!.quantity.toString()]),
      receipts.map((receipt) => [receipt.partId, receipt.quantity.toString()]),
      "the ids come back in the order of the receipts"
    );
    await assertConsistent(scope);
  });

  test("refuses the whole batch with the codes a single receipt has", async () => {
    const scope = await setup("receive-batch-refused");
    const { workspaceId } = scope;
    await prisma.part.update({ where: { id: scope.twinId }, data: { divisible: false } });
    const good: QuantityReceipt = { partId: scope.partId, toLocationId: scope.a, quantity: decimal("1"), condition: "NEW" };
    const other = await setup("receive-batch-elsewhere");
    const cases: Array<[Partial<QuantityReceipt>, string]> = [
      [{ quantity: decimal("0") }, "invalid-quantity"],
      [{ partId: scope.twinId, quantity: decimal("0.5") }, "fractional-quantity-not-allowed"],
      [{ partId: other.partId }, "part-not-found"],
      [{ toLocationId: other.a }, "location-not-found"]
    ];
    for (const [change, code] of cases) {
      await assert.rejects(
        workspaceDb(workspaceId).$transaction((tx) =>
          receiveQuantitiesWithinTx(tx, { workspaceId, createdByUserId: null, receipts: [good, { ...good, ...change }] })
        ),
        { message: code }
      );
    }
    assert.equal(await prisma.inventoryEntry.count({ where: { workspaceId } }), 0);
  });
});
