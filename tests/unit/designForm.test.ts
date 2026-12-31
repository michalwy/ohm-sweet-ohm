import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { keysAsCopy } from "./renderDetailTab";

import { describeDesignProblem, type DesignProblemCopy } from "@/app/design-problems";
import {
  addParameter,
  fillCatalogNumber,
  isParameterFieldOpen,
  newDesignForm,
  openDesignForm,
  readAllowedValues,
  readDesignForm,
  rebaseDesignForm,
  setDesignField,
  setParameterAttribute,
  setParameterField,
  storedText,
  type DesignForm,
  type DesignRecord,
  type ParameterField
} from "@/lib/designForm";
import type { ParameterAttribute } from "@/lib/designParameterValues";
import { keepLine, placeRefusals, problemsLeft, removeLine, type EditProblem } from "@/lib/recordEdit";

/** What the design's dialog makes of what is typed (#828). */

const seenLength = { name: "Length", symbol: "L", attributeId: null, unit: "m", defaultValue: "1", minValue: "0.1", maxValue: "10", allowedValues: [] };
const seenWires = { name: "Wires", symbol: "N", attributeId: null, unit: null, defaultValue: "2", minValue: null, maxValue: null, allowedValues: ["2", "3"] };
const length = { id: "p-l", ...seenLength, attribute: null };
const wires = { id: "p-n", ...seenWires, attribute: null };
const cord: DesignRecord = {
  id: "design-1",
  name: "Cord",
  description: null,
  outputPart: { id: "part-1", catalogNumber: "CORD-0001", currentStock: "0" },
  parameters: [length, wires]
};

const open = () => openDesignForm(cord);
const type = (form: DesignForm, key: string, texts: Partial<Record<ParameterField, string>>) =>
  Object.entries(texts).reduce((now, [field, value]) => setParameterField(now, key, field as ParameterField, value), form);
const add = (form: DesignForm, texts: Partial<Record<ParameterField, string>>) => {
  const added = addParameter(form);
  return type(added.form, added.key, texts);
};
const problemsOf = (form: DesignForm) =>
  readDesignForm(form).problems.map(({ line, fields, code }) => [line, fields.join(), code]);

describe("what a save sends", () => {
  test("nothing while nothing is changed", () => {
    let form = type(setDesignField(open(), "name", " Cord "), "p-n", { allowedValues: " 2, 3 " });
    form = { ...form, parameters: keepLine(removeLine(form.parameters, "p-l"), "p-l") };
    const { count, input, problems } = readDesignForm(form);
    assert.equal(count, 0);
    assert.deepEqual(problems, []);
    assert.deepEqual(input, { design: { id: "design-1" }, parameters: { added: [], changed: [], removed: [] } });
  });

  test("only what was typed, beside what was seen", () => {
    let form = setDesignField(open(), "description", " Mains ");
    form = type(form, "p-l", { defaultValue: "2", maxValue: " " });
    form = { ...form, parameters: removeLine(form.parameters, "p-n") };
    form = add(form, { name: "Colours", symbol: "C", defaultValue: "1", allowedValues: "1 2" });
    const { count, input, places, problems } = readDesignForm(form);
    assert.deepEqual(problems, []);
    assert.equal(count, 4);
    assert.deepEqual(input.design, {
      id: "design-1",
      change: { seen: { name: "Cord", description: null }, set: { description: "Mains" } }
    });
    assert.deepEqual(input.parameters, {
      added: [
        { name: "Colours", symbol: "C", attributeId: null, unit: null, defaultValue: "1", minValue: null, maxValue: null, allowedValues: ["1", "2"] }
      ],
      changed: [{ id: "p-l", seen: seenLength, set: { defaultValue: "2", maxValue: null } }],
      removed: [{ id: "p-n", seen: seenWires }]
    });
    assert.deepEqual(places, { parameter: { added: ["new-1"], changed: ["p-l"], removed: ["p-n"] } });
  });

  test("a new design with its parameters, and the catalog number unless another was typed", () => {
    const named = setDesignField(newDesignForm(), "name", "Cord");
    const numbered = fillCatalogNumber(named, "DESIGN-0007");
    assert.equal(readDesignForm(numbered).count, 1, "a suggested number is no change");
    assert.deepEqual(readDesignForm(numbered).input, {
      design: { create: { name: "Cord", description: null, catalogNumber: "DESIGN-0007" } },
      parameters: { added: [], changed: [], removed: [] }
    });
    const own = fillCatalogNumber(setDesignField(named, "catalogNumber", "CORD-1"), "DESIGN-0007");
    assert.equal(own.text.catalogNumber, "CORD-1");
    assert.deepEqual(problemsOf(newDesignForm()), [
      [null, "name", "name-required"],
      [null, "catalogNumber", "catalog-number-required"]
    ]);
  });

  test("a list of values, parted as people do", () => {
    assert.deepEqual(readAllowedValues("0.3, 0.5  1,"), ["0.3", "0.5", "1"]);
    // A decimal comma is read as one, and then refused, not as four numbers.
    assert.deepEqual(readAllowedValues("0,3; 0,5"), ["0,3", "0,5"]);
    assert.deepEqual(readAllowedValues(" "), []);
  });
});

