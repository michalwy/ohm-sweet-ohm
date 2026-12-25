import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { formatConditionSplit } from "../../src/app/stock-condition-copy";
import { compareStockConditions, isStockCondition, STOCK_CONDITIONS } from "../../src/lib/stockConditions";

describe("conditions of stock (#627)", () => {
  test("the list is the order a build takes pieces in", () => {
    assert.deepEqual(STOCK_CONDITIONS, ["NEW", "NOS", "NOT_STATED", "USED", "SALVAGED"]);
    assert.deepEqual(
      [...STOCK_CONDITIONS].reverse().sort(compareStockConditions),
      [...STOCK_CONDITIONS]
    );
  });

  test("only the listed names are conditions", () => {
    for (const condition of STOCK_CONDITIONS) assert.equal(isStockCondition(condition), true);
    for (const other of ["new", "BROKEN", "", null, undefined, 1]) assert.equal(isStockCondition(other), false);
  });

  test("a split names each condition, and stock nobody gave a condition has none to show", () => {
    assert.equal(formatConditionSplit([]), null);
    assert.equal(formatConditionSplit([{ condition: "NOT_STATED", quantity: "8" }]), null);
    assert.equal(
      formatConditionSplit([
        { condition: "NEW", quantity: "8" },
        { condition: "NOT_STATED", quantity: "2.5" }
      ]),
      "8 New · 2.5 Not stated"
    );
  });
});
