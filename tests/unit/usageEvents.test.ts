import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { eventNumber, heldProperties, USAGE_EVENTS, workspacePseudonym } from "../../src/server/telemetry/usageEvents";

/** The list of counted events and the codes in place of identifiers (#659, ADR 0054). */

const KEY = "one-key";

describe("the counted events", () => {
  test("are words of lists only: no event and no property can hold what somebody typed", () => {
    const word = /^[a-z]+(?:_[a-z]+)*$/;

    for (const [event, properties] of Object.entries(USAGE_EVENTS)) {
      assert.match(event, /^[a-z]+(?:_[a-z]+)+$/, event);

      for (const [name, words] of Object.entries(properties as Record<string, readonly string[]>)) {
        assert.match(name, word);
        for (const one of words) assert.match(one, word);
      }
    }
  });

  test("carry only the properties of the list, and a word that is not on it as other", () => {
    assert.deepEqual(heldProperties("part_created", { source: "tme", name: "BC547" }), { source: "tme" });
    assert.deepEqual(heldProperties("part_created", { source: "BC547" }), { source: "other" });
    assert.deepEqual(heldProperties("part_created", {}), { source: "other" });
    assert.deepEqual(heldProperties("order_placed", { total: "12.50" }), {});
  });
});

describe("the codes in an event", () => {
  test("a workspace has the same code each time, another under another key, and none tells its id", () => {
    const code = workspacePseudonym(KEY, "workspace-1");

    assert.equal(workspacePseudonym(KEY, "workspace-1"), code);
    assert.notEqual(workspacePseudonym(KEY, "workspace-2"), code);
    assert.notEqual(workspacePseudonym("another-key", "workspace-1"), code);
    assert.match(code, /^[\w-]{32}$/);
    assert.ok(!code.includes("workspace"));
  });

  test("the number of an event is a UUID made from the work", () => {
    const number = eventNumber(KEY, "part_created", "part-1");

    assert.match(number, /^[0-9a-f]{8}-[0-9a-f]{4}-8[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    assert.equal(eventNumber(KEY, "part_created", "part-1"), number);
    assert.notEqual(eventNumber(KEY, "part_created", "part-2"), number);
    assert.notEqual(eventNumber(KEY, "design_created", "part-1"), number);
    assert.notEqual(eventNumber("another-key", "part_created", "part-1"), number);
  });
});