describe("what is refused before it is sent", () => {
  const cases: Array<[string, Partial<Record<ParameterField, string>>, Array<[string, string]>]> = [
    ["nothing typed", { name: "", symbol: "", defaultValue: "" }, [
      ["name", "parameter-name-required"],
      ["symbol", "invalid-parameter-symbol"],
      ["defaultValue", "invalid-parameter-value"]
    ]],
    ["a function's name", { symbol: "ceil" }, [["symbol", "invalid-parameter-symbol"]]],
    ["no numbers", { defaultValue: "1,5", minValue: "x" }, [["defaultValue,minValue", "invalid-parameter-value"]]],
    ["no number in a list", { minValue: "", maxValue: "", allowedValues: "1;2,5" }, [["allowedValues", "invalid-parameter-value"]]],
    ["a range and a list", { maxValue: "", allowedValues: "1 2" }, [["minValue,allowedValues", "invalid-parameter-limits"]]],
    ["a range upside down", { minValue: "11" }, [["minValue,maxValue", "invalid-parameter-limits"]]],
    ["a default below the range", { defaultValue: "0.05" }, [["defaultValue", "parameter-value-not-allowed"]]],
    ["a default that is not in the list", { minValue: "", maxValue: "", allowedValues: "2 3" }, [["defaultValue", "parameter-value-not-allowed"]]]
  ];
  for (const [name, texts, expected] of cases) {
    test(name, () => assert.deepEqual(problemsOf(type(open(), "p-l", texts)), expected.map((problem) => ["p-l", ...problem])));
  }

  test("a symbol twice, unless the other one goes", () => {
    const twice = add(open(), { name: "More", symbol: "L", defaultValue: "1" });
    assert.deepEqual(problemsOf(twice), [["new-1", "symbol", "duplicate-parameter-symbol"]]);
    assert.deepEqual(problemsOf({ ...twice, parameters: removeLine(twice.parameters, "p-l") }), []);
    assert.deepEqual(problemsOf(type(type(open(), "p-l", { symbol: "N" }), "p-n", { symbol: "L" })), []);
  });

  test("equal numbers written in another way are the same", () => {
    assert.deepEqual(problemsOf(type(open(), "p-n", { defaultValue: "3.0" })), []);
  });
});

