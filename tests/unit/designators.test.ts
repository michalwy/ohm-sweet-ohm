import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { MAX_DESIGNATORS_PER_LINE, parseDesignatorRange } from "../../src/lib/designators";

describe("designator range parsing", () => {
  test("expands an inclusive range and derives quantity", () => {
    assert.deepEqual(parseDesignatorRange("R5-R10"), {
      designators: ["R5", "R6", "R7", "R8", "R9", "R10"],
      quantity: 6
    });
  });

  test("combines single designators and ranges in order", () => {
    assert.deepEqual(parseDesignatorRange("R1, R3, R5-R7"), {
      designators: ["R1", "R3", "R5", "R6", "R7"],
      quantity: 5
    });
  });

  test("allows mixed prefixes across tokens", () => {
    assert.deepEqual(parseDesignatorRange("R1, C2"), {
      designators: ["R1", "C2"],
      quantity: 2
    });
  });

  test("tolerates surrounding whitespace and empty tokens", () => {
    assert.deepEqual(parseDesignatorRange("  R1 , , C2  ,"), {
      designators: ["R1", "C2"],
      quantity: 2
    });
  });

  test("returns an empty list for blank input", () => {
    assert.deepEqual(parseDesignatorRange("   "), {
      designators: [],
      quantity: 0
    });
  });

  test("rejects a duplicate single designator", () => {
    assert.throws(() => parseDesignatorRange("R1, R1"), /duplicate-designator/);
  });

  test("rejects a designator that overlaps a range", () => {
    assert.throws(() => parseDesignatorRange("R1, R1-R3"), /duplicate-designator/);
  });

  test("rejects a reversed range", () => {
    assert.throws(() => parseDesignatorRange("R10-R5"), /invalid-range/);
  });

  test("rejects a range with mismatched prefixes", () => {
    assert.throws(() => parseDesignatorRange("R5-C10"), /invalid-range/);
  });

  test("rejects malformed tokens", () => {
    assert.throws(() => parseDesignatorRange("R"), /invalid-designator/);
    assert.throws(() => parseDesignatorRange("123"), /invalid-designator/);
  });

  describe("the most designators of one line", () => {
    const most = MAX_DESIGNATORS_PER_LINE;
    const listed = (count: number) => Array.from({ length: count }, (_, index) => `R${index + 1}`).join(", ");

    test("a line may have that many, as a range, listed or both", () => {
      assert.equal(parseDesignatorRange(`D1-D${most}`).quantity, most);
      assert.equal(parseDesignatorRange(listed(most)).quantity, most);
      assert.equal(parseDesignatorRange(`D1-D${most - 2}, C1, C2`).quantity, most);
      assert.equal(parseDesignatorRange("D9001-D9010").quantity, 10, "how high the numbers are does not matter");
    });

    test("one more is refused, however it is written", () => {
      for (const text of [
        `D1-D${most + 1}`,
        listed(most + 1),
        `D1-D${most}, C1`,
        `C1, D1-D${most}`,
        `D1-D${most}, C1-C${most}`
      ]) {
        assert.throws(() => parseDesignatorRange(text), /^Error: too-many-designators$/, text.slice(0, 40));
      }
    });

    test("a range is counted before it is written out", () => {
      for (const text of ["D1-D99999999999", `D1-D${"9".repeat(400)}`]) {
        assert.throws(() => parseDesignatorRange(text), /^Error: too-many-designators$/, text.slice(0, 40));
      }
    });
  });
});
