import assert from "node:assert/strict";
import { test } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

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
  return renderToStaticMarkup(createElement(SupplierPriceTable, { prices, canWrite: false, onEdit: () => {} }));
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
