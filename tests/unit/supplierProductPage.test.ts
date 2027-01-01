import assert from "node:assert/strict";
import { test } from "node:test";

import { supplierProductPage } from "@/lib/supplierProductPage";

const page = (source: "MANUAL" | "DIGIKEY" | "TME", supplierSku: string | null, supplierName = "Somebody") =>
  supplierProductPage({ source, supplierName, supplierSku });

test("TME: the product's page, its slashes written as TME writes them", () => {
  assert.equal(page("TME", "NE555P"), "https://www.tme.eu/pl/details/ne555p/");
  assert.equal(page("TME", " 1N5817-E3/54 "), "https://www.tme.eu/pl/details/1n5817-e3_54/");
  assert.equal(page("TME", "1.5KE400A-E3/54"), "https://www.tme.eu/pl/details/1.5ke400a-e3_54/");
});

test("TME: a symbol with any other character is searched for, and cannot change the address", () => {
  assert.equal(page("TME", "SMD0603-5K1-1%"), "https://www.tme.eu/pl/katalog/?search=SMD0603-5K1-1%25");
  assert.equal(page("TME", "A B&c=1#d"), "https://www.tme.eu/pl/katalog/?search=A%20B%26c%3D1%23d");
  assert.equal(page("TME", "../x"), "https://www.tme.eu/pl/katalog/?search=..%2Fx");
});

test("DigiKey: the search for its number", () => {
  assert.equal(
    page("DIGIKEY", "1N5817-E3/54GICT-ND"),
    "https://www.digikey.com/en/products/result?keywords=1N5817-E3%2F54GICT-ND"
  );
});

test("a price typed in by hand counts by its supplier's name; others and a missing number have no page", () => {
  assert.equal(page("MANUAL", "NE555P", "Tme"), "https://www.tme.eu/pl/details/ne555p/");
  assert.match(page("MANUAL", "296-1411-5-ND", "DigiKey") ?? "", /^https:\/\/www\.digikey\.com\//);
  assert.equal(page("MANUAL", "595-NE555P", "Mouser"), null);
  assert.equal(page("TME", null), null);
  assert.equal(page("DIGIKEY", "  "), null);
});
