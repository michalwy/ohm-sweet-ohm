import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { keysAsCopy } from "./renderDetailTab";

import { describeBomProblem, describeFormulaProblem, type BomProblemCopy } from "@/app/bom-problems";
import {
  addBomLine,
  addMatcher,
  countDesignators,
  describeQuantity,
  describeSpec,
  formulaAtDefaults,
  isMatchCountCurrent,
  matcherField,
  openBomForm,
  parametersOfAttribute,
  placeBomRefusals,
  quantityPerUnit,
  readBomForm,
  readySpec,
  rebaseBomForm,
  removeMatcher,
  setLineField,
  setLineSpec,
  setMatcher,
  setMatcherAttribute,
  setSpecCategory,
  storedText,
  usesParameters,
  type BomForm,
  type BomRecord,
  type BomSpec
} from "@/lib/bomForm";
import { keepLine, problemsLeft, removeLine, type EditProblem } from "@/lib/recordEdit";
import type { BomLineItemSummary } from "@/server/designs/bomLineItems";

/** What the large BOM dialog makes of what is typed (#809). */

const resistors = { id: "cat-r", name: "Resistors" };
const pinned = (id: string) => ({ id, catalogNumber: `CAT-${id}`, isArchived: false, lifecycleStatus: null });
const resistance = { id: "m-1", attributeId: "attr-r", attributeName: "Resistance", attributeType: "QUANTITY", operator: "EQ", parameter: null, displayValue: "10 kΩ" } as const;
const line = (id: string, change: Partial<BomLineItemSummary> = {}): BomLineItemSummary => ({
  id,
  designators: "R1-R4",
  quantity: 4,
  quantityPerDesignator: "1",
  sortOrder: 0,
  notes: null,
  category: resistors,
  pinnedPart: null,
  matchers: [resistance],
  matchCount: 7,
  ...change
});
const wire = line("b", { designators: "W1", quantityPerDesignator: "0.5", category: null, matchers: [], pinnedPart: pinned("wire") });
const bom: BomRecord = { revision: { id: "rev-1", notes: "USB-C" }, parameters: [], lines: [line("a"), wire] };
const seen = {
  designators: "R1-R4",
  quantityPerDesignator: "1",
  notes: null,
  spec: { categoryId: "cat-r", pinnedPartId: null, matchers: [{ attributeId: "attr-r", operator: "EQ", value: "10 kΩ" }] }
};

const open = () => openBomForm(bom);
const lineOf = (form: BomForm, key: string) => form.lines.find((one) => one.key === key)!;
const specify = (form: BomForm, key: string, change: (spec: BomSpec) => BomSpec) =>
  setLineSpec(form, key, change(lineOf(form, key).spec));

describe("what a save sends", () => {
  test("nothing while nothing is changed, spaces and a value put back included", () => {
    let form = setLineField({ ...open(), notes: " USB-C " }, "a", "designators", " R1-R4 ");
    form = specify(form, "a", (spec) => setMatcher(setMatcher(spec, "m-1", { value: "1k" }), "m-1", { value: "10 kΩ" }));
    // A row without an attribute says nothing yet.
    form = specify(form, "a", addMatcher);
    form = { ...form, lines: keepLine(removeLine(form.lines, "b"), "b") };
    const { count, input, problems } = readBomForm(form);
    assert.equal(count, 0);
    assert.deepEqual(problems, []);
    assert.deepEqual(input, { revision: { id: "rev-1" }, lines: { added: [], changed: [], removed: [] } });
  });

  test("only what was typed, beside what was seen", () => {
    let form = setLineField({ ...open(), notes: " " }, "a", "designators", "R1, R2 ");
    form = { ...form, lines: removeLine(form.lines, "b") };
    const { count, input, places } = readBomForm(form);
    assert.equal(count, 3);
    assert.deepEqual(input.revision, { id: "rev-1", change: { seen: { notes: "USB-C" }, set: { notes: null } } });
    assert.deepEqual(input.lines.changed, [{ id: "a", seen, set: { designators: "R1, R2" } }]);
    assert.deepEqual(input.lines.removed.map(({ id }) => id), ["b"]);
    assert.deepEqual(places.line, { added: [], changed: ["a"], removed: ["b"] });
  });

  test("what a line is matched by goes as one", () => {
    const form = specify(open(), "a", (spec) => setMatcher(spec, "m-1", { operator: "GTE" }));
    assert.deepEqual(readBomForm(form).input.lines.changed, [
      {
        id: "a",
        seen,
        set: { spec: { categoryId: "cat-r", pinnedPartId: null, matchers: [{ attributeId: "attr-r", operator: "GTE", rawValue: "10 kΩ" }] } }
      }
    ]);
  });

  test("a new line goes whole, and says what it needs", () => {
    const added = addBomLine(open());
    assert.deepEqual(readBomForm(added.form).problems, [
      { line: added.key, fields: ["designators"], code: "designators-required" }
    ]);
    let form = setLineField(added.form, added.key, "designators", "C1, C1");
    form = setLineField(form, added.key, "quantityPerDesignator", "");
    form = specify(form, added.key, (spec) =>
      setMatcherAttribute(addMatcher(setSpecCategory(spec, resistors)), "new-1", { id: "attr-r", name: "Resistance", type: "QUANTITY" })
    );
    assert.deepEqual(readBomForm(form).problems, [
      { line: added.key, fields: ["designators"], code: "duplicate-designator" },
      { line: added.key, fields: ["quantityPerDesignator"], code: "invalid-quantity-per-designator" },
      { line: added.key, fields: [matcherField("new-1")], code: "attribute-value-required" }
    ]);
    // Beside a pinned part a matcher does not count, filled in or not.
    form = setLineField(setLineField(form, added.key, "designators", "C1, C2"), added.key, "quantityPerDesignator", "2");
    form = specify(form, added.key, (spec) => ({ ...spec, pinnedPart: pinned("c") }));
    const { input, problems } = readBomForm(form);
    assert.deepEqual(problems, []);
    assert.deepEqual(input.lines.added, [
      { designators: "C1, C2", quantityPerDesignator: "2", notes: null, spec: { categoryId: "cat-r", pinnedPartId: "c", matchers: [] } }
    ]);
  });
});

