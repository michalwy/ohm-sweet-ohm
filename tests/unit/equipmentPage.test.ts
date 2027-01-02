import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { createElement } from "react";

import { failed, loaded, loading, renderDetailTab, withoutListControls } from "./renderDetailTab";

import { describeEquipmentRefusal, warrantiesEndingSoonText } from "@/app/equipment-copy";
import { getPanelActions } from "@/app/equipment-client";
import { describeEquipmentHistory, getEquipmentDetailTabs } from "@/app/equipment-detail-tabs";
import { LocationEquipment } from "@/app/location-equipment";
import { SidebarPageLink } from "@/app/sidebar-page-link";
import { addDaysToDay, warrantyNotice, warrantySoonRange } from "@/lib/equipment";
import {
  changeEquipmentForm,
  fillPriceDefaults,
  findEquipmentProblems,
  leavesItsPlace,
  movesOrCounts,
  openEquipmentForm,
  openEquipmentStateForm,
  readEquipmentChanges,
  readEquipmentState,
  readNewEquipment
} from "@/lib/equipmentForm";
import type { EquipmentRecord } from "@/server/equipment/equipment";
import type { EquipmentDetail } from "@/server/equipment/equipmentActions";

const scope: EquipmentRecord = {
  id: "equipment-1",
  name: "Bench scope",
  manufacturerId: "organization-1",
  manufacturerName: "Rigol",
  model: "DS1054Z",
  category: "Oscilloscopes",
  serialNumber: "DS1ZA1",
  quantity: 1,
  state: "WORKING",
  lentTo: null,
  lentUntil: null,
  locationId: "location-1",
  locationPath: "Lab / Shelf",
  warrantyEndsOn: "2027-02-01",
  manualUrl: "https://example.com/manual.pdf",
  notes: "Probes in the drawer",
  purchase: {
    supplierId: "organization-2",
    supplierName: "Meter Shop",
    purchasedOn: "2025-02-01",
    netPrice: "1218.6992",
    grossPrice: "1499.00",
    taxRate: "23",
    unmarkedPrice: null,
    currency: "PLN",
    netPricePrimary: null,
    grossPricePrimary: null,
    orderNumber: "A-17",
    purchaseOrderId: null
  },
  fileCount: 0,
  mainPictureId: null,
  createdAt: "2026-12-01T10:00:00.000Z",
  updatedAt: "2026-12-01T10:00:00.000Z"
};
const entry = {
  id: "entry-1",
  happenedOn: null,
  recordedAt: "2026-12-01T10:00:00.000Z",
  authorName: "Dana",
  fromState: null,
  toState: null,
  lentTo: null,
  lentUntil: null,
  fromLocationId: null,
  fromLocationPath: null,
  toLocationId: null,
  toLocationPath: null,
  fromQuantity: null,
  toQuantity: null,
  note: null
};
const TODAY = "2027-01-01";
const gross = { currency: "EUR", priceMode: "gross" as const, taxRate: "23" };
const net = { currency: "PLN", priceMode: "net" as const, taxRate: null };

describe("a warranty that ends soon (#894)", () => {
  test("it is from today to the sixtieth day, both included", () => {
    assert.deepEqual(warrantySoonRange(TODAY), { from: "2027-01-01", to: "2027-03-02" });
    const notice = (warrantyEndsOn: string | null, state = scope.state) =>
      warrantyNotice({ state, warrantyEndsOn }, TODAY);

    assert.equal(notice("2026-12-31"), "ended");
    assert.equal(notice("2027-01-01"), "ends-soon");
    assert.equal(notice("2027-03-02"), "ends-soon");
    assert.equal(notice("2027-03-03"), null);
    assert.equal(notice(null), null);
    assert.equal(notice("2027-01-15", "SOLD"), null);
    assert.equal(notice("2027-01-15", "LENT"), "ends-soon");
  });

  test("days are added over months, years and the change of the clocks", () => {
    assert.equal(addDaysToDay("2027-12-31", 1), "2028-01-01");
    assert.equal(addDaysToDay("2028-02-28", 1), "2028-02-29");
    assert.equal(addDaysToDay("2027-03-27", 2), "2027-03-29");
  });

  test("the menu says how many, and nothing for none", () => {
    const link = (count: number) =>
      renderDetailTab(
        createElement(SidebarPageLink, {
          isActive: false,
          path: "equipment",
          workspaceSlug: "bench",
          notice: count ? { count, text: warrantiesEndingSoonText(count) } : undefined
        })
      );

    assert.match(link(1), />1<.*, 1 warranty ends within 60 days/);
    assert.match(link(120), />99\+<.*, 120 warranties end within 60 days/);
    assert.doesNotMatch(link(0), /warrant|>0</);
  });
});

