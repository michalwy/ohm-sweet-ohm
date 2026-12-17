export type AdditionalCostAllocationItem = {
  itemId: string;
  lineNetValue: number;
  quantity: number;
  eligible: boolean;
};

/**
 * Spreads an order's additional costs (shipping, customs, etc.) across its line items,
 * proportional to each eligible line's net value over the full ordered quantity. Depends
 * only on static per-line/order values, so the result is stable across partial receives.
 *
 * When every eligible line is priced at zero (free samples), there is no value to spread over:
 * the costs are spread by ordered quantity instead, so they still reach the cost of stock (#493).
 * Lines without a price are not passed in at all and take no share.
 */
export function computeAllocatedUnitCosts(
  items: AdditionalCostAllocationItem[],
  totalAdditionalCosts: number
): Map<string, number> {
  const result = new Map<string, number>();

  const eligible = items.filter((item) => item.eligible);
  const eligibleLineNetSum = eligible.reduce((sum, item) => sum + item.lineNetValue, 0);
  const eligibleQuantitySum = eligible.reduce((sum, item) => sum + item.quantity, 0);
  const byQuantity = eligibleLineNetSum === 0;

  for (const item of items) {
    const base = byQuantity ? eligibleQuantitySum : eligibleLineNetSum;
    if (!item.eligible || totalAdditionalCosts === 0 || base === 0 || item.quantity === 0) {
      result.set(item.itemId, 0);
      continue;
    }
    const weight = byQuantity ? item.quantity : item.lineNetValue;
    const allocatedShare = totalAdditionalCosts * (weight / base);
    result.set(item.itemId, allocatedShare / item.quantity);
  }

  return result;
}
