import assert from "node:assert/strict";
import { describe, test } from "node:test";

import {
  addCost,
  addEquipment,
  addItem,
  addParcel,
  addParts,
  fillDefaults,
  fillSupplierDefaults,
  newOrderForm,
  openOrderForm,
  orderFormTotals,
  readOrderForm,
  rebaseOrderForm,
  setCostField,
  setItemField,
  setLineEquipment,
  setOrderField,
  setOrderSupplier,
  setParcelField,
  shownItemTexts,
  storedText,
  typedParcelLink,
  type CostField,
  type ItemField,
  type OrderForm,
  type SupplierDefaults
} from "@/lib/purchaseOrderForm";
import { keepLine, placeRefusals, removeLine, withoutProblemsAt } from "@/lib/recordEdit";

import { cost, draft, equipmentLine, freeText, otherParcel, parcel, part, states, type Order } from "./purchaseOrderFixtures";

const open = (order: Order = draft) => openOrderForm(order, "PLN");

/** The same order, priced net. */
const netItem = { ...part, unitPrice: "1.0976", isPricedGross: false };
const netOrder: Order = { ...draft, priceEntryMode: "net", items: [netItem], additionalCosts: [] };

const typeItem = (form: OrderForm, key: string, fields: Partial<Record<ItemField, string>>) =>
  Object.entries(fields).reduce((next, [field, value]) => setItemField(next, key, field as ItemField, value), form);
const typeCost = (form: OrderForm, key: string, fields: Partial<Record<CostField, string>>) =>
  Object.entries(fields).reduce((next, [field, value]) => setCostField(next, key, field as CostField, value), form);
const removed = (form: OrderForm, key: string): OrderForm => ({ ...form, items: removeLine(form.items, key) });
const item = (form: OrderForm, key = "item-1") => {
  const line = form.items.find((candidate) => candidate.key === key);
  assert.ok(line, key);
  return line;
};
const changeOf = ({ order }: ReturnType<typeof readOrderForm>["input"]) => {
  assert.ok("id" in order);
  return order.change;
};
const newPart = { id: "part-9", catalogNumber: "LM358", manufacturerName: "TI", description: "Op-amp" };

describe("what counts as a change", () => {
  test("nothing, as the order was opened", () => {
    const { count, input, problems } = readOrderForm(open());
    assert.equal(count, 0);
    assert.deepEqual(problems, []);
    assert.deepEqual(input, {
      order: { id: "order-1" },
      items: { added: [], changed: [], removed: [] },
      costs: { added: [], changed: [], removed: [] },
      parcels: { added: [], changed: [], removed: [] }
    });
  });

  test("each field of the order is one, an item or a cost is one however much of it was typed", () => {
    let form = setOrderField(setOrderField(open(), "notes", "Two parcels."), "platform", "");
    form = typeItem(form, "item-1", { quantity: "10", supplierSku: "SKU-9", notes: "new" });
    form = typeCost(form, "cost-1", { label: "Courier", amount: "20" });
    assert.equal(readOrderForm(form).count, 4);

    form = addCost(addItem(removed(form, "item-2"), newPart).form).form;
    assert.equal(readOrderForm(form).count, 7);
  });

  test("a value typed back is none, nor are spaces around it", () => {
    let form = setOrderField(setOrderField(open(), "notes", "x"), "notes", " Ask for one parcel. ");
    form = typeItem(typeItem(form, "item-1", { quantity: "7", notes: "x" }), "item-1", { quantity: "20", notes: "" });
    assert.equal(readOrderForm(form).count, 0);
    assert.equal(item(form).text.lineTotal, "27.00");
  });

  test("a new line taken out again leaves nothing, a saved one can be kept after all", () => {
    const added = addItem(open(), newPart);
    assert.equal(readOrderForm(removed(added.form, added.key)).count, 0);

    const without = removed(open(), "item-1");
    assert.equal(readOrderForm(without).count, 1);
    assert.equal(readOrderForm({ ...without, items: keepLine(without.items, "item-1") }).count, 0);
  });
});

