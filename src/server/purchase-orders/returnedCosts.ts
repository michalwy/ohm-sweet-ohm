import "server-only";

import { Prisma } from "@/generated/prisma/client";
import { UNIT_AMOUNT_DECIMALS } from "@/lib/unitAmount";
import {
  carriesCostsSinceReturn,
  COST_FIELDS,
  getCoveredInStock,
  getLateShares,
  readLateCostOrder,
  type CostField,
  type LateShare
} from "@/server/purchase-orders/lateShares";

/**
 * What returned pieces cost (#423, ADR 0050; the owner, 2026-12-25): they leave stock at what they
 * came in at, and a replacement comes in at what the pieces it replaces left at. Additional costs added
 * after a receipt (#714) are part of both, for the pieces that carry them (#736).
 */

/** A unit cost as a movement records it: in the order's currency, and in the primary one. */
export type ReturnedCost = Record<CostField, Prisma.Decimal | null> & { costCurrency: string | null };

const ZERO = new Prisma.Decimal(0);

const movementCostSelect = {
  quantity: true,
  unitCost: true,
  costCurrency: true,
  unitCostPrimary: true,
  unitGrossCostPrimary: true
} satisfies Prisma.InventoryEntrySelect;

const itemMovementSelect = {
  ...movementCostSelect,
  createdAt: true,
  purchaseOrderReturnId: true,
  receiptLine: { select: { purchaseOrderReturnId: true, quantity: true, coveredQuantity: true, goneQuantity: true } }
} satisfies Prisma.InventoryEntrySelect;

type ItemMovement = Prisma.InventoryEntryGetPayload<{ select: typeof itemMovementSelect }>;
type CostShare = { additionalCostId: string; quantity: Prisma.Decimal } & Record<CostField, Prisma.Decimal>;

/**
 * What each of `quantity` pieces of an order item came in at. Nobody records which receipt a piece in
 * stock is from, so receipts at different costs (another day's exchange rate, an over-delivery) are
 * averaged over the pieces of the item that were not returned yet. A cost added after a receipt is on
 * some of the pieces only, not on those used before it: the pieces that carry it go back first, each
 * with its whole share. Every cost is null when no receipt names the item (booked before #468): such
 * pieces leave at the average of their condition.
 */
export async function getReceivedCost(
  tx: Prisma.TransactionClient,
  input: { workspaceId: string; orderId: string; itemId: string; quantity: Prisma.Decimal }
): Promise<ReturnedCost> {
  const { workspaceId, itemId, quantity } = input;
  const movements = await tx.inventoryEntry.findMany({
    where: {
      workspaceId,
      OR: [
        // A receipt that was undone brought nothing (#713).
        { purchaseOrderItemId: itemId, entryType: "RECEIPT", undoneByEntry: { is: null } },
        // Neither did a return that was undone take anything (#748).
        { purchaseOrderReturn: { purchaseOrderItemId: itemId }, undoneByEntry: { is: null } }
      ]
    },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    select: itemMovementSelect
  });
  const order = await readLateCostOrder(tx, input);
  const lateShares = order ? getLateShares(order).get(itemId)! : [];
  const booked = await tx.purchaseOrderCostShare.findMany({ where: { workspaceId, purchaseOrderItemId: itemId } });

  const cost: ReturnedCost = {
    unitCost: null,
    costCurrency: movements.find((row) => !isReturn(row) && row.costCurrency !== null)?.costCurrency ?? null,
    unitCostPrimary: null,
    unitGrossCostPrimary: null
  };
  for (const field of COST_FIELDS) {
    cost[field] = getPieceCost({ field, quantity, movements, lateShares, booked });
  }
  return cost;
}

const isReturn = (movement: ItemMovement) => movement.purchaseOrderReturnId !== null;

/** Pieces, and what they cost together. */
type Pile = { quantity: Prisma.Decimal; value: Prisma.Decimal };

/** What `quantity` pieces out of a pile cost: no more than it has, each at the same. */
const valueOf = (pile: Pile, quantity: Prisma.Decimal) =>
  pile.quantity.greaterThan(0) ? pile.value.mul(Prisma.Decimal.min(quantity, pile.quantity)).div(pile.quantity) : ZERO;

const add = (pile: Pile, quantity: Prisma.Decimal, value: Prisma.Decimal): Pile => ({
  quantity: pile.quantity.plus(quantity),
  value: pile.value.plus(value)
});

/**
 * One of the three costs of {@link getReceivedCost}. Goes through what happened to the item, and keeps
 * what its pieces came in at apart from what each later cost has put on some of them.
 */
