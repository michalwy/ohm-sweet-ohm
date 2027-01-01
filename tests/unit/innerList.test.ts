import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { createElement } from "react";

import { renderDetailTab } from "./renderDetailTab";

import { InnerList, InnerListTable, type InnerListColumn, type InnerListSettings } from "@/app/inner-list";
import { getInnerListLayout, sortableNumber, sortInnerListRows } from "@/app/inner-list-layout";
import { readListConfiguration, type StoredListConfiguration } from "@/app/list-table-config";

type Row = { id: string; name: string; quantity: string | null; place: string };

const rows: Row[] = [
  { id: "1", name: "R10", quantity: "2", place: "Shelf" },
  { id: "2", name: "R2", quantity: null, place: "Drawer" },
  { id: "3", name: "R1", quantity: "10", place: "Drawer" }
];
const columns: InnerListColumn<Row>[] = [
  { id: "name", label: "Name", grows: true, defaultWidth: 200, sortBy: (row) => row.name, cell: (row) => row.name },
  {
    id: "quantity",
    label: "Quantity",
    align: "right",
    defaultWidth: 90,
    sortBy: (row) => sortableNumber(row.quantity),
    cell: (row) => row.quantity ?? "none"
  },
  { id: "place", label: "Place", cell: (row) => row.place }
];

const ids = (sorted: Row[]) => sorted.map(({ id }) => id).join("");
const sortedBy = (id: string, desc: boolean) => ids(sortInnerListRows(rows, columns, [{ id, desc }]));

describe("the rows of an inner list (#30)", () => {
  test("have their own order until a column sorts them, and numbers in a text count as numbers", () => {
    assert.equal(ids(sortInnerListRows(rows, columns, [])), "123");
    assert.equal(sortedBy("name", false), "321");
    assert.equal(sortedBy("name", true), "123");
  });

  test("with nothing to sort by are last, up and down", () => {
    assert.equal(sortedBy("quantity", false), "132");
    assert.equal(sortedBy("quantity", true), "312");
  });

  test("that are equal keep their own order, and a column that does not sort, or is gone, changes nothing", () => {
    const byPlace = [{ id: "place", sortBy: (row: Row) => row.place }];
    assert.equal(ids(sortInnerListRows(rows, byPlace, [{ id: "place", desc: false }])), "231");
    assert.equal(ids(sortInnerListRows(rows, byPlace, [{ id: "place", desc: true }])), "123");
    assert.equal(sortedBy("place", false), "123");
    assert.equal(sortedBy("gone", false), "123");
  });
});

describe("the widths of an inner list", () => {
  test("one column takes what is free until it has a width, and then the free width stands before the end", () => {
    assert.deepEqual(getInnerListLayout(columns, { quantity: 120 }, 44), {
      widths: [null, 120, 160],
      hasFiller: false,
      minWidth: 200 + 120 + 160 + 44
    });
    assert.deepEqual(getInnerListLayout(columns, { name: 300 }, 44), {
      widths: [300, 90, 160],
      hasFiller: true,
      minWidth: 300 + 90 + 160 + 44
    });
    assert.equal(getInnerListLayout([], {}, 44).hasFiller, true);
  });
});

describe("what is remembered of a list", () => {
  const defaults: StoredListConfiguration = {
    columnOrder: ["a", "b", "new"],
    columnVisibility: { a: true, b: true, new: true },
    columnSizing: { b: 90 },
    sorting: []
  };
  const read = (stored: object | string | null) =>
    readListConfiguration(stored === null || typeof stored === "string" ? stored : JSON.stringify(stored), defaults, []);

  test("is put on the columns it has now: a lost one is left out and a new one comes last", () => {
    assert.deepEqual(
      read({
        columnOrder: ["b", "lost", "a"],
        columnVisibility: { a: false, lost: true },
        columnSizing: { a: 210, lost: 50 },
        sorting: [{ id: "b", desc: true }]
      }),
      {
        columnOrder: ["b", "a", "new"],
        columnVisibility: { a: false, b: true, new: true },
        columnSizing: { a: 210, b: 90 },
        sorting: [{ id: "b", desc: true }]
      }
    );
    assert.deepEqual(read({ sorting: [{ id: "lost", desc: true }] }).sorting, []);
  });

  test("is the default when there is nothing, or nothing that can be read", () => {
    assert.deepEqual(read(null), defaults);
    assert.deepEqual(read("{"), defaults);
  });
});

describe("an inner list", () => {
  const list = { columns, rows, getRowKey: (row: Row) => row.id, label: "Parts" };
  const settings = (changed: Partial<InnerListSettings>) =>
    ({
      columnOrder: ["name", "quantity", "place"],
      columnVisibility: {},
      columnSizing: {},
      sorting: [],
      ...changed
    }) as InnerListSettings;
  const texts = (html: string, cell: "th" | "td") =>
    [...html.matchAll(new RegExp(`<${cell}(?: [^>]*)?>(.*?)</${cell}>`, "g"))].map(([, text = ""]) => text.replace(/<[^>]*>/g, ""));

  test("has every column, its own order, a button that sorts where one can, and one that chooses the columns", () => {
    const html = renderDetailTab(createElement(InnerList<Row>, { ...list, listKey: "test" }));
    assert.deepEqual(texts(html, "th"), ["Name", "Quantity", "Place", ""]);
    assert.deepEqual(texts(html, "td").filter(Boolean), ["R10", "2", "Shelf", "R2", "none", "Drawer", "R1", "10", "Drawer"]);
    assert.deepEqual(
      [...html.matchAll(/<button[^>]*?(?:aria-label="([^"]*)"[^>]*)?>(?:<span>(\w+)<)?/g)].map(([, label, text]) => label ?? text),
      ["Name", "Quantity", "Configure list: Parts"]
    );
  });

  test("is shown as it was set up: the order of the columns, those hidden, the widths and the sorting", () => {
    const html = renderDetailTab(
      createElement(InnerListTable<Row>, {
        ...list,
        settings: settings({
          columnOrder: ["quantity", "place", "name"],
          columnVisibility: { place: false },
          columnSizing: { quantity: 77 },
          sorting: [{ id: "quantity", desc: true }]
        })
      })
    );
    assert.deepEqual(texts(html, "th"), ["Quantity▼", "Name", ""]);
    assert.deepEqual(texts(html, "td").filter(Boolean), ["10", "R1", "2", "R10", "none", "R2"]);
    assert.match(html, /<colgroup><col style="width:77px"\/><col\/>/);
  });

  test("leaves out a column that this person or record does not have, also as what it is sorted by", () => {
    const html = renderDetailTab(
      createElement(InnerListTable<Row>, {
        ...list,
        columns: columns.map((column) => (column.id === "quantity" ? { ...column, isAbsent: true } : column)),
        settings: settings({ sorting: [{ id: "quantity", desc: false }] })
      })
    );
    assert.deepEqual(texts(html, "th"), ["Name", "Place", ""]);
    assert.deepEqual(texts(html, "td").filter(Boolean), ["R10", "Shelf", "R2", "Drawer", "R1", "Drawer"]);
  });
});
