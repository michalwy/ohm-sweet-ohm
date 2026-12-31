import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { createElement } from "react";

import { renderDetailTab } from "./renderDetailTab";

import { DetailedRefusal, describeParameterProblem, describeRefusal } from "@/app/parameter-problems";
import { ParameterValueFields } from "@/app/parameter-value-fields";
import {
  checkParameterValue,
  comparePlainDecimals,
  defaultNumbers,
  describeBuild,
  describeParameterLimits,
  readTypedValues,
  typedFromShown
} from "@/lib/designParameterValues";

/** The values a build, an analysis and a new variant send (#828). */

const length = { id: "p-l", name: "Length", symbol: "L", unit: "m", attributeId: null, attribute: null, defaultValue: "1", minValue: "0.1", maxValue: "10", allowedValues: [] };
const wires = { id: "p-n", name: "Wires", symbol: "N", unit: null, attributeId: null, attribute: null, defaultValue: "2", minValue: null, maxValue: null, allowedValues: ["2", "3"] };

describe("what is sent", () => {
  test("nothing for a design without parameters, whatever was typed for the one before", () => {
    assert.deepEqual(readTypedValues([], { L: "2" }), { values: undefined, refused: {} });
  });

  test("for one with a parameter or several, every value as it is shown", () => {
    assert.deepEqual(readTypedValues([length], {}), { values: { L: "1" }, refused: {} });
    assert.deepEqual(readTypedValues([length, wires], { L: " 2.50 ", X: "9" }), { values: { L: "2.50", N: "2" }, refused: {} });
  });

  test("not a value that its parameter does not take", () => {
    const { refused } = readTypedValues([length, wires], { L: "11", N: "" });
    assert.deepEqual(refused, {
      L: { code: "parameter-value-not-allowed", details: { symbol: "L", value: "11", min: "0.1", max: "10" } },
      N: { code: "invalid-parameter-value", details: { symbol: "N" } }
    });
  });

  test("a variant's values, as the shortage analysis names them", () => {
    assert.deepEqual(typedFromShown(["L=2", "N=3"]), { L: "2", N: "3" });
    assert.deepEqual(readTypedValues([length, wires], typedFromShown(["L=2", "N=3"])).values, { L: "2", N: "3" });
    assert.deepEqual(typedFromShown([]), {});
  });
});

test("what a parameter takes, exactly", () => {
  const takes = (parameter: Parameters<typeof checkParameterValue>[0], text: string) => checkParameterValue(parameter, text) === null;
  for (const text of ["0.1", "0.10", "10", " 5 "]) assert.ok(takes(length, text), text);
  for (const text of ["0.0999999999999999999", "10.0000000000000000001", "-1", "1,5", "1e1", ""]) assert.ok(!takes(length, text), text);
  assert.ok(takes(wires, "3.0"));
  assert.ok(!takes(wires, "2.5"));
  assert.ok(takes({ ...length, minValue: null, maxValue: null }, "-3"));
  assert.ok(comparePlainDecimals("0.3", "0.30") === 0 && comparePlainDecimals("-1", "0.5") < 0 && comparePlainDecimals("2", "0.5") > 0);
});

describe("a parameter with the values of an attribute (#829)", () => {
  const resistance = {
    ...length,
    symbol: "R",
    unit: "Ω",
    attributeId: "attr-r",
    attribute: {
      id: "attr-r",
      name: "Resistance",
      type: "QUANTITY" as const,
      baseUnitSymbol: "Ω",
      displayUnitSymbol: null,
      choiceOptions: []
    },
    defaultValue: "4.7 kΩ",
    minValue: "100 Ω",
    maxValue: "10 kΩ"
  };
  const colour = {
    ...wires,
    symbol: "C",
    attributeId: "attr-c",
    attribute: {
      id: "attr-c",
      name: "Colour",
      type: "CHOICE" as const,
      baseUnitSymbol: null,
      displayUnitSymbol: null,
      choiceOptions: [{ id: "o-1", label: "red" }, { id: "o-2", label: "black" }]
    },
    defaultValue: "red",
    allowedValues: ["red", "black"]
  };

  test("a quantity is read as the attribute's are, and one without a unit is in the base unit", () => {
    for (const text of ["4.7 kΩ", "4700", "0.0047 MΩ", "100", "10k"]) assert.equal(checkParameterValue(resistance, text), null, text);
    assert.deepEqual(checkParameterValue(resistance, "22 kΩ"), {
      code: "parameter-value-not-allowed",
      details: { symbol: "R", value: "22 kΩ", min: "100 Ω", max: "10 kΩ" }
    });
    const refusal = checkParameterValue(resistance, "2 V")!;
    assert.equal(describeParameterProblem(refusal.code, refusal.details), "Enter R as a quantity in Ω, for example 1.5 Ω.");
  });

  test("a choice takes its options, in whatever case", () => {
    assert.equal(checkParameterValue(colour, " Black "), null);
    const refusal = checkParameterValue(colour, "green")!;
    assert.equal(describeParameterProblem(refusal.code, refusal.details), "C takes one of these: red, black.");
  });

  test("a formula counts a quantity in its base unit, and knows no choice", () => {
    assert.deepEqual([...defaultNumbers([length, resistance, colour])], [["L", "1"], ["R", "4700"]]);
  });

  test("the fields: the options to choose from, and a quantity with its unit", () => {
    const html = renderDetailTab(
      createElement(ParameterValueFields, { parameters: [resistance, colour], typed: {}, idPrefix: "build", onChange: () => {} })
    );
    assert.match(html, /Length R \(Ω\).*100 Ω–10 kΩ.*<input id="build-R"[^>]*inputMode="text"[^>]*value="4\.7 kΩ"/);
    assert.match(html, /<select id="build-C".*<option value="red" selected="">red<\/option><option value="black">/);
  });
});

