import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { splitAcDcRating } from "../../src/server/integrations/acDcRatings";

const split = (value: string, unit: string | null = null) =>
  splitAcDcRating({ name: "Operating voltage", value, unit });

describe("an AC and a DC rating in one supplier field (#694)", () => {
  test("one AC and one DC value are two attributes, in either order", () => {
    assert.deepEqual(split("63V AC, 100V DC"), [
      { name: "Operating voltage (AC)", value: "63V AC", unit: null },
      { name: "Operating voltage (DC)", value: "100V DC", unit: null }
    ]);
    assert.deepEqual(split("100V DC,63V AC"), [
      { name: "Operating voltage (DC)", value: "100V DC", unit: null },
      { name: "Operating voltage (AC)", value: "63V AC", unit: null }
    ]);
    assert.deepEqual(
      split("90...264V AC, 120...370V DC").map((attribute) => attribute.value),
      ["90...264V AC", "120...370V DC"]
    );
    assert.deepEqual(
      split("63 ac, 100 dc", "V").map((attribute) => [attribute.name, attribute.unit]),
      [
        ["Operating voltage (AC)", "V"],
        ["Operating voltage (DC)", "V"]
      ]
    );
  });

  test("anything else stays as it is", () => {
    for (const value of [
      "50V DC",
      "50V",
      "63V AC, 100V",
      "63V, 100V",
      "63V DC, 100V DC",
      "63V AC, 230V AC",
      "63V AC, 100V DC, 160V DC",
      "24V AC/DC, 100V AC",
      "24V AC / DC, 100V AC",
      "AC, DC",
      "astable, monostable",
      "1,5V AC",
      ""
    ]) {
      assert.deepEqual(split(value), [{ name: "Operating voltage", value, unit: null }], value);
    }
  });

  test("a half is not split again", () => {
    for (const half of split("63V AC, 100V DC")) {
      assert.deepEqual(splitAcDcRating(half), [half]);
    }
  });
});