describe("the form of a record (#894)", () => {
  const opened = openEquipmentForm(scope, gross);

  test("a new record sends what was filled in, and a currency only with a price", () => {
    const form = { ...openEquipmentForm(null, net), name: " Meter ", category: "Meters" };

    assert.deepEqual(readNewEquipment(form, true), {
      name: "Meter",
      manufacturerName: null,
      model: null,
      category: "Meters",
      serialNumber: null,
      quantity: 1,
      locationId: null,
      warrantyEndsOn: null,
      manualUrl: null,
      notes: null
    });
    assert.deepEqual(readNewEquipment({ ...form, price: "12.50" }, true).purchase, {
      supplierId: null,
      purchasedOn: null,
      netPrice: "12.50",
      taxRate: null,
      currency: "PLN",
      orderNumber: null
    });
    assert.equal("purchase" in readNewEquipment({ ...form, price: "12.50" }, false), false);
  });

  test("an edit sends only what was changed", () => {
    assert.deepEqual(readEquipmentChanges(opened, opened, true), {});
    assert.deepEqual(readEquipmentChanges(opened, { ...opened, model: "", price: "1400" }, true), {
      model: null,
      purchase: { grossPrice: "1400" }
    });
    assert.deepEqual(readEquipmentChanges(opened, { ...opened, price: "" }, true), {
      purchase: { netPrice: null, taxRate: null, currency: null }
    });
    // Somebody who may not see the purchase has an empty form for it, and a save must not clear it.
    const hidden = openEquipmentForm({ ...scope, purchase: null }, gross);
    assert.deepEqual(readEquipmentChanges(hidden, { ...hidden, name: "Scope" }, false), { name: "Scope" });
  });

  test("a price is typed net or gross as the supplier's or the workspace's default says, and sent as that one", () => {
    assert.deepEqual([opened.price, opened.priceMode, opened.taxRate], ["1499.00", "gross", "23"]);
    const asNet = openEquipmentForm(scope, net);
    assert.deepEqual([asNet.price, asNet.priceMode, asNet.taxRate], ["1218.6992", "net", "23"]);
    const change = (changed: Partial<typeof opened>) => readEquipmentChanges(opened, { ...opened, ...changed }, true);
    assert.deepEqual(change({ priceMode: "net" }), { purchase: { netPrice: "1499.00" } });
    // The amount in the form is the one that stays.
    assert.deepEqual(change({ taxRate: "8" }), { purchase: { grossPrice: "1499.00", taxRate: "8" } });

    const empty = openEquipmentForm(null, net);
    const supplier = { currency: "USD", priceMode: "gross" as const, taxRate: "19" };
    const filled = fillPriceDefaults(empty, supplier);
    assert.deepEqual([filled.currency, filled.priceMode, filled.taxRate], ["USD", "gross", "19"]);
    // A supplier without defaults changes nothing, and none changes what is typed.
    assert.deepEqual(fillPriceDefaults(empty, { currency: undefined, taxRate: null }), empty);
    const typed = { ...empty, price: "5" };
    assert.deepEqual(fillPriceDefaults(typed, supplier), typed);
  });

  test("an old price of which nobody knows whether it is net or gross stays so until it is typed again (#895)", () => {
    const old = { ...scope.purchase!, netPrice: null, grossPrice: null, taxRate: null, unmarkedPrice: "1499" };
    const form = openEquipmentForm({ ...scope, purchase: old }, gross);

    assert.deepEqual([form.price, form.priceMode], ["1499", ""]);
    const problems = (changed: Partial<typeof form>) => findEquipmentProblems({ ...form, ...changed }, form);
    assert.deepEqual(problems({ name: "Scope" }), []);
    assert.deepEqual(readEquipmentChanges(form, { ...form, name: "Scope" }, true), { name: "Scope" });
    assert.deepEqual(problems({ price: "1400" }), ["priceMode"]);
    assert.deepEqual(problems({ priceMode: "net" }), []);
    assert.deepEqual(readEquipmentChanges(form, { ...form, priceMode: "gross" }, true), {
      purchase: { grossPrice: "1499", taxRate: "23" }
    });
    assert.deepEqual(readEquipmentChanges(form, { ...form, price: "" }, true), {
      purchase: { netPrice: null, currency: null }
    });
  });

  test("the note goes with a new location or quantity, and with nothing else", () => {
    const noted = { ...opened, changeNote: "Moved out", name: "Scope" };

    assert.equal(movesOrCounts(opened, noted), false);
    assert.deepEqual(readEquipmentChanges(opened, noted, true), { name: "Scope" });
    assert.deepEqual(readEquipmentChanges(opened, { ...noted, name: opened.name, locationId: "" }, true), {
      locationId: null,
      changeNote: "Moved out"
    });
  });

  test("months of warranty are counted from the day of the purchase, until a day is typed", () => {
    const counted = changeEquipmentForm(opened, { warrantyMonths: "24" });
    assert.equal(counted.warrantyEndsOn, "2027-02-01");
    const later = changeEquipmentForm(counted, { purchasedOn: "2025-03-01" });
    assert.equal(later.warrantyEndsOn, "2027-03-01");
    const typed = changeEquipmentForm(later, { warrantyEndsOn: "2030-01-01" });
    assert.deepEqual([typed.warrantyMonths, typed.warrantyEndsOn], ["", "2030-01-01"]);
    // A day of purchase corrected alone moves no warranty.
    assert.equal(changeEquipmentForm(opened, { purchasedOn: "2025-03-01" }).warrantyEndsOn, "2027-02-01");
  });

  test("what cannot be sent is named", () => {
    const empty = openEquipmentForm(null, net);

    assert.deepEqual(findEquipmentProblems(empty), ["name"]);
    for (const quantity of ["0", "1.5", "", "-1"]) {
      assert.deepEqual(findEquipmentProblems({ ...opened, quantity }), ["quantity"], quantity);
    }
    assert.deepEqual(findEquipmentProblems({ ...opened, warrantyMonths: "601" }), ["warrantyMonths"]);
    assert.deepEqual(findEquipmentProblems({ ...opened, warrantyMonths: "12", purchasedOn: "" }), ["warrantyMonthsDay"]);
    assert.deepEqual(findEquipmentProblems(opened), []);
  });

  test("a change of state sends to whom and until when only for a loan", () => {
    const form = openEquipmentStateForm({ ...scope, lentTo: "Ola", lentUntil: "2027-02-01" }, "WORKING", TODAY);

    assert.deepEqual(readEquipmentState({ ...form, state: "WORKING" }), {
      state: "WORKING",
      happenedOn: TODAY,
      changeNote: null
    });
    assert.deepEqual(readEquipmentState({ ...form, state: "LENT", note: "For a week" }), {
      state: "LENT",
      happenedOn: TODAY,
      lentTo: "Ola",
      lentUntil: "2027-02-01",
      changeNote: "For a week"
    });
    assert.deepEqual([leavesItsPlace(scope, "SOLD"), leavesItsPlace(scope, "LENT")], [true, false]);
    assert.equal(leavesItsPlace({ ...scope, locationId: null }, "RETIRED"), false);
  });

  test("a refusal stands at its field; an unknown one asks to try again", () => {
    assert.equal(describeEquipmentRefusal("lent-to-required").field, "lentTo");
    assert.equal(describeEquipmentRefusal("workspace-permission-denied").field, undefined);
    assert.match(describeEquipmentRefusal("database-unavailable").text, /Try again in a moment/);
  });
});

