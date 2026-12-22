import assert from "node:assert/strict";
import { readdirSync } from "node:fs";
import { describe, test } from "node:test";

import { findWorkspacePage, workspaceNavSections, workspacePages } from "../../src/app/workspace-pages";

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
    assert.deepEqual(workspaceNavSections.flatMap((section) => section.pages).sort(), pagePaths);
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