describe("what a line is matched by", () => {
  const spec = () => lineOf(open(), "a").spec;

  test("another category starts without matchers, the same one keeps them", () => {
    assert.equal(setSpecCategory(spec(), { ...resistors }).matchers.length, 1);
    assert.deepEqual(setSpecCategory(spec(), null).matchers, []);
  });

  test("another attribute takes another value, and keeps the operator only where it fits", () => {
    const compared = setMatcher(spec(), "m-1", { operator: "LT" });
    const to = (type: "NUMBER" | "CHOICE") => setMatcherAttribute(compared, "m-1", { id: "other", name: "Other", type }).matchers[0]!;
    assert.deepEqual([to("NUMBER").operator, to("NUMBER").value], ["LT", ""]);
    assert.equal(to("CHOICE").operator, "EQ");
  });

  test("rows have names of their own, also after one is gone, and only those filled in are matched", () => {
    let current = addMatcher(addMatcher(spec()));
    const [, first, second] = current.matchers.map(({ key }) => key);
    current = addMatcher(removeMatcher(current, first!));
    assert.equal(new Set(current.matchers.map(({ key }) => key)).size, 3);
    assert.ok(current.matchers.some(({ key }) => key === second));
    assert.equal(readySpec(current).matchers.length, 1);
  });

  test("the count of matching parts stands until something it hangs on is changed", () => {
    assert.ok(isMatchCountCurrent(lineOf(setLineField(open(), "a", "designators", "R9"), "a")));
    assert.ok(!isMatchCountCurrent(lineOf(setLineField(open(), "a", "quantityPerDesignator", "0.5"), "a")));
    assert.ok(!isMatchCountCurrent(lineOf(specify(open(), "a", (now) => ({ ...now, pinnedPart: pinned("x") })), "a")));
    assert.ok(!isMatchCountCurrent(addBomLine(open()).form.lines.at(-1)!));
  });
});

test("how much of its part a line takes for one unit", () => {
  const take = (designators: string, quantityPerDesignator: string) =>
    quantityPerUnit({ text: { designators, quantityPerDesignator, notes: "" } });
  assert.equal(take("W1-W3", "0.1"), 0.3);
  assert.equal(take("W1-W3", "x"), null);
  assert.equal(take("", "1"), null);
  assert.equal(countDesignators("R1, R5-R10"), 7);
  assert.equal(countDesignators("R1, R1"), null);
});

const length = { id: "p-1", name: "Length", symbol: "L", unit: "m", attributeId: null, attribute: null, defaultValue: "1", minValue: "0.1", maxValue: null, allowedValues: [] };
const wires = { ...length, id: "p-2", name: "Wires", symbol: "N", unit: null, attributeId: null, attribute: null, defaultValue: "2", minValue: null };

