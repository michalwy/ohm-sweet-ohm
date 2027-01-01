import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { draft, equipmentLine, equipmentRecords, freeText, otherParcel, parcel, part, states, whole, type Order } from "./purchaseOrderFixtures";
import { renderDetailTab, withoutListControls } from "./renderDetailTab";

import {
  getPurchaseOrderDetailTabs,
  type PurchaseOrderDetailTabsCopy,
  type PurchaseOrderDetailTabsInput
} from "@/app/purchase-order-detail-tabs";

// Every text is its own key, so a test names what it looks for without the page's words.
const keys: object = new Proxy({}, { get: (_, key) => String(key) });
const copy = new Proxy({} as PurchaseOrderDetailTabsCopy, {
  get: (_, key) => {
    switch (key) {
      case "lifecycleStatusLabels":
      case "lifecycleBadgeLabels":
        return keys;
      case "receipts":
        return { line: "{quantity} × {item}", lineTarget: "to {location}", entered: "entered", date: { changeDate: "changeDate" }, undo: "undoReceipt", undone: "undone" };
      case "returns":
        return { summary: "{quantity} × {item}", source: "from {location}", states: keys, undo: "undoReturn", undone: "undone" };
      case "parcels":
        return keys;
      case "costRate":
        return "{rate} on {date}";
      case "estimatedRateValue":
        return "1 {from} = {rate} {to}, {source}";
      case "rateSourceProvider":
        return "ECB {date}";
      case "lateCostInStock":
        return "{amount} on stock";
      case "pricesEstimatedNotice":
      case "pricesEstimatedLockedNotice":
        return `${key} {count}`;
      case "returnedCount":
      case "awaitedCount":
        return `${key} {quantity}`;
      default:
        return key;
    }
  }
});

const nothing = () => {};
const input: PurchaseOrderDetailTabsInput = {
  copy,
  order: draft,
  isFailed: false,
  canWrite: true,
  closeLabel: "close",
  primaryCurrency: "PLN",
  workspaceSlug: "bench",
  isConfirmingPrices: false,
  getErrorMessage: (error) => error,
  onAddCost: nothing,
  onConfirmPrices: nothing,
  onInlineLost: nothing,
  onReceiptDateChanged: nothing,
  onReceiptUndone: nothing,
  onRemoveCost: nothing,
  onAddToEquipment: nothing,
  onAddToEquipmentUndone: nothing,
  onReturnItem: nothing,
  onReturnUndone: nothing,
  onSaveInline: async () => null,
  onSaveParcels: async () => null
};

function tabHtml(id: string, order: Order | undefined, change: Partial<PurchaseOrderDetailTabsInput> = {}) {
  const tab = getPurchaseOrderDetailTabs({ ...input, ...change, order }).find((candidate) => candidate.id === id);
  assert.ok(tab, id);
  return renderDetailTab(tab.content);
}

/** The name of every button, in order. */
const buttonNames = (html: string) =>
  [...withoutListControls(html).matchAll(/<button([^>]*)>(.*?)<\/button>/g)].map(
    ([, attributes = "", content = ""]) => /aria-label="([^"]*)"/.exec(attributes)?.[1] ?? content
  );

/** The value under a field's name, without its markup. */
const field = (html: string, label: string) =>
  new RegExp(`<dt[^>]*>${label}</dt><dd[^>]*>(.*?)</dd>`).exec(html)?.[1]?.replace(/<[^>]*>/g, "");

describe("getPurchaseOrderDetailTabs", () => {
  const summary = (order: Order | undefined, change: Partial<PurchaseOrderDetailTabsInput> = {}) =>
    getPurchaseOrderDetailTabs({ ...input, ...change, order }).map(({ id, count }) => [id, count]);

  test("there are six in every state, with the number of entries where they have one", () => {
    assert.deepEqual(summary(draft), [["items", 2], ["details", undefined], ["costs", 1], ["parcels", 0], ["receipts", 0], ["returns", 0]]);
    assert.deepEqual(summary(states.received), [["items", 1], ["details", undefined], ["costs", 2], ["parcels", 0], ["receipts", 1], ["returns", 1]]);
    for (const [name, order] of Object.entries(states)) {
      assert.deepEqual(summary(order).map(([id]) => id), ["items", "details", "costs", "parcels", "receipts", "returns"], name);
    }
  });

  test("while the order loads, and when it could not be read, every tab says so and has no number", () => {
    for (const isFailed of [false, true]) {
      for (const [id, count] of summary(undefined, { isFailed })) {
        assert.equal(count, undefined);
        assert.match(tabHtml(String(id), undefined, { isFailed }), isFailed ? /requestFailed/ : /loadingDetails/);
      }
    }
  });

  test("no tab is blank, in any state, for a reader too", () => {
    for (const [name, order] of Object.entries(states)) {
      for (const canWrite of [true, false]) {
        for (const id of ["items", "details", "costs", "parcels", "receipts", "returns"]) {
          const text = tabHtml(id, { ...order, items: [], additionalCosts: [] }, { canWrite }).replace(/<button.*?<\/button>|<[^>]*>/g, "");
          assert.notEqual(text.trim(), "", `${name} ${id}`);
        }
      }
    }
  });
});

