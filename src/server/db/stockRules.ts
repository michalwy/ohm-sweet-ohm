/**
 * The database's stock rules (#381, migration `20261217050000_stock_quantity_rules`): CHECK
 * constraints that keep a part's stock, planned, on-order, reserved, allocated and in-production
 * quantities and the stock at each location at or above zero, and a part's reserved quantity at or
 * below its stock. A write that breaks one fails in the database at the moment it happens; this
 * turns that failure into a fixed error code, so no caller sees the database's text:
 *
 * - `stock-quantity-below-zero` for any of the "not below zero" rules;
 * - `stock-reserved-above-stock` for the reserved-within-stock rule;
 *
 * and, since #467, for every stored quantity, price, amount, rate and average cost:
 *
 * - `value-not-a-number` for a NaN;
 * - `movement-quantity-zero` for a movement of zero;
 * - `quantity-not-positive` for an order item, shopping list item or return of zero or less;
 * - `amount-below-zero` for a negative received quantity, unit price, line value, additional cost
 *   or average cost.
 *
 * The application checks these itself and explains them (`stock-reserved-by-build`, insufficient
 * stock, …); reaching these codes means a bug let a write through. Pure, so unit tests can load it.
 */

export const STOCK_QUANTITY_BELOW_ZERO = "stock-quantity-below-zero";
export const STOCK_RESERVED_ABOVE_STOCK = "stock-reserved-above-stock";
/** The number rules of #467 (migration `20261217090000_number_rules`). */
export const VALUE_NOT_A_NUMBER = "value-not-a-number";
export const MOVEMENT_QUANTITY_ZERO = "movement-quantity-zero";
export const QUANTITY_NOT_POSITIVE = "quantity-not-positive";
export const AMOUNT_BELOW_ZERO = "amount-below-zero";

export const STOCK_RULE_CONSTRAINTS: Readonly<Record<string, string>> = {
  Part_currentStock_not_negative: STOCK_QUANTITY_BELOW_ZERO,
  Part_plannedQty_not_negative: STOCK_QUANTITY_BELOW_ZERO,
  Part_onOrderQty_not_negative: STOCK_QUANTITY_BELOW_ZERO,
  Part_reservedQty_not_negative: STOCK_QUANTITY_BELOW_ZERO,
  Part_allocatedQty_not_negative: STOCK_QUANTITY_BELOW_ZERO,
  Part_inProductionQty_not_negative: STOCK_QUANTITY_BELOW_ZERO,
  PartLocationStock_quantity_not_negative: STOCK_QUANTITY_BELOW_ZERO,
  PartLocationStock_conditions_not_negative: STOCK_QUANTITY_BELOW_ZERO,
  Part_reservedQty_within_stock: STOCK_RESERVED_ABOVE_STOCK,
  Part_numbers_not_nan: VALUE_NOT_A_NUMBER,
  PartLocationStock_numbers_not_nan: VALUE_NOT_A_NUMBER,
  PartLocationStock_conditions_not_nan: VALUE_NOT_A_NUMBER,
  PartConditionCost_numbers_not_nan: VALUE_NOT_A_NUMBER,
  InventoryEntry_numbers_not_nan: VALUE_NOT_A_NUMBER,
  PurchaseOrder_numbers_not_nan: VALUE_NOT_A_NUMBER,
  PurchaseOrderItem_numbers_not_nan: VALUE_NOT_A_NUMBER,
  PurchaseOrderAdditionalCost_numbers_not_nan: VALUE_NOT_A_NUMBER,
  ShoppingListItem_numbers_not_nan: VALUE_NOT_A_NUMBER,
  BuildLineAllocation_numbers_not_nan: VALUE_NOT_A_NUMBER,
  BuildDesignatorAssignment_numbers_not_nan: VALUE_NOT_A_NUMBER,
  BuildLineItem_numbers_not_nan: VALUE_NOT_A_NUMBER,
  BomLineItem_numbers_not_nan: VALUE_NOT_A_NUMBER,
  DesignParameter_numbers_not_nan: VALUE_NOT_A_NUMBER,
  DesignVariantValue_numbers_not_nan: VALUE_NOT_A_NUMBER,
  PartSupplierPriceBreak_numbers_not_nan: VALUE_NOT_A_NUMBER,
  ExchangeRate_numbers_not_nan: VALUE_NOT_A_NUMBER,
  WorkspaceExchangeRate_numbers_not_nan: VALUE_NOT_A_NUMBER,
  Equipment_numbers_not_nan: VALUE_NOT_A_NUMBER,
  Equipment_price_not_negative: AMOUNT_BELOW_ZERO,
  Equipment_net_and_gross_numbers_not_nan: VALUE_NOT_A_NUMBER,
  Equipment_net_and_gross_not_negative: AMOUNT_BELOW_ZERO,
  PurchaseOrderEquipment_numbers_not_nan: VALUE_NOT_A_NUMBER,
  PurchaseOrderEquipment_quantity_positive: QUANTITY_NOT_POSITIVE,
  InventoryEntry_quantity_not_zero: MOVEMENT_QUANTITY_ZERO,
  PurchaseOrderItem_quantity_positive: QUANTITY_NOT_POSITIVE,
  ShoppingListItem_quantity_positive: QUANTITY_NOT_POSITIVE,
  PurchaseOrderItem_amounts_not_negative: AMOUNT_BELOW_ZERO,
  PurchaseOrderItem_unitGrossPrice_not_nan: VALUE_NOT_A_NUMBER,
  PurchaseOrderItem_unitGrossPrice_not_negative: AMOUNT_BELOW_ZERO,
  PurchaseOrderItem_undeliveredQuantity_not_nan: VALUE_NOT_A_NUMBER,
  PurchaseOrderItem_undeliveredQuantity_not_negative: AMOUNT_BELOW_ZERO,
  PurchaseOrderReturn_numbers_not_nan: VALUE_NOT_A_NUMBER,
  PurchaseOrderReturn_quantity_positive: QUANTITY_NOT_POSITIVE,
  PurchaseOrderReturn_replacements_within_quantity: AMOUNT_BELOW_ZERO,
  PurchaseOrderReturn_givenUpQuantity_not_nan: VALUE_NOT_A_NUMBER,
  PurchaseOrderReturn_givenUpQuantity_within_quantity: AMOUNT_BELOW_ZERO,
  PurchaseOrderReceiptLine_numbers_not_nan: VALUE_NOT_A_NUMBER,
  PurchaseOrderReceiptLine_quantity_positive: QUANTITY_NOT_POSITIVE,
  PurchaseOrderReceiptLine_covered_within_quantity: AMOUNT_BELOW_ZERO,
  PurchaseOrderReceiptLine_gone_within_quantity: AMOUNT_BELOW_ZERO,
  PurchaseOrderAdditionalCost_amounts_not_negative: AMOUNT_BELOW_ZERO,
  PurchaseOrderAdditionalCost_entered_not_nan: VALUE_NOT_A_NUMBER,
  PurchaseOrderAdditionalCost_entered_not_negative: AMOUNT_BELOW_ZERO,
  PurchaseOrderCostShare_numbers_not_nan: VALUE_NOT_A_NUMBER,
  PurchaseOrderCostShare_quantity_positive: QUANTITY_NOT_POSITIVE,
  PurchaseOrderCostShare_costs_not_negative: AMOUNT_BELOW_ZERO,
  Part_average_costs_not_negative: AMOUNT_BELOW_ZERO,
  PartConditionCost_average_costs_not_negative: AMOUNT_BELOW_ZERO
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
