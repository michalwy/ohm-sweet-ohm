import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import { keysAsCopy } from "./renderDetailTab";

import { BomDialog, type BomDialogCopy } from "@/app/bom-dialog";
import { BomSpecEditor, type BomSpecEditorCopy } from "@/app/bom-spec-editor";
import { openLineSpec, type BomRecord } from "@/lib/bomForm";
import type { BomLineItemSummary } from "@/server/designs/bomLineItems";

const nested = ["lifecycleBadgeLabels", "lifecycleStatusLabels"];
const copy = keysAsCopy<BomDialogCopy>(nested);
const nothing = () => {};

const resistor = {
  id: "line-1",
  designators: "R1-R4",
  quantity: 4,
  quantityPerDesignator: "1",
  notes: "metal film",
  category: { id: "cat-r", name: "Resistors" },
  pinnedPart: null,
  matchers: [{ id: "m-1", attributeId: "attr-r", attributeName: "Resistance", operator: "GTE", parameter: null, displayValue: "10 kΩ" }],
  matchCount: 7
} as unknown as BomLineItemSummary;
const wire = {
  ...resistor,
  id: "line-2",
  designators: "W1, W2",
  quantity: 2,
  quantityPerDesignator: "0.5",
  category: null,
  pinnedPart: { id: "part-1", catalogNumber: "H05V-K", isArchived: true, lifecycleStatus: null },
  matchers: [],
  matchCount: 0
} as BomLineItemSummary;
const bom: BomRecord = { revision: { id: "rev-2", notes: "USB-C" }, parameters: [], lines: [resistor, wire] };

function render(element: React.ReactElement, stored: Array<[unknown[], unknown]> = []) {
  const client = new QueryClient();
  for (const [key, data] of stored) client.setQueryData(key, data);
  return renderToStaticMarkup(createElement(QueryClientProvider, { client }, element));
}

/** The dialog with the BOM it read, null when its revision is gone, or "unread" as it is before that. */
const dialogHtml = (stored: BomRecord | null | "unread") =>
  render(
    createElement(BomDialog, {
      copy,
      design: { id: "design-1", name: "Bench supply" },
      revision: { id: "rev-2", revisionNumber: 2 },
      workspaceSlug: "bench",
      getErrorMessage: (error) => error,
      onClose: nothing,
      onSaved: nothing
    }),
    stored === "unread" ? [] : [[["bom-line-items", "bench", "rev-2", "edit"], stored]]
  );

/** The names of every field that can be typed in, in the order of the page. */
const openFields = (html: string) =>
  [...html.matchAll(/<(?:input|textarea|select)([^>]*)>/g)].flatMap(([, attributes = ""]) => {
    const name = /aria-label="([^"]*)"/.exec(attributes)?.[1] ?? /\bid="(bom-[^"]*)"/.exec(attributes)?.[1];
    return name ? [name] : [];
  });

describe("BomDialog", () => {
  test("the revision's notes, and every line with its fields", () => {
    const html = dialogHtml(bom);
    assert.deepEqual(openFields(html), [
      "bom-revision-notes",
      "designators: R1-R4",
      "quantityPerDesignator: R1-R4",
      "lineNotes: R1-R4",
      "designators: W1, W2",
      "quantityPerDesignator: W1, W2",
      "lineNotes: W1, W2"
    ]);
    for (const control of [
      "addLine",
      "removeLine: R1-R4",
      "removeLine: W1, W2",
      "matchedBy Resistors, Resistance ≥ 10 kΩ: R1-R4",
      "matchedBy H05V-K: W1, W2"
    ]) {
      assert.ok(html.includes(control), control);
    }
    assert.match(html, /Resistance ≥ 10 kΩ.*>7<.*2 × 0\.5 = 1.*pinnedPartArchived/);
  });

  test("under a formula stands what it comes to at the defaults, or what is wrong with it (#828)", () => {
    const parameters = [
      { id: "p-1", name: "Length", symbol: "L", unit: "m", attributeId: null, attribute: null, defaultValue: "1", minValue: null, maxValue: null, allowedValues: [] }
    ];
    const html = (quantityPerDesignator: string) =>
      dialogHtml({ ...bom, parameters, lines: [{ ...wire, quantityPerDesignator }] })
        // The words are their own names here, without the places to fill in.
        .replaceAll("&quot;", '"');
    assert.match(html("L + 0.02"), /value="L \+ 0\.02".*>formulaResult<.*2 × \(L \+ 0\.02\) = 2\.04/);
    assert.match(html("L - 1"), />formulaLeavesOut</);
    assert.match(html("L * N"), />formulaSymbolUnknown<.*2 × \(L \* N\)</);
    assert.match(html("L - 2"), />formulaNegative</);
    assert.doesNotMatch(html("0.5"), /formula/);
  });

  test("nothing to save as it opens", () => {
    const html = dialogHtml(bom);
    assert.match(html, /<button[^>]*disabled=""[^>]*>save<\/button>/);
    assert.doesNotMatch(html, /changes? not saved/);
  });

  test("a BOM without lines can take one", () => {
    const html = dialogHtml({ ...bom, lines: [] });
    assert.match(html, /addLine.*noLinesToEdit/);
  });

  test("nothing to type in before the BOM is read, nor when its revision is gone", () => {
    for (const [stored, message] of [["unread", "Loading..."], [null, "loadError"]] as const) {
      const html = dialogHtml(stored);
      assert.ok(html.includes(message), message);
      assert.deepEqual(openFields(html), []);
    }
  });
});

