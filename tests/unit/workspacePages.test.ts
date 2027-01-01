import assert from "node:assert/strict";
import { readdirSync } from "node:fs";
import { describe, test } from "node:test";

import {
  findWorkspacePage,
  getHiddenPages,
  isSettingsPage,
  SETTINGS_ENTRY_PATH,
  workspaceNavGroups,
  workspacePages,
  workspaceSettingsGroups
} from "../../src/app/workspace-pages";

/** The frame reads the link, the heading and the loading state of a page from the registry (#578). */

const PAGES_ROOT = "src/app/w/[workspaceSlug]/(shell)";

const pagePaths = readdirSync(PAGES_ROOT, { recursive: true, encoding: "utf8" })
  .map((file) => file.replaceAll("\\", "/"))
  .filter((file) => file.endsWith("/page.tsx"))
  .map((file) => file.slice(0, -"/page.tsx".length))
  .sort();

describe("the pages of a workspace", () => {
  test("every page in the frame is registered, and every registered page exists", () => {
    assert.ok(pagePaths.length > 15, "no pages found in the frame");
    assert.deepEqual(Object.keys(workspacePages).sort(), pagePaths);
  });

  test("the navigation links every page once", () => {
    assert.deepEqual(
      [...workspaceNavGroups, ...workspaceSettingsGroups].flatMap((group) => group.pages).sort(),
      pagePaths
    );
  });

  test("the sidebar has the owner's groups in their order (#75)", () => {
    assert.deepEqual(
      workspaceNavGroups.map((group) => [group.label, group.pages.map((path) => workspacePages[path].label)]),
      [
        ["Inventory", ["Parts", "Storage Locations", "Equipment", "Low Stock", "Stock Value"]],
        ["Production", ["Designs", "Builds"]],
        ["Purchases", ["Shopping Lists", "Purchase Orders", "Organizations"]],
        ["Dictionaries", ["Part categories", "Attributes", "Units"]]
      ]
    );
  });

  test("a page that needs a right is hidden from who has none, and only that page (#894)", () => {
    assert.deepEqual(getHiddenPages(() => true), []);
    assert.deepEqual(getHiddenPages((permission) => permission !== "equipment:read"), ["equipment"]);
  });

  test("the settings are the workspace's and the person's, all behind one link (#75)", () => {
    assert.deepEqual(
      workspaceSettingsGroups.map((group) => [group.label, group.pages.map((path) => workspacePages[path].label)]),
      [
        ["Workspace", ["General", "Members", "Integrations", "Ordering", "Inventory", "Stock integrity"]],
        ["Personal", ["Display", "API tokens", "Connected apps"]]
      ]
    );
    assert.ok(workspaceSettingsGroups.some((group) => group.pages.includes(SETTINGS_ENTRY_PATH)));

    for (const path of pagePaths) {
      const listed = workspaceSettingsGroups.some((group) => (group.pages as readonly string[]).includes(path));
      assert.equal(isSettingsPage(path.split("/")), listed, path);
    }
  });

  test("no two pages share an icon: collapsed, the sidebar has nothing else to tell them apart (#76)", () => {
    const icons = Object.values(workspacePages).map((page) => page.icon);
    assert.equal(new Set(icons).size, icons.length);
  });

  test("a page is found by its segments; nothing else is", () => {
    assert.equal(findWorkspacePage(["settings", "general"])?.title, "General");
    assert.equal(findWorkspacePage(["parts"])?.loadingShape, "list");
    assert.equal(findWorkspacePage([]), null);
    assert.equal(findWorkspacePage(["settings"]), null);
    assert.equal(findWorkspacePage(["toString"]), null);
  });

  test("the frame has the one loading state its pages share", () => {
    assert.deepEqual(
      readdirSync(PAGES_ROOT, { recursive: true, encoding: "utf8" }).filter((file) => file.endsWith("loading.tsx")),
      ["loading.tsx"]
    );
  });
});
