import assert from "node:assert/strict";
import { afterEach, describe, test } from "node:test";

import { fromOrderDateFieldValue, isSameLocalDay, orderDateFieldDay, toOrderDateFieldValue } from "../../src/lib/orderDateField";

const originalTimeZone = process.env.TZ;

function setTimeZone(timeZone: string) {
  process.env.TZ = timeZone;
}

describe("the order date field (#520)", () => {
  afterEach(() => {
    if (originalTimeZone === undefined) delete process.env.TZ;
    else process.env.TZ = originalTimeZone;
  });

  test("a stored instant is shown as the user's own wall clock, to the minute", () => {
    setTimeZone("Europe/Warsaw");
    assert.equal(toOrderDateFieldValue("2026-12-17T11:39:42.123Z"), "2026-12-17T12:39");
    assert.equal(toOrderDateFieldValue(new Date("2026-07-01T22:30:00.000Z")), "2026-07-02T00:30");
    setTimeZone("Pacific/Kiritimati");
    assert.equal(toOrderDateFieldValue("2026-12-17T11:39:42.123Z"), "2026-12-18T01:39");
    setTimeZone("Pacific/Pago_Pago");
    assert.equal(toOrderDateFieldValue("2026-12-17T08:00:00.000Z"), "2026-12-16T21:00");
  });

  test("no date, or text that is not a date, is an empty field", () => {
    assert.equal(toOrderDateFieldValue(null), "");
    assert.equal(toOrderDateFieldValue(undefined), "");
    assert.equal(toOrderDateFieldValue(""), "");
    assert.equal(toOrderDateFieldValue("not a date"), "");
  });

  test("the field text is read as local time", () => {
    setTimeZone("Europe/Warsaw");
    assert.equal(fromOrderDateFieldValue("2026-12-17T12:39"), "2026-12-17T11:39:00.000Z");
    assert.equal(fromOrderDateFieldValue("2026-07-02T00:30:15"), "2026-07-01T22:30:15.000Z");
    setTimeZone("Pacific/Kiritimati");
    assert.equal(fromOrderDateFieldValue("2026-12-18T01:39"), "2026-12-17T11:39:00.000Z");
  });

  test("an empty or malformed field is no date", () => {
    assert.equal(fromOrderDateFieldValue(""), null);
    assert.equal(fromOrderDateFieldValue("   "), null);
    assert.equal(fromOrderDateFieldValue("2026-12-17"), null);
    assert.equal(fromOrderDateFieldValue("yesterday"), null);
  });

  test("an untouched field stands for the same minute it was filled from, in any time zone", () => {
    for (const timeZone of ["UTC", "Europe/Warsaw", "Pacific/Kiritimati", "Pacific/Pago_Pago", "Asia/Kolkata"]) {
      setTimeZone(timeZone);
      const field = toOrderDateFieldValue("2026-12-17T11:39:42.123Z");
      assert.equal(fromOrderDateFieldValue(field), "2026-12-17T11:39:00.000Z", timeZone);
      // Filled again from what it stands for, the field reads the same: the dialog sees no change.
      assert.equal(toOrderDateFieldValue(fromOrderDateFieldValue(field)), field, timeZone);
    }
  });

  test("two moments are on one day by the user's own calendar", () => {
    setTimeZone("Europe/Warsaw");
    assert.equal(isSameLocalDay("2026-12-17T22:59:00.000Z", "2026-12-17T01:00:00.000Z"), true);
    assert.equal(isSameLocalDay("2026-12-17T23:00:00.000Z", "2026-12-17T01:00:00.000Z"), false);
    assert.equal(orderDateFieldDay("2026-12-17T12:39"), "2026-12-17");
    assert.equal(orderDateFieldDay(""), "");
  });
});