describe("Items", () => {
  test("the manufacturer, the description and the supplier SKU have columns of their own", () => {
    const html = tabHtml("items", draft);
    const headings = [...html.matchAll(/<th(?: [^>]*)?>(.*?)<\/th>/g)].map(([, heading = ""]) => heading.replace(/<[^>]*>/g, ""));

    assert.deepEqual(headings.slice(0, 9), [
      "part", "manufacturer", "itemDescription", "supplierSku", "quantity", "grossUnitPrice", "taxRateShort", "grossLineTotal", "received"
    ]);
    assert.match(html, /NE555P.*NRND.*<td[^>]*>Texas Instruments<\/td>.*Timer, bipolar, DIP-8.*>SKU-555<.*>20<.*>1\.35 EUR<.*23%.*>27\.00 EUR</);
    assert.match(html, /nonInventoryItem.*Oscilloscope probe/);
  });

  test("a net order shows net prices", () => {
    const html = tabHtml("items", { ...draft, priceEntryMode: "net" });
    assert.match(html, />unitPrice<.*>lineTotal<.*1\.0976 EUR.*21\.95 EUR/);
  });

  test("the buttons follow the order's state", () => {
    const itemButtons = (order: Order, canWrite = true) =>
      buttonNames(tabHtml("items", order, { canWrite })).filter((name) => !/^Go to |: .*, /.test(name));

    // Items are added, edited and removed in the order's dialog (#805).
    assert.deepEqual(itemButtons(states.ordered), []);
    assert.deepEqual(itemButtons(draft), []);
    assert.deepEqual(itemButtons(states.partlyReceived), ["returnItem: NE555P"]);
    assert.deepEqual(itemButtons(states.received), ["returnItem: NE555P"]);
    assert.deepEqual(itemButtons(states.closed), ["returnItem: NE555P"]);
    assert.deepEqual(itemButtons(states.cancelled), []);
    assert.deepEqual(itemButtons(states.received, false), []);
  });

  test("what was received without a record is added to equipment, and that is undone (#896)", () => {
    const itemButtons = (order: Order, canWrite = true) =>
      buttonNames(tabHtml("items", order, { canWrite })).filter((name) => !/^Go to |: .*, /.test(name));
    const received = { ...freeText, receivedQuantity: "20" };
    const bought = { ...states.received, items: [received], equipment: [] };
    const both = ["Add to equipment: Oscilloscope probe", "returnItem: Oscilloscope probe"];
    assert.deepEqual(itemButtons(bought), both);
    assert.deepEqual(itemButtons({ ...states.closed, items: [received] }), both);
    assert.deepEqual(itemButtons({ ...states.partlyReceived, items: [{ ...received, receivedQuantity: "1" }] }), both);
    assert.deepEqual(itemButtons(bought, false), []);
    assert.deepEqual(itemButtons({ ...bought, items: [{ ...received, quantity: "2.5" }] }), ["returnItem: Oscilloscope probe"]);

    const line = { ...equipmentLine, receivedQuantity: "2" };
    const inRecords = { ...states.received, items: [line], equipment: equipmentRecords };
    assert.deepEqual(itemButtons(inRecords), ["returnItem: Bench scope"]);
    const later = equipmentRecords.map((row) => ({ ...row, addedLater: true }));
    assert.deepEqual(itemButtons({ ...inRecords, equipment: later }), ["Undo adding: Bench scope", "returnItem: Bench scope"]);
    // One of two was received by the release before, without a record.
    assert.deepEqual(itemButtons({ ...inRecords, equipment: [later[0]!] }), [
      "Add to equipment: Bench scope",
      "Undo adding: Bench scope",
      "returnItem: Bench scope"
    ]);
  });

  test("the SKU, the quantity and the prices are edited in their cells until anything arrived (#807)", () => {
    const inline = (order: Order, canWrite = true) =>
      buttonNames(tabHtml("items", order, { canWrite })).filter((name) => /: .*, /.test(name));

    assert.deepEqual(inline(states.ordered), [
      "supplierSku: NE555P, SKU-555",
      "quantity: NE555P, 20",
      "grossUnitPrice: NE555P, 1.35",
      "grossLineTotal: NE555P, 27.00"
    ]);
    assert.equal(inline(draft).length, 8);
    for (const order of [states.partlyReceived, states.received, states.closed, states.cancelled]) {
      assert.deepEqual(inline(order), [], order.status);
    }
    assert.deepEqual(inline(draft, false), []);
  });

  test("why nothing can change is said while the order still waits for items", () => {
    assert.match(tabHtml("items", states.partlyReceived), /orderLockedNotice/);
    for (const order of [states.ordered, states.received, states.closed]) {
      assert.doesNotMatch(tabHtml("items", order), /orderLockedNotice/);
    }
  });

  test("estimated prices are announced with their button until the order is final", () => {
    const items = [{ ...part, priceEstimated: true }];

    assert.match(tabHtml("items", { ...draft, items }), /pricesEstimatedNotice 1.*confirmPrices.*priceEstimated</);
    assert.match(tabHtml("items", { ...states.partlyReceived, items }), /pricesEstimatedLockedNotice 1.*confirmPrices/);
    assert.doesNotMatch(tabHtml("items", { ...states.received, items }), /confirmPrices/);
    assert.doesNotMatch(tabHtml("items", draft), /confirmPrices/);
  });

  test("what was returned, and what is awaited, is under the received quantity", () => {
    const html = tabHtml("items", {
      ...states.received,
      status: "ORDERED",
      items: [{ ...whole, returnedQuantity: "3", outstandingQuantity: "3" }]
    });
    assert.match(html, /returnedCount 3.*awaitedCount 3/);
  });

  test("equipment says so, with links to its records or to the one it adds to (#895)", () => {
    const html = tabHtml("items", { ...states.received, items: [equipmentLine], equipment: equipmentRecords });
    assert.match(html, /Equipment<.*Bench scope<.*Bench scope \(SN-1\).*Bench scope \(SN-2\)/);
    assert.doesNotMatch(html, /nonInventoryItem/);

    const more = { ...equipmentLine, equipmentId: "equipment-9", equipmentName: "Probe" };
    assert.match(tabHtml("items", { ...draft, items: [more] }), /More of Probe/);
  });
});

