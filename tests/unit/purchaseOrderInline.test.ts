import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { describeOrderProblem } from "@/app/purchase-order-problems";
import { openOrderForm } from "@/lib/purchaseOrderForm";
import { canEditInline, inlineRefusalPlace, readInlineEdit, type InlinePlace } from "@/lib/purchaseOrderInline";
import { placeInlineRefusal } from "@/lib/recordEdit";
import type { OrderSaveRefusal } from "@/server/purchase-orders/purchaseOrderSave";

import { draft, part, states, type Order } from "./purchaseOrderFixtures";

const at = (field: Extract<InlinePlace, { item: string }>["field"], item = "item-1"): InlinePlace => ({ item, field });
const of = (field: Extract<InlinePlace, { item: null }>["field"]): InlinePlace => ({ item: null, field });
/** What is set, or what else the text does. */
function result(place: InlinePlace, typed: string, order: Order = draft) {
  const edit = readInlineEdit(order, place, typed);
  if (edit.kind === "refused") return edit.problem.code;
  if (edit.kind === "unchanged") return "unchanged";
  assert.ok("id" in edit.input.order);
  return edit.input.items?.changed?.[0]?.set ?? edit.input.order.change?.set;
}

describe("what a value typed in the preview saves", () => {
  test("only itself, beside what was seen", () => {
    const edit = readInlineEdit(draft, at("supplierSku"), " SKU-9 ");
    assert.ok(edit.kind === "save");
    assert.deepEqual(edit.input.order, { id: "order-1" });
    const [changed, ...others] = edit.input.items?.changed ?? [];
    assert.deepEqual([changed?.id, changed?.seen.supplierSku, changed?.set, others], ["item-1", "SKU-555", { supplierSku: "SKU-9" }, []]);

    assert.deepEqual(result(of("platform"), "eBay"), { platform: "eBay" });
    assert.deepEqual(result(of("supplierOrderNumber"), " "), { supplierOrderNumber: null });
    assert.deepEqual(result(of("notes"), "Two\nlines"), { notes: "Two\nlines" });
  });

  test("a quantity goes without the price, which stays for one piece", () => {
    assert.deepEqual(result(at("quantity"), "25"), { quantity: "25" });
    for (const typed of ["", "0", "-1", "many"]) assert.equal(result(at("quantity"), typed), "invalid-quantity", typed);
  });

  test("a price goes net or gross, as the order's prices are typed", () => {
    assert.deepEqual(result(at("unitPrice"), "2"), { unitGrossPrice: "2" });
    assert.deepEqual(result(at("lineTotal"), "30"), { lineGrossTotal: "30" });
    const net: Order = { ...draft, priceEntryMode: "net" };
    assert.deepEqual(result(at("unitPrice"), "2", net), { unitPrice: "2" });
    assert.deepEqual(result(at("lineTotal"), "30", net), { unitPrice: "1.5000000000", lineNetTotal: "30" });
    assert.equal(result(at("unitPrice"), "cheap"), "invalid-item-price");
  });

  test("the same value saves nothing, nor does an emptied price", () => {
    for (const [place, typed] of [
      [at("supplierSku"), "SKU-555 "],
      [at("quantity"), "20.0"],
      [at("unitPrice"), "1.350"],
      [at("unitPrice"), ""],
      [at("lineTotal"), "27"],
      [of("platform"), "Allegro"],
      [of("notes"), "Ask for one parcel."]
    ] as const) {
      assert.equal(result(place, typed), "unchanged", `${place.field} ${typed}`);
    }
    assert.equal(result(of("notes"), "", { ...draft, notes: null }), "unchanged");
  });

  test("an item that is gone is said to be", () => {
    assert.equal(result(at("quantity", "item-9"), "5"), "purchase-order-item-not-found");
  });
});

test("an item's values can be edited until anything arrived, the order's until it is cancelled", () => {
  const editable = Object.entries(states).map(([name, order]) => [name, canEditInline(order, "item"), canEditInline(order, "order")]);
  assert.deepEqual(editable, [
    ["draft", true, true],
    ["ordered", true, true],
    ["partlyReceived", false, true],
    ["received", false, true],
    ["closed", false, true],
    ["cancelled", false, false]
  ]);
});

describe("why it was refused", () => {
  const copy = new Proxy({} as Parameters<typeof describeOrderProblem>[1]["copy"], { get: (_, key) => String(key) });
  const say = (place: InlinePlace, refusal: Pick<OrderSaveRefusal, "code" | "fields">, order: Order = draft) =>
    describeOrderProblem(placeInlineRefusal(refusal, inlineRefusalPlace(place)), {
      copy,
      form: openOrderForm(order, "PLN"),
      getErrorMessage: (code) => `page: ${code}`
    });

  test("in the words of the field", () => {
    assert.equal(say(at("quantity"), { code: "fractional-quantity-not-allowed", fields: ["quantity"] }), "page: fractional-quantity-not-allowed");
    assert.equal(say(at("lineTotal"), { code: "invalid-unit-price", fields: ["unitPrice"] }), "lineTotalInvalid");
    assert.equal(say(at("quantity"), { code: "invalid-quantity", fields: ["quantity"] }), "quantityRequired");
  });

  test("somebody else's value of now, when it is this one; otherwise only that something changed", () => {
    const now: Order = { ...draft, items: [{ ...part, quantity: "30", lineGrossValue: "40.50" }] };
    const changed = (fields: string[]) => ({ code: "changed-meanwhile", fields });
    assert.match(say(at("quantity"), changed(["quantity"]), now), /It is now 30;/);
    assert.match(say(at("lineTotal"), changed(["quantity", "unitPrice"]), now), /It is now 40\.50;/);
    assert.doesNotMatch(say(at("unitPrice"), changed(["quantity"]), now), /It is now/);
  });
});
