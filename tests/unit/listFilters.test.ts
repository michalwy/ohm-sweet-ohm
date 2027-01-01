import "./withoutServerActions";

import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import {
  isAmongRecords,
  openFilters,
  writeFiltersToAddress,
  writeRememberedFilters,
  type FilterValues
} from "@/app/filter-values";
import { FilterBar } from "@/app/list-filter-bar";
import type { FilterDefinition } from "@/app/list-filter-config";
import { readFilterChoices, toFilterList, writeFilterChoices } from "@/lib/filterChoices";

const STATUSES = ["DRAFT", "ORDERED", "RECEIVED"] as const;
const options = (ids: readonly string[]) => ids.map((id) => ({ id, label: id.toLowerCase() }));

/** A list like the purchase orders: a search, several statuses, one category, and a supplier read by its own query. */
function orderFilters(suppliers?: string[]): FilterDefinition[] {
  return [
    { id: "search", label: "Search", type: "text", urlParam: "q", isRemembered: false, alwaysVisible: true },
    { id: "status", label: "Status", type: "multi-choice", urlParam: "status", choiceOptions: options(STATUSES) },
    { id: "category", label: "Category", type: "choice", urlParam: "category", choiceOptions: options(["c1"]) },
    {
      id: "supplier",
      label: "Supplier",
      type: "supplier",
      urlParam: "supplier",
      isKnownValue: (value) => isAmongRecords(suppliers, suppliers === undefined, (id) => id === value),
      renderControl: ({ value }) => `supplier:${value}`
    }
  ];
}

const inUse = (values: FilterValues) => Object.fromEntries(Object.entries(values).filter(([, value]) => value));

describe("a filter that takes several choices (#881)", () => {
  test("reads one choice as before, and several in the order of the list", () => {
    assert.deepEqual(readFilterChoices("ORDERED", STATUSES), ["ORDERED"]);
    assert.deepEqual(readFilterChoices("RECEIVED,DRAFT", STATUSES), ["DRAFT", "RECEIVED"]);
  });

  test("nothing chosen is all, and so is a text that names no choice", () => {
    for (const value of ["", null, undefined, "all", "SENT"]) assert.deepEqual(readFilterChoices(value, STATUSES), [], String(value));
    assert.deepEqual(readFilterChoices("SENT,DRAFT", STATUSES), ["DRAFT"]);
  });

  test("a filter that starts with a choice writes nothing for it, and says when nothing is chosen", () => {
    for (const chosen of [[], ["DRAFT"], ["DRAFT", "ORDERED"], [...STATUSES]]) {
      for (const startsWith of [[], ["DRAFT"]]) {
        assert.deepEqual(readFilterChoices(writeFilterChoices(chosen, startsWith), STATUSES, startsWith as never), chosen);
      }
    }
    assert.equal(writeFilterChoices(["DRAFT"], ["DRAFT"]), "");
    assert.equal(writeFilterChoices([], ["DRAFT"]), "all");
    assert.equal(writeFilterChoices([]), "");
  });

  test("the server takes one value, as pages from before send it, or a list of them", () => {
    assert.deepEqual(toFilterList("DRAFT"), ["DRAFT"]);
    assert.deepEqual(toFilterList(["DRAFT", "ORDERED"]), ["DRAFT", "ORDERED"]);
    assert.deepEqual(toFilterList(null), []);
  });
});

