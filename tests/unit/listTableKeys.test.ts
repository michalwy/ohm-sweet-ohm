import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { isRowOpenKey, isShownOnMove, nextRowIndex } from "@/app/list-table-keys";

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

describe("nextRowIndex", () => {
  test("the arrows move by one row and stop at both ends", () => {
    assert.equal(nextRowIndex("ArrowDown", 1, 4), 2);
    assert.equal(nextRowIndex("ArrowDown", 3, 4), 3);
    assert.equal(nextRowIndex("ArrowUp", 2, 4), 1);
    assert.equal(nextRowIndex("ArrowUp", 0, 4), 0);
  });

  test("Home and End go to the first and the last row", () => {
    assert.equal(nextRowIndex("Home", 2, 4), 0);
    assert.equal(nextRowIndex("End", 2, 4), 3);
  });

  test("without an active row the first one counts as active", () => {
    assert.equal(nextRowIndex("ArrowDown", null, 4), 1);
    assert.equal(nextRowIndex("ArrowUp", null, 4), 0);
  });

  test("other keys and an empty list move nowhere", () => {
    assert.equal(nextRowIndex("Enter", 1, 4), null);
    assert.equal(nextRowIndex("Escape", 1, 4), null);
    assert.equal(nextRowIndex("ArrowDown", null, 0), null);
  });
});

describe("isShownOnMove", () => {
  test("with the panel open, moving to another record shows it", () => {
    assert.equal(isShownOnMove("b", "a"), true);
  });

  test("the record already shown is not opened again", () => {
    assert.equal(isShownOnMove("a", "a"), false);
  });

  test("with the panel closed the keys only move", () => {
    assert.equal(isShownOnMove("b", null), false);
  });
});
