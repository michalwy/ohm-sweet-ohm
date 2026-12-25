/**
 * The condition of pieces in stock (#627, ADR 0049, the owner, 2026-12-25): a fixed list. It
 * describes the pieces, not the part, so one location can hold a part in several conditions.
 * `NOT_STATED` is the stock from before conditions existed and whatever is recorded without saying.
 *
 * The order is the one a build takes pieces in: new first, salvaged last. Lists show it too. Pure,
 * so the dialogs, the API schemas and the server share the one list.
 */
export const STOCK_CONDITIONS = ["NEW", "NOS", "NOT_STATED", "USED", "SALVAGED"] as const;

export type StockCondition = (typeof STOCK_CONDITIONS)[number];

/** What a received order line gets when nothing is said. */
export const RECEIVED_CONDITION: StockCondition = "NEW";

export function isStockCondition(value: unknown): value is StockCondition {
  return typeof value === "string" && (STOCK_CONDITIONS as readonly string[]).includes(value);
}

export function compareStockConditions(left: StockCondition, right: StockCondition) {
  return STOCK_CONDITIONS.indexOf(left) - STOCK_CONDITIONS.indexOf(right);
}
