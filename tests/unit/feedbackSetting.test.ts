import assert from "node:assert/strict";
import { describe, test } from "node:test";

import {
  FEEDBACK_DISABLED,
  isFeedbackEnabled,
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