describe("Details", () => {
  test("every field of the order, those of the dialog too", () => {
    const html = tabHtml("details", states.received);
    const expected = {
      supplier: "TME",
      orderNumber: "PO-118",
      supplierOrderNumber: "ZS/88123",
      platform: "Allegro",
      currency: "EUR",
      priceEntryMode: "priceEntryModeGross",
      taxRate: "23",
      createdBy: "Grace",
      notes: "Ask for one parcel.",
      totalNetValue: "31.95 EUR≈137.39 PLN",
      totalGrossValue: "39.30 EUR≈168.99 PLN",
      estimatedRate: "1 EUR = 4.3 PLN, ECB 2026-12-01"
    };

    for (const [label, value] of Object.entries(expected)) assert.equal(field(html, label), value, label);
    for (const label of ["orderedAt", "receivedAt", "created"]) assert.match(field(html, label) ?? "", /2026/, label);
  });

  test("the supplier's number, the platform and the notes are edited where they stand until it is cancelled (#807)", () => {
    const names = (order: Order, canWrite = true) => buttonNames(tabHtml("details", order, { canWrite }));
    const inline = ["supplierOrderNumber, ZS/88123", "platform, Allegro", "notes, Ask for one parcel."];

    for (const order of [states.draft, states.ordered, states.partlyReceived, states.received, states.closed]) {
      assert.deepEqual(names(order), inline, order.status);
    }
    assert.deepEqual(names(states.cancelled), []);
    assert.deepEqual(names(draft, false), []);
  });

  test("an empty field stays, and says that it has no value", () => {
    const html = tabHtml("details", { ...draft, platform: null, notes: null, totalNetValue: null, totalGrossValue: null });
    for (const label of ["platform", "notes", "orderedAt", "receivedAt", "totalNetValue", "totalGrossValue"]) {
      assert.match(field(html, label) ?? "", /no value/, label);
    }
  });

  test("an order in the primary currency has no second amount and no rate", () => {
    const html = tabHtml("details", { ...draft, currency: "PLN", estimatedExchangeRate: null });
    assert.equal(field(html, "totalGrossValue"), "39.30 PLN");
    assert.equal(field(html, "estimatedRate"), undefined);
  });
});

