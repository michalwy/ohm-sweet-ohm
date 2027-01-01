import "server-only";

import { Prisma } from "@/generated/prisma/client";
import { LARGE_TRANSACTION_OPTIONS, workspaceDb } from "@/server/db/prisma";
import { createInventoryEntryWithinTx } from "@/server/inventory/entryMutations";
import { loadStockState, takesPiecesOut } from "@/server/inventory/stockState";
import { getPartEvents, restorePartAverages } from "@/server/purchase-orders/averageReplay";
import { getItemOutstanding, getLastDelivery, getOrderReturns, getUndelivered, sumReplacements } from "@/server/purchase-orders/orderProgress";
import { undoEquipmentReturn, type EquipmentBefore } from "@/server/purchase-orders/orderEquipment";
import { lockOrderParts, lockPurchaseOrder } from "@/server/purchase-orders/purchaseOrderMutations";
import { UndoRefusedError } from "@/server/purchase-orders/undoRefusal";

/**
 * Taking back a return to a supplier recorded by mistake, as long as nothing followed it (the owner,
 * 2026-12-30, #748; ADR 0050). As undoing a delivery does (`purchaseOrderReceipts.ts`, ADR 0052),
 * {@link undoReturn} books a movement against the return's own, works the part's averages out again
 * from what they were before it, puts the equipment record back (`orderEquipment.ts`), and puts the order back.
 */

/** What `returnItem` writes down of the order just before a return (`PurchaseOrderReturn.orderBefore`). */
export type OrderBefore = {
  status: string;
  receivedAt: string | null;
  /** Only what the return changed when it opened a closed order: per item, its `undeliveredQuantity`... */
  undelivered: Record<string, string>;
  /** ...and per earlier return for a replacement, its `givenUpQuantity`. */
  givenUp: Record<string, string | null>;
};

const returnSelect = {
  id: true,
  createdAt: true,
  undoneAt: true,
  replacement: true,
  awaitedQuantity: true,
  stockBefore: true,
  orderBefore: true,
  equipmentId: true,
  equipmentBefore: true,
  purchaseOrderItem: {
    select: { id: true, partId: true, description: true, part: { select: { catalogNumber: true } } }
  },
  inventoryEntries: {
    select: {
      id: true,
      createdAt: true,
      quantity: true,
      condition: true,
      fromLocationId: true,
      unitCost: true,
      costCurrency: true,
      unitCostPrimary: true,
      unitGrossCostPrimary: true
    }
  }
} satisfies Prisma.PurchaseOrderReturnSelect;

type Return = Prisma.PurchaseOrderReturnGetPayload<{ select: typeof returnSelect }>;
type OrderRef = { workspaceId: string; orderId: string };

export async function undoReturn(input: OrderRef & { returnId: string; undoneByUserId: string }): Promise<void> {
  const { workspaceId, orderId, returnId, undoneByUserId } = input;
  await workspaceDb(workspaceId).$transaction(async (tx) => {
    // The order's lock first: of two requests to undo one return the second finds it undone.
    const order = await lockPurchaseOrder(tx, workspaceId, orderId);
    const row = await tx.purchaseOrderReturn.findFirst({
      where: { id: returnId, workspaceId, purchaseOrderItem: { purchaseOrderId: orderId } },
      select: returnSelect
    });
    if (!row) throw new Error("purchase-order-return-not-found");
    if (row.undoneAt) throw new Error("return-already-undone");
    if (row.orderBefore === null) throw new UndoRefusedError("return-cannot-be-undone", { item: itemName(row) });
    await lockOrderParts(tx, workspaceId, orderId);

    await assertNothingFollowed(tx, input, row);
    await bringPiecesBack(tx, input, row);
    if (row.equipmentId && row.equipmentBefore) {
      await undoEquipmentReturn(tx, {
        workspaceId,
        userId: undoneByUserId,
        equipmentId: row.equipmentId,
        before: row.equipmentBefore as EquipmentBefore,
        item: itemName(row)
      });
    }

    await tx.purchaseOrderReturn.update({
      where: { id: row.id },
      data: { undoneAt: new Date(), undoneByUserId, awaitedQuantity: 0, givenUpQuantity: null }
    });
    // A return for money left the order as it was.
    if (row.replacement) await putOrderBack(tx, input, order.status, row);
  }, LARGE_TRANSACTION_OPTIONS);
}

/** How a refusal names the order item. */
const itemName = ({ purchaseOrderItem: item }: Return) => item.part?.catalogNumber ?? item.description ?? "";

/** Nothing of the item was received or sent back since, and no cost was added to the order. */
async function assertNothingFollowed(tx: Prisma.TransactionClient, { workspaceId, orderId }: OrderRef, row: Return) {
  const purchaseOrderItemId = row.purchaseOrderItem.id;
  const later = { gt: row.createdAt };
  const item = itemName(row);

  const received = await tx.purchaseOrderReceiptLine.findFirst({
    where: { workspaceId, purchaseOrderItemId, receipt: { undoneAt: null, createdAt: later } },
    select: { id: true }
  });
  if (received) throw new UndoRefusedError("return-followed-by-receipt", { item });

  const sentBack = await tx.purchaseOrderReturn.findFirst({
    where: { workspaceId, purchaseOrderItemId, id: { not: row.id }, undoneAt: null, createdAt: later },
    select: { id: true }
  });
  if (sentBack) throw new UndoRefusedError("return-followed-by-return", { item });

  // The pieces were away, so it put no share on them (#714).
  const cost = await tx.purchaseOrderAdditionalCost.findFirst({
    where: { purchaseOrderId: orderId, addedAfterReceiptAt: later },
    orderBy: { createdAt: "desc" },
    select: { label: true }
  });
  if (cost) throw new UndoRefusedError("return-followed-by-cost", { cost: cost.label });
}

