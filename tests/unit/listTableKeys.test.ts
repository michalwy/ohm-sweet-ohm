import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { isRowOpenKey } from "@/app/list-table-keys";

describe("isRowOpenKey", () => {
  const row = {};
  const buttonInRow = {};

  test("Enter and Space on the row open it", () => {
    assert.equal(isRowOpenKey({ key: "Enter", target: row, currentTarget: row }), true);
    assert.equal(isRowOpenKey({ key: " ", target: row, currentTarget: row }), true);
  });

  test("Enter and Space on a control inside the row are left to that control", () => {
    assert.equal(isRowOpenKey({ key: "Enter", target: buttonInRow, currentTarget: row }), false);
    assert.equal(isRowOpenKey({ key: " ", target: buttonInRow, currentTarget: row }), false);
  });

  test("other keys do not open the row", () => {
    assert.equal(isRowOpenKey({ key: "ArrowDown", target: row, currentTarget: row }), false);
    assert.equal(isRowOpenKey({ key: "a", target: row, currentTarget: row }), false);
  });
});
