import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { QueryClient } from "@tanstack/react-query";
import { createElement, type ComponentProps } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import { draft, equipmentLine, freeText, otherParcel, parcel, part, states, type Order } from "./purchaseOrderFixtures";
import { keysAsCopy, renderDetailTab } from "./renderDetailTab";

import { LineEditRow, LineTextCell } from "@/app/line-edit-table";
import { PurchaseOrderDialog, type PurchaseOrderDialogCopy } from "@/app/purchase-order-dialog";
import { describeOrderProblem } from "@/app/purchase-order-problems";
import { openOrderForm, setOrderField, storedText } from "@/lib/purchaseOrderForm";
import { problemsLeft, type EditProblem } from "@/lib/recordEdit";

const copy = keysAsCopy<PurchaseOrderDialogCopy>(["multiAdd", "parcels"]);
const nothing = () => {};
type LineEditRowProps = ComponentProps<typeof LineEditRow>;

/** The dialog with the order it read; without one, as it is before that. Null: a new order. */
function dialogHtml(order: Order | null, isRead = true) {
  const client = new QueryClient();
  if (order === null) client.setQueryData(["next-order-number", "bench"], "PO-2026-007");
  else if (isRead) client.setQueryData(["purchase-order-detail", "bench", order.id, "edit"], order);
  return renderDetailTab(
    createElement(PurchaseOrderDialog, {
      copy,
      order,
      defaults: { primaryCurrency: "PLN", priceEntryMode: "net", taxRate: "23" },
      state: order?.status,
      workspaceSlug: "bench",
      getErrorMessage: (error) => error,
      onClose: nothing,
      onRateRequired: nothing,
      onSaved: nothing
    }),
    client
  );
}

/** The id or name of every field that can be typed in, in the order of the page. */
const openFields = (html: string) =>
  [...html.matchAll(/<(?:input|select|textarea)([^>]*)>/g)].flatMap(([, attributes = ""]) => {
    if (/type="hidden"|type="checkbox"|disabled=""/.test(attributes)) return [];
    const name = /aria-label="([^"]*)"/.exec(attributes)?.[1] ?? /\bid="(po-edit-[^"]*)"/.exec(attributes)?.[1];
    return name ? [name] : [];
  });

const ORDER_FIELDS = [
  "po-edit-supplier",
  "po-edit-number",
  "po-edit-supplier-number",
  "po-edit-platform",
  "po-edit-notes",
  "po-edit-tax-rate"
];
const itemFields = (name: string) =>
  ["supplierSku", "quantity", "grossUnitPrice", "taxRateShort", "grossLineTotal", "note"].map((field) => `${field}: ${name}`);
const costFields = ["costLabel", "taxRateShort", "currency", "costAmountGross"].map((field) => `${field}: Shipping`);

describe("PurchaseOrderDialog", () => {
  test("a draft: every field of the order, its items and its costs", () => {
    const html = dialogHtml(draft);
    assert.deepEqual(openFields(html), [
      ...ORDER_FIELDS,
      ...itemFields("NE555P"),
      "itemDescription: Oscilloscope probe",
      ...itemFields("Oscilloscope probe"),
      ...costFields
    ]);
    for (const control of ["addPartPlaceholder", "addOtherItem", "addMultipleItems", "addAdditionalCost", "removeItem: NE555P", "removeCost: Shipping"]) {
      assert.ok(html.includes(control), control);
    }
    assert.match(html, /totalNetValue.*53\.90 EUR.*totalGrossValue.*66\.30 EUR/);
  });

  test("a line of equipment says so, and that it buys more of a record (#895)", () => {
    const more = { ...equipmentLine, id: "item-4", equipmentId: "equipment-9", equipmentName: "Probe", description: "Probes" };
    const html = dialogHtml({ ...draft, items: [equipmentLine, more] });
    assert.match(html, /Bench scope.*>Equipment<.*More of Probe/);
    assert.match(html, /<button[^>]*>Equipment<\/button>/);
  });

  test("an ordered order adds its date", () => {
    assert.deepEqual(openFields(dialogHtml(states.ordered)), [
      ...ORDER_FIELDS,
      "po-edit-ordered-at",
      ...itemFields("NE555P"),
      ...costFields
    ]);
  });

  test("once anything was received, only the supplier's number, the platform and the notes", () => {
    for (const order of [states.partlyReceived, states.received, states.closed]) {
      const html = dialogHtml(order);
      assert.deepEqual(openFields(html), ["po-edit-supplier-number", "po-edit-platform", "po-edit-notes"], order.status);
      assert.match(html, /orderLockedFieldsNotice/);
      assert.doesNotMatch(html, /addPartPlaceholder|addAdditionalCost|removeItem|removeCost/);
      assert.match(html, /NE555P.*SKU-555.*1\.35.*27\.00.*Shipping.*12\.30/);
    }
  });

  test("the parcels, from the day it is placed, also once it is received (#851)", () => {
    const parcels = [parcel, otherParcel];
    const fields = ["carrier: InPost 600123", "trackingNumber: InPost 600123", "carrier: Other", "trackingNumber: Other", "trackingLink: Other"];
    const parcelFields = (order: Order) => openFields(dialogHtml(order)).filter((name) => /^(carrier|tracking)/.test(name));

    for (const order of [states.ordered, states.partlyReceived, states.received, states.closed]) {
      assert.deepEqual(parcelFields({ ...order, parcels }), fields, order.status);
      assert.match(dialogHtml({ ...order, parcels }), /href="https:\/\/inpost\.pl\/sledzenie-przesylek\?number=600123"/);
    }
    // A draft that was placed before keeps them to look at.
    assert.deepEqual(parcelFields({ ...draft, parcels }), []);
    assert.match(dialogHtml({ ...draft, parcels }), /600123/);
    assert.doesNotMatch(dialogHtml(draft), /trackingNumber/);
  });

  test("nothing to save as it opens, and a net order takes net prices", () => {
    const html = dialogHtml({ ...draft, priceEntryMode: "net" });
    assert.match(html, /<button[^>]*disabled=""[^>]*>saveOrder<\/button>/);
    assert.doesNotMatch(html, /changes? not saved/);
    assert.ok(openFields(html).includes("unitPrice: NE555P"));
    assert.match(html, /value="1\.0976".*value="21\.95"/);
  });

  test("before the order is read there is nothing to type in", () => {
    const html = dialogHtml(draft, false);
    assert.match(html, /Loading\.\.\./);
    assert.deepEqual(openFields(html), []);
  });
});