/**
 * Puts the pieces back where they were taken from, in the same condition, and the part's averages to
 * what they would be without the return. Pieces of a part are not told apart, so once any of them were
 * taken out since, they left at an average that the return had changed, and it stays.
 */
async function bringPiecesBack(
  tx: Prisma.TransactionClient,
  { workspaceId, undoneByUserId }: { workspaceId: string; undoneByUserId: string },
  row: Return
) {
  const { partId } = row.purchaseOrderItem;
  if (partId === null) return;
  const item = itemName(row);
  const [entry] = row.inventoryEntries;
  if (!entry || row.stockBefore === null) throw new UndoRefusedError("return-cannot-be-undone", { item });

  const events = await getPartEvents(tx, { workspaceId, partId, from: entry.createdAt, exceptEntryIds: [entry.id] });
  if (events.movements.some(takesPiecesOut)) throw new UndoRefusedError("return-pieces-used", { item });

  await createInventoryEntryWithinTx(tx, {
    workspaceId,
    partId,
    entryType: "RECEIPT",
    quantity: entry.quantity.toFixed(),
    toLocationId: entry.fromLocationId,
    condition: entry.condition,
    createdByUserId: undoneByUserId,
    unitCost: entry.unitCost,
    costCurrency: entry.costCurrency,
    unitCostPrimary: entry.unitCostPrimary,
    unitGrossCostPrimary: entry.unitGrossCostPrimary,
    undoesEntryId: entry.id
  });
  const before = loadStockState(row.stockBefore);
  if (!(await restorePartAverages(tx, { workspaceId, partId, before, events }))) {
    throw new UndoRefusedError("return-cannot-be-undone", { item });
  }
}

/**
 * The order stops waiting for the replacement. When it waited for nothing else, it is what it would be
 * without the return: as before it, if the return had opened it again, else finished with its last
 * delivery. An order closed since stays closed if that gave up anything else.
 */
async function putOrderBack(tx: Prisma.TransactionClient, order: OrderRef, status: string, row: Return) {
  const { partId } = row.purchaseOrderItem;
  if (status === "ORDERED" && partId !== null) {
    await tx.part.update({ where: { id: partId }, data: { onOrderQty: { decrement: row.awaitedQuantity } } });
  }

  const items = await tx.purchaseOrderItem.findMany({
    where: { purchaseOrderId: order.orderId },
    select: { id: true, quantity: true, receivedQuantity: true, undeliveredQuantity: true }
  });
  const returns = await getOrderReturns(tx, order);
  const replacements = sumReplacements(returns);
  const hasMore =
    status === "ORDERED"
      ? items.some((item) => !getItemOutstanding(item, replacements.get(item.id)).total.isZero())
      : returns.some((other) => other.givenUpQuantity?.greaterThan(0)) ||
        items.some((item) =>
          getUndelivered(item, replacements.get(item.id)?.replaced).greaterThan(item.undeliveredQuantity)
        );

  const before = row.orderBefore as OrderBefore;
  const opened = before.status !== "ORDERED";
  const nextOpening = opened ? await handOverOpening(tx, order, row) : false;
  if (hasMore) return;

  if (!opened || nextOpening) {
    const last = await getLastDelivery(tx, order);
    const closedShort = items.some((item) => !item.undeliveredQuantity.isZero());
    await tx.purchaseOrder.update({
      where: { id: order.orderId },
      data: { status: closedShort ? "CLOSED" : "RECEIVED", receivedAt: last?.date ?? new Date() }
    });
    return;
  }

  await tx.purchaseOrder.update({
    where: { id: order.orderId },
    data: {
      status: before.status === "CLOSED" ? "CLOSED" : "RECEIVED",
      receivedAt: before.receivedAt && new Date(before.receivedAt)
    }
  });
  for (const [id, undeliveredQuantity] of Object.entries(before.undelivered)) {
    await tx.purchaseOrderItem.updateMany({
      where: { id, purchaseOrderId: order.orderId },
      data: { undeliveredQuantity }
    });
  }
  for (const [id, givenUpQuantity] of Object.entries(before.givenUp)) {
    await tx.purchaseOrderReturn.updateMany({
      where: { id, workspaceId: order.workspaceId, undoneAt: null },
      data: { givenUpQuantity }
    });
  }
}

/**
 * Without this return the next one for a replacement would have opened the order, so what the order was
 * before passes on to it, and undoing that one too leads all the way back. Not when the order was closed
 * in between with something else given up: then the next one opened it from there. Answers whether there
 * is a next one.
 */
async function handOverOpening(tx: Prisma.TransactionClient, order: OrderRef, row: Return): Promise<boolean> {
  const next = await tx.purchaseOrderReturn.findFirst({
    where: {
      workspaceId: order.workspaceId,
      purchaseOrderItem: { purchaseOrderId: order.orderId },
      id: { not: row.id },
      replacement: true,
      undoneAt: null,
      createdAt: { gte: row.createdAt }
    },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    select: { id: true, orderBefore: true }
  });
  if (!next) return false;
  const own = next.orderBefore as OrderBefore | null;
  const gaveUpNothingElse =
    own !== null &&
    Object.keys(own.undelivered).length === 0 &&
    Object.entries(own.givenUp).every(([id, quantity]) => id === row.id || Number(quantity ?? 0) === 0);
  if (gaveUpNothingElse) {
    await tx.purchaseOrderReturn.update({ where: { id: next.id }, data: { orderBefore: row.orderBefore! } });
  }
  return true;
}
