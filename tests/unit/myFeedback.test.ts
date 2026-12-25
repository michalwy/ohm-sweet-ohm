import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import { feedbackCopy } from "../../src/app/feedback/feedback-copy";
import { MyFeedbackLinkView } from "../../src/app/feedback/my-feedback-link-view";
import { MyFeedbackNotes } from "../../src/app/feedback/my-feedback-notes";
import { ReportStatus, reportStatusSentence } from "../../src/app/feedback/report-status";
import { readIdentityConfig } from "../../src/server/auth/identitySource";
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
  const ACCOUNT = "https://id.example.test/account";
  const notes = (external: { accountUrl: string; feedbackMail: boolean } | null, retentionDays: number | null = null) =>
    renderToStaticMarkup(createElement(MyFeedbackNotes, { external, retentionDays }));

  test("it says that it lists the reports sent from here only where accounts are kept outside", () => {
    assert.equal(notes(null), "");
    assert.match(notes({ accountUrl: ACCOUNT, feedbackMail: false }), /lists the reports you sent from here/);
  });

  test("it speaks of mail, and links to the account, only where the sign-in service sends it (#655)", () => {
    const withMail = notes({ accountUrl: ACCOUNT, feedbackMail: true });

    assert.match(withMail, /when somebody writes to you about a report and when a report is done/);
    assert.match(withMail, /your reports from everywhere/);
    assert.match(withMail, /<a [^>]*href="https:\/\/id\.example\.test\/account"[^>]*>your account<\/a>/);

    for (const without of [notes({ accountUrl: ACCOUNT, feedbackMail: false }), notes(null)]) {
      assert.doesNotMatch(without, /mail|your account/i);
    }

    // The setting without external identity is not read, so the page gets no configuration at all.
    const local = readIdentityConfig({ OSO_OIDC_FEEDBACK_MAIL: "1", OSO_OIDC_ACCOUNT_URL: ACCOUNT });
    assert.equal(notes(local.source === "external" ? local : null), "");
  });

  test("it says after how many days a closed report is deleted only where that is set (#668)", () => {
    assert.match(notes(null, 365), /A report is deleted, with its files and conversation, 365 days after it was closed\./);
    assert.match(notes(null, 1), / 1 day after it was closed\./);
    assert.doesNotMatch(notes(null, 365), /sent from here/);

    const external = { accountUrl: ACCOUNT, feedbackMail: true };
    assert.doesNotMatch(notes(external), /deleted/);
    assert.match(notes(external, 30), /sent from here.*your account.*30 days after it was closed/);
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

describe("My feedback in a menu (#654)", () => {
  const render = (variant: "sidebar" | "link", waiting: number) =>
    renderToStaticMarkup(createElement(MyFeedbackLinkView, { variant, waiting }));

  test("with nothing waiting there is no number", () => {
    for (const variant of ["sidebar", "link"] as const) {
      assert.doesNotMatch(render(variant, 0), /--color-warning|for your answer/);
    }
  });

  test("a number is amber, has a text for a screen reader, and is always seen in the sidebar", () => {
    for (const variant of ["sidebar", "link"] as const) {
      assert.match(render(variant, 1), /--color-warning[^>]*>1<\/span><span class="sr-only">, 1 report waits for your answer</);
      assert.match(render(variant, 3), />3<\/span><span class="sr-only">, 3 reports wait for your answer</);
      assert.match(render(variant, 120), />99\+<\/span><span class="sr-only">, 120 reports/);
    }

    const number = render("sidebar", 2).match(/<span aria-hidden="true" class="([^"]*)">2</)?.[1] ?? "";
    // On the corner of the icon, whether the sidebar is collapsed or not (#679).
    assert.match(number, /(?:^|\s)absolute(?:\s|$)/);
    assert.doesNotMatch(number, /hidden|sr-only/);
  });
});
