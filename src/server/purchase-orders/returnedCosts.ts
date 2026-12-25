import "server-only";

import { Prisma } from "@/generated/prisma/client";
import { UNIT_AMOUNT_DECIMALS } from "@/lib/unitAmount";

/**
 * What returned pieces cost (#423, ADR 0050; the owner, 2026-12-25): they leave stock at what they
 * came in at, and a replacement comes in at what the pieces it replaces left at.
 */

/** A unit cost as a movement records it: in the order's currency, and in the primary one. */
export type ReturnedCost = {
  unitCost: Prisma.Decimal | null;
  costCurrency: string | null;
  unitCostPrimary: Prisma.Decimal | null;
  unitGrossCostPrimary: Prisma.Decimal | null;
};

const COST_FIELDS = ["unitCost", "unitCostPrimary", "unitGrossCostPrimary"] as const;

const movementCostSelect = {
  quantity: true,
  unitCost: true,
  costCurrency: true,
  unitCostPrimary: true,
  unitGrossCostPrimary: true
} satisfies Prisma.InventoryEntrySelect;

type CostedMovement = Prisma.InventoryEntryGetPayload<{ select: typeof movementCostSelect }>;

/**
 * What one piece of an order item came in at. Nobody records which receipt a piece in stock is from,
 * so receipts at different costs (another day's exchange rate, an over-delivery) are averaged over
 * the pieces of the item that were not returned yet. Every cost is null when no receipt names the
 * item (booked before #468): such pieces leave at the average of their condition.
 */
export async function getReceivedCost(
  tx: Prisma.TransactionClient,
  input: { workspaceId: string; itemId: string }
): Promise<ReturnedCost> {
  const received = await tx.inventoryEntry.findMany({
    // A receipt that was undone brought nothing (#713).
    where: {
      workspaceId: input.workspaceId,
      purchaseOrderItemId: input.itemId,
      entryType: "RECEIPT",
      undoneByEntry: { is: null }
    },
    select: movementCostSelect
  });
  const returned = await tx.inventoryEntry.findMany({
    where: { workspaceId: input.workspaceId, purchaseOrderReturn: { purchaseOrderItemId: input.itemId } },
    select: movementCostSelect
  });
  // What additional costs added after the receipt put on these pieces came in with them (#714).
  const addedSince = await tx.purchaseOrderCostShare.findMany({
    where: { workspaceId: input.workspaceId, purchaseOrderItemId: input.itemId },
    select: { quantity: true, unitCost: true, unitCostPrimary: true, unitGrossCostPrimary: true }
  });

  const cost: ReturnedCost = {
    unitCost: null,
    costCurrency: received.find((movement) => movement.costCurrency !== null)?.costCurrency ?? null,
    unitCostPrimary: null,
    unitGrossCostPrimary: null
  };
  for (const field of COST_FIELDS) {
    const came = sumCosts(received, field);
    const left = sumCosts(returned, field);
    if (came.quantity.isZero()) continue;
    came.value = addedSince.reduce((sum, share) => sum.plus(share[field].mul(share.quantity)), came.value);
    const kept = came.quantity.minus(left.quantity);
    const average = kept.greaterThan(0)
      ? came.value.minus(left.value).div(kept)
      : came.value.div(came.quantity);
    cost[field] = Prisma.Decimal.max(average, 0).toDecimalPlaces(UNIT_AMOUNT_DECIMALS);
  }
  return cost;
}

/** The pieces with a known cost, and what they cost together. */
function sumCosts(movements: CostedMovement[], field: (typeof COST_FIELDS)[number]) {
  let quantity = new Prisma.Decimal(0);
  let value = new Prisma.Decimal(0);
  for (const movement of movements) {
    const cost = movement[field];
    if (cost === null) continue;
    quantity = quantity.plus(movement.quantity);
    value = value.plus(cost.mul(movement.quantity));
  }
  return { quantity, value };
}

/** What the pieces of each return left stock at, for the replacements that come in for them. */
export async function getReturnedCosts(
  tx: Prisma.TransactionClient,
  input: { workspaceId: string; returnIds: string[] }
): Promise<Map<string, ReturnedCost>> {
  if (input.returnIds.length === 0) return new Map();
  const movements = await tx.inventoryEntry.findMany({
    where: { workspaceId: input.workspaceId, purchaseOrderReturnId: { in: input.returnIds } },
    select: { ...movementCostSelect, purchaseOrderReturnId: true }
  });
  return new Map(movements.map(({ purchaseOrderReturnId, ...movement }) => [purchaseOrderReturnId!, movement]));
}
