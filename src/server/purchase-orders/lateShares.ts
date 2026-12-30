import "server-only";

import { Prisma } from "@/generated/prisma/client";
import { allocateCosts, getAllocationBase } from "@/server/purchase-orders/costAllocation";
import { getOrderReturns, sumReplacements, type ItemReplacements } from "@/server/purchase-orders/orderProgress";

/**
 * What one piece of an order item carries of the additional costs added after a receipt (#714, ADR
 * 0015). A cost puts its share on the pieces in stock when it is added; pieces that come later bring
 * theirs along, ordered ones and replacements of pieces that were away at that moment (#736).
 */

const ZERO = new Prisma.Decimal(0);

/** A unit cost as a movement records it: net in the order's currency, net and gross in the primary one. */
export const COST_FIELDS = ["unitCost", "unitCostPrimary", "unitGrossCostPrimary"] as const;
export type CostField = (typeof COST_FIELDS)[number];
export type PieceCost = Record<CostField, Prisma.Decimal>;

export type LateShare = {
  costId: string;
  addedAt: Date;
  /** On an ordered piece that came after the cost. */
  ordered: PieceCost;
  /**
   * On a piece that was there when the cost was added, and on the replacement of one that was not. Less
   * than `ordered` when more had been delivered than ordered: those pieces share it (#408).
   */
  present: PieceCost;
};

type OrderItem = Parameters<typeof getAllocationBase>[0][number] & { receivedQuantity: Prisma.Decimal };

type LateCost = Parameters<typeof allocateCosts>[1][number] & { id: string; addedAfterReceiptAt: Date | null };

/** What of an order {@link getLateShares} reads. */
export type LateCostOrder = {
  currency: string | null;
  items: OrderItem[];
  costs: LateCost[];
  replacements: Map<string, ItemReplacements>;
  /** Deliveries that were not undone. */
  receiptLines: Array<{
    purchaseOrderItemId: string;
    purchaseOrderReturnId: string | null;
    quantity: Prisma.Decimal;
    coveredQuantity: Prisma.Decimal;
    receipt: { createdAt: Date };
  }>;
};

/** Every item's share of each cost added after a receipt, in the order the costs were added. */
export function getLateShares(order: LateCostOrder): Map<string, LateShare[]> {
  const base = getAllocationBase(order.items, order.currency);
  const costs = order.costs
    .flatMap((cost) => (cost.addedAfterReceiptAt ? [{ cost, addedAt: cost.addedAfterReceiptAt }] : []))
    .sort((a, b) => a.addedAt.getTime() - b.addedAt.getTime())
    .map(({ cost, addedAt }) => ({ costId: cost.id, addedAt, perPiece: allocateCosts(base, [cost]) }));

  return new Map(
    order.items.map((item) => {
      const lines = order.receiptLines.filter((line) => line.purchaseOrderItemId === item.id);
      // A replacement stands for the piece it replaces, so it is not one more to share a cost. Extra
      // pieces that came with it are.
      const receivedByNow = item.receivedQuantity.minus(order.replacements.get(item.id)?.replaced ?? ZERO);
      const shares = costs.map(({ costId, addedAt, perPiece }) => {
        const ordered: PieceCost = {
          unitCost: perPiece.net.get(item.id) ?? ZERO,
          unitCostPrimary: perPiece.netPrimary.get(item.id) ?? ZERO,
          unitGrossCostPrimary: perPiece.grossPrimary.get(item.id) ?? ZERO
        };
        const received = lines
          .filter((line) => line.receipt.createdAt > addedAt)
          .map((line) => (line.purchaseOrderReturnId ? line.quantity.minus(line.coveredQuantity) : line.quantity))
          .reduce((sum, quantity) => sum.minus(quantity), receivedByNow);
        const spread = received.greaterThan(item.quantity) ? item.quantity.div(received) : new Prisma.Decimal(1);
        const spreadOf = (field: CostField) => ordered[field].mul(spread).toDecimalPlaces(10);
        const present: PieceCost = {
          unitCost: spreadOf("unitCost"),
          unitCostPrimary: spreadOf("unitCostPrimary"),
          unitGrossCostPrimary: spreadOf("unitGrossCostPrimary")
        };
        return { costId, addedAt, ordered, present };
      });
      return [item.id, shares];
    })
  );
}

/** The order as {@link getLateShares} reads it; null when no cost was added to it after a receipt. */
export async function readLateCostOrder(
  tx: Prisma.TransactionClient,
  input: { workspaceId: string; orderId: string }
): Promise<LateCostOrder | null> {
  const { workspaceId, orderId } = input;
  const costs = await tx.purchaseOrderAdditionalCost.findMany({
    where: { purchaseOrderId: orderId, addedAfterReceiptAt: { not: null } }
  });
  if (costs.length === 0) return null;
  const { currency } = await tx.purchaseOrder.findFirstOrThrow({
    where: { id: orderId, workspaceId },
    select: { currency: true }
  });
  const items = await tx.purchaseOrderItem.findMany({
    where: { purchaseOrderId: orderId },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    select: { id: true, quantity: true, receivedQuantity: true, currency: true, lineNetValue: true }
  });
  const receiptLines = await tx.purchaseOrderReceiptLine.findMany({
    where: { workspaceId, receipt: { purchaseOrderId: orderId, undoneAt: null } },
    select: {
      purchaseOrderItemId: true,
      purchaseOrderReturnId: true,
      quantity: true,
      coveredQuantity: true,
      receipt: { select: { createdAt: true } }
    }
  });
  return { currency, items, costs, receiptLines, replacements: sumReplacements(await getOrderReturns(tx, input)) };
}

/**
 * How many expected pieces' costs a delivery's line brought into stock: all of them, unless some of its
 * pieces were gone when it was entered (#789). Those take their part of the line's cost with them.
 */
export function getCoveredInStock(line: {
  quantity: Prisma.Decimal;
  coveredQuantity: Prisma.Decimal;
  goneQuantity: Prisma.Decimal;
}): Prisma.Decimal {
  if (line.goneQuantity.isZero()) return line.coveredQuantity;
  return line.coveredQuantity.mul(line.quantity.minus(line.goneQuantity)).div(line.quantity);
}

/**
 * Whether a replacement came in with more than its piece left at, which is its share of the costs
 * added in between. One received before #736 did not, and neither did one without a known cost.
 */
export function carriesCostsSinceReturn(
  replacement: { quantity: Prisma.Decimal; coveredQuantity: Prisma.Decimal; unitCostPrimary: Prisma.Decimal | null },
  leftAt: Prisma.Decimal | null | undefined
): boolean {
  if (!leftAt || replacement.unitCostPrimary === null) return false;
  const withoutThem = leftAt.mul(replacement.coveredQuantity).div(replacement.quantity);
  // Half of the last decimal a movement's cost keeps: anything less is its rounding.
  return replacement.unitCostPrimary.minus(withoutThem).greaterThan("0.00005");
}
