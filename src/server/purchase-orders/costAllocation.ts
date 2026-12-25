import { Prisma } from "@/generated/prisma/client";
import { computeAllocatedUnitCosts, type AdditionalCostAllocationItem } from "@/lib/purchaseOrderCostAllocation";

/**
 * How an order's additional costs are spread over its items (ADR 0015): in proportion to the lines'
 * net values, over the full ordered quantity, so that the share of one piece stays the same however
 * the order is received.
 */

type AllocatedItem = {
  id: string;
  quantity: Prisma.Decimal;
  currency: string | null;
  lineNetValue: Prisma.Decimal | null;
};

/** The items that carry a share, for {@link allocatePerPiece}: those with a price in the order's currency. */
export function getAllocationBase(items: AllocatedItem[], orderCurrency: string | null): AdditionalCostAllocationItem[] {
  return items
    .filter((item) => item.lineNetValue !== null)
    .map((item) => ({
      itemId: item.id,
      lineNetValue: item.lineNetValue!.toNumber(),
      quantity: item.quantity.toNumber(),
      eligible: (item.currency ?? orderCurrency) === orderCurrency
    }));
}

/** What one ordered piece of each item carries of `total`; an item without a share is not in it. */
export function allocatePerPiece(
  base: AdditionalCostAllocationItem[],
  total: Prisma.Decimal
): Map<string, Prisma.Decimal> {
  if (total.isZero()) return new Map();
  // toFixed(10) strips floating-point noise (e.g. 8.4/7 -> 1.2000000000000002) introduced by the
  // plain-number ratio math in computeAllocatedUnitCosts.
  return new Map(
    [...computeAllocatedUnitCosts(base, total.toNumber())]
      .filter(([, share]) => share !== 0)
      .map(([itemId, share]) => [itemId, new Prisma.Decimal(share.toFixed(10))])
  );
}

type CostAmounts = {
  amount: Prisma.Decimal;
  grossAmount: Prisma.Decimal | null;
  amountPrimary: Prisma.Decimal | null;
  grossAmountPrimary: Prisma.Decimal | null;
};

/**
 * Whether a cost was converted into the primary currency at a rate of its own (#714), because it was
 * entered in another currency than the order's or after a receipt. Every other cost follows the rate
 * of the day of each receipt, as the prices do.
 */
export function hasOwnRate(cost: { enteredCurrency: string | null; exchangeRate: Prisma.Decimal | null }): boolean {
  return cost.enteredCurrency !== null || cost.exchangeRate !== null;
}

/** What each piece carries of a cost, or of several: net in the order's currency, both in the primary one. */
export function allocateCosts(base: AdditionalCostAllocationItem[], costs: CostAmounts[]) {
  const total = (amountOf: (cost: CostAmounts) => Prisma.Decimal | null) =>
    allocatePerPiece(
      base,
      costs.reduce((sum, cost) => sum.plus(amountOf(cost) ?? 0), new Prisma.Decimal(0))
    );
  return {
    net: total((cost) => cost.amount),
    gross: total((cost) => cost.grossAmount ?? cost.amount),
    netPrimary: total((cost) => cost.amountPrimary),
    grossPrimary: total((cost) => cost.grossAmountPrimary ?? cost.amountPrimary)
  };
}
