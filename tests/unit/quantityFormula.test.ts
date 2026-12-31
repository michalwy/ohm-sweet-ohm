import assert from "node:assert/strict";
import { describe, test } from "node:test";

import {
  evaluateFormula,
  formulaSymbols,
  isParameterSymbol,
  MAX_FORMULA_LENGTH,
  parseFormula
} from "@/lib/quantityFormula";

/** A quantity written as a formula over a design's parameters (#826, ADR 0055). */

const values = new Map([
  ["L", "2"],
  ["short", "0.3"],
  ["N", "3"],
  ["zero", "0"]
]);

function workOut(text: string, decimalPlaces = 30) {
  const formula = parseFormula(text);
  assert.ok(formula, `not a formula: ${text}`);
  return evaluateFormula(formula, values, decimalPlaces);
}

describe("what a formula comes to", () => {
  for (const [text, result] of [
    ["L", "2"],
    ["L + 0.02", "2.02"],
    ["  L+.5 ", "2.5"],
    // Precedence, order and brackets.
    ["1 + L * N", "7"],
    ["(1 + L) * N", "9"],
    ["10 - 4 - 3", "3"],
    ["12 / L / N", "2"],
    ["12 / (L * N)", "2"],
    ["2 * -L + 5", "1"],
    ["--L", "2"],
    ["-(L - N)", "1"],
    // Exact: 0.1 + 0.2 is 0.3, and a third three times is one.
    ["0.1 + 0.2", "0.3"],
    ["1 / 3 * 3", "1"],
    ["0.3 / 0.1", "3"],
    // Rounding up.
    ["ceil(0.3 / 0.1)", "3"],
    ["ceil(short / 0.1)", "3"],
    ["ceil(L / 0.7)", "3"],
    ["CEIL(2.0001)", "3"],
    ["5 + ceil(-1.5)", "4"],
    ["ceil(ceil(1.2) / 3) * 4", "4"],
    // Nothing: what is built then does not have the line.
    ["L - 2", "0"],
    ["zero * 5", "0"],
    ["0 - zero", "0"]
  ] as const) {
    test(`${text} is ${result}`, () => assert.equal(workOut(text), result));
  }

  test("a result is rounded once, at the end", () => {
    assert.equal(workOut("1 / N", 4), "0.3333");
    assert.equal(workOut("L / N", 4), "0.6667");
    assert.equal(workOut("0.00001", 4), "0");
  });
});

describe("what is refused", () => {
  test("anything that is not numbers, parameters, + - * /, brackets and ceil", () => {
    for (const text of [
      "",
      "   ",
      "L +",
      "* L",
      "+L",
      "L L",
      "2L",
      "(L",
      "L)",
      "()",
      "ceil",
      "ceil L",
      "ceil()",
      "floor(L)",
      "L(2)",
      "0,3 + L",
      "1.2.3",
      "1e3 * L",
      "L ^ 2",
      "L ** 2",
      "L % 2",
      "L > 1",
      "L > 1 ? 1 : 0",
      "L; L",
      "L\n+\u0000",
      "'L'",
      "L.length",
      "Ł + 1",
      "_L"
    ]) {
      assert.equal(parseFormula(text), null, JSON.stringify(text));
    }
  });

  test("one longer than the limit", () => {
    const long = `L${"+1".repeat(MAX_FORMULA_LENGTH / 2)}`;
    assert.equal(parseFormula(long), null);
    assert.ok(parseFormula(long.slice(0, MAX_FORMULA_LENGTH - 1)));
    // The deepest nesting that fits is still read.
    const deep = `${"(".repeat(99)}L${")".repeat(99)}`;
    assert.equal(workOut(deep), "2");
  });

  for (const [text, code] of [
    ["L + M", "formula-symbol-unknown"],
    // Upper and lower case are two parameters.
    ["l", "formula-symbol-unknown"],
    ["1 / zero", "formula-division-by-zero"],
    ["1 / (L - 2)", "formula-division-by-zero"],
    ["1 - L", "formula-result-negative"],
    ["ceil(-1.5)", "formula-result-negative"],
    [`${Array(20).fill("999999999").join("*")}`, "formula-result-too-large"]
  ] as const) {
    test(`${text.slice(0, 20)}: ${code}`, () => assert.throws(() => workOut(text), new Error(code)));
  }

  test("a formula is read, never run as code", () => {
    const target = globalThis as { oso826?: boolean };
    for (const text of ["globalThis.oso826 = true", "constructor(1)", "(() => { oso826 = true })()", "`${L}`"]) {
      assert.equal(parseFormula(text), null, text);
    }
    assert.equal(target.oso826, undefined);
    // Names an object carries are parameters nobody has, not the object's own.
    for (const text of ["constructor", "toString", "hasOwnProperty"]) {
      assert.throws(() => workOut(text), new Error("formula-symbol-unknown"));
    }
  });
});

test("the parameters a formula uses, each once", () => {
  assert.deepEqual([...formulaSymbols(parseFormula("ceil((L + N) / L) - -short + 2")!)], ["L", "N", "short"]);
});

test("what a parameter may be called", () => {
  for (const symbol of ["L", "len_2", "a".repeat(20)]) assert.ok(isParameterSymbol(symbol), symbol);
  for (const symbol of ["", "2L", "_L", "L m", "L-1", "Ł", "ceil", "Ceil", "a".repeat(21), "L\n"]) {
    assert.ok(!isParameterSymbol(symbol), JSON.stringify(symbol));
  }
});
