import "server-only";

import { Prisma } from "@/generated/prisma/client";
import type { StockCondition } from "@/lib/stockConditions";
import { LARGE_TRANSACTION_OPTIONS, workspaceDb } from "@/server/db/prisma";
import { createInventoryEntryWithinTx } from "@/server/inventory/entryMutations";
import { conditionQuantitySelect, emptyConditionQuantities, toConditionQuantities } from "@/server/inventory/stockConditions";
import {
  applyMovement,
  holdSamePieces,
  loadStockState,
  readStockStates,
  restoreAverages,
  stockStateMovementSelect,
  storeStockState,
  takesPiecesOut
} from "@/server/inventory/stockState";
import { getItemOutstanding, getOrderReturns, sumReplacements } from "@/server/purchase-orders/orderProgress";
import { lockOrderParts, lockPurchaseOrder } from "@/server/purchase-orders/purchaseOrderMutations";

/**
 * Taking back a delivery booked by mistake (the owner, 2026-12-25, #713; ADR 0052).
 *
 * `receiveItems` writes each delivery down as a `PurchaseOrderReceipt`: its lines, the movement each
 * line booked, and what every part held and cost just before. {@link undoReceipt} books an issue
 * against each of those movements, puts the parts' averages back to what they would be without the
 * delivery, and puts the order back to waiting for it.
 */

/** Why a delivery cannot be undone, and for which part: the refusal's `details`. */
export type UndoRefusalDetails = {
  /** The part's catalog number, or the free-text item's description. */
  item: string;
  locationName?: string;
  condition?: StockCondition;
  /** How many pieces have to be there, and how many are. */
  neededQuantity?: string;
  heldQuantity?: string;
};

/**
 * - `receipt-followed-by-receipt`: the item was received again since; that delivery is undone first.
 * - `receipt-pieces-used`: pieces of the part were taken out of stock since, or sent back.
 * - `receipt-pieces-moved`: fewer pieces than it brought are where it put them, in that condition.
 * - `receipt-cannot-be-undone`: the part's stock no longer follows from its movements.
 *
 * Pieces a started build holds there are `stock-reserved-by-build`, as for any issue.
 */
export class UndoRefusedError extends Error {
  constructor(
    code:
      | "receipt-followed-by-receipt"
      | "receipt-pieces-used"
      | "receipt-pieces-moved"
      | "receipt-cannot-be-undone",
    readonly details: UndoRefusalDetails
  ) {
    super(code);
    this.name = "UndoRefusedError";
  }
}

export async function undoReceipt(input: {
  workspaceId: string;
  orderId: string;
  receiptId: string;
  undoneByUserId: string;
}): Promise<void> {
  await workspaceDb(input.workspaceId).$transaction(async (tx) => {
    // The order's lock first: of two requests to undo one delivery the second finds it undone.
    const order = await lockPurchaseOrder(tx, input.workspaceId, input.orderId);
    const receipt = await tx.purchaseOrderReceipt.findFirst({
      where: { id: input.receiptId, workspaceId: input.workspaceId, purchaseOrderId: input.orderId },
      select: receiptSelect
    });
    if (!receipt) throw new Error("purchase-order-receipt-not-found");
    if (receipt.undoneAt) throw new Error("receipt-already-undone");
    await lockOrderParts(tx, input.workspaceId, input.orderId);

    await assertItemsUntouchedSince(tx, input.workspaceId, receipt);
    const laterMovements = await getLaterMovements(tx, input.workspaceId, receipt);
    await assertPiecesWhereReceived(tx, input.workspaceId, receipt);

    // One issue for each movement of the delivery, at the same cost. The history keeps both.
    for (const { inventoryEntry: entry, item } of stockLines(receipt)) {
      await createInventoryEntryWithinTx(tx, {
        workspaceId: input.workspaceId,
        partId: item.partId,
        entryType: "ISSUE",
        quantity: entry.quantity.toFixed(),
        fromLocationId: entry.toLocationId,
        condition: entry.condition,
        createdByUserId: input.undoneByUserId,
        unitCost: entry.unitCost,
        costCurrency: entry.costCurrency,
        unitCostPrimary: entry.unitCostPrimary,
        unitGrossCostPrimary: entry.unitGrossCostPrimary,
        purchaseOrderItemId: item.id,
        undoesEntryId: entry.id
      });
    }
    await putAveragesBack(tx, input.workspaceId, receipt, laterMovements);
    await putOrderBack(tx, { ...input, status: order.status }, receipt);

    await tx.purchaseOrderReceipt.update({
      where: { id: receipt.id },
      data: { undoneAt: new Date(), undoneByUserId: input.undoneByUserId }
    });
  }, LARGE_TRANSACTION_OPTIONS);
}