describe("what a save sends", () => {
  test("only what was typed, beside what was seen", () => {
    let form = setOrderField(setOrderField(open(), "supplierOrderNumber", ""), "taxRate", " 8 ");
    form = typeItem(form, "item-1", { supplierSku: " SKU-9 " });
    form = typeCost(form, "cost-1", { label: "Courier" });
    const { input } = readOrderForm(form);

    assert.deepEqual(changeOf(input)?.set, { supplierOrderNumber: null, taxRate: "8" });
    assert.equal(changeOf(input)?.seen.supplierOrderNumber, "ZS/88123");
    assert.deepEqual(input.items.changed?.map(({ id, set }) => [id, set]), [["item-1", { supplierSku: "SKU-9" }]]);
    assert.equal(input.items.changed?.[0]?.seen.unitGrossPrice, "1.35");
    assert.deepEqual(input.costs.changed?.map(({ id, set }) => [id, set]), [["cost-1", { label: "Courier" }]]);
  });

  test("a price goes out net or gross, as the order's prices are typed", () => {
    const gross = readOrderForm(typeItem(open(), "item-1", { unitPrice: "2" })).input;
    assert.deepEqual(gross.items.changed?.[0]?.set, { unitGrossPrice: "2", lineGrossTotal: "40.00" });
    const net = readOrderForm(typeItem(open(netOrder), "item-1", { quantity: "10" })).input;
    assert.deepEqual(net.items.changed?.[0]?.set, { quantity: "10", unitPrice: "1.0976", lineNetTotal: "10.98" });
    const amount = readOrderForm(typeCost(open(), "cost-1", { amount: "20" })).input;
    assert.deepEqual(amount.costs.changed?.[0]?.set, { grossAmount: "20" });
  });

  test("a new part, a new item that is none, and a new cost", () => {
    const one = addItem(open(), newPart);
    const two = addItem(typeItem(one.form, one.key, { quantity: "4", lineTotal: "10" }), null);
    const three = addCost(typeItem(two.form, two.key, { description: "Cable", taxRate: "8" }));
    const form = typeCost(three.form, three.key, { label: "Duty", currency: "USD", amount: "5", rateDate: "2026-12-20" });
    const { input, places, problems } = readOrderForm(form);

    assert.deepEqual(problems, []);
    assert.deepEqual(input.items.added, [
      {
        partId: "part-9",
        quantity: "4",
        supplierSku: null,
        notes: null,
        taxRate: null,
        unitGrossPrice: "2.50",
        lineGrossTotal: "10"
      },
      {
        partId: null,
        description: "Cable",
        quantity: "1",
        supplierSku: null,
        notes: null,
        taxRate: "8",
        unitGrossPrice: null,
        lineGrossTotal: null
      }
    ]);
    assert.deepEqual(input.costs.added, [
      { label: "Duty", taxRate: null, grossAmount: "5", currency: "USD", rateDate: "2026-12-20" }
    ]);
    assert.deepEqual([places.item.added, places.cost.added], [["new-1", "new-2"], ["new-3"]]);
  });

  test("equipment, new or more of a record, whose name it takes until one is typed (#895)", () => {
    const added = (form: OrderForm) => readOrderForm(form).input.items.added!.map((line) => [line.isEquipment, line.equipmentId, "description" in line && line.description]);
    const { form, key } = addEquipment(open());
    const record = { id: "equipment-9", name: "Probe" };

    assert.deepEqual(readOrderForm(form).problems.map(({ code }) => code), ["missing-required-fields"]);
    const more = setLineEquipment(form, key, record);
    assert.deepEqual(added(more), [[true, "equipment-9", "Probe"]]);
    assert.deepEqual(item(setLineEquipment(more, key, null), key).text.description, "");
    const named = setLineEquipment(typeItem(form, key, { description: "Probes, set" }), key, record);
    assert.deepEqual(added(named), [[true, "equipment-9", "Probes, set"]]);
    assert.deepEqual(added(typeItem(form, key, { description: "Scope" })), [[true, null, "Scope"]]);

    // Counted whole; any other item may be 2.5 metres of something.
    const problems = (line: string, edited: OrderForm) =>
      readOrderForm(typeItem(edited, line, { quantity: "2.5" })).problems.map(({ code }) => code);
    assert.deepEqual(problems(key, more), ["fractional-equipment-quantity"]);
    const other = addItem(open(), null);
    assert.deepEqual(problems(other.key, typeItem(other.form, other.key, { description: "Cable" })), []);
    const saved = open({ ...draft, items: [equipmentLine] });
    assert.deepEqual(problems(equipmentLine.id, saved), ["fractional-equipment-quantity"]);
  });

  test("the day of a rate goes with the currency that has one", () => {
    const form = typeCost(open(), "cost-1", { currency: "USD", rateDate: "2026-12-20" });
    assert.equal(readOrderForm(typeCost(form, "cost-1", { currency: "PLN" })).input.costs.changed?.[0]?.set.rateDate, undefined);
  });

  test("what cannot be saved is named at its field, and an untouched line is not judged", () => {
    let form = setOrderField(setOrderField(open(), "supplierId", ""), "taxRate", "abc");
    form = typeItem(form, "item-1", { quantity: "0", unitPrice: "1 000,50" });
    form = typeItem(form, "item-2", { description: " ", taxRate: "x" });
    const added = addCost(form);
    assert.deepEqual(
      readOrderForm(added.form).problems.map(({ line, fields, code }) => [line, ...fields, code]),
      [
        [null, "supplierId", "supplier-required"],
        [null, "taxRate", "invalid-tax-rate"],
        ["item-1", "quantity", "invalid-quantity"],
        ["item-1", "unitPrice", "invalid-item-price"],
        ["item-2", "description", "missing-required-fields"],
        ["item-2", "taxRate", "invalid-tax-rate"],
        ["new-1", "label", "missing-required-fields"],
        ["new-1", "amount", "invalid-additional-cost-amount"]
      ]
    );
    assert.deepEqual(readOrderForm(removed(form, "item-1")).problems.filter(({ line }) => line === "item-1"), []);
  });

  test("an ordered order needs its date", () => {
    const ordered = open({ ...draft, status: "ORDERED", orderedAt: "2026-12-02T10:00:00.000Z" });
    const moved = readOrderForm(setOrderField(ordered, "orderedAt", "2026-12-03T10:00"));
    assert.equal(changeOf(moved.input)?.set.orderedAt, new Date(2026, 11, 3, 10).toISOString());
    assert.deepEqual(readOrderForm(setOrderField(ordered, "orderedAt", "")).problems, [
      { line: null, fields: ["orderedAt"], code: "order-date-required" }
    ]);
  });
});

