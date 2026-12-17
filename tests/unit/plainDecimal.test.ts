import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { MAX_INTEGER_DIGITS, readPlainDecimal } from "../../src/lib/plainDecimal";

/** Every number the application takes is a plain decimal (#456). */
describe("readPlainDecimal (#456)", () => {
  test("accepts plain decimals, with or without a fraction, a minus or surrounding spaces", () => {
    for (const [input, expected] of [
      ["10", "10"],
      ["2.5", "2.5"],
      [" 7 ", "7"],
      ["\t0.125\n", "0.125"],
      [".5", ".5"],
      ["5.", "5."],
      ["-3", "-3"],
      ["-0.25", "-0.25"],
      ["0", "0"],
      ["007", "007"],
      ["0.0000000000000000000000000000000000000001", "0.0000000000000000000000000000000000000001"],
      ["9".repeat(MAX_INTEGER_DIGITS), "9".repeat(MAX_INTEGER_DIGITS)],
      [`000${"9".repeat(MAX_INTEGER_DIGITS)}.5`, `000${"9".repeat(MAX_INTEGER_DIGITS)}.5`]
    ] as const) {
      assert.equal(readPlainDecimal(input), expected, input);
    }
  });

  test("refuses non-numbers, other notations and oversized numbers", () => {
    for (const input of [
      "",
      "   ",
      "NaN",
      "-NaN",
      "nan",
      "Infinity",
      "-Infinity",
      "1e3",
      "1E3",
      "1e-40",
      "1e400",
      "0x10",
      "0o10",
      "0b10",
      "+5",
      "1,5",
      "1 000",
      "--1",
      "-",
      ".",
      "1.2.3",
      "5 pcs",
      "1".repeat(MAX_INTEGER_DIGITS + 1),
      "1".repeat(40)
    ]) {
      assert.equal(readPlainDecimal(input), null, JSON.stringify(input));
    }
  });
});