describe("the filters a list is opened with (#882)", () => {
  const stored = JSON.stringify({ status: "DRAFT,ORDERED", category: "c1", supplier: "s1" });

  test("a bare address brings back what was used last, without the search", () => {
    const opened = openFilters(orderFilters(), "", JSON.stringify({ ...JSON.parse(stored), search: "old" }));

    assert.deepEqual(inUse(opened.values), { status: "DRAFT,ORDERED", category: "c1", supplier: "s1" });
    assert.equal(opened.hasForgotten, false);
  });

  test("an address with a filter, or with the record it opens, wins whole", () => {
    assert.deepEqual(inUse(openFilters(orderFilters(), "?status=RECEIVED", stored).values), { status: "RECEIVED" });
    assert.deepEqual(inUse(openFilters(orderFilters(), "?q=R1", stored).values), { search: "R1" });

    const record = openFilters(orderFilters(), "?order=o1", stored);
    assert.deepEqual([inUse(record.values), record.hasForgotten], [{}, false]);
  });

  test("filters that were cleared stay cleared, and nothing remembered or a damaged text is no filter", () => {
    const cleared = writeRememberedFilters(orderFilters(), { search: "R1", status: "", category: "", supplier: "" });
    assert.equal(cleared, "{}");
    for (const value of [cleared, null, "no JSON", "null", '{"status":5}']) {
      assert.deepEqual(inUse(openFilters(orderFilters(), "", value).values), {}, String(value));
    }
  });

  test("what no longer exists is dropped, and the rest is kept", () => {
    const opened = openFilters(orderFilters(["s2"]), "", JSON.stringify({ status: "DRAFT,SENT", category: "gone", supplier: "s1" }));
    assert.deepEqual([inUse(opened.values), opened.hasForgotten], [{ status: "DRAFT" }, true]);
  });

  test("a supplier is brought back while it is not known yet whether it still exists", () => {
    const filters = orderFilters();
    assert.deepEqual(openFilters(filters, "", stored).rememberedIds, ["status", "category", "supplier"]);

    assert.equal(isAmongRecords(undefined, true, () => true), undefined);
    assert.equal(isAmongRecords(["s2"], true, (id) => id === "s1"), undefined);
    // A read that failed gives no records either.
    assert.equal(isAmongRecords([] as string[], false, (id) => id === "s1"), undefined);
    assert.equal(isAmongRecords(["s2"], false, (id) => id === "s1"), false);
    assert.equal(isAmongRecords(["s1"], false, (id) => id === "s1"), true);
  });

  test("shopping lists start with Open, and remember that all were asked for", () => {
    const filters: FilterDefinition[] = [
      { id: "status", label: "Status", type: "multi-choice", urlParam: "status", choiceOptions: options(["open", "ordered"]), startChoices: ["open"] }
    ];
    const opened = (value: string) => openFilters(filters, "", JSON.stringify({ status: value })).values.status;

    assert.equal(opened("all"), "all");
    assert.equal(opened("open"), "");
    assert.equal(writeRememberedFilters(filters, { status: "all" }), '{"status":"all"}');
  });

  test("the address carries the filters in use and keeps everything else", () => {
    const address = writeFiltersToAddress("https://example.test/orders?order=o1&status=DRAFT", orderFilters(), { supplier: "s1" });
    assert.equal(address, "https://example.test/orders?order=o1&supplier=s1");
  });
});

describe("the filter bar", () => {
  function render(filterValues: FilterValues, filterVisibility: Record<string, boolean> = {}) {
    const filters = orderFilters();
    return renderToStaticMarkup(
      createElement(FilterBar, {
        filters,
        filterVisibility,
        filterOrder: filters.map(({ id }) => id),
        configurableFilters: [],
        setFilterVisible: () => {},
        setFilterOrder: () => {},
        filterValues,
        onFilterChange: () => {}
      })
    );
  }

  test("says every chosen status, and All when none is", () => {
    assert.match(render({ status: "DRAFT,ORDERED" }), />draft, ordered</);
    assert.match(render({}), />All</);
  });

  test("shows a filter in use that is hidden in Configure filters, so that the list is never filtered unseen", () => {
    const hidden = { supplier: false };
    assert.doesNotMatch(render({}, hidden), /supplier:/);
    assert.match(render({ supplier: "s1" }, hidden), /supplier:s1/);
  });

  test("marks the filters in use", () => {
    assert.equal(render({}).split("--color-accent").length, 1);
    assert.ok(render({ status: "DRAFT" }).includes("--color-accent"));
  });
});
