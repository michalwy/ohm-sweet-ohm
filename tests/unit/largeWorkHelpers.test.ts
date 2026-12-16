import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { toActionErrorCode } from "../../src/server/actionErrors";
import { groupByAmount } from "../../src/server/db/groupByAmount";

// Helpers behind assembling and starting large builds (#379).

describe("groupByAmount", () => {
  test("groups keys that change by the same amount and leaves zero out", () => {
    const groups = groupByAmount(
      new Map([
        ["a", 6],
        ["b", 6],
        ["c", 12],
        ["d", 0],
        ["e", 6]
      ])
    );
    assert.deepEqual(groups, [
      { amount: 6, keys: ["a", "b", "e"] },
      { amount: 12, keys: ["c"] }
    ]);
  });

  test("compares decimal amounts by their text", () => {
    const decimal = (text: string) => ({ toString: () => text, isZero: () => Number(text) === 0 });
    const groups = groupByAmount(
      new Map([
        ["a", decimal("-2")],
        ["b", decimal("-2")],
        ["c", decimal("0")],
        ["d", decimal("1.5")]
      ])
    );
    assert.deepEqual(
      groups.map((group) => [group.amount.toString(), group.keys]),
      [
        ["-2", ["a", "b"]],
        ["1.5", ["d"]]
      ]
    );
  });

  test("an empty map gives no groups", () => {
    assert.deepEqual(groupByAmount(new Map<string, number>()), []);
  });
});

describe("toActionErrorCode", () => {
  function silenced<T>(fn: () => T): { result: T; logged: unknown[][] } {
    const original = console.error;
    const logged: unknown[][] = [];
    console.error = (...args: unknown[]) => logged.push(args);
    try {
      return { result: fn(), logged };
    } finally {
      console.error = original;
    }
  }

  test("passes a domain code on, in kebab case", () => {
    assert.equal(toActionErrorCode(new Error("insufficient-stock"), "assemble-failed"), "insufficient-stock");
    assert.equal(toActionErrorCode(new Error("choice_attribute-not-found"), "x-failed"), "choice-attribute-not-found");
  });

  test("never returns the text of anything else, and logs it", () => {
    const internal = new Error(
      "\nInvalid `tx.buildDesignatorAssignment.updateMany()` invocation in\n/src/server/builds/builds.ts:2188:53\nTransaction API error: expired transaction"
    );
    const { result, logged } = silenced(() => toActionErrorCode(internal, "assemble-failed"));
    assert.equal(result, "assemble-failed");
    assert.equal(logged.length, 1);
    assert.equal(logged[0][1], internal);

    assert.equal(silenced(() => toActionErrorCode("boom", "internal-error")).result, "internal-error");
    assert.equal(silenced(() => toActionErrorCode(new Error("Unique constraint failed"), "start-failed")).result, "start-failed");
    assert.equal(silenced(() => toActionErrorCode(new Error(""), "start-failed")).result, "start-failed");
  });
});
