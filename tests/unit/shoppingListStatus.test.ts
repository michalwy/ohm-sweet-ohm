import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { getShoppingListStatus, toShoppingListStatusFilter } from "@/lib/shoppingListStatus";

describe("the status of a shopping list (#868)", () => {
  test("is ordered only when it has items and none of them is open", () => {
    assert.equal(getShoppingListStatus({ itemCount: 0, openItemCount: 0 }), "open");
    assert.equal(getShoppingListStatus({ itemCount: 2, openItemCount: 2 }), "open");
    assert.equal(getShoppingListStatus({ itemCount: 2, openItemCount: 1 }), "open");
    assert.equal(getShoppingListStatus({ itemCount: 2, openItemCount: 0 }), "ordered");
  });

  test("the page shows the open lists unless its address names another choice", () => {
    for (const value of ["", null, undefined, "open", "done"]) {
      assert.equal(toShoppingListStatusFilter(value), "open", String(value));
    }

    assert.equal(toShoppingListStatusFilter("ordered"), "ordered");
    assert.equal(toShoppingListStatusFilter("all"), "all");
    assert.equal(toShoppingListStatusFilter("open,ordered"), "all");
  });
});
