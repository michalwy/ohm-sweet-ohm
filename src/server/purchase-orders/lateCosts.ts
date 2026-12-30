import "server-only";

import { Prisma } from "@/generated/prisma/client";
import { STOCK_CONDITIONS, type StockCondition } from "@/lib/stockConditions";
import {
  getStateCost,
  loadStockState,
  raiseAverages,
  readStockStates,
  restoreAverages,
  storeStockState,
  takesPiecesOut
} from "@/server/inventory/stockState";
import { getPartEvents, restorePartAverages } from "@/server/purchase-orders/averageReplay";
import { carriesCostsSinceReturn, getCoveredInStock, getLateShares } from "@/server/purchase-orders/lateShares";
import { getGoneByItem, getItemOutstanding, getOrderReturns, sumReplacements } from "@/server/purchase-orders/orderProgress";
import { UndoRefusedError } from "@/server/purchase-orders/undoRefusal";

/**
 * Additional costs added after a receipt, such as a customs invoice (the owner, 2026-12-25, #714; ADR
 * 0015): the share of the pieces still in stock raises their average cost, the share of the pieces
 * already used stays only on the order, and pieces received later, replacements too, carry theirs with
 * the receipt.
 *
 * Everything here runs under the locks of the order and its parts.
 */

const ZERO = new Prisma.Decimal(0);

const orderItemSelect = {
  id: true,
  partId: true,
  quantity: true,
  receivedQuantity: true,
  undeliveredQuantity: true,
  currency: true,
  lineNetValue: true
} satisfies Prisma.PurchaseOrderItemSelect;

/** Puts a cost just written on the order onto the pieces of it that are in stock. */
export async function bookLateCost(
  tx: Prisma.TransactionClient,
  input: { workspaceId: string; orderId: string; orderCurrency: string | null; costId: string }
): Promise<void> {
  const { workspaceId, orderId, costId } = input;
  const cost = await tx.purchaseOrderAdditionalCost.findUniqueOrThrow({ where: { id: costId } });
  const items = await tx.purchaseOrderItem.findMany({
    where: { purchaseOrderId: orderId },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    select: orderItemSelect
  });
  const returns = await getOrderReturns(tx, input);
  const goneByItem = await getGoneByItem(tx, input);
  const lateShares = getLateShares({
    currency: input.orderCurrency,
    items,
    costs: [cost],
    replacements: sumReplacements(returns),
    receiptLines: []
  });

  const partIds = [...new Set(items.flatMap((item) => item.partId ?? []))];
  const states = await readStockStates(tx, { workspaceId, partIds });

  for (const partId of partIds) {
    const state = states.get(partId)!;
    // Pieces of a part are not told apart, so two items of one part share what is on hand.
    const free = { ...state.onHand };
    const shares = [];
    for (const item of items.filter((candidate) => candidate.partId === partId)) {
      const [{ present }] = lateShares.get(item.id)!;
      // Pieces sent back are not there; the replacement still to come brings its share along.
      const own = returns.filter((row) => row.purchaseOrderItemId === item.id);
      // Nor are those that were gone when their delivery was entered (#789).
      const kept = item.receivedQuantity
        .minus(sumOf(own.map((row) => row.quantity)))
        .minus(goneByItem.get(item.id) ?? 0);
      if (!kept.greaterThan(0) || (present.unitCost.isZero() && present.unitCostPrimary.isZero())) continue;

      const placed = await placePieces(tx, { workspaceId, itemId: item.id, partId, kept, free, isCosted });
      for (const [condition, quantity] of placed) {
        shares.push({
          workspaceId,
          additionalCostId: costId,
          purchaseOrderItemId: item.id,
          partId,
          condition,
          quantity,
          ...present
        });
      }
    }
    if (shares.length === 0) continue;

    await tx.purchaseOrderCostPart.create({
      data: { workspaceId, additionalCostId: costId, partId, stockBefore: storeStockState(state) }
    });
    await tx.purchaseOrderCostShare.createMany({ data: shares });
    await restoreAverages(tx, { workspaceId, partId, state: raiseAverages(state, shares) });

    function isCosted(condition: StockCondition) {
      return getStateCost(state, condition).net !== null;
    }
  }
}

/**
 * In which conditions an item's pieces are now, as far as they are in stock: first in those they were
 * received in, then in those that pieces of these were changed to since. At most what the part holds
 * there, which `free` counts down. A part's pieces in a condition none of the item's ever had, or whose
 * cost is not known, carry nothing.
 */
