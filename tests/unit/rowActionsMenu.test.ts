import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import { RowActionsMenu, RowActionsMenuList, type RowAction } from "@/app/row-actions-menu";
import { nextMenuIndex } from "@/app/row-actions-menu-keys";

function actions(disabled: { archive?: boolean; delete?: boolean } = {}): RowAction[] {
  return [
    { icon: "archive", label: "Archive", disabled: disabled.archive, onSelect: () => {} },
    { icon: "delete", label: "Delete", destructive: true, disabled: disabled.delete, onSelect: () => {} }
  ];
}

const count = (html: string, text: string) => html.split(text).length - 1;

describe("RowActionsMenu", () => {
  const render = (items: RowAction[]) => renderToStaticMarkup(createElement(RowActionsMenu, { actions: items }));

  test("adds one button to the row while closed, and none of its entries", () => {
    const html = render(actions());

    assert.equal(count(html, "<button"), 1);
    assert.match(html, /aria-label="More actions"/);
    assert.match(html, /aria-haspopup="menu"/);
    assert.match(html, /aria-expanded="false"/);
    assert.doesNotMatch(html, /Archive|Delete|role="menu/);
  });

  test("can be opened while at least one action is available", () => {
    assert.doesNotMatch(render(actions({ archive: true })), /disabled=""/);
    assert.match(render(actions({ archive: true, delete: true })), /disabled=""/);
  });
});

describe("RowActionsMenuList", () => {
  const render = (items: RowAction[]) =>
    renderToStaticMarkup(createElement(RowActionsMenuList, { actions: items, id: "menu", onSelect: () => {} }));

  test("names every entry in words inside a named menu", () => {
    const html = render(actions());

    assert.match(html, /aria-label="More actions" id="menu" role="menu"/);
    assert.equal(count(html, 'role="menuitem"'), 2);
    assert.match(html, /<\/svg>Archive<\/button>/);
    assert.match(html, /<\/svg>Delete<\/button>/);
  });

  test("an entry may have no picture; the words then stay in line with those that have one", () => {
    const plain: RowAction = { label: "Add to shopping list", onSelect: () => {} };

    assert.equal(count(render([plain, ...actions()]), "<svg"), 3);
    assert.equal(count(render([plain, ...actions()]), "<path"), 2);
    assert.equal(count(render([plain]), "<svg"), 0);
  });

  test("marks only the dangerous entry, and says which one is unavailable", () => {
    const [archive = "", remove = ""] = render(actions({ archive: true })).split("</button>");

    assert.match(archive, /aria-disabled="true"/);
    assert.doesNotMatch(archive, /--color-error/);
    assert.doesNotMatch(remove, /aria-disabled/);
    assert.match(remove, /text-\[var\(--color-error\)\]/);
  });
});

describe("nextMenuIndex", () => {
  test("moves with the arrows and wraps at both ends", () => {
    assert.equal(nextMenuIndex("ArrowDown", 0, 2), 1);
    assert.equal(nextMenuIndex("ArrowDown", 1, 2), 0);
    assert.equal(nextMenuIndex("ArrowUp", 1, 2), 0);
    assert.equal(nextMenuIndex("ArrowUp", 0, 2), 1);
  });

  test("starts at an end when nothing has the focus", () => {
    assert.equal(nextMenuIndex("ArrowDown", -1, 3), 0);
    assert.equal(nextMenuIndex("ArrowUp", -1, 3), 2);
  });

  test("goes to the ends with Home and End, and leaves other keys alone", () => {
    assert.equal(nextMenuIndex("Home", 2, 3), 0);
    assert.equal(nextMenuIndex("End", 0, 3), 2);
    assert.equal(nextMenuIndex("Enter", 0, 3), null);
    assert.equal(nextMenuIndex("ArrowDown", 0, 0), null);
  });
});