describe("a parameter with the values of an attribute (#829)", () => {
  const colour: ParameterAttribute = {
    id: "attr-c",
    name: "Colour",
    type: "CHOICE",
    baseUnitSymbol: null,
    displayUnitSymbol: null,
    choiceOptions: [{ id: "o-1", label: "red" }, { id: "o-2", label: "black" }]
  };
  const resistance: ParameterAttribute = {
    ...colour,
    id: "attr-r",
    name: "Resistance",
    type: "QUANTITY",
    baseUnitSymbol: "Ω",
    choiceOptions: []
  };
  const cable = {
    ...length,
    id: "p-c",
    name: "Cable colour",
    symbol: "C",
    unit: null,
    attributeId: "attr-c",
    attribute: colour,
    defaultValue: "red",
    minValue: null,
    maxValue: null,
    allowedValues: ["red", "black"]
  };
  const openCable = () => openDesignForm({ ...cord, parameters: [cable] });

  test("another option is a change like any other; the list of options is not one to type", () => {
    const form = openCable();
    assert.equal(readDesignForm(form).count, 0);
    assert.equal(form.parameters[0]!.text.allowedValues, "");
    const { input, problems } = readDesignForm(type(form, "p-c", { defaultValue: "black" }));
    assert.deepEqual(problems, []);
    const [changed] = input.parameters.changed;
    assert.deepEqual(changed?.set, { defaultValue: "black" });
    assert.deepEqual([changed?.seen.attributeId, changed?.seen.defaultValue, changed?.seen.allowedValues], ["attr-c", "red", ["red", "black"]]);
  });

  test("a number that becomes a choice loses its value, its limits and its unit, and an option has to be chosen", () => {
    const form = setParameterAttribute(open(), "p-l", colour);
    assert.deepEqual(problemsOf(form), [["p-l", "defaultValue", "parameter-choice-required"]]);
    assert.deepEqual(readDesignForm(type(form, "p-l", { defaultValue: "red" })).input.parameters.changed[0]?.set, {
      attributeId: "attr-c",
      unit: null,
      defaultValue: "red",
      minValue: null,
      maxValue: null
    });
    const [line] = form.parameters;
    assert.deepEqual(
      (["name", "unit", "defaultValue", "minValue", "maxValue", "allowedValues"] as const).filter((field) => !isParameterFieldOpen(line!, field)),
      ["unit", "minValue", "maxValue", "allowedValues"]
    );
  });

  test("a number that becomes a quantity keeps what was typed, in the attribute's unit", () => {
    let form = setParameterAttribute(open(), "p-l", resistance);
    assert.deepEqual(problemsOf(form), []);
    assert.deepEqual(readDesignForm(form).input.parameters.changed[0]?.set, { attributeId: "attr-r", unit: "Ω" });

    form = type(form, "p-l", { minValue: "100 Ω", maxValue: "10k", defaultValue: "4.7 kΩ" });
    assert.deepEqual(problemsOf(form), []);
    assert.deepEqual(problemsOf(type(form, "p-l", { maxValue: "0.05k" })), [["p-l", "minValue,maxValue", "invalid-parameter-limits"]]);
    assert.deepEqual(problemsOf(type(form, "p-l", { defaultValue: "11k" })), [["p-l", "defaultValue", "parameter-value-not-allowed"]]);
    const [unreadable] = readDesignForm(type(form, "p-l", { defaultValue: "4.7 V" })).problems;
    assert.deepEqual(unreadable, { line: "p-l", fields: ["defaultValue"], code: "invalid-parameter-value", details: { unit: "Ω" } });

    const listed = type(form, "p-l", { minValue: "", maxValue: "", allowedValues: "4.7 kΩ, 10 kΩ" });
    assert.deepEqual(readDesignForm(listed).input.parameters.changed[0]?.set.allowedValues, ["4.7 kΩ", "10 kΩ"]);
    assert.deepEqual(problemsOf(listed), []);
  });

  test("a choice that becomes a number starts without a value; the attribute it had can come back", () => {
    const unlinked = setParameterAttribute(openCable(), "p-c", null);
    assert.deepEqual(problemsOf(unlinked), [["p-c", "defaultValue", "invalid-parameter-value"]]);
    const back = type(setParameterAttribute(unlinked, "p-c", colour), "p-c", { defaultValue: "red" });
    assert.equal(readDesignForm(back).count, 0);
  });

  test("after somebody else's change, a link that was typed stays, and is named as it is stored", () => {
    const form = setParameterAttribute(open(), "p-l", resistance);
    const now = { ...cord, parameters: [{ ...length, name: "Cable", attributeId: "attr-c", attribute: colour }, wires] };
    const [line] = rebaseDesignForm(form, now).parameters;
    assert.deepEqual([line!.text.name, line!.attribute?.name], ["Cable", "Resistance"]);
    assert.deepEqual(storedText(rebaseDesignForm(form, now), "p-l", "attributeId"), { isChanged: true, stored: "Colour" });
    assert.equal(rebaseDesignForm(open(), now).parameters[0]!.attribute?.name, "Colour");
  });
});