describe("a new order", () => {
  test("the same dialog, empty, with the workspace's defaults and the next number", () => {
    const html = dialogHtml(null);
    assert.deepEqual(openFields(html), [
      ...ORDER_FIELDS.slice(0, 5),
      "po-edit-currency",
      "po-edit-price-entry-mode",
      "po-edit-tax-rate"
    ]);
    assert.match(html, /newOrderTitle/);
    assert.match(html, /value="PO-2026-007"/);
    assert.match(html, /<option value="PLN" selected="">/);
    assert.match(html, /<option value="net" selected="">/);
    assert.match(html, /id="po-edit-tax-rate"[^>]*value="23"/);
    assert.match(html, /noItemsToEdit.*additionalCostsEmpty/);
    for (const control of ["addPartPlaceholder", "addOtherItem", "addMultipleItems", "addAdditionalCost"]) {
      assert.ok(html.includes(control), control);
    }
  });

  test("can be created at once, and closing it loses nothing", () => {
    const html = dialogHtml(null);
    assert.match(html, /<button(?![^>]*disabled="")[^>]*>createOrder<\/button>/);
    assert.doesNotMatch(html, /changes? not saved/);
  });
});

describe("a line that was refused", () => {
  const row = (isRemoved: boolean) =>
    renderToStaticMarkup(
      createElement(
        LineEditRow,
        {
          line: "item-1",
          name: "NE555P",
          isRemoved,
          reasons: [{ fields: ["quantity"], text: "Quantity: a whole one" }],
          removeLabel: "Remove",
          onKeep: nothing,
          onRemove: nothing,
          cells: Object.fromEntries(
            ["quantity", "notes"].map((field) => [
              field,
              createElement(LineTextCell, { key: field, field, label: field, value: "1.5", onValueChange: nothing })
            ])
          )
        } satisfies LineEditRowProps
      )
    );

  test("marks the field it is about and says why under the line", () => {
    const html = row(false);
    const invalid = [...html.matchAll(/<input[^>]*aria-invalid="true"[^>]*>/g)].map(([input]) => /data-line-field="(\w+)"/.exec(input)?.[1]);
    assert.deepEqual(invalid, ["quantity"]);
    assert.match(html, /<\/tr><tr[^>]*><td[^>]*colSpan="3"[^>]*>.*Quantity: a whole one/);
  });

  test("taken out, it has no fields, can be kept, and still says why", () => {
    const html = row(true);
    assert.doesNotMatch(html, /<input/);
    assert.match(html, /Keep: NE555P.*Removed when you save.*Quantity: a whole one/);
  });
});

describe("the words of a refusal", () => {
  const form = openOrderForm(draft, "PLN");
  const say = (problem: Partial<EditProblem>) =>
    describeOrderProblem(
      { line: null, fields: [], code: "", ...problem },
      { copy, form, getErrorMessage: (code) => `page: ${code}` }
    );

  test("what each field needs", () => {
    assert.equal(say({ code: "missing-required-fields", fields: ["description"] }), "descriptionRequired");
    assert.equal(say({ code: "missing-required-fields", fields: ["quantity"] }), "quantityRequired");
    assert.equal(say({ code: "missing-required-fields", fields: ["label"] }), "labelRequired");
    assert.equal(say({ code: "invalid-item-price", fields: ["lineTotal"] }), "lineTotalInvalid");
    assert.equal(say({ code: "duplicate-order-number", fields: ["orderNumber"] }), "page: duplicate-order-number");
  });

  test("a field somebody else changed says what it is now, and a whole line that it changed", () => {
    assert.match(say({ code: "changed-meanwhile", fields: ["quantity"], line: "item-1" }), /It is now 20;/);
    assert.match(say({ code: "changed-meanwhile", fields: ["supplierId"] }), /It is now TME;/);
    assert.match(say({ code: "changed-meanwhile", fields: ["supplierSku"], line: "item-2" }), /It is now empty;/);
    assert.doesNotMatch(say({ code: "changed-meanwhile", line: "item-1" }), /It is now/);
  });

  test("on the order as it is now, only what still differs is left", () => {
    const now = setOrderField(openOrderForm({ ...draft, items: [part, freeText] }, "PLN"), "notes", "Mine.");
    const problems = [
      { line: null, fields: ["notes", "platform"], code: "changed-meanwhile" },
      { line: "item-9", fields: ["quantity"], code: "changed-meanwhile" },
      { line: "item-1", fields: ["quantity"], code: "fractional-quantity-not-allowed" }
    ];
    const left = problemsLeft(problems, {
      lines: [...now.items, ...now.costs],
      storedText: (line, field) => storedText(now, line, field)
    });
    assert.deepEqual(left, [{ line: null, fields: ["notes"], code: "changed-meanwhile" }, problems[2]]);
  });
});
