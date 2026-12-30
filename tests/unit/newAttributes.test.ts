import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { getNewAttributeIds } from "../../src/app/new-attributes";

const part = (...attributeIds: string[]) => ({
  attributeValues: attributeIds.map((attributeId) => ({ attributeId, displayValue: "1x3" }))
});

describe("attributes created after the parts page was opened (#768)", () => {
  test("those the parts have values of and the page does not know, each once, in a fixed order", () => {
    const known = [{ id: "pitch" }, { id: "gender" }];

    assert.deepEqual(getNewAttributeIds([part("pitch", "rows", "angle"), part("rows", "gender")], known), [
      "angle",
      "rows"
    ]);
    assert.deepEqual(getNewAttributeIds([part("angle"), part("rows")], known), ["angle", "rows"]);
  });

  test("none when the page knows them all, or no part has a value", () => {
    assert.deepEqual(getNewAttributeIds([part("pitch"), part()], [{ id: "pitch" }, { id: "gender" }]), []);
    assert.deepEqual(getNewAttributeIds([], []), []);
  });
});
