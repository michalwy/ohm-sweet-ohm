import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { failed, keysAsCopy, loaded, loading, renderDetailTab, withoutListControls } from "./renderDetailTab";

import {
  getShoppingListDetailTabs,
  type ShoppingListDetailTabsCopy,
  type ShoppingListDetailTabsInput
} from "@/app/shopping-list-detail-tabs";

const item = {
  id: "item-1",
  partId: "part-1",
  partCatalogNumber: "NE555P",
  manufacturerName: "Texas Instruments",
  partDescription: "Timer",
  partLifecycleStatus: null,
  quantity: "150",
  description: "for the bench supply",
  orderedInPurchaseOrderId: null,
  estimateSupplierName: "TME",
  estimateUnitPrice: "0.50",
  estimateCurrency: "EUR",
  estimateRecordedAt: "2026-12-01T10:00:00.000Z",
  estimateLineCost: "320.00",
  cheaperSupplierName: "DigiKey",
  cheaperLineCost: "300.00"
};
const orderedItem = {
  ...item,
  id: "item-2",
  partCatalogNumber: "LM358P",
  orderedInPurchaseOrderId: "order-1",
  orderedInPurchaseOrderNumber: "PO-118"
};

const list = {
  id: "list-1",
  name: "Restock",
  description: "Before the winter",
  status: "open" as const,
  createdAt: "2026-12-01T10:00:00.000Z",
  updatedAt: "2026-12-01T10:00:00.000Z",
  itemCount: 2,
  createdByName: "Dana"
};
const detail = {
  ...list,
  items: [item, orderedItem],
  primaryCurrency: "PLN",
  estimatedTotal: "320.00",
  linesWithoutPrice: 3,
  oldExchangeRates: [{ currency: "EUR", rate: "4.21", date: "2026-11-01" }]
} as unknown as NonNullable<ShoppingListDetailTabsInput["detail"]["data"]>;

const input: ShoppingListDetailTabsInput = {
  copy: {
    ...Object.fromEntries(
      ["convertToOrder", "noItems", "quantity", "loadingDetails", "requestFailed", "description", "createdBy", "estimatedTotal", "linesWithoutPrice", "cheaperAt", "orderedBadge", "listItems", "detailsTab"].map((key) => [key, key])
    ),
    oldExchangeRate: "old rate {from} {rate} {to} {date}",
    lifecycleBadgeLabels: keysAsCopy(),
    lifecycleStatusLabels: keysAsCopy()
  } as unknown as ShoppingListDetailTabsCopy,
  list,
  detail: loaded(detail),
  canWrite: true,
  canConvert: true,
  selectedItemIds: new Set(),
  onToggleItems: () => {},
  onConvert: () => {},
  onSaveInline: async () => null,
  onInlineLost: () => {}
};

function tabHtml(id: string, change: Partial<ShoppingListDetailTabsInput> = {}) {
  const tab = getShoppingListDetailTabs({ ...input, ...change }).find((candidate) => candidate.id === id);
  assert.ok(tab, id);
  return renderDetailTab(tab.content);
}

describe("getShoppingListDetailTabs", () => {
  test("Items first, with their number, then Details", () => {
    const summary = (change: Partial<ShoppingListDetailTabsInput>) =>
      getShoppingListDetailTabs({ ...input, ...change }).map(({ id, count }) => [id, count]);

    assert.deepEqual(summary({}), [["items", 2], ["details", undefined]]);
    assert.deepEqual(summary({ detail: loading }), [["items", undefined], ["details", undefined]]);
  });

  test("Items: every line with its estimate, the total and the old rate", () => {
    const html = tabHtml("items");

    for (const text of ["NE555P", "Texas Instruments", "Timer", "150", "for the bench supply", "320.00 PLN", "cheaperAt DigiKey: 300.00 PLN", "orderedBadge: #PO-118", "3 linesWithoutPrice", "old rate EUR 4.21 PLN 2026-11-01"]) {
      assert.ok(html.includes(text), text);
    }
  });

  test("Items: quantity and description are edited where they stand, and nothing else changes a line", () => {
    // Beside the links to the parts.
    const buttons = (html: string) =>
      [...withoutListControls(html).matchAll(/<button[^>]*aria-label="(?!Go to)([^"]*)"/g)].map(([, label]) => label);

    assert.deepEqual(buttons(tabHtml("items")), [
      "quantity: NE555P, 150",
      "description: NE555P, for the bench supply",
      "quantity: LM358P, 150",
      "description: LM358P, for the bench supply"
    ]);
    assert.deepEqual(buttons(tabHtml("items", { canWrite: false })), []);
    assert.deepEqual(buttons(tabHtml("details")), ["description, Before the winter"]);
    assert.deepEqual(buttons(tabHtml("details", { detail: loading })), []);
  });

  test("Items: the way to an order is there once something is selected", () => {
    assert.doesNotMatch(tabHtml("items"), /convertToOrder/);
    assert.match(tabHtml("items", { selectedItemIds: new Set(["item-1"]) }), /convertToOrder \(1\)/);
  });

  test("Items: all is checked with every line that is not on an order yet, and those cannot be", () => {
    const boxes = (html: string) =>
      [...html.matchAll(/<input([^>]*)>/g)].map(([, attributes = ""]) =>
        [/ checked=/.test(attributes), / disabled=/.test(attributes)]
      );

    assert.deepEqual(boxes(tabHtml("items")), [[false, false], [false, false], [false, true]]);
    assert.deepEqual(boxes(tabHtml("items", { selectedItemIds: new Set(["item-1"]) })), [
      [true, false],
      [true, false],
      [false, true]
    ]);
  });

  test("Items: loading, a failure and an empty list are told apart", () => {
    const messages = { loadingDetails: loading, requestFailed: failed, noItems: loaded({ ...detail, items: [] }) };

    for (const [message, query] of Object.entries(messages)) {
      const html = tabHtml("items", { detail: query });
      for (const other of Object.keys(messages)) {
        assert.equal(html.includes(other), other === message, `${other} while ${message}`);
      }
    }
  });

  test("Details: the whole description and who made the list", () => {
    const html = tabHtml("details");

    assert.match(html, /Before the winter/);
    assert.match(html, /Dana/);
  });
});