async function placePieces(
  tx: Prisma.TransactionClient,
  input: {
    workspaceId: string;
    itemId: string;
    partId: string;
    kept: Prisma.Decimal;
    free: Record<StockCondition, Prisma.Decimal>;
    isCosted: (condition: StockCondition) => boolean;
  }
): Promise<Array<[StockCondition, Prisma.Decimal]>> {
  const { workspaceId, itemId, partId, free } = input;
  const received = await tx.inventoryEntry.findMany({
    where: { workspaceId, purchaseOrderItemId: itemId, entryType: "RECEIPT", undoneByEntry: { is: null } },
    select: { condition: true, quantity: true, createdAt: true }
  });
  const returned = await tx.inventoryEntry.findMany({
    where: { workspaceId, purchaseOrderReturn: { purchaseOrderItemId: itemId }, undoneByEntry: { is: null } },
    select: { condition: true, quantity: true }
  });

  const conditions = new Set(received.map((movement) => movement.condition));
  // No movement names an item received before #468: its pieces can be any of the part's.
  if (received.length === 0) for (const condition of STOCK_CONDITIONS) conditions.add(condition);
  const changes = await tx.inventoryEntry.findMany({
    where: {
      workspaceId,
      partId,
      toCondition: { not: null },
      ...(received.length > 0
        ? { createdAt: { gte: received.reduce((first, row) => (row.createdAt < first ? row.createdAt : first), received[0].createdAt) } }
        : {})
    },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    select: { condition: true, toCondition: true }
  });
  for (const change of changes) if (conditions.has(change.condition)) conditions.add(change.toCondition!);

  const placed = new Map<StockCondition, Prisma.Decimal>();
  let left = input.kept;
  const place = (condition: StockCondition, atMost: Prisma.Decimal) => {
    if (!input.isCosted(condition)) return;
    const quantity = Prisma.Decimal.min(atMost, left, free[condition]);
    if (!quantity.greaterThan(0)) return;
    placed.set(condition, (placed.get(condition) ?? ZERO).plus(quantity));
    free[condition] = free[condition].minus(quantity);
    left = left.minus(quantity);
  };
  const quantityIn = (movements: typeof returned, condition: StockCondition) =>
    sumOf(movements.filter((movement) => movement.condition === condition).map((movement) => movement.quantity));
  for (const condition of STOCK_CONDITIONS) {
    place(condition, quantityIn(received, condition).minus(quantityIn(returned, condition)));
  }
  for (const condition of STOCK_CONDITIONS) if (conditions.has(condition)) place(condition, left);
  return [...placed];
}

/**
 * Takes a cost added after a receipt back out of the averages it raised, as if it had never been
 * added. Refused once pieces of a part it raised were taken out of stock, because they left at the
 * raised average, and once more of the order was received, because that delivery carried its share.
 */
export async function takeBackLateCost(
  tx: Prisma.TransactionClient,
  input: { workspaceId: string; orderId: string; cost: { id: string; label: string; addedAfterReceiptAt: Date } }
): Promise<void> {
  const { workspaceId, orderId, cost } = input;
  const later = { gt: cost.addedAfterReceiptAt };
  const receivedSince = await tx.purchaseOrderReceipt.findFirst({
    where: { workspaceId, purchaseOrderId: orderId, undoneAt: null, createdAt: later },
    select: { id: true }
  });
  // The movements too: the release before #713 wrote no receipts.
  const bookedSince = await tx.inventoryEntry.findFirst({
    where: {
      workspaceId,
      purchaseOrderItem: { purchaseOrderId: orderId },
      entryType: "RECEIPT",
      undoneByEntry: { is: null },
      createdAt: later
    },
    select: { id: true }
  });
  if (receivedSince || bookedSince) throw new UndoRefusedError("cost-followed-by-receipt", { cost: cost.label });

  const parts = await tx.purchaseOrderCostPart.findMany({
    where: { workspaceId, additionalCostId: cost.id },
    select: { partId: true, stockBefore: true, createdAt: true, part: { select: { catalogNumber: true } } }
  });
  for (const { partId, stockBefore, createdAt, part } of parts) {
    const details = { cost: cost.label, item: part.catalogNumber };
    const events = await getPartEvents(tx, { workspaceId, partId, from: createdAt, exceptCostId: cost.id });
    if (events.movements.some(takesPiecesOut)) throw new UndoRefusedError("cost-pieces-used", details);
    if (!(await restorePartAverages(tx, { workspaceId, partId, before: loadStockState(stockBefore), events }))) {
      throw new UndoRefusedError("cost-cannot-be-removed", details);
    }
  }
}

