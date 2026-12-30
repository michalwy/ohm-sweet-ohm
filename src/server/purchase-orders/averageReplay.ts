import "server-only";

import { Prisma } from "@/generated/prisma/client";
import {
  applyMovement,
  getStateCost,
  holdSamePieces,
  raiseAverages,
  readStockStates,
  restoreAverages,
  stockStateMovementSelect,
  storeStockState,
  type PartStockState
} from "@/server/inventory/stockState";

/**
 * Working a part's averages out again as if something had never been booked on it: a delivery that is
 * undone (#713, ADR 0052), a return that is (#748, ADR 0050) or an additional cost added after a receipt
 * that is removed (#714). It starts from the state written down before that, and applies again everything
 * booked on the part since.
 */

const eventMovementSelect = {
  ...stockStateMovementSelect,
  createdAt: true,
  purchaseOrderItemId: true,
  receiptLine: { select: { receiptId: true, purchaseOrderReturnId: true } }
} satisfies Prisma.InventoryEntrySelect;

const eventCostSelect = {
  additionalCostId: true,
  createdAt: true
} satisfies Prisma.PurchaseOrderCostPartSelect;

type EventMovement = Prisma.InventoryEntryGetPayload<{ select: typeof eventMovementSelect }>;
type EventCost = Prisma.PurchaseOrderCostPartGetPayload<{ select: typeof eventCostSelect }>;

export type PartEvents = {
  /** Without deliveries that were undone, and without what undid them: those count as never booked. */
  movements: EventMovement[];
  /** The additional costs that raised the part's averages after a receipt. */
  costs: EventCost[];
};

/**
 * What was booked on a part from a moment on, oldest first, without what is being taken back. The
 * part's lock puts all of it in one order, and its time follows that order.
 */
export async function getPartEvents(
  tx: Prisma.TransactionClient,
  input: { workspaceId: string; partId: string; from: Date; exceptEntryIds?: string[]; exceptCostId?: string }
): Promise<PartEvents> {
  const { workspaceId, partId, from } = input;
  const movements = await tx.inventoryEntry.findMany({
    where: {
      workspaceId,
      partId,
      createdAt: { gte: from },
      id: { notIn: input.exceptEntryIds ?? [] },
      undoesEntryId: null,
      undoneByEntry: { is: null }
    },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    select: eventMovementSelect
  });
  const costs = await tx.purchaseOrderCostPart.findMany({
    where: {
      workspaceId,
      partId,
      createdAt: { gte: from },
      ...(input.exceptCostId ? { additionalCostId: { not: input.exceptCostId } } : {})
    },
    orderBy: [{ createdAt: "asc" }, { additionalCostId: "asc" }],
    select: eventCostSelect
  });
  return { movements, costs };
}

/**
 * Writes the part's averages as they would be had only `events` followed `before`. Later deliveries and
 * costs get their own "state before" written again on the way, so that taking one of those back too
 * starts from the right place, and a cost that finds fewer pieces in stock than it did keeps a smaller
 * share there. False, with nothing to rely on, when that does not lead to the pieces there are now.
 */
export async function restorePartAverages(
  tx: Prisma.TransactionClient,
  input: { workspaceId: string; partId: string; before: PartStockState; events: PartEvents }
): Promise<boolean> {
  const { workspaceId, partId, events } = input;
  let state = input.before;
  const receiptsSeen = new Set<string>();
  const waitingCosts = [...events.costs];

  const applyCostsUntil = async (moment: Date | null) => {
    while (waitingCosts[0] && (moment === null || waitingCosts[0].createdAt < moment)) {
      state = await applyCost(tx, { workspaceId, partId, state, costId: waitingCosts.shift()!.additionalCostId });
    }
  };

  for (const movement of events.movements) {
    await applyCostsUntil(movement.createdAt);
    const receiptId = movement.receiptLine?.receiptId;
    if (receiptId && !receiptsSeen.has(receiptId)) {
      receiptsSeen.add(receiptId);
      await tx.purchaseOrderReceiptPart.update({
        where: { receiptId_partId: { receiptId, partId } },
        data: { stockBefore: storeStockState(state) }
      });
    }
    state = applyMovement(state, { ...movement, hasOwnCost: Boolean(movement.receiptLine?.purchaseOrderReturnId) });
  }
  await applyCostsUntil(null);

  const now = await readStockStates(tx, { workspaceId, partIds: [partId] });
  if (!holdSamePieces(state, now.get(partId)!)) return false;
  await restoreAverages(tx, { workspaceId, partId, state });
  return true;
}

async function applyCost(
  tx: Prisma.TransactionClient,
  input: { workspaceId: string; partId: string; state: PartStockState; costId: string }
): Promise<PartStockState> {
  const { workspaceId, partId, state, costId } = input;
  await tx.purchaseOrderCostPart.update({
    where: { additionalCostId_partId: { additionalCostId: costId, partId } },
    data: { stockBefore: storeStockState(state) }
  });

  const shares = await tx.purchaseOrderCostShare.findMany({
    where: { workspaceId, partId, additionalCostId: costId },
    orderBy: { id: "asc" }
  });
  const free = { ...state.onHand };
  const kept = [];
  for (const share of shares) {
    const quantity =
      getStateCost(state, share.condition).net === null
        ? new Prisma.Decimal(0)
        : Prisma.Decimal.max(Prisma.Decimal.min(share.quantity, free[share.condition]), 0);
    free[share.condition] = free[share.condition].minus(quantity);
    if (quantity.isZero()) {
      await tx.purchaseOrderCostShare.delete({ where: { id: share.id } });
      continue;
    }
    if (!quantity.equals(share.quantity)) {
      await tx.purchaseOrderCostShare.update({ where: { id: share.id }, data: { quantity } });
    }
    kept.push({ ...share, quantity });
  }
  return raiseAverages(state, kept);
}
