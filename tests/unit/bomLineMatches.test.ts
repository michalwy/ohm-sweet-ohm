import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { createElement } from "react";

import { keysAsCopy, renderDetailTab } from "./renderDetailTab";

import { MatchTable, useMatchListSettings, type BomLineMatchesCopy } from "@/app/bom-line-matches";
import { partLifecycleCopy } from "@/app/part-lifecycle-badge";
import { partsListColumnLabels } from "@/app/parts-list-column-labels";
import type { LineMatches } from "@/server/designs/lineMatches";
import type { AttributeColumn } from "@/server/parts/attributeMutations";

type Match = LineMatches["parts"][number];

const part = (catalogNumber: string, quantity: string, change: Partial<Match> = {}): Match => ({
  id: `id-${catalogNumber}`,
  catalogNumber,
  manufacturerName: "ACME",
  description: catalogNumber === "R-1" ? "Metal film" : null,
  divisible: false,
  unitSymbol: "pcs",
  available: { quantity, unitSymbol: "pcs" },
  stock: {
    currentStock: "250",
    reservedQuantity: "10",
    allocatedQuantity: "3",
    plannedQuantity: "77",
    onOrderQuantity: "0",
    inProductionQuantity: "5",
    balanceQuantity: "1000",
    avgNetCost: "0.0042",
    avgGrossCost: null
  },
  details: {
    valueDisplayValue: "10 kΩ",
    primaryCategoryPath: "Resistors / Film",
    secondaryCategoryPath: null,
    defaultLocationName: "Drawer 4",
    isAssembled: false,
    lifecycleStatus: "OBSOLETE",
    createdAt: "2026-12-01T10:00:00.000Z",
    attributeValues: [
      { attributeId: "a-1", displayValue: "1 %" },
      { attributeId: "a-2", displayValue: "Yes" }
    ]
  },
  ...change
});

const attributes: AttributeColumn[] = [
  { id: "a-1", name: "Tolerance", type: "QUANTITY" },
  { id: "a-2", name: "RoHS", type: "BOOLEAN" }
];

/** The list with the settings that the lines of a BOM share, as the BOM tab gives them; `isAll` turns every column on. */
function Matches({ isAll, ...props }: Omit<Parameters<typeof MatchTable>[0], "settings"> & { isAll: boolean }) {
  const settings = useMatchListSettings(props.copy, props.attributes);
  const columnVisibility = isAll ? {} : settings.columnVisibility;
  return createElement(MatchTable, { ...props, settings: { ...settings, columnVisibility } });
}

function html(matches: LineMatches, isAll = false) {
  const copy: BomLineMatchesCopy = {
    ...keysAsCopy<BomLineMatchesCopy>(),
    ...partLifecycleCopy,
    matchColumns: partsListColumnLabels,
    moreLineMatches: "more: {count}"
  };
  const texts = new Proxy(copy, { get: (target, key) => (key in target ? Reflect.get(target, key) : key) });
  return renderDetailTab(
    createElement(Matches, { attributes, copy: texts, isAll, matches, workspaceSlug: "bench", onShowMore: () => {} })
  );
}

/** The headings in their order. */
const headings = (shown: string) =>
  [...shown.matchAll(/<th\b[^>]*>(.*?)<\/th>/g)].map(([, heading = ""]) => heading.replace(/<[^>]*>/g, "")).filter(Boolean);

const FIRST = ["Catalog number", "Available", "On order", "Planned", "Manufacturer", "Description"];
const STOCK = ["Stock", "Reserved", "Allocated", "Avg. net cost", "Avg. gross cost", "In production", "Balance"];

describe("the parts that match a BOM line (#873, #886)", () => {
  test("each with what is available, on order and planned, and a link that opens it", () => {
    const shown = html({ count: 2, parts: [part("R-1", "240"), part("R-2", "0")] });
    assert.deepEqual(headings(shown), FIRST);
    assert.match(
      shown,
      /href="\/w\/bench\/parts\?selectedPartId=id-R-1&amp;pinnedId=id-R-1">R-1<\/a>[^]*Obsolete[^]*240 pcs[^]*no value[^]*77 pcs[^]*ACME[^]*Metal film/
    );
    assert.match(shown, /R-2<[^]*>0 pcs<[^]*no value/);
    assert.doesNotMatch(shown, /more:|250|10 kΩ/);
  });

  test("the other columns of the parts list and the attributes can be turned on", () => {
    const shown = html({ count: 1, parts: [part("R-1", "240")] }, true);
    assert.deepEqual(new Set(headings(shown)), new Set([...FIRST, ...STOCK, "Categories", "Value", "Source", "Default location", "Created", "Tolerance", "RoHS"]));
    for (const text of ["250 pcs", "10 pcs", "3 pcs", "5 pcs", "1000 pcs", "0.0042", "10 kΩ", "Resistors / Film", "Drawer 4", "1 %"]) {
      assert.ok(shown.includes(`>${text}<`), text);
    }
  });

  test("what the person may not read has no column", () => {
    const { plannedQuantity, avgNetCost } = part("R-1", "1").stock;
    const some = headings(
      html({ count: 1, parts: [part("R-1", "1", { available: null, stock: { plannedQuantity, avgNetCost } })] }, true)
    );
    assert.deepEqual(
      some.filter((heading) => ["Available", "On order", "Planned", ...STOCK].includes(heading)),
      ["Planned", "Avg. net cost"]
    );
    assert.ok(some.includes("Value"));

    const withoutParts = headings(html({ count: 1, parts: [part("R-1", "1", { stock: {}, details: null })] }, true));
    assert.deepEqual(withoutParts, ["Catalog number", "Available", "Manufacturer", "Description"]);
  });

  test("how many more there are", () => {
    assert.match(html({ count: 34, parts: [part("R-1", "1")] }), /<button[^>]*>more: 33</);
  });
});
