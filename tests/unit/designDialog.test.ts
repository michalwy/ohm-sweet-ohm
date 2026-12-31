import assert from "node:assert/strict";
import { test } from "node:test";

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import { keysAsCopy } from "./renderDetailTab";

import { DesignDialog, type DesignDialogCopy } from "@/app/design-dialog";
import type { DesignRecord } from "@/lib/designForm";
import type { ParameterAttribute } from "@/lib/designParameterValues";

/** The fields of a parameter in the design's dialog, which its attribute settles (#829). */

const colour: ParameterAttribute = {
  id: "attr-c",
  name: "Colour",
  type: "CHOICE",
  baseUnitSymbol: null,
  displayUnitSymbol: null,
  choiceOptions: [{ id: "o-1", label: "red" }, { id: "o-2", label: "black" }]
};
const resistance: ParameterAttribute = { ...colour, id: "attr-r", name: "Resistance", type: "QUANTITY", baseUnitSymbol: "Ω", choiceOptions: [] };
const length = {
  id: "p-1",
  name: "Length",
  symbol: "L",
  unit: "m",
  attributeId: null,
  attribute: null,
  defaultValue: "1",
  minValue: "0.1",
  maxValue: null,
  allowedValues: []
};
const design: DesignRecord = {
  id: "design-1",
  name: "Cord",
  description: null,
  outputPart: { id: "part-1", catalogNumber: "CORD-0001", currentStock: "0" },
  parameters: [
    length,
    { ...length, id: "p-2", name: "Shade", symbol: "C", unit: null, attributeId: "attr-c", attribute: colour, defaultValue: "red", minValue: null, allowedValues: ["red", "black"] },
    { ...length, id: "p-3", name: "Load", symbol: "R", unit: "Ω", attributeId: "attr-r", attribute: resistance, defaultValue: "4.7 kΩ", minValue: null }
  ]
};

function dialogHtml(attributes?: ParameterAttribute[]) {
  const client = new QueryClient();
  client.setQueryData(["design-detail", "bench", "design-1", "edit"], design);
  if (attributes) client.setQueryData(["parameter-attributes", "bench"], attributes);
  const copy: DesignDialogCopy = Object.assign(Object.create(keysAsCopy<DesignDialogCopy>(["parameterFields"])), {
    noAttribute: "none",
    everyOption: "every option"
  });
  const dialog = createElement(DesignDialog, {
    copy,
    design,
    workspaceSlug: "bench",
    getErrorMessage: (error) => error,
    onClose: () => {},
    onSaved: () => {}
  });
  return renderToStaticMarkup(createElement(QueryClientProvider, { client }, dialog));
}

const fieldsOf = (html: string, name: string) =>
  [...html.matchAll(new RegExp(`aria-label="([^":]+): ${name}"`, "g"))].map(([, label]) => label).filter((label) => label !== "removeParameter");

test("a number has every field; a choice takes one of its options and no limits; a quantity has the attribute's unit", () => {
  const html = dialogHtml([colour, resistance]);
  const all = ["name", "symbol", "attributeId", "unit", "defaultValue", "minValue", "maxValue", "allowedValues"];
  assert.deepEqual(fieldsOf(html, "Length"), all);
  assert.deepEqual(fieldsOf(html, "Shade"), ["name", "symbol", "attributeId", "defaultValue"]);
  assert.deepEqual(fieldsOf(html, "Load"), all.filter((field) => field !== "unit"));
  assert.match(html, /aria-label="attributeId: Length"[^>]*><option value="" selected="">none<\/option><option value="attr-c">Colour<\/option>/);
  assert.match(html, /<select[^>]*aria-label="defaultValue: Shade"[^>]*><option value="red" selected="">red<\/option><option value="black">/);
  assert.match(html, /every option/);
});

test("the attribute a parameter has is there before the list of them is read", () => {
  assert.match(dialogHtml(), /aria-label="attributeId: Shade"[^>]*>.*?<option value="attr-c" selected="">Colour<\/option>/);
});
