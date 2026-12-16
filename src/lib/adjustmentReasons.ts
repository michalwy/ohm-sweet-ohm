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

export function isInventoryAdjustmentReason(value: unknown): value is InventoryAdjustmentReason {
  return (
    typeof value === "string" &&
    (INVENTORY_ADJUSTMENT_REASONS as readonly string[]).includes(value)
  );
}
