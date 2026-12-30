import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { subtractPlainDecimals } from "../../src/lib/plainDecimal";
import {
  additionalCostToSave,
  effectiveTaxRate,
  inlineLineTotalChange,
  inlineUnitPriceChange,
  itemPriceFields,
  itemPricesToSave,
  lineTotalFor,
  oppositeAmount,
  outstandingQuantity,
  overDeliveredQuantity,
  readTypedAmount,
  unitPriceFor
} from "../../src/lib/purchaseOrderAmounts";

/** What the purchase order screen shows for an amount and sends for a typed one (#590 to #595). */

const gross = (orderTaxRate: string | null) => ({ grossMode: true, orderTaxRate });
const net = (orderTaxRate: string | null) => ({ grossMode: false, orderTaxRate });

function stored(over: Partial<Parameters<typeof itemPriceFields>[0]> = {}) {
  return { quantity: "2", unitPrice: "100", unitGrossPrice: "100.00", lineNetValue: "200.00", lineGrossValue: "200.00", taxRate: "0", ...over };
}

describe("the tax rate a line is priced with (#590)", () => {
  test("its own, else the order's, else 0; a rate of 0 is a rate", () => {
    assert.equal(effectiveTaxRate("8", "23"), 8);
    assert.equal(effectiveTaxRate("0", "23"), 0);
    assert.equal(effectiveTaxRate("", "23"), 23);
    assert.equal(effectiveTaxRate(null, "0"), 0);
    assert.equal(effectiveTaxRate(null, null), 0);
  });

  test("a rate being typed that is not a number is no rate", () => {
    assert.equal(effectiveTaxRate("7,5", "23"), null);
    assert.equal(effectiveTaxRate("x", "23"), null);
    assert.equal(effectiveTaxRate("-5", "23"), null);
  });

  test("the figure beside a typed amount uses it", () => {
    const format = (amount: number) => amount.toFixed(2);
    assert.equal(oppositeAmount("100", { grossMode: true, taxRate: 0, format }), "100.00");
    assert.equal(oppositeAmount("100", { grossMode: true, taxRate: 23, format }), "81.30");
    assert.equal(oppositeAmount("100", { grossMode: false, taxRate: 23, format }), "123.00");
    assert.equal(oppositeAmount("1,50", { grossMode: false, taxRate: 0, format }), "1.50");
    assert.equal(oppositeAmount("1,5x", { grossMode: false, taxRate: 0, format }), "");
    assert.equal(oppositeAmount("100", { grossMode: true, taxRate: null, format }), "");
  });
});

describe("a typed amount is read in full or refused (#591)", () => {
  test("a single decimal comma is a point", () => {
    assert.equal(readTypedAmount("1,50"), "1.50");
    assert.equal(readTypedAmount(" 1.50 "), "1.50");
    assert.equal(readTypedAmount(",5"), ".5");
  });

  const refused = ["", "1,5x", "1.5x", "1 000,50", "1 000", "1.234,50", "1,234.50", "1,234,50", "-1", "1e3", "NaN"];
  for (const typed of refused) {
    test(`"${typed}" is refused`, () => assert.equal(readTypedAmount(typed), null));
  }

  for (const order of [gross("23"), net("23")]) {
    const mode = order.grossMode ? "gross" : "net";

    test(`${mode} mode: the item dialog names the field it cannot read`, () => {
      const fields = { quantity: "10", unitPrice: "1.50", lineTotal: "15.00", taxRate: "" };
      for (const typed of ["1,5x", "1 000,50", "1.234,50"]) {
        assert.deepEqual(itemPricesToSave({ ...fields, unitPrice: typed }, order), { ok: false, field: "unitPrice" });
        assert.deepEqual(itemPricesToSave({ ...fields, unitPrice: "", lineTotal: typed }, order), { ok: false, field: "lineTotal" });
        assert.deepEqual(additionalCostToSave({ amount: typed, taxRate: "" }, order), { ok: false, field: "amount" });
      }
      assert.deepEqual(itemPricesToSave({ ...fields, taxRate: "7,5" }, order), { ok: false, field: "taxRate" });
      assert.deepEqual(additionalCostToSave({ amount: "1", taxRate: "7,5" }, order), { ok: false, field: "taxRate" });
      assert.deepEqual(additionalCostToSave({ amount: "0,00", taxRate: "" }, order), { ok: false, field: "amount" });
    });

    test(`${mode} mode: the inline cells refuse the same text`, () => {
      for (const typed of ["1,5x", "1 000,50", "1.234,50"]) {
        assert.deepEqual(inlineUnitPriceChange(typed, stored(), order), { kind: "invalid" });
        assert.deepEqual(inlineLineTotalChange(typed, stored(), order), { kind: "invalid" });
      }
    });
  }

  test("the other price follows the one typed, with a comma too, and is empty when it cannot", () => {
    assert.equal(lineTotalFor("10", "1,50"), "15.00");
    assert.equal(unitPriceFor("10", "15,00"), "1.50");
    assert.equal(lineTotalFor("10", "1,5x"), "");
    assert.equal(lineTotalFor("1,5", "2"), "");
    assert.equal(unitPriceFor("0", "15"), "");
  });

  test("an item without a price sends none", () => {
    assert.deepEqual(itemPricesToSave({ quantity: "1", unitPrice: "", lineTotal: "", taxRate: "" }, gross("23")), {
      ok: true,
      prices: { unitGrossPrice: null, lineGrossTotal: null }
    });
    assert.deepEqual(itemPricesToSave({ quantity: "1", unitPrice: "", lineTotal: "", taxRate: "" }, net("23")), {
      ok: true,
      prices: { unitPrice: null, lineNetTotal: null }
    });
  });
});

