import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import { DetailPanel, ListSection, ListWithDetails } from "@/app/detail-panel";
import {
  DETAIL_PANEL_GAP,
  DETAIL_PANEL_MIN_HEIGHT,
  LIST_MIN_HEIGHT,
  getDetailPanelHeight,
  isFieldBeingEdited,
  isPanelCloseKey,
  parseStoredPanelHeight
} from "@/app/detail-panel-layout";

describe("getDetailPanelHeight", () => {
  const listHeight = (available: number, wanted: number | null) =>
    available - DETAIL_PANEL_GAP - getDetailPanelHeight(available, wanted);

  test("until its edge is dragged the panel takes a little less than half", () => {
    assert.equal(getDetailPanelHeight(812, null), 360);
  });

  test("a dragged height is kept as it is between the limits", () => {
    assert.equal(getDetailPanelHeight(812, 300), 300);
    assert.equal(getDetailPanelHeight(812, 300.4), 300);
  });

  test("the panel gets no lower than its minimum", () => {
    assert.equal(getDetailPanelHeight(812, 20), DETAIL_PANEL_MIN_HEIGHT);
    assert.equal(getDetailPanelHeight(812, -500), DETAIL_PANEL_MIN_HEIGHT);
  });

  test("the panel leaves the list its minimum", () => {
    assert.equal(listHeight(812, 2000), LIST_MIN_HEIGHT);
  });

  test("a remembered height that no longer fits is cut to the window, and comes back with it", () => {
    const remembered = 560;
    assert.equal(getDetailPanelHeight(900, remembered), 560);
    assert.equal(listHeight(600, remembered), LIST_MIN_HEIGHT);
    assert.equal(getDetailPanelHeight(900, remembered), 560);
  });

  test("in the lowest window that fits both minimums each has its own", () => {
    const available = DETAIL_PANEL_MIN_HEIGHT + LIST_MIN_HEIGHT + DETAIL_PANEL_GAP;
    assert.equal(getDetailPanelHeight(available, 2000), DETAIL_PANEL_MIN_HEIGHT);
    assert.equal(getDetailPanelHeight(available, 0), DETAIL_PANEL_MIN_HEIGHT);
  });

  test("in a lower window the list and the panel take half each, whatever was dragged", () => {
    for (const wanted of [null, 20, 2000]) {
      assert.equal(getDetailPanelHeight(312, wanted), 150);
      assert.equal(listHeight(312, wanted), 150);
    }
  });

  test("there is no negative height", () => {
    assert.equal(getDetailPanelHeight(0, 300), 0);
    assert.equal(getDetailPanelHeight(5, null), 0);
  });
});

describe("parseStoredPanelHeight", () => {
  test("reads what a drag stored and ignores the rest", () => {
    assert.equal(parseStoredPanelHeight("420"), 420);
    assert.equal(parseStoredPanelHeight(null), null);
    assert.equal(parseStoredPanelHeight(""), null);
    assert.equal(parseStoredPanelHeight("tall"), null);
    assert.equal(parseStoredPanelHeight("0"), null);
    assert.equal(parseStoredPanelHeight("-40"), null);
  });
});

describe("isPanelCloseKey", () => {
  const press = {
    key: "Escape",
    defaultPrevented: false,
    isComposing: false,
    isLayerOpen: false,
    isFieldBeingEdited: false
  };

  test("Escape closes the panel", () => {
    assert.equal(isPanelCloseKey(press), true);
  });

  test("no other key does", () => {
    for (const key of ["Enter", " ", "ArrowDown", "Backspace", "q"]) {
      assert.equal(isPanelCloseKey({ ...press, key }), false, key);
    }
  });

  test("a menu that took the key, an open dialog, a field and an input method go first", () => {
    assert.equal(isPanelCloseKey({ ...press, defaultPrevented: true }), false);
    assert.equal(isPanelCloseKey({ ...press, isLayerOpen: true }), false);
    assert.equal(isPanelCloseKey({ ...press, isFieldBeingEdited: true }), false);
    assert.equal(isPanelCloseKey({ ...press, isComposing: true }), false);
  });
});

describe("isFieldBeingEdited", () => {
  test("text fields, selects and editable text hold the key", () => {
    assert.equal(isFieldBeingEdited({ tagName: "INPUT", type: "text" }), true);
    assert.equal(isFieldBeingEdited({ tagName: "INPUT", type: "search" }), true);
    assert.equal(isFieldBeingEdited({ tagName: "INPUT", type: "date" }), true);
    assert.equal(isFieldBeingEdited({ tagName: "TEXTAREA", type: "textarea" }), true);
    assert.equal(isFieldBeingEdited({ tagName: "SELECT", type: "select-one" }), true);
    assert.equal(isFieldBeingEdited({ tagName: "DIV", isContentEditable: true }), true);
  });

  test("a row, a button and a checkbox do not", () => {
    assert.equal(isFieldBeingEdited(null), false);
    assert.equal(isFieldBeingEdited({ tagName: "TR" }), false);
    assert.equal(isFieldBeingEdited({ tagName: "BUTTON", type: "button" }), false);
    assert.equal(isFieldBeingEdited({ tagName: "INPUT", type: "checkbox" }), false);
  });
});

describe("DetailPanel", () => {
  const panel = {
    storageKey: "test",
    title: "NE555P",
    subtitle: "Texas Instruments",
    closeLabel: "Close",
    onClose: () => {},
    children: "the record"
  };
  const html = renderToStaticMarkup(
    createElement(
      ListWithDetails,
      null,
      createElement(ListSection, null, "the list"),
      createElement(DetailPanel, panel)
    )
  );

  test("lies under the list, with its edge on top", () => {
    assert.ok(html.indexOf("the list") < html.indexOf('role="separator"'));
    assert.ok(html.indexOf('role="separator"') < html.indexOf("the record"));
    assert.match(html, /^<div class="[^"]*\bflex-col\b/);
    assert.match(html, /aria-orientation="horizontal"/);
  });

  test("names the record, and has a button for the full size and one to close", () => {
    assert.match(html, /NE555P/);
    assert.match(html, /Texas Instruments/);
    assert.match(html, /<button aria-label="Fill the list&#x27;s place"/);
    assert.match(html, /<button aria-label="Close"/);
  });

  test("is not seen before its height is known, and does not start in full size", () => {
    assert.match(html, /<aside class="[^"]*\binvisible\b/);
    assert.doesNotMatch(html, /data-full-size=/);
  });
});
