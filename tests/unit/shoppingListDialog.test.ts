import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import { keysAsCopy } from "./renderDetailTab";

import { ShoppingListDialog, type ShoppingListDialogCopy } from "@/app/shopping-list-dialog";
import type { ShoppingListDetail } from "@/server/shopping-lists/shoppingListMutations";

const copy = keysAsCopy<ShoppingListDialogCopy>(["multiAdd"]);
const nothing = () => {};

const item = {
  id: "item-1",
  partId: "part-1",
  partCatalogNumber: "NE555P",
  manufacturerName: "Texas Instruments",
  partDescription: "Timer",
  quantity: "150",
  description: "for the bench supply",
  orderedInPurchaseOrderId: null,
  estimateSupplierName: "TME",
  estimateLineCost: "320.00"
};
const list = {
  id: "list-1",
  name: "Restock",
  description: "Before the winter",
  items: [item, { ...item, id: "item-2", partCatalogNumber: "LM358P", orderedInPurchaseOrderId: "po-1", orderedInPurchaseOrderNumber: "PO-118" }],
  primaryCurrency: "PLN",
  estimatedTotal: "320.00",
  linesWithoutPrice: 3
} as unknown as ShoppingListDetail;

/** The dialog with the list it read, null when it is gone, or "unread" as it is before that. */
function dialogHtml(shown: ShoppingListDetail | null, stored: ShoppingListDetail | null | "unread" = shown) {
  const client = new QueryClient();
  if (shown && stored !== "unread") client.setQueryData(["shopping-list-detail", "bench", shown.id, "edit"], stored);
  return renderToStaticMarkup(
    createElement(
      QueryClientProvider,
      { client },
      createElement(ShoppingListDialog, {
        copy,
        list: shown,
        workspaceSlug: "bench",
        getErrorMessage: (error) => error,
        onClose: nothing,
        onSaved: nothing
      })
    )
  );
}

/** The id or name of every field of the list that can be typed in, in the order of the page. */
const openFields = (html: string) =>
  [...html.matchAll(/<(?:input|textarea)([^>]*)>/g)].flatMap(([, attributes = ""]) => {
    const name = /aria-label="([^"]*)"/.exec(attributes)?.[1] ?? /\bid="(shopping-list-[^"]*)"/.exec(attributes)?.[1];
    return name ? [name] : [];
  });

const LIST_FIELDS = ["shopping-list-name", "shopping-list-description"];

describe("ShoppingListDialog", () => {
  test("a list: its name and description, and every item with its fields", () => {
    const html = dialogHtml(list);
    assert.deepEqual(openFields(html), [
      ...LIST_FIELDS,
      "quantity: NE555P",
      "description: NE555P",
      "quantity: LM358P",
      "description: LM358P"
    ]);
    for (const control of ["addPartPlaceholder", "addMultipleItems", "removeItem: NE555P", "removeItem: LM358P"]) {
      assert.ok(html.includes(control), control);
    }
    assert.match(html, /editListTitle Restock/);
    assert.match(html, /NE555P.*320\.00 PLN.*LM358P.*orderedBadge: #PO-118/);
    assert.match(html, /estimatedTotal.*320\.00 PLN.*3 linesWithoutPrice/);
  });

  test("nothing to save as it opens, and the estimate stands", () => {
    const html = dialogHtml(list);
    assert.match(html, /<button[^>]*disabled=""[^>]*>saveList<\/button>/);
    assert.doesNotMatch(html, /changes? not saved|estimatedOnSave|estimateOnSave/);
  });

  test("a new list is the same dialog, empty", () => {
    const html = dialogHtml(null);
    assert.deepEqual(openFields(html), LIST_FIELDS);
    assert.match(html, /newListTitle.*noItemsToEdit/);
    assert.match(html, /<button(?![^>]*disabled="")[^>]*>createList<\/button>/);
    assert.doesNotMatch(html, /estimatedTotal|changes? not saved/);
  });

  test("nothing to type in before the list is read, nor when it is gone", () => {
    for (const [stored, message] of [["unread", "Loading..."], [null, "loadError"]] as const) {
      const html = dialogHtml(list, stored);
      assert.ok(html.includes(message), message);
      assert.deepEqual(openFields(html), []);
    }
  });
});
