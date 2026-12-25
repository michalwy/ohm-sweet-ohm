import type { StockCondition } from "@/lib/stockConditions";

/** What each condition of stock is called on screen (#627), shared by every view that shows one. */
export const STOCK_CONDITION_LABELS: Record<StockCondition, string> = {
  NEW: "New",
  NOS: "NOS (new old stock)",
  NOT_STATED: "Not stated",
  USED: "Used",
  SALVAGED: "Salvaged"
};

/**
 * A quantity's split by condition in one line, e.g. "8 New · 2 Salvaged"; null where there is
 * nothing to tell, so stock nobody gave a condition to looks as it always did.
 */
export function formatConditionSplit(
  conditions: Array<{ condition: StockCondition; quantity: string }>
): string | null {
  if (conditions.every(({ condition }) => condition === "NOT_STATED")) return null;
  return conditions
    .map(({ condition, quantity }) => `${quantity} ${STOCK_CONDITION_LABELS[condition]}`)
    .join(" · ");
}
