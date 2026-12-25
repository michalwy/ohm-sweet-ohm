import assert from "node:assert/strict";
import { describe, test } from "node:test";

import {
  FEEDBACK_DISABLED,
  feedbackRetentionCutoff,
  isFeedbackEnabled,
  readFeedbackRetention,
  REPORT_ISSUE_URL,
  requireFeedbackEnabled
} from "../../src/server/feedback/feedbackSetting";

/** The installation's in-app feedback setting (#546): off unless `OSO_FEEDBACK_ENABLED=1`. */

describe("in-app feedback setting (#546)", () => {
  test("is off by default", () => {
    assert.equal(isFeedbackEnabled({}), false);
  });

  test("is on only for 1", () => {
    assert.equal(isFeedbackEnabled({ OSO_FEEDBACK_ENABLED: "1" }), true);

    for (const value of ["", "0", "true", "yes", "on", " 1"]) {
      assert.equal(isFeedbackEnabled({ OSO_FEEDBACK_ENABLED: value }), false, JSON.stringify(value));
    }
  });

  test("requireFeedbackEnabled refuses with feedback-disabled while off", () => {
    assert.throws(() => requireFeedbackEnabled({}), new RegExp(`^Error: ${FEEDBACK_DISABLED}$`));
    assert.doesNotThrow(() => requireFeedbackEnabled({ OSO_FEEDBACK_ENABLED: "1" }));
  });

  test("the replacement link is the project's new-issue page, with nothing pre-filled", () => {
    const url = new URL(REPORT_ISSUE_URL);

    assert.equal(url.origin, "https://github.com");
    assert.equal(url.pathname, "/michalwy/ohm-sweet-ohm/issues/new");
    assert.equal(url.search, "");
  });
});

/** How long closed reports are kept (#668): for good unless `OSO_FEEDBACK_RETENTION_DAYS` says otherwise. */

describe("feedback retention setting (#668)", () => {
  const read = (value: string | undefined) => readFeedbackRetention({ OSO_FEEDBACK_RETENTION_DAYS: value });

  test("not set means for good, and there is nothing to report", () => {
    for (const value of [undefined, "", "  "]) {
      assert.deepEqual(read(value), { days: null, ignored: false }, JSON.stringify(value));
    }
  });

  test("a whole number above zero is the days", () => {
    assert.deepEqual(read("365"), { days: 365, ignored: false });
    assert.deepEqual(read(" 1 "), { days: 1, ignored: false });
  });

  test("any other value counts as not set, and is said to be ignored", () => {
    for (const value of ["0", "00", "-1", "+5", "1.5", "30,5", "1e3", "0x10", "30d", "d30", "Infinity", "NaN", "true", "9".repeat(30)]) {
      assert.deepEqual(read(value), { days: null, ignored: true }, JSON.stringify(value));
    }
  });

  test("the cutoff is that many days back, and a valid date however many there are", () => {
    const now = new Date("2026-12-25T12:00:00Z");

    assert.equal(feedbackRetentionCutoff(30, now).toISOString(), "2026-11-25T12:00:00.000Z");
    assert.equal(feedbackRetentionCutoff(Number.MAX_SAFE_INTEGER, now).getTime(), 0);
  });
});