const receiptSelect = {
  id: true,
  createdAt: true,
  undoneAt: true,
  parts: { select: { partId: true, stockBefore: true } },
  lines: {
    orderBy: { id: "asc" },
    select: {
      quantity: true,
      coveredQuantity: true,
      purchaseOrderReturnId: true,
      purchaseOrderItem: {
        select: { id: true, partId: true, description: true, part: { select: { catalogNumber: true } } }
      },
      inventoryEntry: {
        select: {
          id: true,
          createdAt: true,
          quantity: true,
          condition: true,
          toLocationId: true,
          toLocation: { select: { name: true } },
          unitCost: true,
          costCurrency: true,
          unitCostPrimary: true,
          unitGrossCostPrimary: true
        }
      }
    }
  }
} satisfies Prisma.PurchaseOrderReceiptSelect;

type Receipt = Prisma.PurchaseOrderReceiptGetPayload<{ select: typeof receiptSelect }>;
type ReceiptItem = Receipt["lines"][number]["purchaseOrderItem"];

/** How a refusal names an order item. */
const itemName = (item: ReceiptItem) => item.part?.catalogNumber ?? item.description ?? "";

/** The lines that brought pieces into stock; a free-text item brings none. */
function stockLines(receipt: Receipt) {
  return receipt.lines.flatMap(({ inventoryEntry, purchaseOrderItem }) => {
    if (purchaseOrderItem.partId === null) return [];
    if (!inventoryEntry?.toLocationId) {
      throw new UndoRefusedError("receipt-cannot-be-undone", { item: itemName(purchaseOrderItem) });
    }
    return [
      {
        inventoryEntry: { ...inventoryEntry, toLocationId: inventoryEntry.toLocationId },
        item: { ...purchaseOrderItem, partId: purchaseOrderItem.partId }
      }
    ];
  });
}

/** Nothing else was received of the delivery's items since, and nothing of them was sent back. */
async function assertItemsUntouchedSince(tx: Prisma.TransactionClient, workspaceId: string, receipt: Receipt) {
  const itemIds = receipt.lines.map((line) => line.purchaseOrderItem.id);
  const nameOf = (itemId: string) =>
    itemName(receipt.lines.find((line) => line.purchaseOrderItem.id === itemId)!.purchaseOrderItem);
  const later = { gt: receipt.createdAt };

  const receivedAgain = await tx.purchaseOrderReceiptLine.findFirst({
    where: {
      workspaceId,
      purchaseOrderItemId: { in: itemIds },
      receiptId: { not: receipt.id },
      receipt: { undoneAt: null, createdAt: later }
    },
    select: { purchaseOrderItemId: true }
  });
  if (receivedAgain) {
    throw new UndoRefusedError("receipt-followed-by-receipt", { item: nameOf(receivedAgain.purchaseOrderItemId) });
  }

  const sentBack = await tx.purchaseOrderReturn.findFirst({
    where: { workspaceId, purchaseOrderItemId: { in: itemIds }, createdAt: later },
    select: { purchaseOrderItemId: true }
  });
  if (sentBack) throw new UndoRefusedError("receipt-pieces-used", { item: nameOf(sentBack.purchaseOrderItemId) });
}

const laterMovementSelect = {
  ...stockStateMovementSelect,
  partId: true,
  purchaseOrderItemId: true,
  receiptLine: { select: { receiptId: true, purchaseOrderReturnId: true } }
} satisfies Prisma.InventoryEntrySelect;

type LaterMovement = Prisma.InventoryEntryGetPayload<{ select: typeof laterMovementSelect }>;

/**
 * What happened to each part after the delivery, oldest first, without deliveries that were undone:
 * those count as never booked. Pieces of a part are not told apart, so when any of the part were taken
 * out of stock since, the delivery's pieces count as used.
 */
