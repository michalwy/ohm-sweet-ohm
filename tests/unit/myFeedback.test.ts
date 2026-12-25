import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import { feedbackCopy } from "../../src/app/feedback/feedback-copy";
import { myFeedbackNotes } from "../../src/app/feedback/my-feedback-notes";
import { ReportStatus, reportStatusSentence } from "../../src/app/feedback/report-status";
import { formatLocalTime } from "../../src/lib/localTime";
import { feedbackExcerpt, REPORTER_STATUSES } from "../../src/server/feedback/feedbackPolicy";

/** What the reporter's own feedback pages say (#651, #652). */

describe("a report's status on its page (#651)", () => {
  const answered = [{ author: "reporter" }, { author: "admin" }] as const;

  test("every status has its word and its sentence", () => {
    assert.deepEqual(
      REPORTER_STATUSES.map((status) => [feedbackCopy.status[status], reportStatusSentence(status, answered)]),
      [
        ["New", "Nobody has looked at it yet."],
        ["Accepted", "It was read and is on our list."],
        ["In progress", "Somebody is working on it."],
        ["Waiting on you", "There is a question for you below."],
        ["Fix ready, awaiting release", "It reaches you with the next update."],
        ["Done", "It is settled. If something was changed, it is in the version you use."],
        ["Closed without change", "The conversation says why."]
      ]
    );
  });

  test("a closed report says nothing about the conversation when the other side never wrote", () => {
    assert.equal(reportStatusSentence("closed", []), null);
    assert.equal(reportStatusSentence("closed", [{ author: "reporter" }]), null);
    assert.equal(reportStatusSentence("done", []), feedbackCopy.statusSentence.done);
  });

  test("only Waiting on you is amber", () => {
    const amber = REPORTER_STATUSES.filter((status) =>
      renderToStaticMarkup(createElement(ReportStatus, { status })).includes("--color-warning")
    );

    assert.deepEqual(amber, ["waiting"]);
  });
});

describe("My feedback's list (#652)", () => {
  test("it says that it lists the reports sent from here only where accounts are kept outside", () => {
    assert.deepEqual(myFeedbackNotes(null), []);
    assert.deepEqual(myFeedbackNotes({}), [feedbackCopy.sentFromHere]);
    assert.match(feedbackCopy.sentFromHere, /sent from here/);
  });

  test("the start of a message is one line, cut without splitting a character", () => {
    assert.equal(feedbackExcerpt("  Two\n\nlines "), "Two lines");
    assert.equal(feedbackExcerpt("x".repeat(120)), "x".repeat(120));
    assert.equal(feedbackExcerpt("x".repeat(121)), `${"x".repeat(119)}…`);
    assert.equal(feedbackExcerpt("😀".repeat(5), 3), "😀😀…");
  });

  test("a time is shown in the reader's zone", () => {
    const instant = new Date("2026-12-24T23:05:00.000Z");

    assert.equal(formatLocalTime(instant, "UTC"), "2026-12-24 23:05");
    assert.equal(formatLocalTime(instant, "Europe/Warsaw"), "2026-12-25 00:05");
  });
});
