import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import { DetailPanel, ListSection, ListWithDetails, type DetailPanelProps } from "@/app/detail-panel";
import {
  DETAIL_PANEL_GAP,
  DETAIL_PANEL_MIN_HEIGHT,
  LIST_MIN_HEIGHT,
  detailPanelStorageKey,
  getActiveTab,
  getDetailPanelHeight,
  isFieldBeingEdited,
  isPanelCloseKey,
  nextTabIndex,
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

describe("detailPanelStorageKey", () => {
  test("keeps the height and the tab of each list and workspace apart", () => {
    assert.equal(detailPanelStorageKey("parts", "height", "bench"), "oso:parts-details-panel-height:bench");
    assert.equal(detailPanelStorageKey("parts", "tab", "bench"), "oso:parts-details-panel-tab:bench");
  });
});

describe("getActiveTab", () => {
  const tabs = [{ id: "details" }, { id: "stock" }, { id: "builds" }];

  test("is the one chosen last", () => {
    assert.equal(getActiveTab(tabs, "stock")?.id, "stock");
  });

  test("is the first until one is chosen, and when the chosen one is not among them", () => {
    assert.equal(getActiveTab(tabs, null)?.id, "details");
    assert.equal(getActiveTab(tabs, "purchase-orders")?.id, "details");
    assert.equal(getActiveTab([], "stock"), undefined);
  });
});

describe("nextTabIndex", () => {
  test("goes along the tabs and round at both ends", () => {
    assert.equal(nextTabIndex("ArrowRight", 0, 3), 1);
    assert.equal(nextTabIndex("ArrowRight", 2, 3), 0);
    assert.equal(nextTabIndex("ArrowLeft", 1, 3), 0);
    assert.equal(nextTabIndex("ArrowLeft", 0, 3), 2);
  });

  test("goes to the ends with Home and End, and leaves every other key alone", () => {
    assert.equal(nextTabIndex("Home", 2, 3), 0);
    assert.equal(nextTabIndex("End", 0, 3), 2);
    for (const key of ["ArrowUp", "ArrowDown", "Enter", " ", "Escape", "Tab"]) {
      assert.equal(nextTabIndex(key, 1, 3), null, key);
    }
    assert.equal(nextTabIndex("End", 0, 0), null);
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
    listKey: "parts",
    workspaceSlug: "bench",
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

describe("DetailPanel header", () => {
  const render = (props: Partial<DetailPanelProps>) =>
    renderToStaticMarkup(
      createElement(DetailPanel, {
        listKey: "parts",
        workspaceSlug: "bench",
        title: "NE555P",
        closeLabel: "Close",
        onClose: () => {},
        ...props
      } as DetailPanelProps)
    );
  const action = (label: string) => ({ label, onSelect: () => {} });
  /** The name of every button, in order. */
  const buttonNames = (html: string) =>
    [...html.matchAll(/<button([^>]*)>(.*?)<\/button>/g)].map(
      ([, attributes = "", content = ""]) =>
        /aria-label="([^"]*)"/.exec(attributes)?.[1] ?? content.replace(/<[^>]*>/g, " ").trim()
    );

  test("puts the main action last of the buttons, then the menu, the full size and close", () => {
    const html = render({
      children: "the record",
      mainAction: action("Edit"),
      actions: [action("Add movement"), action("Add to PO")],
      menuActions: [action("Delete")]
    });

    assert.deepEqual(buttonNames(html), [
      "Add movement",
      "Add to PO",
      "Edit",
      "More actions",
      "Fill the list&#x27;s place",
      "Close"
    ]);
  });

  test("the figure stands before the actions, with its name for a screen reader", () => {
    const html = render({
      children: "",
      figure: { label: "Gross value", value: "241.34 PLN" },
      actions: [action("Mark as ordered")]
    });

    assert.match(html, /Gross value: <\/span>241\.34 PLN<\/span><button[^>]*>Mark as ordered/);
    assert.doesNotMatch(render({ children: "" }), /font-mono/);
  });

  test("only the main action has the accent colour", () => {
    const html = render({ children: "", mainAction: action("Edit"), actions: [action("Add to PO")] });
    const accented = html.split("<button").filter((button) => button.includes("bg-[var(--color-accent)]"));

    assert.equal(accented.length, 1);
    assert.match(accented[0] ?? "", /Edit<\/button>/);
  });

  test("a panel with nothing to do has no menu, and one without tabs says nothing of tabs", () => {
    const html = render({ children: "the record" });

    assert.deepEqual(buttonNames(html), ["Fill the list&#x27;s place", "Close"]);
    assert.doesNotMatch(html, /role="tab/);
    assert.match(html, /the record/);
  });

  test("the figures stand between the header and the tab, outside of what scrolls with it", () => {
    const html = render({
      summary: "3 of 5 units",
      tabs: [{ id: "units", label: "Units", content: "the units" }]
    });

    assert.ok(html.indexOf('role="tablist"') < html.indexOf("3 of 5 units"));
    assert.match(html, /3 of 5 units<\/div><div[^>]*role="tabpanel"[^>]*>the units/);
  });

  test("the tabs are tabs to a screen reader, and only the open one's content is there", () => {
    const html = render({
      tabs: [
        { id: "details", label: "Details", content: "what it is" },
        { id: "stock", label: "Stock", count: 0, content: "where it lies" }
      ]
    });
    const [details = "", stock = ""] = html.match(/<button[^>]*role="tab"[^>]*>.*?<\/button>/g) ?? [];

    assert.match(html, /role="tablist"/);
    assert.match(details, /aria-selected="true"/);
    assert.match(details, /tabindex="0"/i);
    assert.match(stock, /aria-selected="false"/);
    assert.match(stock, /tabindex="-1"/i);
    assert.match(stock, /Stock<span[^>]*>0<\/span>/);
    assert.doesNotMatch(details, /<span/);

    const panel = /<div[^>]*role="tabpanel"[^>]*>/.exec(html)?.[0] ?? "";
    const tabId = / id="([^"]*)"/.exec(details)?.[1];
    assert.ok(tabId && panel.includes(`aria-labelledby="${tabId}"`));
    assert.ok(details.includes(`aria-controls="${/ id="([^"]*)"/.exec(panel)?.[1]}"`));
    assert.match(html, /what it is/);
    assert.doesNotMatch(html, /where it lies/);
  });
});