test("a formula stays as it was written, is never a number, and only one that can be read is saved (#826)", () => {
  const formula = "ceil(L / 0.5) + 1";
  const stored = { ...bom, parameters: [length], lines: [line("a", { quantityPerDesignator: formula })] };
  // Another field of the line is changed: the formula is not among what is sent.
  const { input, problems } = readBomForm(setLineField(openBomForm(stored), "a", "notes", "red"));
  assert.deepEqual(problems, []);
  assert.deepEqual(input.lines.changed, [{ id: "a", seen: { ...seen, quantityPerDesignator: formula }, set: { notes: "red" } }]);

  const type = (typed: string) => readBomForm(setLineField(openBomForm({ ...bom, parameters: [length] }), "a", "quantityPerDesignator", typed));
  assert.deepEqual(type(" L + 0.02 ").input.lines.changed, [{ id: "a", seen, set: { quantityPerDesignator: "L + 0.02" } }]);
  for (const typed of ["L +", "0,3 + L", "min(L, 2)", "0", "-1"]) {
    assert.deepEqual(type(typed).problems.map(({ code }) => code), ["invalid-quantity-per-designator"], typed);
  }

  assert.equal(quantityPerUnit(openBomForm(stored).lines[0]!), null);
  assert.equal(describeQuantity(4, formula, [length]), `4 × (${formula}) = 12`);
  assert.equal(describeQuantity(4, formula, []), `4 × (${formula})`);
  assert.equal(describeQuantity(4, "0.5", [length]), "4 × 0.5");
});

test("what a formula comes to at the default values, or why to nothing (#828)", () => {
  const work = (typed: string) => formulaAtDefaults(typed, [length, wires]);
  assert.deepEqual(work("L + 0.02"), { quantity: "1.02", values: "L=1" });
  assert.deepEqual(work("N * L / 3"), { quantity: "0.666666667", values: "L=1, N=2" });
  assert.deepEqual(work("ceil(3 / 2)"), { quantity: "2", values: "" });
  assert.deepEqual(work("N - 2"), { quantity: "0", values: "N=2" });
  assert.deepEqual(work("L - 3"), { code: "formula-result-negative" });
  assert.deepEqual(work("1 / (L - 1)"), { code: "formula-division-by-zero" });
  assert.deepEqual(work("L + x"), { code: "formula-symbol-unknown", details: { symbol: "x" } });
  assert.deepEqual(work("L +"), { code: "invalid-quantity-per-designator" });
  for (const number of ["", " ", "2", "0", "-1"]) assert.equal(work(number), null, number);
});

test("a formula with a parameter that the design does not have is not sent; one without a result at the defaults is", () => {
  const type = (typed: string) =>
    readBomForm(setLineField(openBomForm({ ...bom, parameters: [length] }), "a", "quantityPerDesignator", typed));
  const [problem] = type("L * N").problems;
  assert.deepEqual(problem, {
    line: "a",
    fields: ["quantityPerDesignator"],
    code: "formula-symbol-unknown",
    details: { symbol: "N" }
  });
  const copy = { ...keysAsCopy<BomProblemCopy>(), formulaSymbolUnknown: "No parameter {symbol}.", quantityPerDesignatorInvalid: "Enter one." };
  assert.equal(describeBomProblem(problem!, { copy, form: null, getErrorMessage: (code) => code }), "No parameter N.");
  // The list of matching parts does not know which one it is.
  assert.equal(describeFormulaProblem({ code: "formula-symbol-unknown" }, copy), "Enter one.");

  const { input, problems } = type("L - 5");
  assert.deepEqual(problems, []);
  assert.deepEqual(input.lines.changed[0]?.set, { quantityPerDesignator: "L - 5" });
});

