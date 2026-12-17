import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, test } from "node:test";

import { toActionErrorCode } from "../../src/server/actionErrors";
import { CONCURRENT_CHANGE_TRY_AGAIN } from "../../src/server/db/retryableErrors";

// A server action answers a failure through the shared mapping, `toActionErrorCode` (#379, #503):
// a domain code as that code, the database's stock rules and "changed at the same moment" as their
// codes, anything else as the action's generic code. An action that passes a caught error's message
// on by itself skips all three. This scan fails on the idioms that do (#503), so a new action file
// cannot miss the mapping.

const srcRoot = new URL("../../src/", import.meta.url).pathname;

function listSourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      return entry.name === "generated" ? [] : listSourceFiles(path);
    }
    return /\.tsx?$/.test(entry.name) ? [path] : [];
  });
}

const serverActionModules = listSourceFiles(srcRoot)
  .map((path) => ({ path: relative(srcRoot, path), source: readFileSync(path, "utf8") }))
  .filter(({ source }) => /^\s*["']use server["'];/.test(source));

/** An error's message handed on as the answer, not compared with a fixed code. */
const PASS_THROUGH = [
  /\.message\.replaceAll\(/,
  /\berror:\s*\w+\.message\b(?!\s*[=!]==)/,
  /\breturn\s+\w+\.message\s*;/
];

describe("server actions answer failures through the shared mapping (#503)", () => {
  test("the scan finds the server action modules", () => {
    assert.ok(serverActionModules.length > 0);
    for (const path of [
      "server/shopping-lists/shoppingListActions.ts",
      "server/parts/lowStockActions.ts",
      "server/parts/supplierPriceActions.ts"
    ]) {
      assert.ok(serverActionModules.some((candidate) => candidate.path === path), path);
    }
  });

  test("no action module passes a caught error's message on by itself", () => {
    const offenders = serverActionModules.flatMap(({ path, source }) =>
      source
        .split("\n")
        .map((line, index) => ({ line, index }))
        .filter(({ line }) => PASS_THROUGH.some((pattern) => pattern.test(line)))
        .map(({ index }) => `${path}:${index + 1}`)
    );
    assert.deepEqual(offenders, []);
  });

  test("the shopping list, low-stock and supplier price actions use the mapping", () => {
    for (const path of [
      "server/shopping-lists/shoppingListActions.ts",
      "server/parts/lowStockActions.ts",
      "server/parts/supplierPriceActions.ts"
    ]) {
      const actionModule = serverActionModules.find((candidate) => candidate.path === path);
      assert.ok(actionModule?.source.includes("toActionErrorCode("), path);
    }
  });

  test("the mapping answers a stock rule, a try-again and an unknown failure with their codes", () => {
    const stockRule = new Error('new row for relation "Part" violates check constraint "Part_plannedQty_not_negative"');
    const reservedRule = new Error('new row for relation "Part" violates check constraint "Part_reservedQty_within_stock"');
    const overlap = Object.assign(new Error("deadlock detected"), { code: "40P01" });
    const unknown = new Error('Invalid `prisma.part.update()` invocation: relation "x" does not exist');

    const original = console.error;
    console.error = () => {};
    try {
      assert.equal(toActionErrorCode(overlap, "database-unavailable"), CONCURRENT_CHANGE_TRY_AGAIN);
      assert.equal(toActionErrorCode(unknown, "database-unavailable"), "database-unavailable");
      assert.equal(toActionErrorCode(new Error("shopping-list-not-found"), "x"), "shopping-list-not-found");
      assert.equal(toActionErrorCode(stockRule, "database-unavailable"), "stock-quantity-below-zero");
      assert.equal(toActionErrorCode(reservedRule, "database-unavailable"), "stock-reserved-above-stock");
    } finally {
      console.error = original;
    }
  });
});
