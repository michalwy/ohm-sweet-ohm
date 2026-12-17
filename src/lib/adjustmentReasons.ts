/**
 * Why an adjustment changed the stock (#416, the owner's decision Q15): lost, damaged, found, a
 * stock-take correction, or other. Every adjustment carries one; no other movement does. Pure, so
 * the stock dialog, the movement history and the API schemas share the one list.
 */
export const INVENTORY_ADJUSTMENT_REASONS = [
  "LOST",
  "DAMAGED",
  "FOUND",
  "STOCK_TAKE",
  "OTHER"
] as const;

export type InventoryAdjustmentReason = (typeof INVENTORY_ADJUSTMENT_REASONS)[number];

/** The reason an adjustment gets when none is given: existing adjustments got it too. */
export const DEFAULT_ADJUSTMENT_REASON: InventoryAdjustmentReason = "OTHER";

/**
 * Which way an adjustment made for a reason may change the stock (the owner's delegation of
 * 2026-12-16 on #416's open point): lost and damaged parts only lower it, found parts only raise
 * it, a stock-take or another reason goes either way.
 */
export const ADJUSTMENT_REASON_DIRECTIONS: Record<InventoryAdjustmentReason, "down" | "up" | "either"> = {
  LOST: "down",
  DAMAGED: "down",
  FOUND: "up",
  STOCK_TAKE: "either",
  OTHER: "either"
};

/** Whether an adjustment of a quantity with this sign (never zero) fits the reason. */
export function adjustmentReasonFitsQuantity(reason: InventoryAdjustmentReason, isNegative: boolean) {
  const direction = ADJUSTMENT_REASON_DIRECTIONS[reason];
  return direction === "either" || (direction === "down") === isNegative;
}

export function isInventoryAdjustmentReason(value: unknown): value is InventoryAdjustmentReason {
  return (
    typeof value === "string" &&
    (INVENTORY_ADJUSTMENT_REASONS as readonly string[]).includes(value)
  );
}
