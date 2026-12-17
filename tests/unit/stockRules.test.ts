import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { toActionErrorCode } from "../../src/server/actionErrors";
import { errorStatusForCode } from "../../src/server/api/errorStatus";
import {
  AMOUNT_BELOW_ZERO,
  MOVEMENT_QUANTITY_ZERO,
  QUANTITY_NOT_POSITIVE,
  STOCK_QUANTITY_BELOW_ZERO,
  STOCK_RESERVED_ABOVE_STOCK,
  STOCK_RULE_CONSTRAINTS,
  stockRuleErrorCode,
  toStockRuleError,
  VALUE_NOT_A_NUMBER
} from "../../src/server/db/stockRules";

/** The database's stock rules as fixed error codes (#381). */

function adapterError(constraint: string) {
  const message = `new row for relation "Part" violates check constraint "${constraint}"`;
  return Object.assign(new Error(message), {
    name: "DriverAdapterError",
    cause: { originalCode: "23514", originalMessage: message, kind: "postgres", code: "23514", message }
  });
}

function rawQueryError(constraint: string) {
  return Object.assign(new Error(""), {
    code: "P2010",
    meta: { driverAdapterError: { name: "DriverAdapterError", cause: adapterError(constraint).cause } }
  });
}

describe("stock rules (#381)", () => {
  test("every rule's constraint maps to its fixed code, however Prisma wraps it", () => {
    for (const [constraint, code] of Object.entries(STOCK_RULE_CONSTRAINTS)) {
      assert.equal(stockRuleErrorCode(adapterError(constraint)), code, constraint);
      assert.equal(stockRuleErrorCode(rawQueryError(constraint)), code, constraint);
    }

    assert.equal(STOCK_RULE_CONSTRAINTS.Part_reservedQty_within_stock, STOCK_RESERVED_ABOVE_STOCK);
    assert.equal(STOCK_RULE_CONSTRAINTS.PartLocationStock_quantity_not_negative, STOCK_QUANTITY_BELOW_ZERO);
  });

  test("anything else passes unchanged", () => {
    const other = adapterError("Some_other_check");
    const unique = Object.assign(new Error("Unique constraint failed"), { code: "P2002" });

    assert.equal(stockRuleErrorCode(other), null);
    assert.equal(toStockRuleError(other), other);
    assert.equal(toStockRuleError(unique), unique);
    assert.equal(stockRuleErrorCode("text"), null);
    assert.equal(stockRuleErrorCode(null), null);
  });

  test("the codes reach actions as they are and REST as 409", () => {
    assert.equal(toActionErrorCode(adapterError("Part_onOrderQty_not_negative"), "internal-error"), STOCK_QUANTITY_BELOW_ZERO);
    assert.equal(toActionErrorCode(new Error(STOCK_RESERVED_ABOVE_STOCK), "internal-error"), STOCK_RESERVED_ABOVE_STOCK);
    assert.equal(errorStatusForCode(STOCK_QUANTITY_BELOW_ZERO), 409);
    assert.equal(errorStatusForCode(STOCK_RESERVED_ABOVE_STOCK), 409);
  });
});

describe("number rules (#467)", () => {
  test("each new rule's code is a conflict over REST", () => {
    for (const code of [VALUE_NOT_A_NUMBER, MOVEMENT_QUANTITY_ZERO, QUANTITY_NOT_POSITIVE, AMOUNT_BELOW_ZERO]) {
      assert.equal(errorStatusForCode(code), 409, code);
    }
    assert.equal(STOCK_RULE_CONSTRAINTS.Part_numbers_not_nan, VALUE_NOT_A_NUMBER);
    assert.equal(STOCK_RULE_CONSTRAINTS.InventoryEntry_quantity_not_zero, MOVEMENT_QUANTITY_ZERO);
    assert.equal(STOCK_RULE_CONSTRAINTS.ShoppingListItem_quantity_positive, QUANTITY_NOT_POSITIVE);
    assert.equal(STOCK_RULE_CONSTRAINTS.PurchaseOrderItem_amounts_not_negative, AMOUNT_BELOW_ZERO);
  });
});