async function getLaterMovements(
  tx: Prisma.TransactionClient,
  workspaceId: string,
  receipt: Receipt
): Promise<Map<string, LaterMovement[]>> {
  const lines = stockLines(receipt);
  const itemIds = new Set(lines.map(({ item }) => item.id));
  const byPart = new Map<string, LaterMovement[]>();

  for (const partId of new Set(lines.map(({ item }) => item.partId))) {
    const own = lines.filter(({ item }) => item.partId === partId);
    const ownIds = own.map(({ inventoryEntry }) => inventoryEntry.id);
    const first = own.reduce(
      (earliest, { inventoryEntry }) => (inventoryEntry.createdAt < earliest ? inventoryEntry.createdAt : earliest),
      own[0].inventoryEntry.createdAt
    );
    // The part's lock puts its movements in one order, and their time follows it.
    const movements = await tx.inventoryEntry.findMany({
      where: {
        workspaceId,
        partId,
        createdAt: { gte: first },
        id: { notIn: ownIds },
        undoesEntryId: null,
        undoneByEntry: { is: null }
      },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
      select: laterMovementSelect
    });
    const item = itemName(own[0].item);
    if (movements.some(takesPiecesOut)) throw new UndoRefusedError("receipt-pieces-used", { item });
    // A delivery booked by a release that wrote no receipts.
    if (movements.some((movement) => movement.purchaseOrderItemId && itemIds.has(movement.purchaseOrderItemId))) {
      throw new UndoRefusedError("receipt-followed-by-receipt", { item });
    }
    byPart.set(partId, movements);
  }
  return byPart;
}

/** At least as many pieces as the delivery put somewhere are still there, in the same condition. */
async function assertPiecesWhereReceived(tx: Prisma.TransactionClient, workspaceId: string, receipt: Receipt) {
  type Place = ReturnType<typeof stockLines>[number] & { needed: Prisma.Decimal };
  const places = new Map<string, Place>();
  for (const line of stockLines(receipt)) {
    const { inventoryEntry: entry, item } = line;
    const key = [item.partId, entry.toLocationId, entry.condition].join(":");
    const needed = (places.get(key)?.needed ?? new Prisma.Decimal(0)).plus(entry.quantity);
    places.set(key, { ...line, needed });
  }

  for (const { inventoryEntry: entry, item, needed } of places.values()) {
    const balance = await tx.partLocationStock.findFirst({
      where: { workspaceId, partId: item.partId, locationId: entry.toLocationId },
      select: conditionQuantitySelect
    });
    const held = (balance ? toConditionQuantities(balance) : emptyConditionQuantities())[entry.condition];
    if (held.lessThan(needed)) {
      throw new UndoRefusedError("receipt-pieces-moved", {
        item: itemName(item),
        locationName: entry.toLocation?.name ?? "",
        condition: entry.condition,
        neededQuantity: needed.toFixed(),
        heldQuantity: held.toFixed()
      });
    }
  }
}

/**
 * Sets each part's averages to what they would be had the delivery never come: from the state before
 * it, through everything booked since. A later delivery's own "state before" is written again on the
 * way, so that undoing that one too starts from the right place.
 */
async function putAveragesBack(
  tx: Prisma.TransactionClient,
  workspaceId: string,
  receipt: Receipt,
  laterMovements: Map<string, LaterMovement[]>
) {
  const partIds = [...laterMovements.keys()];
  const now = await readStockStates(tx, { workspaceId, partIds });

  for (const [partId, movements] of laterMovements) {
    const item = itemName(stockLines(receipt).find((line) => line.item.partId === partId)!.item);
    const before = receipt.parts.find((part) => part.partId === partId);
    if (!before) throw new UndoRefusedError("receipt-cannot-be-undone", { item });

    let state = loadStockState(before.stockBefore);
    const receiptsSeen = new Set<string>();
    for (const movement of movements) {
      const receiptId = movement.receiptLine?.receiptId;
      if (receiptId && !receiptsSeen.has(receiptId)) {
        receiptsSeen.add(receiptId);
        await tx.purchaseOrderReceiptPart.update({
          where: { receiptId_partId: { receiptId, partId } },
          data: { stockBefore: storeStockState(state) }
        });
      }
      state = applyMovement(state, {
        ...movement,
        hasOwnCost: Boolean(movement.receiptLine?.purchaseOrderReturnId)
      });
    }

    if (!holdSamePieces(state, now.get(partId)!)) throw new UndoRefusedError("receipt-cannot-be-undone", { item });
    await restoreAverages(tx, { workspaceId, partId, state });
  }
}