describe("BomSpecEditor", () => {
  const attribute = (id: string, name: string, type: string, more = {}) => ({ id, name, type, choiceOptions: [], ...more });
  const attributes = [
    attribute("attr-r", "Resistance", "QUANTITY", { baseUnitSymbol: "Ω" }),
    attribute("attr-m", "Mounting", "CHOICE", { choiceOptions: [{ id: "o-1", label: "SMD" }, { id: "o-2", label: "THT" }] })
  ];
  type EditorProps = Parameters<typeof BomSpecEditor>[0];
  const editorHtml = (
    line: BomLineItemSummary,
    matches?: EditorProps["matches"],
    invalid: string[] = [],
    parameters: EditorProps["parameters"] = []
  ) =>
    render(
      createElement(BomSpecEditor, {
        copy: keysAsCopy<BomSpecEditorCopy>(),
        line: line.id,
        spec: openLineSpec(line),
        parameters,
        quantity: line.quantityPerDesignator,
        matches,
        invalidFields: new Set(invalid),
        workspaceSlug: "bench",
        onChange: nothing
      }),
      [[["bom-category-attributes", "bench", "cat-r"], attributes]]
    );

  test("a category's matchers, each with the operators and values of its attribute", () => {
    const mounting = { id: "m-2", attributeId: "attr-m", attributeName: "Mounting", operator: "NEQ", parameter: null, displayValue: "SMD" };
    const html = editorHtml({ ...resistor, matchers: [...resistor.matchers, mounting] } as BomLineItemSummary, undefined, ["matcher:m-2"]);
    assert.match(html, /aria-label="matcherOperator: Resistance"[^]*?≥[^]*?<\/select>/);
    assert.match(html, /placeholder="matcherValue \(Ω\)"[^>]*value="10 kΩ"/);
    const value = /<select[^>]*aria-label="matcherValue: Mounting"[^>]*>.*?<\/select>/.exec(html)?.[0] ?? "";
    assert.match(value, /aria-invalid="true"/);
    assert.match(value, /<option value="SMD" selected="">SMD<\/option><option value="THT">THT<\/option>/);
    assert.match(html, /addMatcher/);
  });

  test("a matcher can go by a parameter of its attribute, and the count is then one at the defaults (#829)", () => {
    const parameter = (symbol: string, attributeId: string | null) => ({
      id: symbol,
      name: "Load",
      symbol,
      unit: "Ω",
      attributeId,
      attribute: null,
      defaultValue: "4.7 kΩ",
      minValue: null,
      maxValue: null,
      allowedValues: []
    });
    const parameters = [parameter("R", "attr-r"), parameter("L", null)];
    const comparedWith = (html: string) => /<select[^>]*aria-label="matcherCompareWith: Resistance"[^>]*>.*?<\/select>/.exec(html)?.[0] ?? "";

    const fixed = editorHtml(resistor, undefined, [], parameters);
    assert.match(comparedWith(fixed), /<option value="" selected="">fixedValue<\/option><option value="R">parameterValue<\/option><\/select>/);
    assert.match(fixed, /aria-label="matcherValue: Resistance"/);
    assert.doesNotMatch(fixed, /matchesAtDefaults/);

    const matcher = { ...resistor.matchers[0]!, parameter: "R", displayValue: "4.7 kΩ" };
    const linked = editorHtml({ ...resistor, matchers: [matcher] }, undefined, [], parameters);
    assert.match(comparedWith(linked), /<option value="R" selected="">/);
    assert.doesNotMatch(linked, /aria-label="matcherValue: Resistance"/);
    assert.match(linked, /matchesAtDefaults/);
    assert.equal(comparedWith(editorHtml(resistor, undefined, [], [parameter("L", null)])), "");
  });

  test("a pinned part leaves the matchers out, and can be taken off", () => {
    const html = editorHtml(wire);
    assert.match(html, /value="H05V-K".*clearPinnedPart.*pinnedPartHint/);
    assert.doesNotMatch(html, /addMatcher/);
  });

  test("the parts that match now, or why none can be told", () => {
    const parts = [{ id: "p-1", catalogNumber: "CF-10K", manufacturerName: "Royalohm", description: null, divisible: false }];
    assert.match(editorHtml(resistor, { count: 21, parts, error: null }), /CF-10K.*Royalohm.*morePartsMatch/);
    assert.match(editorHtml(resistor, { count: 0, parts: [], error: null }), /noPartsMatch/);
    assert.match(editorHtml(resistor, { count: 0, parts: [], error: "invalid-quantity-unit" }), /matcherUnitInvalid/);
    assert.match(editorHtml({ ...resistor, category: null, matchers: [] }), /nothingToMatch/);
  });
});