describe("typing an item", () => {
  test("the unit price and the line total follow each other", () => {
    const text = (fields: Partial<Record<ItemField, string>>) => item(typeItem(open(), "item-1", fields)).text;
    assert.equal(text({ unitPrice: "2,5" }).lineTotal, "50.00");
    assert.equal(text({ lineTotal: "10" }).unitPrice, "0.50");
    assert.equal(text({ quantity: "10" }).lineTotal, "13.50");
    assert.equal(text({ quantity: "" }).lineTotal, "");
  });

  test("several parts at once: more of one that is on the order, a line for one that is not", () => {
    const form = addParts(open(), [
      { part: { ...newPart, id: "part-1" }, quantity: "0.5" },
      { part: newPart, quantity: "3" }
    ]);
    assert.equal(item(form).text.quantity, "20.5");
    assert.deepEqual(form.items.map((line) => line.key), ["item-1", "item-2", "new-1"]);
    assert.equal(item(form, "new-1").text.quantity, "3");
  });
});

describe("the totals while typing", () => {
  const totals = (form: OrderForm) => {
    const { net, gross, costsLeftOut } = orderFormTotals(form);
    return [net, gross, costsLeftOut];
  };

  test("are the stored ones as the order was opened", () => {
    // Twice 21.95 / 27.00, and 10.00 / 12.30.
    assert.deepEqual(totals(open()), ["53.90", "66.30", 0]);
  });

  test("follow a price, a quantity, a removed item and a new cost", () => {
    assert.deepEqual(totals(typeItem(open(), "item-1", { unitPrice: "2" })), ["64.47", "79.30", 0]);
    assert.deepEqual(totals(removed(open(), "item-1")), ["31.95", "39.30", 0]);
    const added = addCost(open());
    assert.deepEqual(totals(typeCost(added.form, added.key, { amount: "1.23" })), ["54.90", "67.53", 0]);
    assert.deepEqual(totals(typeItem(open(netOrder), "item-1", { lineTotal: "100" })), ["100.00", "123.00", 0]);
  });

  test("a new tax rate moves what follows from it: the net of a gross price, the gross of a net one", () => {
    assert.deepEqual(totals(setOrderField(open(), "taxRate", "8")), ["61.39", "66.30", 0]);
    assert.deepEqual(totals(setOrderField(open(netOrder), "taxRate", "8")), ["21.95", "23.71", 0]);
    assert.deepEqual(totals(typeItem(open(netOrder), "item-1", { taxRate: "0" })), ["21.95", "21.95", 0]);
  });

  test("on a gross order a price given net moves with the tax rate until it is typed in", () => {
    const form = setOrderField(open({ ...draft, items: [netItem], additionalCosts: [] }), "taxRate", "8");
    const shown = shownItemTexts(form, item(form));
    assert.deepEqual([shown.unitPrice, shown.lineTotal], ["1.1854", "23.71"]);
    assert.deepEqual(totals(form), ["21.95", "23.71", 0]);
    assert.equal(readOrderForm(form).count, 1);
    // Typed in, it is gross from then on.
    assert.equal(item(typeItem(form, "item-1", { quantity: "10" })).text.lineTotal, "11.85");
  });

  test("a cost in another currency is left out until the save converts it", () => {
    const form = typeCost(open(), "cost-1", { currency: "USD" });
    assert.deepEqual(totals(form), ["43.90", "54.00", 1]);
  });

  test("nothing priced has no total; an item in another currency than the order is in none", () => {
    const unpriced = { ...part, unitPrice: null, unitGrossPrice: null, lineNetValue: null, lineGrossValue: null };
    assert.deepEqual(totals(open({ ...draft, items: [unpriced], additionalCosts: [] })), [null, null, 0]);
    assert.deepEqual(totals(open({ ...draft, items: [part, { ...freeText, currency: "USD" }] })), ["31.95", "39.30", 0]);
  });

  test("are exact to the cent where numbers are not", () => {
    const rows = Array.from({ length: 30 }, (_, index) => ({ ...netItem, id: `row-${index}`, lineNetValue: "0.10", lineGrossValue: "0.12" }));
    assert.deepEqual(totals(open({ ...netOrder, items: rows })), ["3.00", "3.60", 0]);
    // 1.005 is half a cent, and 1.01 with 50 % is 1.515.
    assert.deepEqual(totals(typeItem(open(netOrder), "item-1", { lineTotal: "1.005", taxRate: "50" })), ["1.01", "1.52", 0]);
  });
});

