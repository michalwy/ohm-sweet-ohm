import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { Prisma } from "../../src/generated/prisma/client";
import { amountFigures, grossUnitPrice, lineFigures, typedGrossUnitPrice } from "../../src/server/purchase-orders/itemPricing";

/** A gross amount comes back as it was typed, whatever the tax rate (#607). */

const decimal = (value: string | number) => new Prisma.Decimal(value);

describe("every gross amount from 0.01 to 100.00 comes back as typed (#607)", () => {
  for (const rate of ["0", "5", "8", "19", "23", "25.5", "99"]) {
    test(`at ${rate} %`, () => {
      const taxRate = decimal(rate);
      for (let cents = 1; cents <= 10_000; cents++) {
        const typed = decimal(cents).div(100);
        const { net, gross } = amountFigures("gross", typed, taxRate, null);
        assert.ok(gross.equals(typed), `${typed} total`);
        assert.ok(net.greaterThan(0) && net.lessThanOrEqualTo(gross), `${typed} net`);

        const line = lineFigures({ basis: "gross", unit: typed, lineTotal: null }, decimal(1), taxRate, null);
        assert.ok(typedGrossUnitPrice(line, taxRate)?.equals(typed), `${typed} unit price`);
        assert.ok(line.lineNetValue!.equals(net) && line.lineGrossValue!.equals(typed), `${typed} line`);
      }
    });
  }
});

describe("a gross unit price that is not the net one's (#607)", () => {
  test("is not used: the gross one is worked out", () => {
    const item = { unitPrice: decimal(2), unitGrossPrice: decimal("1.5") };
    assert.equal(typedGrossUnitPrice(item, decimal(23)), null);
    assert.equal(grossUnitPrice(item, decimal(23))?.toString(), "2.46");
    assert.equal(grossUnitPrice({ unitPrice: null, unitGrossPrice: decimal(1) }, decimal(23)), null);
  });

  test("a line total alone gives both unit prices, and a net one alone none", () => {
    const line = lineFigures({ basis: "gross", unit: null, lineTotal: decimal(10) }, decimal(3), decimal(23), decimal(4));
    assert.deepEqual(
      [line.unitPrice, line.unitGrossPrice, line.lineNetValue, line.lineGrossValue, line.lineNetValuePrimary, line.lineGrossValuePrimary].map(String),
      ["2.71", "3.3333", "8.13", "10", "32.52", "40"]
    );
    assert.equal(lineFigures({ basis: "net", unit: null, lineTotal: decimal(10) }, decimal(3), decimal(23), null).unitPrice, null);
  });
});
