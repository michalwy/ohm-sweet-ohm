import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { renderDetailTab } from "./renderDetailTab";

import {
  getPurchaseOrderDetailTabs,
  type PurchaseOrderDetailTabsCopy,
  type PurchaseOrderDetailTabsInput
} from "@/app/purchase-order-detail-tabs";

type Order = NonNullable<PurchaseOrderDetailTabsInput["order"]>;
type Item = Order["items"][number];
type Cost = Order["additionalCosts"][number];
type Receipt = Order["receipts"][number];
type Return = Order["returns"][number];

// Every text is its own key, so a test names what it looks for without the page's words.
const keys: object = new Proxy({}, { get: (_, key) => String(key) });
const copy = new Proxy({} as PurchaseOrderDetailTabsCopy, {
  get: (_, key) => {
    switch (key) {
      case "lifecycleStatusLabels":
      case "lifecycleBadgeLabels":
        return keys;
      case "receipts":
        return { line: "{quantity} × {item}", lineTarget: "to {location}", entered: "entered", undo: "undoReceipt", undone: "undone" };
      case "returns":
        return { summary: "{quantity} × {item}", source: "from {location}", states: keys, undo: "undoReturn", undone: "undone" };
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

const part: Item = {
  id: "item-1",
  partId: "part-1",
  partCatalogNumber: "NE555P",
  partDescription: "Timer, bipolar, DIP-8",
  manufacturerName: "Texas Instruments",
  partLifecycleStatus: "NRND",
  description: null,
  sourceShoppingListItemId: null,
  quantity: "20",
  receivedQuantity: "0",
  returnedQuantity: "0",
  goneQuantity: "0",
  outstandingQuantity: "0",
  supplierSku: "SKU-555",
  unitPrice: "1.0976",
  unitGrossPrice: "1.35",
  isPricedGross: true,
  priceEstimated: false,
  lineNetValue: "21.95",
  lineGrossValue: "27.00",
  lineNetValuePrimary: "94.39",
  lineGrossValuePrimary: "116.10",
  currency: "EUR",
  taxRate: null,
  notes: null,
  partDefaultLocationId: null,
  partCurrentStock: "0"
};

const freeText: Item = {
  ...part,
  id: "item-2",
  partId: null,
  partCatalogNumber: null,
  partDescription: null,
  manufacturerName: null,
  partLifecycleStatus: null,
  description: "Oscilloscope probe",
  supplierSku: null,
  partCurrentStock: null
};

const cost: Cost = {
  id: "cost-1",
  label: "Shipping",
  amount: "10.00",
  taxRate: null,
  grossAmount: "12.30",
  amountPrimary: "43.00",
  grossAmountPrimary: "52.89",
  entered: null,
  exchangeRate: null,
  afterReceipt: null
};

const lateCost: Cost = {
  ...cost,
  id: "cost-2",
  label: "Customs",
  entered: { currency: "USD", amount: "5.00", grossAmount: "6.15" },
  exchangeRate: { rate: "4.01", source: "PROVIDER", date: "2026-12-20" },
  afterReceipt: { inStock: "20.05", awaitingReceipt: "0.00", onOrderOnly: "0.00" }
};

const receipt: Receipt = {
  id: "receipt-1",
  receivedAt: "2026-12-10T10:00:00.000Z",
  createdAt: "2026-12-10T10:00:00.000Z",
  authorName: "Ada",
  undoneAt: null,
  undoneByName: null,
  lines: [{ itemId: "item-1", quantity: "8", goneQuantity: "0", replacement: false, locationName: "Drawer A", condition: "NEW" }]
};

const returned: Return = {
  id: "return-1",
  itemId: "item-1",
  quantity: "3",
  replacement: false,
  awaitedQuantity: "0",
  replacedQuantity: "0",
  reason: "bent pins",
  locationName: "Drawer A",
  condition: "NEW",
  createdAt: "2026-12-12T10:00:00.000Z",
  authorName: "Ada",
  undoneAt: null,
  undoneByName: null,
  undoable: true
};

const draft: Order = {
  id: "order-1",
  supplierId: "supplier-1",
  supplierName: "TME",
  sourceShoppingListId: null,
  status: "DRAFT",
  orderNumber: "PO-118",
  supplierOrderNumber: "ZS/88123",
  platform: "Allegro",
  currency: "EUR",
  taxRate: "23",
  priceEntryMode: "gross",
  supplierDefaultTaxRate: null,
  supplierDefaultPriceEntryMode: null,
  orderedAt: null,
  receivedAt: null,
  notes: "Ask for one parcel.",
  createdByName: "Grace",
  createdAt: "2026-12-01T10:00:00.000Z",
  updatedAt: "2026-12-01T10:00:00.000Z",
  totalNetValue: "31.95",
  totalGrossValue: "39.30",
  totalNetValuePrimary: "137.39",
  totalGrossValuePrimary: "168.99",
  additionalCosts: [cost],
  additionalCostsLocked: false,
  estimatedExchangeRate: { rate: "4.3", source: "PROVIDER", date: "2026-12-01" },
  lockedAfterReceipt: false,
  items: [part, freeText],
  receipts: [],
  returns: []
};

const waiting = { ...part, outstandingQuantity: "20" };
const partly = { ...part, receivedQuantity: "8", outstandingQuantity: "12" };
const whole = { ...part, receivedQuantity: "20" };

/** The order in every state it can be in. */
const states = {
  draft,
  ordered: { ...draft, status: "ORDERED", orderedAt: "2026-12-02T10:00:00.000Z", items: [waiting] },
  partlyReceived: {
    ...draft,
    status: "ORDERED",
    orderedAt: "2026-12-02T10:00:00.000Z",
    items: [partly],
    lockedAfterReceipt: true,
    additionalCostsLocked: true,
    receipts: [receipt]
  },
  received: {
    ...draft,
    status: "RECEIVED",
    orderedAt: "2026-12-02T10:00:00.000Z",
    receivedAt: "2026-12-10T10:00:00.000Z",
    items: [whole],
    lockedAfterReceipt: true,
    additionalCostsLocked: true,
    additionalCosts: [cost, lateCost],
    receipts: [receipt],
    returns: [returned]
  },
  closed: {
    ...draft,
    status: "CLOSED",
    items: [{ ...partly, outstandingQuantity: "0" }],
    lockedAfterReceipt: true,
    additionalCostsLocked: true,
    receipts: [receipt]
  },
  cancelled: { ...draft, status: "CANCELLED" }
} satisfies Record<string, Order>;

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
  isRemovingItem: false,
  isSavingPrice: false,
  getErrorMessage: (error) => error,
  onAddCost: nothing,
  onAddItem: nothing,
  onAddMultipleItems: nothing,
  onConfirmPrices: nothing,
  onEditCost: nothing,
  onEditItem: nothing,
  onInvalidLineTotal: nothing,
  onInvalidUnitPrice: nothing,
  onReceiptUndone: nothing,
  onRemoveCost: nothing,
  onRemoveItem: nothing,
  onReturnItem: nothing,
  onReturnUndone: nothing,
  onSavePrice: nothing
};

function tabHtml(id: string, order: Order | undefined, change: Partial<PurchaseOrderDetailTabsInput> = {}) {
  const tab = getPurchaseOrderDetailTabs({ ...input, ...change, order }).find((candidate) => candidate.id === id);
  assert.ok(tab, id);
  return renderDetailTab(tab.content);
}

/** The name of every button, in order. */
const buttonNames = (html: string) =>
  [...html.matchAll(/<button([^>]*)>(.*?)<\/button>/g)].map(
    ([, attributes = "", content = ""]) => /aria-label="([^"]*)"/.exec(attributes)?.[1] ?? content
  );

/** The value under a field's name, without its markup. */
const field = (html: string, label: string) =>
  new RegExp(`<dt[^>]*>${label}</dt><dd[^>]*>(.*?)</dd>`).exec(html)?.[1]?.replace(/<[^>]*>/g, "");

describe("getPurchaseOrderDetailTabs", () => {
  const summary = (order: Order | undefined, change: Partial<PurchaseOrderDetailTabsInput> = {}) =>
    getPurchaseOrderDetailTabs({ ...input, ...change, order }).map(({ id, count }) => [id, count]);

  test("there are five in every state, with the number of entries where they have one", () => {
    assert.deepEqual(summary(draft), [["items", 2], ["details", undefined], ["costs", 1], ["receipts", 0], ["returns", 0]]);
    assert.deepEqual(summary(states.received), [["items", 1], ["details", undefined], ["costs", 2], ["receipts", 1], ["returns", 1]]);
    for (const [name, order] of Object.entries(states)) {
      assert.deepEqual(summary(order).map(([id]) => id), ["items", "details", "costs", "receipts", "returns"], name);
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
        for (const id of ["items", "details", "costs", "receipts", "returns"]) {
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
    const headings = [...html.matchAll(/<th(?: [^>]*)?>(.*?)<\/th>/g)].map(([, text]) => text);

    assert.deepEqual(headings.slice(0, 9), [
      "part", "manufacturer", "itemDescription", "supplierSku", "quantity", "grossUnitPrice", "taxRateShort", "grossLineTotal", "received"
    ]);
    assert.match(html, /NE555P.*NRND.*<td[^>]*>Texas Instruments<\/td>.*Timer, bipolar, DIP-8.*<td[^>]*>SKU-555<\/td>.*>20<.*1\.35 EUR.*23%.*27\.00 EUR/);
    assert.match(html, /nonInventoryItem.*Oscilloscope probe/);
  });

  test("a net order shows net prices", () => {
    const html = tabHtml("items", { ...draft, priceEntryMode: "net" });
    assert.match(html, />unitPrice<.*>lineTotal<.*1\.0976 EUR.*21\.95 EUR/);
  });

  test("the buttons follow the order's state", () => {
    const itemButtons = (order: Order, canWrite = true) =>
      buttonNames(tabHtml("items", order, { canWrite })).filter((name) => !name.startsWith("Go to "));
    const change = ["addMultipleItems", "addItem", "editItem", "removeItem"];

    assert.deepEqual(itemButtons(states.ordered), change);
    assert.deepEqual(itemButtons({ ...draft, items: [part] }), change);
    assert.deepEqual(itemButtons(states.partlyReceived), ["returnItem: NE555P"]);
    assert.deepEqual(itemButtons(states.received), ["returnItem: NE555P"]);
    assert.deepEqual(itemButtons(states.closed), ["returnItem: NE555P"]);
    assert.deepEqual(itemButtons(states.cancelled), []);
    assert.deepEqual(itemButtons(states.received, false), []);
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

describe("Costs, Receipts and Returns", () => {
  test("Costs: the amounts, and where a late one in another currency went", () => {
    const html = tabHtml("costs", states.received);
    assert.match(html, /Shipping.*23%.*12\.30 EUR.*Customs.*6\.15 USD · 1 USD = 4\.01 PLN on 2026-12-20 · 20\.05 PLN on stock/);
    assert.match(html, /additionalCostsLockedNotice/);
  });

  test("Costs: the buttons follow the order's state, and a late cost is only removed", () => {
    const costButtons = (order: Order, canWrite = true) => buttonNames(tabHtml("costs", order, { canWrite }));

    assert.deepEqual(costButtons(draft), ["addAdditionalCost", "editAdditionalCost", "removeCost"]);
    assert.deepEqual(costButtons(states.partlyReceived), ["addAdditionalCost"]);
    assert.deepEqual(costButtons(states.received), ["addAdditionalCost", "removeCost"]);
    assert.ok(!costButtons(states.cancelled).includes("addAdditionalCost"));
    assert.deepEqual(costButtons(states.received, false), []);
  });

  test("Receipts and Returns: each entry with its Undo, for somebody who may change orders", () => {
    assert.match(tabHtml("receipts", states.received), /8 × NE555P.*to Drawer A/);
    assert.deepEqual(buttonNames(tabHtml("receipts", states.received)), ["undoReceipt: 8 × NE555P"]);
    assert.match(tabHtml("returns", states.received), /3 × NE555P.*money.*from Drawer A · Ada · bent pins/);
    assert.deepEqual(buttonNames(tabHtml("returns", states.received)), ["undoReturn: 3 × NE555P"]);

    for (const id of ["receipts", "returns"]) {
      assert.deepEqual(buttonNames(tabHtml(id, states.received, { canWrite: false })), [], id);
    }
  });

  test("an order received before receipts were kept does not say that nothing came", () => {
    assert.match(tabHtml("receipts", draft), /noReceipts/);
    const html = tabHtml("receipts", { ...states.received, receipts: [] });
    assert.match(html, /receiptsNotKept/);
    assert.doesNotMatch(html, /noReceipts/);
    assert.match(tabHtml("returns", draft), /noReturns/);
  });
});
