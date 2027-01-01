import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { addMonthsToDay, EQUIPMENT_STATES, isEquipmentGone, SETTABLE_EQUIPMENT_STATES } from "@/lib/equipment";
import { readWebLink } from "@/lib/webLink";

describe("workshop equipment (#893)", () => {
  test("a warranty in months ends on the same day, or with a shorter month", () => {
    assert.equal(addMonthsToDay("2027-01-15", 24), "2029-01-15");
    assert.equal(addMonthsToDay("2027-01-31", 1), "2027-02-28");
    assert.equal(addMonthsToDay("2027-01-31", 13), "2028-02-29");
    assert.equal(addMonthsToDay("2028-02-29", 12), "2029-02-28");
    assert.equal(addMonthsToDay("2027-11-30", 3), "2028-02-29");
    assert.equal(addMonthsToDay("2027-12-31", 12), "2028-12-31");
  });

  test("sold, retired and returned are gone, and returned cannot be set by hand", () => {
    assert.deepEqual(EQUIPMENT_STATES.filter(isEquipmentGone), ["SOLD", "RETIRED", "RETURNED"]);
    assert.deepEqual(
      EQUIPMENT_STATES.filter((state) => !(SETTABLE_EQUIPMENT_STATES as string[]).includes(state)),
      ["RETURNED"]
    );
  });

  test("a link is an address of the web only", () => {
    assert.equal(readWebLink("  https://example.com/manual.pdf "), "https://example.com/manual.pdf");
    assert.equal(readWebLink("javascript:alert(1)"), null);
    assert.equal(readWebLink("file:///etc/passwd"), null);
    assert.equal(readWebLink("manual.pdf"), null);
    assert.equal(readWebLink(`https://example.com/${"a".repeat(2000)}`), null);
  });
});
