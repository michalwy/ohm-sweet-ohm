import assert from "node:assert/strict";
import { test } from "node:test";

import { filterSearchOptions } from "@/app/search-select";

const options = [
  { id: "1", name: "Bench supply", detail: "DESIGN-0001" },
  { id: "2", name: "USB-C Power Module", detail: "DESIGN-0002" },
  { id: "3", name: "Ładowarka" }
];
const found = (query: string) => filterSearchOptions(options, query).map(({ id }) => id);

test("the searchable select finds by name and by detail, in whatever case and order of words (#856)", () => {
  assert.deepEqual(found(""), ["1", "2", "3"]);
  assert.deepEqual(found("  "), ["1", "2", "3"]);
  assert.deepEqual(found("power"), ["2"]);
  assert.deepEqual(found("module usb"), ["2"]);
  assert.deepEqual(found("design-0001"), ["1"]);
  assert.deepEqual(found("supply 0001"), ["1"]);
  assert.deepEqual(found("ŁADOW"), ["3"]);
  assert.deepEqual(found("supply 0002"), []);
});
