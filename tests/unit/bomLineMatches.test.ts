import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { createElement } from "react";

import { keysAsCopy, renderDetailTab } from "./renderDetailTab";

import { MatchTable, type BomLineMatchesCopy } from "@/app/bom-line-matches";
import type { LineMatches } from "@/server/designs/lineMatches";

const part = (catalogNumber: string, quantity: string | null): LineMatches["parts"][number] => ({
  id: `id-${catalogNumber}`,
  catalogNumber,
  manufacturerName: "ACME",
  description: catalogNumber === "R-1" ? "Metal film" : null,
  divisible: false,
  available: quantity === null ? null : { quantity, unitSymbol: "pcs" }
});

function html(matches: LineMatches) {
  const copy = { ...keysAsCopy<BomLineMatchesCopy>(), moreLineMatches: "more: {count}" };
  const texts = new Proxy(copy, { get: (target, key) => (key in target ? Reflect.get(target, key) : key) }) as BomLineMatchesCopy;
  return renderDetailTab(createElement(MatchTable, { copy: texts, matches, workspaceSlug: "bench", onShowMore: () => {} }));
}

describe("the parts that match a BOM line (#873)", () => {
  test("each with what is available of it, and a link that opens it", () => {
    const shown = html({ count: 2, parts: [part("R-1", "240"), part("R-2", "0")] });
    assert.match(shown, /href="\/w\/bench\/parts\?selectedPartId=id-R-1&amp;pinnedId=id-R-1">R-1<\/a>[^]*240 pcs[^]*ACME[^]*Metal film/);
    assert.match(shown, /R-2<[^]*>0 pcs<[^]*no value/);
    assert.doesNotMatch(shown, /more:/);
  });

  test("without the stock there is no column for it", () => {
    const shown = html({ count: 1, parts: [part("R-1", null)] });
    assert.match(shown, /matchCatalogNumber[^]*R-1/);
    assert.doesNotMatch(shown, /matchAvailable|pcs/);
  });

  test("how many more there are", () => {
    assert.match(html({ count: 34, parts: [part("R-1", "1")] }), /<button[^>]*>more: 33</);
  });
});
