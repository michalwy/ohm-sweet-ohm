/**
 * The database's stock rules (#381, migration `20261217050000_stock_quantity_rules`): CHECK
 * constraints that keep a part's stock, planned, on-order, reserved, allocated and in-production
 * quantities and the stock at each location at or above zero, and a part's reserved quantity at or
 * below its stock. A write that breaks one fails in the database at the moment it happens; this
 * turns that failure into a fixed error code, so no caller sees the database's text:
 *
 * - `stock-quantity-below-zero` for any of the "not below zero" rules;
 * - `stock-reserved-above-stock` for the reserved-within-stock rule.
 *
 * The application checks these itself and explains them (`stock-reserved-by-build`, insufficient
 * stock, …); reaching these codes means a bug let a write through. Pure, so unit tests can load it.
 */

export const STOCK_QUANTITY_BELOW_ZERO = "stock-quantity-below-zero";
export const STOCK_RESERVED_ABOVE_STOCK = "stock-reserved-above-stock";

export const STOCK_RULE_CONSTRAINTS: Readonly<Record<string, string>> = {
  Part_currentStock_not_negative: STOCK_QUANTITY_BELOW_ZERO,
  Part_plannedQty_not_negative: STOCK_QUANTITY_BELOW_ZERO,
  Part_onOrderQty_not_negative: STOCK_QUANTITY_BELOW_ZERO,
  Part_reservedQty_not_negative: STOCK_QUANTITY_BELOW_ZERO,
  Part_allocatedQty_not_negative: STOCK_QUANTITY_BELOW_ZERO,
  Part_inProductionQty_not_negative: STOCK_QUANTITY_BELOW_ZERO,
  PartLocationStock_quantity_not_negative: STOCK_QUANTITY_BELOW_ZERO,
  Part_reservedQty_within_stock: STOCK_RESERVED_ABOVE_STOCK
};

const constraintName = /violates check constraint "([^"]+)"/;

/**
 * The stock rule's error code when `error` is a violation of one of the rules, else null. Prisma
 * reports the database's error either directly (`DriverAdapterError`, with the PostgreSQL error as
 * its `cause`) or wrapped (`P2010` for raw SQL, the same error under `meta.driverAdapterError`), so
 * every message in that chain is looked at.
 */
export function stockRuleErrorCode(error: unknown): string | null {
  for (const message of messagesOf(error, 0)) {
    const match = constraintName.exec(message);
    const code = match ? STOCK_RULE_CONSTRAINTS[match[1]] : undefined;

    if (code) {
      return code;
    }
  }

  return null;
}

function messagesOf(value: unknown, depth: number): string[] {
  if (depth > 4 || typeof value !== "object" || value === null) {
    return [];
  }

  const record = value as Record<string, unknown>;
  const own = ["message", "originalMessage"].flatMap((key) =>
    typeof record[key] === "string" ? [record[key] as string] : []
  );
  const meta = record.meta as Record<string, unknown> | undefined;

  return [
    ...own,
    ...messagesOf(record.cause, depth + 1),
    ...messagesOf(meta?.driverAdapterError, depth + 1)
  ];
}

/** `error` as the stock rule's fixed error when it is a violation of one, else `error` itself. */
export function toStockRuleError(error: unknown): unknown {
  const code = stockRuleErrorCode(error);

  return code ? new Error(code) : error;
}
