import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { feedbackCopy } from "../../src/app/feedback/feedback-copy";
import { feedbackNumber, parseFeedbackNumber } from "../../src/server/feedback/feedbackNumber";

/** A report's number (#723). How it is made never changes: people have written numbers down. */

describe("a report's number (#723)", () => {
  test("known identifiers give known numbers", () => {
    assert.equal(feedbackNumber("00000000-0000-4000-8000-000000000001"), "WNHTW");
    assert.equal(feedbackNumber("3f2b8c1e-5d47-4a90-b6e3-9c1d7a0f4e52"), "4W8PM");
    assert.equal(feedbackNumber("cm5example0000abcdefgh12"), "DXN4N");
  });

  test("a small one is filled on the left, and every one can be typed back", () => {
    assert.equal(feedbackNumber("pad442"), "22K6R");

    for (let index = 0; index < 2000; index += 1) {
      const number = feedbackNumber(`report-${index}`);
      assert.match(number, /^[23456789BCDFGHJKMNPQRSTVWXYZ]{5}$/);
      assert.equal(parseFeedbackNumber(number.toLowerCase()), number);
    }
  });

  test("what cannot be a number is none", () => {
    assert.equal(parseFeedbackNumber(" 4w8pm\n"), "4W8PM");

    for (const text of ["", "4W8P", "4W8PMM", "4W8P0", "4W8PO", "4W-8PM", "AW8PM"]) {
      assert.equal(parseFeedbackNumber(text), null, text);
    }
  });

  test("a new report names the old one by its number", () => {
    assert.equal(feedbackCopy.followUpMessage("The list jumps", "4W8PM"), 'About my earlier report 4W8PM ("The list jumps"):\n\n');
  });
});