function getPieceCost(input: {
  field: CostField;
  quantity: Prisma.Decimal;
  movements: ItemMovement[];
  lateShares: LateShare[];
  booked: CostShare[];
}): Prisma.Decimal | null {
  const { field, quantity, lateShares, booked } = input;
  const nothing: Pile = { quantity: ZERO, value: ZERO };
  let received = nothing;
  let kept = nothing;
  const carried = new Map<string, Pile>();
  const sentBack = new Map<string, { movement: ItemMovement; carried: Map<string, Pile> }>();

  const waiting = [...lateShares];
  const addCostsUntil = (moment: Date | null) => {
    while (waiting[0] && (moment === null || waiting[0].addedAt < moment)) {
      const { costId } = waiting.shift()!;
      const shares = booked.filter((share) => share.additionalCostId === costId);
      carried.set(costId, shares.reduce((pile, share) => add(pile, share.quantity, share[field].mul(share.quantity)), nothing));
    }
  };

  for (const movement of input.movements) {
    addCostsUntil(movement.createdAt);
    const cost = movement[field];
    if (cost === null) continue;
    let own = cost.mul(movement.quantity);

    if (isReturn(movement)) {
      const taken = new Map<string, Pile>();
      for (const [costId, pile] of carried) {
        const pieces = Prisma.Decimal.min(movement.quantity, pile.quantity);
        const value = valueOf(pile, pieces);
        taken.set(costId, { quantity: pieces, value });
        carried.set(costId, add(pile, pieces.negated(), value.negated()));
        own = own.minus(value);
      }
      sentBack.set(movement.purchaseOrderReturnId!, { movement, carried: taken });
      kept = add(kept, movement.quantity.negated(), own.negated());
      continue;
    }

    const covered = movement.receiptLine ? getCoveredInStock(movement.receiptLine) : movement.quantity;
    const replaced = sentBack.get(movement.receiptLine?.purchaseOrderReturnId ?? "");
    const bringsCostsSince =
      replaced !== undefined &&
      carriesCostsSinceReturn({ ...movement, coveredQuantity: covered }, replaced.movement.unitCostPrimary);
    for (const { costId, addedAt, ordered, present } of lateShares) {
      const pile = carried.get(costId);
      if (!pile) continue;
      let brought: Pile;
      if (!replaced) {
        brought = { quantity: movement.quantity, value: ordered[field].mul(covered) };
      } else if (addedAt < replaced.movement.createdAt) {
        // What the pieces it replaces took along.
        const took = replaced.carried.get(costId) ?? nothing;
        brought = {
          quantity: took.quantity.mul(movement.quantity).div(replaced.movement.quantity),
          value: took.value.mul(covered).div(replaced.movement.quantity)
        };
      } else {
        brought = bringsCostsSince ? { quantity: movement.quantity, value: present[field].mul(covered) } : nothing;
      }
      carried.set(costId, add(pile, brought.quantity, brought.value));
      own = own.minus(brought.value);
    }
    received = add(received, movement.quantity, own);
    kept = add(kept, movement.quantity, own);
  }
  addCostsUntil(null);

  if (received.quantity.isZero()) return null;
  const from = kept.quantity.greaterThan(0) ? kept : received;
  const late = [...carried.values()].reduce((sum, pile) => sum.plus(valueOf(pile, quantity)), ZERO);
  const average = from.value.div(from.quantity).plus(late.div(quantity));
  return Prisma.Decimal.max(average, 0).toDecimalPlaces(UNIT_AMOUNT_DECIMALS);
}

/**
 * What the replacements that come in for each return cost: what its pieces left stock at, and the share
 * of every additional cost added since, when they were not there to carry it (#736).
 */
export async function getReplacementCosts(
  tx: Prisma.TransactionClient,
  input: { workspaceId: string; orderId: string; returnIds: string[] }
): Promise<Map<string, ReturnedCost>> {
  if (input.returnIds.length === 0) return new Map();
  const movements = await tx.inventoryEntry.findMany({
    where: { workspaceId: input.workspaceId, purchaseOrderReturnId: { in: input.returnIds } },
    select: {
      ...movementCostSelect,
      createdAt: true,
      purchaseOrderReturn: { select: { id: true, purchaseOrderItemId: true } }
    }
  });
  const order = await readLateCostOrder(tx, input);
  const lateShares = order && getLateShares(order);

  return new Map(
    movements.map((movement) => {
      const { id, purchaseOrderItemId } = movement.purchaseOrderReturn!;
      const since = (lateShares?.get(purchaseOrderItemId) ?? []).filter((share) => share.addedAt > movement.createdAt);
      // A cost nobody knew stays unknown.
      const withSince = (field: CostField) =>
        since.reduce<Prisma.Decimal | null>((cost, share) => cost?.plus(share.present[field]) ?? null, movement[field]);
      return [
        id,
        {
          unitCost: withSince("unitCost"),
          costCurrency: movement.costCurrency,
          unitCostPrimary: withSince("unitCostPrimary"),
          unitGrossCostPrimary: withSince("unitGrossCostPrimary")
        }
      ];
    })
  );
}
