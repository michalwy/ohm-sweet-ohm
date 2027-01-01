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
    price: "1499",
    currency: "PLN",
    orderNumber: "A-17"
  },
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
  const opened = openEquipmentForm(scope, "EUR");

  test("a new record sends what was filled in, and a currency only with a price", () => {
    const form = { ...openEquipmentForm(null, "PLN"), name: " Meter ", category: "Meters" };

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
      price: "12.50",
      currency: "PLN",
      orderNumber: null
    });
    assert.equal("purchase" in readNewEquipment({ ...form, price: "12.50" }, false), false);
  });

  test("an edit sends only what was changed", () => {
    assert.deepEqual(readEquipmentChanges(opened, opened, true), {});
    assert.deepEqual(readEquipmentChanges(opened, { ...opened, model: "", price: "1400" }, true), {
      model: null,
      purchase: { price: "1400" }
    });
    assert.deepEqual(readEquipmentChanges(opened, { ...opened, price: "" }, true), {
      purchase: { price: null, currency: null }
    });
    // Somebody who may not see the purchase has an empty form for it, and a save must not clear it.
    const hidden = openEquipmentForm({ ...scope, purchase: null }, "EUR");
    assert.deepEqual(readEquipmentChanges(hidden, { ...hidden, name: "Scope" }, false), { name: "Scope" });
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
    const empty = openEquipmentForm(null, "PLN");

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
  const tabs = (changed: Partial<EquipmentRecord> = {}, canReadPurchases = true, history = loaded([entry])) =>
    getEquipmentDetailTabs({
      canReadPurchases,
      equipment: { ...scope, ...changed },
      today: TODAY,
      detail: { ...history, data: history.data && { equipment: scope, history: history.data } }
    });
  const details = (...input: Parameters<typeof tabs>) => renderDetailTab(tabs(...input)[0].content);

  test("it has the record, its warranty and its purchase", () => {
    const html = details();

    for (const text of ["Lab / Shelf", "DS1ZA1", "Ends soon", "Meter Shop", "1499 PLN", "A-17", "Price per piece"]) {
      assert.ok(html.includes(text), text);
    }
    assert.match(html, /<a [^>]*href="https:\/\/example.com\/manual.pdf"[^>]*rel="noreferrer"[^>]*>Open the manual/);
    assert.doesNotMatch(html, /Lent to/);
    assert.match(details({ purchase: null }), /No purchase is recorded/);
    assert.match(details({ state: "LENT", lentTo: "Ola", lentUntil: "2027-02-10" }), /Lent to.*Ola.*Lent until/);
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