/**
 * The order waits for the delivery again. One that was received in full or closed since is open again
 * and waits for everything it has not received; pieces it had dropped before a return opened it stay
 * dropped (`undeliveredQuantity`, ADR 0050).
 */
async function putOrderBack(
  tx: Prisma.TransactionClient,
  order: { workspaceId: string; orderId: string; status: string },
  receipt: Receipt
) {
  const items = await tx.purchaseOrderItem.findMany({
    where: { purchaseOrderId: order.orderId },
    select: { id: true, partId: true, quantity: true, receivedQuantity: true, undeliveredQuantity: true }
  });
  const returns = await getOrderReturns(tx, order);
  const outstandingBefore = getOutstandingByItem(items, returns, order.status === "ORDERED");

  // Closing the order gave up every replacement still awaited. It is open again as if it had not been.
  const droppedByClosing =
    order.status === "CLOSED" && items.every((item) => item.undeliveredQuantity.isZero());
  const returnsAfter = [];
  for (const row of returns) {
    const received = sumOf(
      receipt.lines.filter((line) => line.purchaseOrderReturnId === row.id).map((line) => line.coveredQuantity)
    );
    const replacedQuantity = row.replacedQuantity.minus(received);
    const awaitedQuantity =
      droppedByClosing && row.replacement ? row.quantity.minus(replacedQuantity) : row.awaitedQuantity.plus(received);
    returnsAfter.push({ ...row, replacedQuantity, awaitedQuantity });
    if (awaitedQuantity.equals(row.awaitedQuantity) && received.isZero()) continue;
    await tx.purchaseOrderReturn.update({ where: { id: row.id }, data: { replacedQuantity, awaitedQuantity } });
  }

  const itemsAfter = [];
  for (const item of items) {
    const undone = sumOf(
      receipt.lines.filter((line) => line.purchaseOrderItem.id === item.id).map((line) => line.quantity)
    );
    const receivedQuantity = item.receivedQuantity.minus(undone);
    itemsAfter.push({ ...item, receivedQuantity });
    if (undone.isZero()) continue;
    await tx.purchaseOrderItem.update({ where: { id: item.id }, data: { receivedQuantity } });
  }

  const outstandingAfter = getOutstandingByItem(itemsAfter, returnsAfter, true);
  const deltas = new Map<string, Prisma.Decimal>();
  for (const item of items) {
    if (item.partId === null) continue;
    const delta = outstandingAfter.get(item.id)!.minus(outstandingBefore.get(item.id)!);
    deltas.set(item.partId, (deltas.get(item.partId) ?? new Prisma.Decimal(0)).plus(delta));
  }
  const isOpen = order.status === "ORDERED" || sumOf([...outstandingAfter.values()]).greaterThan(0);
  if (!isOpen) return;

  for (const [partId, delta] of deltas) {
    if (delta.isZero()) continue;
    await tx.part.update({ where: { id: partId }, data: { onOrderQty: { increment: delta } } });
  }
  if (order.status !== "ORDERED") {
    await tx.purchaseOrder.update({ where: { id: order.orderId }, data: { status: "ORDERED", receivedAt: null } });
  }
}

function getOutstandingByItem(
  items: Array<Parameters<typeof getItemOutstanding>[0] & { id: string }>,
  returns: Parameters<typeof sumReplacements>[0],
  isOrdered: boolean
): Map<string, Prisma.Decimal> {
  const replacements = sumReplacements(returns);
  return new Map(
    items.map((item) => [
      item.id,
      isOrdered ? getItemOutstanding(item, replacements.get(item.id)).total : new Prisma.Decimal(0)
    ])
  );
}

function sumOf(quantities: Prisma.Decimal[]): Prisma.Decimal {
  return quantities.reduce((sum, quantity) => sum.plus(quantity), new Prisma.Decimal(0));
}