describe("a refused save", () => {
  test("each reason stands at the line and the fields it is about", () => {
    const added = addItem(typeItem(removed(open(), "item-2"), "item-1", { quantity: "1.5" }), newPart);
    const { places } = readOrderForm(added.form);
    const problems = placeRefusals(
      [
        { on: "order", fields: ["orderNumber"], code: "duplicate-order-number" },
        { on: "item", list: "changed", index: 0, fields: ["quantity"], code: "fractional-quantity-not-allowed" },
        { on: "item", list: "added", index: 0, fields: ["partId"], code: "part-not-found" },
        { on: "item", list: "removed", index: 0, fields: ["quantity", "notes"], code: "changed-meanwhile" }
      ],
      places
    );
    assert.deepEqual(problems, [
      { line: null, fields: ["orderNumber"], code: "duplicate-order-number" },
      { line: "item-1", fields: ["quantity"], code: "fractional-quantity-not-allowed" },
      { line: "new-1", fields: [], code: "part-not-found" },
      { line: "item-2", fields: [], code: "changed-meanwhile" }
    ]);
    assert.deepEqual(withoutProblemsAt(problems, "item-1", ["quantity"]).map(({ line }) => line), [null, "new-1", "item-2"]);
    assert.equal(withoutProblemsAt(problems, null, ["quantity"]).length, 4);
  });

  test("what was typed stays on the order as it is now, and the rest takes its values", () => {
    let form = setOrderField(open(), "notes", "Mine.");
    form = typeItem(form, "item-1", { unitPrice: "2" });
    form = addItem(form, newPart).form;
    const now: Order = {
      ...draft,
      notes: "Theirs.",
      platform: "eBay",
      items: [{ ...part, quantity: "30", supplierSku: "SKU-NEW" }, freeText, { ...part, id: "item-3" }]
    };
    const rebased = rebaseOrderForm(form, now);

    assert.deepEqual([rebased.text.notes, rebased.text.platform], ["Mine.", "eBay"]);
    assert.deepEqual(rebased.items.map((line) => line.key), ["item-1", "item-2", "item-3", "new-1"]);
    // A price is typed for a quantity, so the three stay together.
    assert.deepEqual(item(rebased).text, { ...item(form).text, supplierSku: "SKU-NEW" });
    assert.deepEqual(storedText(rebased, "item-1", "quantity"), { isChanged: true, stored: "30" });
    assert.deepEqual(storedText(rebased, null, "platform"), { isChanged: false, stored: "eBay" });
    const { input } = readOrderForm(rebased);
    assert.equal(changeOf(input)?.seen.notes, "Theirs.");
    assert.equal(input.items.changed?.[0]?.seen.quantity, "30");
  });

  test("an item somebody removed goes, unless it was edited here: then it is added again", () => {
    const form = removed(typeItem(open(), "item-1", { supplierSku: "SKU-9" }), "item-2");
    const rebased = rebaseOrderForm(form, { ...draft, items: [], additionalCosts: [cost] });
    const { input, count } = readOrderForm(rebased);
    assert.equal(count, 1);
    assert.equal(input.items.added?.[0]?.supplierSku, "SKU-9");
    assert.equal(input.items.added?.[0]?.partId, "part-1");
  });
});