test("limits in short, and a build's name with its values", () => {
  assert.equal(describeParameterLimits(length), "0.1–10");
  assert.equal(describeParameterLimits({ ...length, maxValue: null }), "≥ 0.1");
  assert.equal(describeParameterLimits({ ...length, minValue: null }), "≤ 10");
  assert.equal(describeParameterLimits(wires), "2, 3");
  assert.equal(describeParameterLimits({ ...length, minValue: null, maxValue: null }), "");
  const build = { designName: "Cord", revisionNumber: 1, targetQuantity: 5 };
  assert.equal(describeBuild({ ...build, parameterValues: ["L=2", "N=3"] }), "Cord L=2 N=3 r1 ×5");
  assert.equal(describeBuild({ ...build, parameterValues: [] }), "Cord r1 ×5");
});

describe("the refusals in words", () => {
  const cases: Array<[string, Record<string, string>, string]> = [
    ["invalid-parameter-value", { symbol: "L" }, "Enter L as a number, for example 1.5."],
    ["invalid-parameter-value", { symbol: "R", unit: "Ω" }, "Enter R as a quantity in Ω, for example 1.5 Ω."],
    ["parameter-value-not-allowed", { symbol: "L", value: "0", min: "0.1", max: "10" }, "L goes from 0.1 to 10."],
    ["parameter-value-not-allowed", { symbol: "L", value: "0", min: "0.1" }, "L is 0.1 or more."],
    ["parameter-value-not-allowed", { symbol: "L", value: "11", max: "10" }, "L is 10 or less."],
    ["parameter-value-not-allowed", { symbol: "N", value: "4", allowed: "2, 3" }, "N takes one of these: 2, 3."],
    ["parameter-not-found", { symbol: "L" }, "This design has no parameter L any more. Reload the page."],
    ["formula-result-negative", { lineItemId: "x", designators: "W1" }, "W1: the formula gives less than zero for these values."],
    ["formula-division-by-zero", { lineItemId: "x", designators: "W1" }, "W1: the formula divides by zero for these values."],
    ["formula-result-too-large", { lineItemId: "x", designators: "W1" }, "W1: the formula gives too large a number for these values."],
    ["fractional-quantity-not-allowed", { designators: "P1" }, "P1: these values need a fraction of a part that is not divisible."]
  ];
  for (const [code, details, text] of cases) {
    test(text, () => {
      assert.equal(describeParameterProblem(code, details), text);
      assert.equal(describeRefusal(new DetailedRefusal(code, details)), text);
    });
  }

  test("another refusal, or one that does not say what it is about, is left to the page", () => {
    assert.equal(describeParameterProblem("fractional-quantity-not-allowed"), undefined);
    assert.equal(describeParameterProblem("stock-reserved-by-build", { part: "X" }), undefined);
    assert.equal(describeRefusal(new Error("invalid-parameter-value")), undefined);
  });
});

test("the fields of New build: the default, what was typed, and what is wrong over it", () => {
  const html = (typed: Record<string, string>, parameters = [length, wires]) =>
    renderDetailTab(createElement(ParameterValueFields, { parameters, typed, idPrefix: "build", onChange: () => {} }));
  assert.match(html({}), /for="build-L">Length L \(m\).*0\.1–10.*<input id="build-L"[^>]*value="1".*<select id="build-N"/);
  assert.match(html({ L: "x" }), /Enter L as a number.*aria-invalid="true"/);
  // A variant keeps its values when the list changes.
  assert.match(html({ N: "5" }), /N takes one of these: 2, 3\..*<option value="5" selected="">5<\/option><option value="2">/);
  assert.equal(html({}, []), "");
});