describe("a refused save", () => {
  const copy: DesignProblemCopy = Object.assign(Object.create(keysAsCopy<DesignProblemCopy>()), {
    parameterInUse: "{designators} of revision {revision} uses it.",
    parameterHasVariants: "It tells {parts} apart."
  });
  const say = (problem: EditProblem, form: DesignForm | null = open()) =>
    describeDesignProblem(problem, { copy, form, getErrorMessage: (code) => `page:${code}` });

  test("says which formula or which variants stand in the way, at the parameter", () => {
    const form = { ...open(), parameters: removeLine(open().parameters, "p-l") };
    const { places } = readDesignForm(type(form, "p-n", { symbol: "M" }));
    const found = placeRefusals(
      [
        { on: "parameter", list: "removed", index: 0, fields: [], code: "parameter-in-use", details: { symbol: "L", designators: "W1", revision: "2" } },
        { on: "parameter", list: "changed", index: 0, fields: ["symbol"], code: "parameter-in-use", details: { symbol: "N", designators: "W2, W3", revision: "1" } },
        { on: "parameter", list: "removed", index: 0, fields: [], code: "parameter-has-variants", details: { symbol: "L", parts: "CORD-0001, CORD-0001 L=2" } }
      ],
      places
    );
    assert.deepEqual(
      found.map((problem) => [problem.line, problem.fields.join(), say(problem)]),
      [
        ["p-l", "", "W1 of revision 2 uses it."],
        ["p-n", "symbol", "W2, W3 of revision 1 uses it."],
        ["p-l", "", "It tells CORD-0001, CORD-0001 L=2 apart."]
      ]
    );
  });

  test("the other refusals in words", () => {
    const at = (code: string, details?: Record<string, string>): EditProblem => ({ line: "p-l", fields: ["defaultValue"], code, details });
    assert.equal(say(at("parameter-value-not-allowed", { symbol: "L", value: "20", min: "0.1", max: "10" })), "L goes from 0.1 to 10.");
    assert.equal(say(at("invalid-parameter-value", { symbol: "L" })), "parameterNotANumber");
    assert.equal(say(at("invalid-parameter-value", { symbol: "L", unit: "Ω" })), "parameterNotAQuantity");
    assert.equal(say(at("parameter-choice-required")), "parameterOptionRequired");
    assert.equal(say(at("attribute-not-found")), "attributeGone");
    assert.equal(say(at("parameter-attribute-type", { symbol: "L" })), "attributeTypeUnfit");
    assert.equal(say(at("invalid-parameter-limits")), "parameterLimitsInvalid");
    assert.equal(say(at("duplicate-parameter-symbol")), "parameterSymbolTwice");
    assert.equal(say({ line: null, fields: ["catalogNumber"], code: "catalog-number-taken" }), "page:catalog-number-taken");
    assert.match(say(at("changed-meanwhile")), /It is now 1;/);
  });

  test("what was typed stays, on the values of now", () => {
    const now: DesignRecord = { ...cord, name: "Mains cord", parameters: [{ ...length, name: "Cable", defaultValue: "3" }] };
    const typed = add(type(type(open(), "p-l", { defaultValue: "2" }), "p-n", { defaultValue: "3" }), { name: "New" });
    const form = rebaseDesignForm(typed, now);
    assert.equal(form.text.name, "Mains cord");
    const rows = form.parameters.map(({ key, text }) => [key, text.name, text.defaultValue]);
    assert.deepEqual(rows[0], ["p-l", "Cable", "2"]);
    assert.ok(rows.some(([, name]) => name === "New"));
    const changed = { line: "p-l", fields: ["name", "defaultValue"], code: "changed-meanwhile" };
    const left = problemsLeft([changed], { lines: form.parameters, storedText: (line, field) => storedText(form, line, field) });
    assert.deepEqual(left, [{ ...changed, fields: ["defaultValue"] }]);
  });
});
