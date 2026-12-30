import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import "./withoutServerActions";

import { getPartDetailTabs, type PartDetailTabsCopy, type PartDetailTabsInput } from "@/app/part-detail-tabs";
import { WorkspaceProvider } from "@/app/workspace-context";

// Every text is its own key, so a test names what it looks for without the page's words.
const copy = new Proxy({} as PartDetailTabsCopy, {
  get: (_, key) =>
    key === "lifecycleStatusLabels" || key === "buildStates" ? new Proxy({}, { get: (_, name) => name }) : key
});

const loaded = <Data>(data: Data) => ({ data, isLoading: false, isError: false });
const loading = { data: undefined, isLoading: true, isError: false };
const failed = { data: undefined, isLoading: false, isError: true };

const build = { designName: "Bench supply", revisionNumber: 2, targetQuantity: 5, state: "STARTED" as const };

const input: PartDetailTabsInput = {
  copy,
  part: {
    id: "part-1",
    description: "Dual op amp, DIP-8",
    minimumStock: "10",
    balanceQuantity: "27",
    lifecycleStatus: "NRND",
    replacedBy: { id: "part-2", catalogNumber: "LM358BP", manufacturerName: "Texas Instruments" },
    replaces: [],
    attributeValues: [{ attributeId: "channels", displayValue: "2 channels" }]
  } as unknown as PartDetailTabsInput["part"],
  workspaceSlug: "bench",
  workspaceAttributes: [
    { id: "channels", name: "Channels", type: "TEXT" }
  ] as unknown as PartDetailTabsInput["workspaceAttributes"],
  primaryCurrency: "PLN",
  canReadInventory: true,
  canReadPurchaseOrders: true,
  canReadShoppingLists: true,
  canReadBuilds: true,
  balances: loaded({
    balances: [
      { locationId: "a", quantity: "12", availableQuantity: "9", conditions: [{ condition: "NEW", quantity: "12" }] },
      { locationId: "b", quantity: "5", availableQuantity: "5", conditions: [{ condition: "USED", quantity: "5" }] },
      { locationId: "c", quantity: "0", availableQuantity: "0", conditions: [] }
    ],
    conditions: [
      { condition: "NEW", quantity: "12", avgNetCost: "1.34" },
      { condition: "USED", quantity: "5", avgNetCost: null }
    ]
  } as unknown as NonNullable<PartDetailTabsInput["balances"]["data"]>),
  locations: loaded([
    { id: "a", name: "Drawer A" },
    { id: "b", name: "Drawer B" }
  ]),
  chosenStockCondition: "",
  onChooseStockCondition: () => {},
  purchaseOrders: loaded([
    {
      orderId: "order-1",
      orderNumber: "PO-118",
      supplierName: "TME",
      status: "DRAFT",
      orderedAt: null,
      quantity: "10",
      unitPriceNet: "1.3171",
      unitPriceGross: "1.62",
      currency: "PLN",
      unitPriceNetPrimary: "1.3171",
      unitPriceGrossPrimary: "1.62"
    }
  ]),
  shoppingLists: loaded([{ shoppingListId: "list-1", shoppingListName: "Restock", quantity: "20", notes: "tubes" }]),
  buildAllocations: loaded([{ ...build, buildId: "build-1", allocatedQty: 0, reservedQty: 4 }]),
  productionBuilds: loaded([{ ...build, buildId: "build-2", inProductionQty: 3 }])
};

function render(content: ReactNode) {
  const workspace = { workspaceSlug: "bench", children: content };
  return renderToStaticMarkup(
    createElement(QueryClientProvider, { client: new QueryClient() }, createElement(WorkspaceProvider, workspace))
  );
}

function tabHtml(id: string, change: Partial<PartDetailTabsInput> = {}) {
  const tab = getPartDetailTabs({ ...input, ...change }).find((candidate) => candidate.id === id);
  assert.ok(tab, id);
  return render(tab.content);
}

const summary = (change: Partial<PartDetailTabsInput> = {}) =>
  getPartDetailTabs({ ...input, ...change }).map(({ id, count }) => [id, count]);