describe("the preview of a record (#894)", () => {
  const nothing = { orders: [], replaces: null, replacedBy: [], files: null };
  const tabs = (
    changed: Partial<EquipmentRecord> = {},
    canReadPurchases = true,
    history = loaded([entry]),
    related: Partial<Omit<EquipmentDetail, "equipment" | "history">> = {}
  ) =>
    getEquipmentDetailTabs({
      canReadPurchases,
      equipment: { ...scope, ...changed },
      primaryCurrency: "PLN",
      today: TODAY,
      detail: { ...history, data: history.data && { equipment: scope, ...nothing, ...related, history: history.data } }
    });
  const details = (...input: Parameters<typeof tabs>) => renderDetailTab(tabs(...input)[0].content);

  test("it has the record, its warranty and its purchase", () => {
    const html = details();

    for (const text of ["Lab / Shelf", "DS1ZA1", "Ends soon", "Meter Shop", "1499.00 PLN", "1218.6992 PLN", "A-17", "Net price per piece"]) {
      assert.ok(html.includes(text), text);
    }
    assert.match(html, /<a [^>]*href="https:\/\/example.com\/manual.pdf"[^>]*rel="noreferrer"[^>]*>Open the manual/);
    assert.doesNotMatch(html, /Lent to/);
    assert.match(details({ purchase: null }), /No purchase is recorded/);
    assert.match(details({ state: "LENT", lentTo: "Ola", lentUntil: "2027-02-10" }), /Lent to.*Ola.*Lent until/);
  });

  test("a record from an order links to it, with the price in the primary currency too (#895)", () => {
    const purchase = {
      ...scope.purchase!,
      currency: "EUR",
      netPrice: "110.00",
      grossPrice: "135.30",
      netPricePrimary: "440.00",
      grossPricePrimary: "541.20",
      purchaseOrderId: "order-1"
    };
    const order = {
      purchaseOrderId: "order-1",
      orderNumber: "A-17",
      supplierName: "Meter Shop",
      receivedAt: "2026-12-10T10:00:00.000Z",
      quantity: 4,
      isReplacement: false,
      netPrice: "110.00",
      grossPrice: "135.30",
      currency: "EUR",
      netPricePrimary: "440.00",
      grossPricePrimary: "541.20"
    };
    const html = (orders: EquipmentDetail["orders"], changed: Partial<EquipmentRecord> = { purchase }) =>
      details(changed, true, loaded([entry]), { orders });

    assert.match(html([order]), /≈440.00 PLN.*≈541.20 PLN.*Purchase order<.*aria-label="Go to A-17"/);
    // One delivery is the purchase itself; a second one makes a list of both.
    assert.doesNotMatch(html([order]), /Bought on orders/);
    const more = { ...order, purchaseOrderId: "order-2", orderNumber: "A-18", isReplacement: true };
    assert.match(html([order, more]), /Bought on orders.*A-17.*A-18.*replacement/);
    // A record without a purchase of its own, to which an order added.
    assert.match(html([order], { purchase: null }), /Bought on orders.*A-17/);
    assert.doesNotMatch(html([order], { purchase: null }), /No purchase is recorded/);
  });

  test("an old price says that net or gross is not recorded, and a replacement names the other record (#895)", () => {
    const old = { ...scope.purchase!, netPrice: null, grossPrice: null, taxRate: null, unmarkedPrice: "1499" };
    assert.match(details({ purchase: old }), /Price per piece.*1499 PLN.*net or gross not recorded/);

    const other = { id: "equipment-2", name: "Bench scope", serialNumber: "SN-2" };
    const related = (input: Partial<EquipmentDetail>) => details({}, true, loaded([entry]), input);
    assert.match(related({ replaces: other }), /Replacement for<.*Bench scope \(SN-2\)/);
    assert.match(related({ replacedBy: [other] }), /Replaced by<.*Bench scope \(SN-2\)/);
  });

  test("without the right to purchases nothing says there is one", () => {
    assert.doesNotMatch(details({ purchase: null }, false), /[Pp]urchase|Supplier|Price/);
  });

  test("the history says what each entry changed", () => {
    const say = (changed: Partial<Record<keyof typeof entry, string | number>>) =>
      describeEquipmentHistory({ ...entry, ...changed } as Parameters<typeof describeEquipmentHistory>[0], (day) => day);

    assert.deepEqual(say({ toState: "WORKING", toQuantity: 3, toLocationId: "a", toLocationPath: "Lab / Shelf" }), [
      "Added: 3 pcs., Lab / Shelf"
    ]);
    assert.deepEqual(say({ toState: "WORKING", toQuantity: 1 }), ["Added: 1 pcs., no location"]);
    assert.deepEqual(say({ fromState: "WORKING", toState: "LENT", lentTo: "Ola {day}", lentUntil: "2027-02-01" }), [
      "Working → Lent to Ola {day} until 2027-02-01"
    ]);
    assert.deepEqual(say({ fromState: "WORKING", toState: "LENT", lentTo: "Ola" }), ["Working → Lent to Ola"]);
    assert.deepEqual(
      say({ fromState: "WORKING", toState: "SOLD", fromLocationId: "a", fromLocationPath: "Shelf" }),
      ["Working → Sold", "Location: Shelf → no location"]
    );
    assert.deepEqual(
      say({ toLocationId: "b", toLocationPath: "Drawer", fromQuantity: 3, toQuantity: 2 }),
      ["Location: no location → Drawer", "Quantity: 3 → 2"]
    );
  });

  test("the history tab counts its entries, and says when it loads or failed", () => {
    assert.equal(tabs()[1].count, 1);
    assert.match(renderDetailTab(tabs({}, true, loading as never)[1].content), /Loading details/);
    assert.match(renderDetailTab(tabs({}, true, failed as never)[1].content), /could not answer/);
  });

  test("the buttons are those the state leaves", () => {
    const labels = (state: EquipmentRecord["state"]) => {
      const { actions = [], mainAction, menuActions } = getPanelActions({ ...scope, state }, () => {});
      return [[...actions, mainAction].map(({ label }) => label), menuActions.map(({ label }) => label)];
    };

    assert.deepEqual(labels("WORKING"), [["Lend", "Change state", "Edit"], ["Delete"]]);
    assert.deepEqual(labels("LENT"), [["Change state", "Edit", "Take back"], ["Delete"]]);
    assert.deepEqual(labels("SOLD"), [["Change state", "Edit"], ["Delete"]]);
    assert.deepEqual(labels("RETURNED"), [["Edit"], ["Delete"]]);
  });
});

describe("the equipment of a location (#894)", () => {
  const render = (equipment: Parameters<typeof LocationEquipment>[0]["equipment"], includeSublocations = false) =>
    withoutListControls(renderDetailTab(createElement(LocationEquipment, { equipment, includeSublocations })));

  test("each record is listed with where it lies, and nothing there is said in words", () => {
    assert.match(render(loaded([scope])), /Bench scope.*Rigol DS1054Z.*Oscilloscopes.*Working/);
    assert.doesNotMatch(render(loaded([scope])), /Lab \/ Shelf/);
    assert.match(render(loaded([scope]), true), /Lab \/ Shelf/);
    assert.match(render(loaded([])), /No equipment is kept here\./);
    assert.match(render(loaded([]), true), /No equipment is kept here or in any sublocation\./);
    assert.match(render(loading), /Loading equipment/);
    assert.match(render(failed), /could not be loaded/);
  });
});
