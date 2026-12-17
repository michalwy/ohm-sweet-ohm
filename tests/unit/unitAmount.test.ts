import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { formatUnitAmount, trimUnitAmount } from "../../src/lib/unitAmount";

/** Unit prices and average costs are shown with 2 to 4 decimals, as many as they need (#414). */
describe("formatUnitAmount (#414)", () => {
  test("keeps at least 2 and at most 4 decimals", () => {
    assert.equal(formatUnitAmount(0.5), "0.50");
    assert.equal(formatUnitAmount("0.125"), "0.125");
    assert.equal(formatUnitAmount("0.0042"), "0.0042");
    assert.equal(formatUnitAmount(3), "3.00");
    assert.equal(formatUnitAmount("12.3456"), "12.3456");
  });

  test("rounds past the 4th decimal", () => {
    assert.equal(formatUnitAmount(0.001476), "0.0015");
    assert.equal(formatUnitAmount(10 / 3), "3.3333");
    assert.equal(formatUnitAmount("0.00004"), "0.00");
  });

  test("leaves what is not a number as it is", () => {
    assert.equal(formatUnitAmount("abc"), "abc");
  });

  test("trims a fixed 4-decimal string", () => {
    assert.equal(trimUnitAmount("1.2500"), "1.25");
    assert.equal(trimUnitAmount("0.0040"), "0.004");
    assert.equal(trimUnitAmount("-0.0100"), "-0.01");
  });
});