const ONLY_PARTS = {
  canReadInventory: false,
  canReadPurchaseOrders: false,
  canReadShoppingLists: false,
  canReadBuilds: false,
  balances: loading,
  locations: loading,
  purchaseOrders: loading,
  shoppingLists: loading,
  buildAllocations: loading,
  productionBuilds: loading
};

describe("getPartDetailTabs", () => {
  test("with every permission there are five, each with its number of entries", () => {
    assert.deepEqual(summary(), [
      ["details", undefined],
      ["stock", 2],
      ["purchase-orders", 1],
      ["shopping-lists", 1],
      ["builds", 2]
    ]);
  });

  test("somebody who may only read parts has the details alone, without the balance", () => {
    assert.deepEqual(summary(ONLY_PARTS), [["details", undefined]]);

    const html = tabHtml("details", ONLY_PARTS);
    assert.doesNotMatch(html, /balance/);
    assert.match(html, /Channels/);
    assert.match(html, /2 channels/);
  });

  test("each permission brings its own tab and no other", () => {
    const withOne = (permission: keyof PartDetailTabsInput) =>
      summary({ ...ONLY_PARTS, [permission]: true }).map(([id]) => id);

    assert.deepEqual(withOne("canReadInventory"), ["details", "stock"]);
    assert.deepEqual(withOne("canReadPurchaseOrders"), ["details", "purchase-orders"]);
    assert.deepEqual(withOne("canReadShoppingLists"), ["details", "shopping-lists"]);
    assert.deepEqual(withOne("canReadBuilds"), ["details", "builds"]);
  });

  test("there is no number while the entries load, and none after a failure", () => {
    for (const query of [loading, failed]) {
      const counts = summary({
        balances: query,
        purchaseOrders: query,
        shoppingLists: query,
        productionBuilds: query
      }).map(([, count]) => count);
      assert.deepEqual(counts, [undefined, undefined, undefined, undefined, undefined]);
    }
  });
});

describe("what the part's tabs hold", () => {
  test("Details: the description, the figures, the replacement, the attributes and the prices", () => {
    const html = tabHtml("details");

    for (const text of ["Dual op amp, DIP-8", "27", "10", "NRND", "Texas Instruments LM358BP", "Channels", "2 channels", "Supplier prices"]) {
      assert.ok(html.includes(text), text);
    }
  });

  test("Stock: every location that holds some, and the stock by condition", () => {
    const html = tabHtml("stock");

    assert.match(html, /Drawer A.*Drawer B/);
    assert.match(html, /stockByCondition/);
    assert.match(html, /1\.34 PLN/);
  });

  test("Stock: narrowed to a condition, and back to all for a part that holds none of it", () => {
    const narrowed = tabHtml("stock", { chosenStockCondition: "USED" });
    assert.doesNotMatch(narrowed, /Drawer A/);
    assert.match(narrowed, /Drawer B/);

    assert.match(tabHtml("stock", { chosenStockCondition: "SALVAGED" }), /Drawer A/);
  });

  test("Purchase orders, shopping lists and builds: their rows", () => {
    assert.match(tabHtml("purchase-orders"), /PO-118.*TME.*1\.3171 PLN.*1\.62 PLN/);
    assert.match(tabHtml("shopping-lists"), /Restock.*20.*tubes/);
    assert.match(tabHtml("builds"), /buildAllocations.*Bench supply r2 ×5.*productionBuilds.*Bench supply r2 ×5/);
  });

  test("a tab with nothing in it says so, and one that failed does not say that it is empty", () => {
    const empty = {
      balances: loaded({ balances: [], conditions: [] } as unknown as NonNullable<PartDetailTabsInput["balances"]["data"]>),
      purchaseOrders: loaded([]),
      shoppingLists: loaded([]),
      buildAllocations: loaded([]),
      productionBuilds: loaded([])
    };
    const messages = { stock: "noStock", "purchase-orders": "noPurchaseOrders", "shopping-lists": "noShoppingLists", builds: "noBuilds" };

    for (const [id, message] of Object.entries(messages)) {
      assert.match(tabHtml(id, empty), new RegExp(message), id);

      const html = tabHtml(id, {
        balances: failed,
        purchaseOrders: failed,
        shoppingLists: failed,
        buildAllocations: failed
      });
      assert.match(html, /requestFailed/, id);
      assert.doesNotMatch(html, new RegExp(message), id);
    }
  });
});
