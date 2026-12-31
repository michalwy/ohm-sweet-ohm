import assert from "node:assert/strict";
import { describe, test } from "node:test";

import {
  MAX_INTEGER_DIGITS,
  MAX_NUMBER_LENGTH,
  readPlainDecimal,
  subtractPlainDecimals,
  withoutTrailingZeros
} from "../../src/lib/plainDecimal";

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

  test("refuses a number of more than MAX_NUMBER_LENGTH characters, spaces around it left out", () => {
    for (const start of ["0.", "0", ".", "-1."]) {
      const longest = start + "0".repeat(MAX_NUMBER_LENGTH - start.length);
      assert.equal(readPlainDecimal(` ${longest} `), longest);
      assert.equal(readPlainDecimal(`${longest}0`), null);
    }
  });
});

describe("withoutTrailingZeros", () => {
  test("takes the zeros at the end only", () => {
    for (const [decimals, expected] of [
      ["", ""],
      ["0", ""],
      ["000", ""],
      ["5", "5"],
      ["500", "5"],
      ["00500", "005"],
      ["1050", "105"]
    ]) {
      assert.equal(withoutTrailingZeros(decimals!), expected, decimals);
    }
  });

  test("a difference has none", () => {
    assert.equal(subtractPlainDecimals("1.500", "0.25000"), "1.25");
    assert.equal(subtractPlainDecimals("2.50", "0.5"), "2");
    assert.equal(subtractPlainDecimals("0.5", "0.50"), "0");
  });
});
