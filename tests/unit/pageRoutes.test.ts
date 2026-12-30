import assert from "node:assert/strict";
import { readdirSync } from "node:fs";
import { describe, test } from "node:test";

import { PAGE_ROUTES, pageRouteOf, routePattern } from "../../src/lib/pageRoutes";

/** The routes telemetry may name are patterns from a list, never an address somebody was at (#657). */

const files = readdirSync("src/app", { recursive: true, encoding: "utf8" })
  .map((file) => `/${file.replaceAll("\\", "/")}`)
  .filter((file) => /\/(?:page\.tsx|route\.ts)$/.test(file))
  .map((file) => file.replace(/\.tsx?$/, ""));

describe("the patterns of the app's pages", () => {
  test("the list has every page, and no other", () => {
    const pages = files
      .filter((file) => file.endsWith("/page"))
      .map((file) => file.replace(/\/\([^/]+\)/g, "").replace(/\/page$/, "") || "/");

    assert.ok(pages.length > 30, "no pages found");
    assert.deepEqual([...PAGE_ROUTES].sort(), pages.sort(), "add the page to PAGE_ROUTES in src/lib/pageRoutes.ts");
  });

  test("a path gives the pattern of its page, and nothing of what stood in it", () => {
    assert.equal(pageRouteOf("/w/jan-kowalski/parts"), "/w/[workspaceSlug]/parts");
    assert.equal(pageRouteOf("/w/jan-kowalski/settings/general/"), "/w/[workspaceSlug]/settings/general");
    assert.equal(pageRouteOf("/join/secret-token"), "/join/[token]");
    assert.equal(pageRouteOf("/admin/workspaces"), "/admin/workspaces");
    assert.equal(pageRouteOf("/"), "/");
    for (const path of ["/w/jan-kowalski/nothing", "/jan-kowalski", "/w//parts", "/join/a/b"]) {
      assert.equal(pageRouteOf(path), "other", path);
    }
  });

  test("every route file has its pattern, and a name that is none becomes other", () => {
    for (const file of files) {
      const pattern = routePattern(file);

      assert.notEqual(pattern, "other", file);
      assert.ok(!/\(|\/(?:page|route)$/.test(pattern), pattern);
    }

    assert.equal(routePattern("/w/[workspaceSlug]/(shell)/parts/page"), "/w/[workspaceSlug]/parts");
    assert.equal(routePattern("/w/jan-kowalski/parts"), "other");
    assert.equal(routePattern("/api/jan kowalski"), "other");
  });
});