describe("Parcels (#851)", () => {
  const parcels = [parcel, otherParcel];

  test("each with its carrier and its link, opened beside the app", () => {
    const html = tabHtml("parcels", { ...states.ordered, parcels });
    assert.match(html, /InPost.*<a [^>]*href="https:\/\/inpost\.pl\/sledzenie-przesylek\?number=600123"[^>]*>600123<\/a>/);
    assert.match(html, /Other.*<a [^>]*href="https:\/\/track\.example\/a\?b=1"[^>]*>trackingPage<\/a>/);
    for (const [link] of html.matchAll(/<a [^>]*>/g)) assert.match(link, /rel="noopener noreferrer" target="_blank"/);
  });

  test("they change from the day the order is placed, also once it is received or closed", () => {
    // The last three are those of the closed dialog that asks before one is removed.
    const names = (order: Order, canWrite = true) =>
      buttonNames(tabHtml("parcels", { ...order, parcels: [parcel] }, { canWrite })).slice(0, -3);

    for (const order of [states.ordered, states.partlyReceived, states.received, states.closed]) {
      assert.deepEqual(names(order), ["add", "edit: InPost 600123", "remove"], order.status);
      assert.deepEqual(names(order, false), [], order.status);
    }
    assert.deepEqual(names(draft), []);
    assert.deepEqual(names(states.cancelled), []);
  });

  test("a draft says when they can be added", () => {
    assert.match(tabHtml("parcels", draft), /notOnDraft/);
    assert.match(tabHtml("parcels", states.ordered), /none/);
  });
});

describe("Costs, Receipts and Returns", () => {
  test("Costs: the amounts, and where a late one in another currency went", () => {
    const html = tabHtml("costs", states.received);
    assert.match(html, /Shipping.*23%.*12\.30 EUR.*Customs.*6\.15 USD · 1 USD = 4\.01 PLN on 2026-12-20 · 20\.05 PLN on stock/);
    assert.match(html, /additionalCostsLockedNotice/);
  });

  test("Costs: only a cost that comes after a receipt is added and removed here (#714, #805)", () => {
    const costButtons = (order: Order, canWrite = true) => buttonNames(tabHtml("costs", order, { canWrite }));

    assert.deepEqual(costButtons(draft), []);
    assert.deepEqual(costButtons(states.ordered), []);
    assert.deepEqual(costButtons(states.partlyReceived), ["addAdditionalCost"]);
    assert.deepEqual(costButtons(states.received), ["addAdditionalCost", "removeCost"]);
    assert.ok(!costButtons(states.cancelled).includes("addAdditionalCost"));
    assert.deepEqual(costButtons(states.received, false), []);
  });

  test("Receipts and Returns: each entry with its Undo, for somebody who may change orders", () => {
    assert.match(tabHtml("receipts", states.received), /8 × NE555P.*to Drawer A/);
    assert.deepEqual(buttonNames(tabHtml("receipts", states.received)), ["changeDate: 8 × NE555P", "undoReceipt: 8 × NE555P"]);
    assert.match(tabHtml("returns", states.received), /3 × NE555P.*money.*from Drawer A · Ada · bent pins/);
    assert.deepEqual(buttonNames(tabHtml("returns", states.received)), ["undoReturn: 3 × NE555P"]);

    for (const id of ["receipts", "returns"]) {
      assert.deepEqual(buttonNames(tabHtml(id, states.received, { canWrite: false })), [], id);
    }
  });

  test("Receipts and Returns name the equipment records they made or took back (#895)", () => {
    const order = { ...states.received, equipment: equipmentRecords };
    assert.match(tabHtml("receipts", order), /Equipment: .*Bench scope \(SN-1\).*Bench scope \(SN-2\)/);
    const returns = order.returns.map((row) => ({ ...row, equipmentId: "equipment-1", equipmentName: "Bench scope (SN-1)" }));
    assert.match(tabHtml("returns", { ...order, returns }), /Equipment: .*Bench scope \(SN-1\)/);
  });

  test("an order received before receipts were kept does not say that nothing came", () => {
    assert.match(tabHtml("receipts", draft), /noReceipts/);
    const html = tabHtml("receipts", { ...states.received, receipts: [] });
    assert.match(html, /receiptsNotKept/);
    assert.doesNotMatch(html, /noReceipts/);
    assert.match(tabHtml("returns", draft), /noReturns/);
  });
});
