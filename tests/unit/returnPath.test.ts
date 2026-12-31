import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { isSignInPath, safeReturnPath } from "../../src/server/auth/returnPath";

describe("safeReturnPath (ADR 0045 § 5)", () => {
  test("keeps a path of this installation with its query", () => {
    assert.equal(safeReturnPath("/w/bench/parts?view=all"), "/w/bench/parts?view=all");
    assert.equal(safeReturnPath("/workspaces"), "/workspaces");
  });

  test("gives a path back in its short form, with one slash at its start", () => {
    assert.equal(safeReturnPath("/w/./bench/../desk/parts"), "/w/desk/parts");
    assert.equal(safeReturnPath("/w/bench//parts"), "/w/bench//parts");

    for (const value of ["/.//bench", "/w/..//bench?view=all", "/%2e//bench", "/w/%2E%2e//bench", "/././/bench"]) {
      assert.equal(safeReturnPath(value), null, value);
    }
  });

  test("drops anything that could leave the installation", () => {
    for (const value of [
      "https://elsewhere.example.test/",
      "//elsewhere.example.test/",
      "/\\elsewhere.example.test",
      "\\\\elsewhere",
      "javascript:alert(1)",
      "w/bench",
      "/w/\nbench",
      "",
      `/${"a".repeat(2001)}`,
      undefined,
      42
    ]) {
      assert.equal(safeReturnPath(value), null, String(value));
    }
  });

  test("drops the sign-in pages and the API, so a sign-in cannot loop", () => {
    for (const value of ["/sign-in", "/w/../sign-in", "/sign-in/start", "/sign-in/refused?error=x", "/signed-out", "/sign-up", "/api/auth/sign-out"]) {
      assert.equal(safeReturnPath(value), null, value);
    }
  });
});

describe("isSignInPath", () => {
  test("names the pages of signing in and out only", () => {
    assert.equal(isSignInPath("/sign-in"), true);
    assert.equal(isSignInPath("/signed-out"), true);
    assert.equal(isSignInPath("/sign-ins"), false);
    assert.equal(isSignInPath("/w/sign-in"), false);
  });
});