describe("parcels (#851)", () => {
  const placed: Order = { ...states.ordered, parcels: [parcel, otherParcel] };
  const seen = { carrier: "INPOST", trackingNumber: "600123", trackingUrl: parcel.trackingUrl };

  test("a changed one goes whole, beside what was seen; an untouched one does not go", () => {
    let form = setParcelField(open(placed), "parcel-1", "trackingNumber", "600 124");
    form = { ...form, parcels: removeLine(form.parcels, "parcel-2") };
    const added = addParcel(form);
    // The carrier of the one before it.
    assert.equal(added.form.parcels.at(-1)?.text.carrier, "OTHER");
    form = setParcelField(setParcelField(added.form, added.key, "carrier", "DPD"), added.key, "trackingNumber", "13A");

    const { count, input, problems } = readOrderForm(form);
    assert.equal(count, 3);
    assert.deepEqual(problems, []);
    assert.deepEqual(input.parcels, {
      added: [{ carrier: "DPD", trackingNumber: "13A", trackingUrl: "" }],
      changed: [{ id: "parcel-1", seen, set: { carrier: "INPOST", trackingNumber: "600 124", trackingUrl: "" } }],
      removed: [{ id: "parcel-2", seen: { carrier: "OTHER", trackingNumber: null, trackingUrl: otherParcel.trackingUrl } }]
    });
  });

  test("a link of its own goes with the carrier it was for", () => {
    const form = setParcelField(open(placed), "parcel-2", "carrier", "UPS");
    assert.deepEqual(form.parcels[1]?.text, { carrier: "UPS", trackingNumber: "", trackingUrl: "" });
    assert.deepEqual(readOrderForm(form).problems, [{ line: "parcel-2", fields: ["trackingNumber"], code: "missing-tracking-number" }]);
    const other = setParcelField(open(placed), "parcel-1", "carrier", "OTHER");
    assert.deepEqual(readOrderForm(other).problems, [{ line: "parcel-1", fields: ["trackingUrl"], code: "invalid-tracking-url" }]);
  });

  test("the link follows what is typed", () => {
    assert.equal(typedParcelLink({ carrier: "UPS", trackingNumber: " 1Z 9 ", trackingUrl: "" }), "https://www.ups.com/track?tracknum=1Z9");
    assert.equal(typedParcelLink({ carrier: "UPS", trackingNumber: "", trackingUrl: "" }), null);
    assert.equal(typedParcelLink({ carrier: "OTHER", trackingNumber: "", trackingUrl: "javascript:alert(1)" }), null);
  });

  test("one typed over stays whole on the order as it is now", () => {
    const form = setParcelField(open(placed), "parcel-1", "trackingNumber", "7");
    const theirs = { ...parcel, carrier: "GLS" as const, trackingNumber: "8", trackingUrl: null };
    const rebased = rebaseOrderForm(form, { ...placed, parcels: [theirs] });
    assert.deepEqual(rebased.parcels.map(({ key, text }) => [key, text.carrier, text.trackingNumber]), [["parcel-1", "INPOST", "7"]]);
    assert.deepEqual(storedText(rebased, "parcel-1", "trackingNumber"), { isChanged: true, stored: "8" });
  });
});

