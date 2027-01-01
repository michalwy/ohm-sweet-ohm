import assert from "node:assert/strict";
import { test } from "node:test";
import { createElement } from "react";

import { renderDetailTab, withoutListControls } from "./renderDetailTab";

import { SupplierPriceTable } from "@/app/supplier-price-table";
import type { PartSupplierPriceEntry } from "@/server/parts/supplierPrices";

function entry(id: string, currency: string): PartSupplierPriceEntry {
  return {
    id,
    supplierId: id,
    supplierName: `Supplier ${id}`,
    source: "MANUAL",
    currency,
    supplierSku: null,
    recordedAt: "2026-01-01T00:00:00.000Z",
    breaks: [
      { minQuantity: "1", unitPrice: "1.2000" },
      { minQuantity: "10", unitPrice: "0.6906" }
    ]
  };
}

function render(prices: PartSupplierPriceEntry[]) {
  return renderDetailTab(createElement(SupplierPriceTable, { prices, canWrite: false, onEdit: () => {} }));
}

const count = (html: string, text: string) => html.split(text).length - 1;

test("each break is a row of its own and one shared currency is named once, in the heading", () => {
  const html = render([entry("a", "PLN"), entry("b", "PLN")]);

  assert.match(html, /Price breaks \(PLN\)/);
  assert.equal(count(html, "PLN"), 1);
  assert.match(html, /<tr><td[^>]*>1\+<\/td><td[^>]*>1\.2000<\/td><\/tr><tr><td[^>]*>10\+<\/td><td[^>]*>0\.6906<\/td><\/tr>/);
});

test("different currencies are each named once, above that supplier's breaks", () => {
  const html = render([entry("a", "PLN"), entry("b", "EUR")]);

  assert.doesNotMatch(html, /Price breaks \(/);
  assert.equal(count(html, "PLN"), 1);
  assert.equal(count(html, "EUR"), 1);
});

test("a long list shows three breaks and offers the rest; hiding a single one is not worth it", () => {
  const withBreaks = (total: number) => ({
    ...entry("a", "PLN"),
    breaks: Array.from({ length: total }, (_, index) => ({ minQuantity: String(index + 1), unitPrice: "1.0000" }))
  });

  const long = render([withBreaks(10)]);
  assert.equal(count(long, "1.0000"), 3);
  assert.match(long, /<button aria-expanded="false"[^>]*>Show 7 more<\/button>/);

  const short = render([withBreaks(4)]);
  assert.equal(count(short, "1.0000"), 4);
  assert.doesNotMatch(withoutListControls(short), /<button/);

  assert.equal(count(render([withBreaks(5)]), "1.0000"), 3);
});

test("a DigiKey or TME number is a link that opens outside the app; another supplier's is plain text (#876)", () => {
  const html = render([
    { ...entry("a", "PLN"), source: "TME", supplierSku: "1N5817-E3/54" },
    { ...entry("b", "PLN"), supplierSku: "595-NE555P" }
  ]);

  assert.equal(count(html, "<a "), 1);
  assert.match(html, /<a [^>]*href="https:\/\/www\.tme\.eu\/pl\/details\/1n5817-e3_54\/"[^>]*>1N5817-E3\/54/);
  assert.match(html, /<a [^>]*rel="noopener noreferrer"[^>]*target="_blank"/);
  assert.match(html, /opens the supplier&#x27;s page in a new tab/);
  assert.match(html, /<span[^>]*>595-NE555P<\/span>/);
});