/** Where a cost added after a receipt went, net, in the primary currency. The three add up to it. */
export type LateCostSplit = {
  /** On pieces in stock: when it was added, and with what was received since. */
  inStock: string;
  /** Waits for pieces still to be received. */
  awaitingReceipt: string;
  /**
   * Only on the order: used and undelivered pieces, ones that were gone when they were entered, returned
   * ones that nothing replaces, and items that are not in stock.
   */
  onOrderOnly: string;
};

export function splitLateCost(input: {
  cost: Parameters<typeof getLateShares>[0]["costs"][number] & {
    addedAfterReceiptAt: Date;
    shares: Array<{ quantity: Prisma.Decimal; unitCostPrimary: Prisma.Decimal }>;
  };
  orderCurrency: string | null;
  /** Whether the order still waits for anything. */
  isOpen: boolean;
  items: Array<Prisma.PurchaseOrderItemGetPayload<{ select: typeof orderItemSelect }>>;
  returns: Array<{
    id: string;
    purchaseOrderItemId: string;
    awaitedQuantity: Prisma.Decimal;
    replacedQuantity: Prisma.Decimal;
    createdAt: Date;
    /** The movement that took the pieces out; none for a free-text item. */
    inventoryEntries: Array<{ unitCostPrimary: Prisma.Decimal | null }>;
  }>;
  receipts: Array<{
    createdAt: Date;
    undoneAt: Date | null;
    lines: Array<{
      purchaseOrderItemId: string;
      purchaseOrderReturnId: string | null;
      quantity: Prisma.Decimal;
      coveredQuantity: Prisma.Decimal;
      goneQuantity: Prisma.Decimal;
      inventoryEntry: { unitCostPrimary: Prisma.Decimal | null } | null;
    }>;
  }>;
}): LateCostSplit {
  const { cost, items, returns } = input;
  const total = cost.amountPrimary ?? cost.amount;
  const replacements = sumReplacements(returns);
  const receiptLines = input.receipts
    .filter((receipt) => receipt.undoneAt === null)
    .flatMap((receipt) => receipt.lines.map((line) => ({ ...line, receipt })));
  const lateShares = getLateShares({ currency: input.orderCurrency, items, costs: [cost], replacements, receiptLines });
  // Pieces that were away when the cost was added; those sent back later had their share.
  const awayThen = new Map(returns.filter((row) => row.createdAt < cost.addedAfterReceiptAt).map((row) => [row.id, row]));

  let inStock = sumOf(cost.shares.map((share) => share.unitCostPrimary.mul(share.quantity)));
  let awaiting = ZERO;
  for (const item of items) {
    if (item.partId === null) continue;
    const [{ ordered, present }] = lateShares.get(item.id)!;
    for (const line of receiptLines) {
      if (line.purchaseOrderItemId !== item.id || line.receipt.createdAt <= cost.addedAfterReceiptAt) continue;
      // The share of the pieces that were gone when it was entered stays on the order (#789).
      const covered = getCoveredInStock(line);
      if (line.purchaseOrderReturnId === null) {
        inStock = inStock.plus(ordered.unitCostPrimary.mul(covered));
        continue;
      }
      const replaced = awayThen.get(line.purchaseOrderReturnId);
      const cameAt = { ...line, unitCostPrimary: line.inventoryEntry?.unitCostPrimary ?? null };
      if (replaced && carriesCostsSinceReturn(cameAt, replaced.inventoryEntries[0]?.unitCostPrimary)) {
        inStock = inStock.plus(present.unitCostPrimary.mul(covered));
      }
    }
    if (!input.isOpen) continue;
    const awaited = sumOf(
      [...awayThen.values()].filter((row) => row.purchaseOrderItemId === item.id).map((row) => row.awaitedQuantity)
    );
    awaiting = awaiting
      .plus(ordered.unitCostPrimary.mul(getItemOutstanding(item, replacements.get(item.id)).ordered))
      .plus(present.unitCostPrimary.mul(awaited));
  }
  const inStockShown = Prisma.Decimal.min(inStock.toDecimalPlaces(2), total);
  const awaitingShown = Prisma.Decimal.min(awaiting.toDecimalPlaces(2), total.minus(inStockShown));
  return {
    inStock: inStockShown.toFixed(2),
    awaitingReceipt: awaitingShown.toFixed(2),
    onOrderOnly: total.minus(inStockShown).minus(awaitingShown).toFixed(2)
  };
}

function sumOf(quantities: Prisma.Decimal[]): Prisma.Decimal {
  return quantities.reduce((sum, quantity) => sum.plus(quantity), ZERO);
}