describe("a new order", () => {
  const workspace = { primaryCurrency: "PLN", priceEntryMode: "net", taxRate: "23" } as const;
  const silent = { currency: null, defaultPriceEntryMode: null, defaultTaxRate: null, defaultPlatform: null };
  const tme = { currency: "EUR", defaultPriceEntryMode: "gross", defaultTaxRate: "8", defaultPlatform: "Allegro" };
  const choose = (form: OrderForm, supplier: SupplierDefaults, isAdded = false) =>
    fillSupplierDefaults(setOrderSupplier(form, { id: "supplier-1", name: "TME" }), supplier, workspace, isAdded);
  const defaultsOf = ({ text }: OrderForm) => [text.currency, text.priceEntryMode, text.taxRate, text.platform];

  test("opens empty with the workspace's defaults, which are no change, and needs a supplier", () => {
    const form = fillDefaults(newOrderForm(workspace), { orderNumber: "PO-2026-007" });
    assert.deepEqual(defaultsOf(form), ["PLN", "net", "23", ""]);
    const { count, problems } = readOrderForm(form);
    assert.equal(count, 0);
    assert.deepEqual(problems, [{ line: null, fields: ["supplierId"], code: "supplier-required" }]);
    // The supplier is the one thing that was typed; its defaults come with it.
    assert.equal(readOrderForm(choose(form, tme)).count, 1);
  });

  test("a supplier fills in its defaults, or the workspace's again, also with items typed already", () => {
    const added = addItem(newOrderForm(workspace), newPart);
    const typed = typeItem(added.form, added.key, { quantity: "4", unitPrice: "2.50" });
    const form = choose(typed, tme);
    assert.deepEqual(defaultsOf(form), ["EUR", "gross", "8", "Allegro"]);
    assert.deepEqual(item(form, added.key).text, item(typed, added.key).text);
    assert.deepEqual(orderFormTotals(form), { net: "9.26", gross: "10.00", costsLeftOut: 0 });
    assert.deepEqual(defaultsOf(choose(form, silent)), ["PLN", "net", "23", ""]);
  });

  test("what was typed by hand stays, also when it is the same as a default was", () => {
    let form = choose(newOrderForm(workspace), tme);
    for (const [field, value] of [["currency", "USD"], ["priceEntryMode", "net"], ["taxRate", "8"], ["platform", "eBay"]] as const) {
      form = setOrderField(form, field, value);
    }
    assert.deepEqual(defaultsOf(choose(form, tme)), ["USD", "net", "8", "eBay"]);
    assert.deepEqual(defaultsOf(choose(form, silent)), ["USD", "net", "8", "eBay"]);
    // Emptied, it is typed no more.
    assert.equal(choose(setOrderField(form, "platform", ""), tme).text.platform, "Allegro");
    assert.equal(fillDefaults(setOrderField(form, "orderNumber", "A-1"), { orderNumber: "PO-2026-007" }).text.orderNumber, "A-1");
  });

  test("a supplier added just now changes only what it has a default for", () => {
    const before = choose(newOrderForm(workspace), tme);
    assert.deepEqual(defaultsOf(choose(before, silent, true)), ["EUR", "gross", "8", ""]);
    assert.deepEqual(defaultsOf(choose(before, { ...silent, currency: "USD" }, true)), ["USD", "gross", "8", ""]);
  });

  test("a cost in the order's currency stays in it, one in another keeps its own", () => {
    const one = addCost(newOrderForm(workspace));
    const two = addCost(one.form);
    const form = choose(typeCost(two.form, two.key, { currency: "USD", rateDate: "2026-12-20" }), tme);
    assert.deepEqual(form.costs.map(({ text }) => [text.currency, text.rateDate]), [["EUR", ""], ["USD", "2026-12-20"]]);
    assert.deepEqual(setOrderField(form, "currency", "USD").costs.map(({ text }) => [text.currency, text.rateDate]), [["USD", ""], ["USD", ""]]);
  });

  test("is sent whole, and the number it was shown is left to the save", () => {
    let form = fillDefaults(choose(newOrderForm(workspace), tme), { orderNumber: "PO-2026-007" });
    form = setOrderField(setOrderField(form, "supplierOrderNumber", " S-9 "), "currency", "");
    const added = addItem(form, newPart);
    const { input, problems, places } = readOrderForm(typeItem(added.form, added.key, { unitPrice: "2" }));
    assert.deepEqual(problems, []);
    assert.deepEqual(input.order, {
      create: {
        supplierId: "supplier-1",
        orderNumber: null,
        supplierOrderNumber: "S-9",
        platform: "Allegro",
        currency: null,
        taxRate: "8",
        priceEntryMode: "gross",
        notes: null
      }
    });
    assert.deepEqual(input.items.added?.[0]?.unitGrossPrice, "2");
    assert.deepEqual(places.item.added, [added.key]);

    const numbered = readOrderForm(setOrderField(form, "orderNumber", "A-1")).input.order;
    assert.ok("create" in numbered && numbered.create.orderNumber === "A-1");
  });
});