describe("a gross amount is sent as typed (#607)", () => {
  const fields = { quantity: "10", unitPrice: "1,50", lineTotal: "15.00", taxRate: "" };

  test("from the item dialog, the additional cost dialog and the inline cells", () => {
    assert.deepEqual(itemPricesToSave(fields, gross("23")), {
      ok: true,
      prices: { unitGrossPrice: "1.50", lineGrossTotal: "15.00" }
    });
    assert.deepEqual(additionalCostToSave({ amount: "15,00", taxRate: "" }, gross("23")), { ok: true, cost: { grossAmount: "15.00" } });
    assert.deepEqual(inlineUnitPriceChange("1,50", stored(), gross("23")), { kind: "save", prices: { unitGrossPrice: "1.50" } });
    assert.deepEqual(inlineLineTotalChange("15", stored(), gross("23")), { kind: "save", prices: { lineGrossTotal: "15" } });
  });

  test("in net mode the net one is", () => {
    assert.deepEqual(itemPricesToSave(fields, net("23")), { ok: true, prices: { unitPrice: "1.50", lineNetTotal: "15.00" } });
    assert.deepEqual(additionalCostToSave({ amount: "15,00", taxRate: "" }, net("23")), { ok: true, cost: { amount: "15.00" } });
  });

  test("an item opened and saved with its prices untouched keeps them, and sends the stored net ones along (#746)", () => {
    const item = stored({ quantity: "10", unitPrice: "1.2195", unitGrossPrice: "1.50", lineNetValue: "12.20", lineGrossValue: "15.00", taxRate: null });
    assert.deepEqual(itemPricesToSave(itemPriceFields(item, gross("23")), gross("23"), item), {
      ok: true,
      prices: { unitPrice: "1.2195", lineNetTotal: "12.20", keepPrice: "line" }
    });
  });
});

describe("an inline price cell left as it was opened saves nothing (#595)", () => {
  const cheap = stored({ quantity: "5000", unitPrice: "0.0003", unitGrossPrice: "0.0004", lineNetValue: "1.70", lineGrossValue: "2.09", taxRate: null });

  for (const order of [gross("23"), net("23")]) {
    test(`${order.grossMode ? "gross" : "net"} mode: the same value, however written, or an emptied cell`, () => {
      const shown = itemPriceFields(cheap, order);
      for (const same of [shown.unitPrice, ` ${shown.unitPrice.replace(".", ",")} `, `${shown.unitPrice}0`, ""]) {
        assert.deepEqual(inlineUnitPriceChange(same, cheap, order), { kind: "unchanged" });
      }
      for (const same of [shown.lineTotal, shown.lineTotal.replace(".", ","), ""]) {
        assert.deepEqual(inlineLineTotalChange(same, cheap, order), { kind: "unchanged" });
      }
    });
  }

  test("a new value is saved, and a new line total brings its unit price", () => {
    assert.deepEqual(inlineUnitPriceChange("0,001", cheap, net("23")), { kind: "save", prices: { unitPrice: "0.001" } });
    assert.deepEqual(inlineLineTotalChange("5", cheap, net("23")), {
      kind: "save",
      prices: { unitPrice: "0.0010000000", lineNetTotal: "5" }
    });
  });

  test("a first price on an item without one is saved", () => {
    const unpriced = stored({ unitPrice: null, unitGrossPrice: null, lineNetValue: null, lineGrossValue: null });
    assert.deepEqual(inlineUnitPriceChange("0", unpriced, net(null)), { kind: "save", prices: { unitPrice: "0" } });
    assert.deepEqual(inlineUnitPriceChange("", unpriced, net(null)), { kind: "unchanged" });
  });
});

describe("what is still to be received is exact (#593)", () => {
  const cases = [
    ["1", "0.9", "0.1"],
    ["5", "4.8", "0.2"],
    ["2.5", "2.3", "0.2"],
    ["1.1", "0.7", "0.4"],
    ["10", "0", "10"],
    ["100", "90", "10"],
    ["1", "0.99999999999999998", "0.00000000000000002"],
    ["3", "3", "0"],
    ["3", "4", "0"]
  ] as const;
  for (const [quantity, receivedQuantity, left] of cases) {
    test(`${quantity} ordered, ${receivedQuantity} received: ${left}`, () => {
      assert.equal(outstandingQuantity({ quantity, receivedQuantity }), left);
    });
  }

  test("an over-delivery is what goes beyond it", () => {
    assert.equal(overDeliveredQuantity("0.1", "0.1"), null);
    assert.equal(overDeliveredQuantity("0.3", "0.1"), "0.2");
    assert.equal(overDeliveredQuantity("0.05", "0.1"), null);
    assert.equal(overDeliveredQuantity("", "0.1"), null);
    assert.equal(overDeliveredQuantity("abc", "0.1"), null);
  });

  test("the difference of two plain decimals, negative ones included", () => {
    assert.equal(subtractPlainDecimals("0.7", "1.1"), "-0.4");
    assert.equal(subtractPlainDecimals("-1.5", "-.5"), "-1");
    assert.equal(subtractPlainDecimals("5.", "0.10"), "4.9");
    assert.throws(() => subtractPlainDecimals("1,5", "1"));
  });
});