describe("a matcher that compares with a parameter (#829)", () => {
  const resistor = {
    ...length,
    id: "p-3",
    name: "Resistance",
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
    minValue: null
  };
  const stored = { ...bom, parameters: [length, resistor], lines: [line("a")] };
  const choose = (form: BomForm) => specify(form, "a", (spec) => setMatcher(spec, "m-1", { parameter: "R", value: "4.7 kΩ" }));

  test("only one with the values of its attribute is offered", () => {
    assert.deepEqual(parametersOfAttribute(stored.parameters, "attr-r"), [resistor]);
    assert.deepEqual(parametersOfAttribute(stored.parameters, "attr-m"), []);
    assert.deepEqual(parametersOfAttribute(stored.parameters, ""), []);
  });

  test("it sends the symbol in place of a value, says what it stands for, and another attribute takes it off", () => {
    const form = choose(openBomForm(stored));
    const { spec, text } = lineOf(form, "a");
    const { input, problems } = readBomForm(form);
    assert.deepEqual(problems, []);
    assert.deepEqual(input.lines.changed[0]?.set.spec?.matchers, [{ attributeId: "attr-r", operator: "EQ", rawValue: "", parameter: "R" }]);
    assert.equal(describeSpec(spec), "Resistors, Resistance = R (4.7 kΩ)");
    assert.ok(usesParameters(spec, text.quantityPerDesignator));
    assert.ok(!usesParameters({ ...spec, pinnedPart: pinned("x") }, "1"), "a pinned part goes by no matcher");
    const other = setMatcherAttribute(spec, "m-1", { id: "attr-m", name: "Mounting", type: "CHOICE" });
    assert.equal(other.matchers[0]!.parameter, null);
  });

  test("another default meanwhile is no change of the line; what was seen names the parameter", () => {
    const linked = { ...stored, lines: [line("a", { matchers: [{ ...resistance, parameter: "R", displayValue: "4.7 kΩ" }] })] };
    assert.equal(readBomForm(specify(openBomForm(linked), "a", (spec) => setMatcher(spec, "m-1", { value: "1 kΩ" }))).count, 0);
    const [changed] = readBomForm(specify(openBomForm(linked), "a", (spec) => setMatcher(spec, "m-1", { parameter: null }))).input.lines.changed;
    assert.deepEqual(changed?.seen.spec.matchers, [{ attributeId: "attr-r", operator: "EQ", value: "4.7 kΩ", parameter: "R" }]);
    assert.deepEqual(changed?.set.spec?.matchers, [{ attributeId: "attr-r", operator: "EQ", rawValue: "4.7 kΩ" }]);
  });

  test("a formula counts a quantity in its base unit, and a choice is no number", () => {
    assert.deepEqual(formulaAtDefaults("R / 1000", stored.parameters), { quantity: "4.7", values: "R=4.7 kΩ" });
    const colour = { ...resistor, symbol: "C", attribute: { ...resistor.attribute, type: "CHOICE" as const } };
    assert.deepEqual(formulaAtDefaults("C", [colour]), { code: "formula-symbol-unknown", details: { symbol: "C" } });
  });
});

describe("somebody else changed the BOM meanwhile", () => {
  const theirs: BomRecord = {
    revision: { id: "rev-1", notes: "theirs" },
    parameters: [],
    lines: [line("a", { designators: "R1-R9", matchers: [{ ...resistance, displayValue: "22 kΩ" }] }), line("c")]
  };
  function typed() {
    let form = setLineField(open(), "a", "designators", "R1");
    form = specify(form, "a", (spec) => setMatcher(spec, "m-1", { value: "33k" }));
    return setLineField(form, "b", "notes", "red");
  }

  test("what was typed stays, on the values of now; an edited line that is gone would be added again", () => {
    const form = rebaseBomForm(typed(), theirs);
    assert.equal(form.notes, "theirs");
    assert.deepEqual(
      form.lines.map(({ key, stored, text, spec }) => [key, stored !== null, text.designators, text.notes, spec.matchers[0]?.value]),
      [
        ["a", true, "R1", "", "33k"],
        ["c", true, "R1-R4", "", "10 kΩ"],
        ["b", false, "W1", "red", undefined]
      ]
    );
    const untouched = rebaseBomForm({ ...open(), notes: "mine" }, theirs);
    assert.equal(untouched.notes, "mine");
    assert.equal(untouched.lines[0]!.spec.matchers[0]!.value, "22 kΩ");
    assert.equal(untouched.lines.length, 2);
  });

  test("every refusal finds its line and says what is there now", () => {
    const copy = keysAsCopy<BomProblemCopy>();
    const sent = typed();
    const { places } = readBomForm(sent);
    const found = placeBomRefusals(
      [
        { on: "line", list: "changed", index: 0, fields: ["designators", "spec"], code: "changed-meanwhile" },
        { on: "line", list: "changed", index: 0, fields: ["matchers.0"], code: "invalid-quantity-unit" },
        { on: "line", list: "changed", index: 1, fields: [], code: "line-item-not-found" }
      ],
      sent,
      places
    );
    assert.deepEqual(found.map((problem) => [problem.line, problem.fields]), [
      ["a", ["designators", "spec"]],
      ["a", [matcherField("m-1")]],
      ["b", []]
    ]);
    const form = rebaseBomForm(sent, theirs);
    const say = (problem: EditProblem) => describeBomProblem(problem, { copy, form, getErrorMessage: (code) => `page: ${code}` });
    const left = problemsLeft(found, { lines: form.lines, storedText: (key, field) => storedText(form, key, field) }).map(say);
    assert.match(left[0]!, /now R1-R9/);
    assert.match(left[1]!, /now Resistors, Resistance = 22 kΩ/);
    assert.equal(left[2], "matcherUnitInvalid");
    assert.match(left[3]!, /Saving adds it again/);
    assert.equal(say({ line: null, fields: [], code: "database-unavailable" }), "page: database-unavailable");
  });
});
