import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { getOperationJsonSchemas } from "../../src/server/api/operations";
import * as feedbackOperations from "../../src/server/feedback/feedbackOperations";
import {
  stripInvisible,
  stripInvisibleDeep,
  FEEDBACK_REOPEN_DAYS,
  isFixInBuild,
  normalizeFixCommit,
  reopenUntil,
  reporterActions,
  reporterStatus,
  statusAfterAdminComment,
  statusAfterReporterComment,
  feedbackContextSchema,
  feedbackSubmissionSchema,
  isGitHubIssueUrl,
  normalizeFeedbackUpdate,
  cleanFeedbackContext,
  redactFeedbackPath
} from "../../src/server/feedback/feedbackPolicy";

describe("feedback rules (#325)", () => {
  test("a page keeps its path and the values known to be harmless, and no fragment", () => {
    assert.equal(redactFeedbackPath("/w/lab/parts?q=resistor&page=2#top"), "/w/lab/parts?q=resistor&page=2");
    assert.equal(
      redactFeedbackPath("/oauth/authorize?client_id=abc&state=xyz&code_challenge=s3cr3t&redirect_uri=x"),
      "/oauth/authorize?client_id=[redacted]&state=[redacted]&code_challenge=[redacted]&redirect_uri=[redacted]"
    );
    assert.equal(redactFeedbackPath("/reset?token=abc&apiKey=1"), "/reset?token=[redacted]&apiKey=[redacted]");
    assert.equal(redactFeedbackPath("https://elsewhere.example/sign-in"), "/sign-in");
    assert.equal(redactFeedbackPath(""), null);
    assert.equal(redactFeedbackPath(undefined), null);
  });

  test("a page keeps what the lists put in its address", () => {
    const page =
      "/w/lab/parts?q=resistor&categoryId=c1&manufacturer=m1&lifecycle=ACTIVE&attr_cm4abc=gte%3A10&selectedPartId=p1&pinnedId=p1";
    assert.equal(redactFeedbackPath(page), page);
    assert.equal(redactFeedbackPath("/sign-in?error=rate-limited"), "/sign-in?error=rate-limited");
  });

  test("any other value goes, an address inside the address too, and so does what follows /join/", () => {
    for (const raw of [
      "/sign-up?join=s3cr3t",
      "/sign-up?invitation=s3cr3t",
      "/sign-in?next=/join/s3cr3t",
      "/sign-in?next=%2Fjoin%2Fs3cr3t%3Fq%3Ds3cr3t",
      "/sign-in?next=https%3A%2F%2Foso.example%2Fsign-up%3Fjoin%3Ds3cr3t",
      "/sign-in?q=x&brand-new=s3cr3t",
      "/sign-in?JOIN=s3cr3t&Q=s3cr3t",
      "/join/s3cr3t",
      "/join/s3cr3t/more?q=x",
      "//oso.example/join/s3cr3t",
      "/sign-in#s3cr3t"
    ]) {
      const stored = redactFeedbackPath(raw);
      assert.ok(stored && !stored.includes("s3cr3t"), `${raw} is stored as ${stored}`);
    }

    assert.equal(redactFeedbackPath("/sign-up?join=abc"), "/sign-up?join=[redacted]");
    assert.equal(redactFeedbackPath("/join/abc"), "/join/[redacted]");
  });

  test("an address the browser has cleaned is stored as it is (#653)", () => {
    const long = "ł".repeat(400);

    for (const raw of [
      "/w/lab/parts?q=resistor&page=2#top",
      "/sign-up?join=s3cr3t&next=%2Fw%2Flab",
      "/join/s3cr3t",
      "/w/lab/parts?q=10+k%CE%A9&flag&empty=",
      `/w/lab/parts?status=a&q=${long}&page=2`,
      `/w/${long}/parts?q=x`,
      `/w/lab/parts?${"token=s3cr3t&".repeat(300)}`
    ]) {
      const shown = redactFeedbackPath(raw);

      assert.ok(shown && shown.length <= 2000, raw.slice(0, 40));
      assert.equal(redactFeedbackPath(shown), shown);
      assert.deepEqual(cleanFeedbackContext(cleanFeedbackContext({ path: raw })), cleanFeedbackContext({ path: raw }));
    }

    assert.equal(redactFeedbackPath(`/w/lab/parts?status=a&q=${long}`), "/w/lab/parts?status=a", "a value goes whole");
  });

  test("only GitHub issue URLs are accepted, and an empty one clears", () => {
    assert.equal(isGitHubIssueUrl("https://github.com/michalwy/ohm-sweet-ohm/issues/325"), true);
    assert.equal(isGitHubIssueUrl("https://github.com/michalwy/ohm-sweet-ohm/pull/325"), false);
    assert.equal(isGitHubIssueUrl("http://github.com/a/b/issues/1"), false);
    assert.equal(isGitHubIssueUrl("https://github.com.evil/a/b/issues/1"), false);
    assert.equal(isGitHubIssueUrl("https://github.com/a/b/issues/0"), false);

    assert.deepEqual(normalizeFeedbackUpdate({}), {});
    assert.deepEqual(normalizeFeedbackUpdate({ status: "triaged", issueUrl: " " }), {
      status: "triaged",
      issueUrl: null
    });
    assert.deepEqual(normalizeFeedbackUpdate({ issueUrl: "https://github.com/a/b/issues/7" }), {
      issueUrl: "https://github.com/a/b/issues/7"
    });
    assert.throws(() => normalizeFeedbackUpdate({ issueUrl: "https://example.com" }), /invalid-issue-url/);
  });

  test("a submission needs a kind and a message; bad context is dropped, not refused", () => {
    assert.equal(feedbackSubmissionSchema.safeParse({ kind: "problem", message: "  " }).success, false);
    assert.equal(feedbackSubmissionSchema.safeParse({ kind: "rant", message: "x" }).success, false);
    assert.equal(
      feedbackSubmissionSchema.safeParse({ kind: "idea", message: "x".repeat(4001) }).success,
      false
    );

    const parsed = feedbackSubmissionSchema.parse({
      kind: "question",
      message: " Why? ",
      context: { userAgent: 42, viewport: { width: 1280, height: 800 }, language: "x".repeat(80) }
    });

    assert.equal(parsed.message, "Why?");
    assert.equal(parsed.context.userAgent, undefined);
    assert.deepEqual(parsed.context.viewport, { width: 1280, height: 800 });
    assert.equal(parsed.context.language?.length, 50);
    assert.deepEqual(feedbackContextSchema.parse("garbage"), {});
    assert.deepEqual(
      feedbackContextSchema.parse({ recentErrors: ["1", "2", "3", "4", "5", "6", "7"] }).recentErrors,
      ["3", "4", "5", "6", "7"]
    );
  });

  test("text handed to an assistant carries no character a person cannot see (#537)", () => {
    assert.equal(stripInvisible("a\u202Eb\u200Bc\u2066d\uFEFFe\u0007f\u{E0041}g"), "abcdefg");
    assert.equal(stripInvisible("line one\nline two\ttab ąę 😀"), "line one\nline two\ttab ąę 😀");
    assert.deepEqual(
      stripInvisibleDeep({ message: "x\u200By", list: ["\u202Ez"], nested: { n: 1, ok: true, none: null } }),
      { message: "xy", list: ["z"], nested: { n: 1, ok: true, none: null } }
    );
  });

  test("the feedback operations have object schemas", () => {
    const operations = Object.values(feedbackOperations).filter(
      (value): value is typeof feedbackOperations.adminListFeedbackOperation =>
        typeof value === "object" && value !== null && "name" in value && "permission" in value
    );

    assert.deepEqual(
      operations.map((operation) => operation.name).sort(),
      [
        "admin_comment_feedback",
        "admin_get_feedback",
        "admin_get_feedback_attachment",
        "admin_list_feedback",
        "admin_update_feedback",
        "comment_on_my_feedback",
        "get_my_feedback",
        "list_my_feedback",
        "reopen_my_feedback",
        "send_feedback"
      ]
    );

    for (const operation of operations) {
      assert.equal(operation.permission, null);
      const schemas = getOperationJsonSchemas(operation);
      assert.equal(schemas.input.type, "object");
      assert.equal(schemas.output.type, "object");
    }
  });
});

describe("following a report (#514)", () => {
  const day = 24 * 60 * 60 * 1000;
  const fixAt = new Date("2026-12-10T12:00:00Z");
  const olderBuild = new Date("2026-12-09T12:00:00Z");
  const newerBuild = new Date("2026-12-11T12:00:00Z");
  const open = { deliveredAt: null, closedAt: null, fixCommittedAt: null };

  test("the reporter sees the triage statuses in their own words", () => {
    assert.equal(reporterStatus({ ...open, status: "new" }, null), "new");
    assert.equal(reporterStatus({ ...open, status: "triaged" }, null), "accepted");
    assert.equal(reporterStatus({ ...open, status: "in_progress" }, null), "in_progress");
    assert.equal(reporterStatus({ ...open, status: "waiting" }, null), "waiting");
    assert.equal(reporterStatus({ ...open, status: "dismissed", closedAt: fixAt }, null), "closed");
  });

  test("a fix is done only where the build contains its commit", () => {
    const resolved = { ...open, status: "resolved" as const, fixCommittedAt: fixAt };

    assert.equal(isFixInBuild(fixAt, olderBuild), false);
    assert.equal(isFixInBuild(fixAt, newerBuild), true);
    assert.equal(isFixInBuild(fixAt, fixAt), true);
    assert.equal(isFixInBuild(null, olderBuild), true, "no commit recorded: done when resolved");
    assert.equal(isFixInBuild(fixAt, null), true, "a build that does not know its date: done");

    assert.equal(reporterStatus(resolved, olderBuild), "fix_ready");
    assert.equal(reporterStatus(resolved, newerBuild), "done");
    assert.equal(reporterStatus({ ...resolved, deliveredAt: newerBuild }, olderBuild), "done", "once delivered, stays done");
  });

  test("a done or closed report can be reopened for 30 days, an open one commented on", () => {
    const deliveredAt = new Date("2026-12-12T00:00:00Z");
    const done = { status: "resolved" as const, deliveredAt, closedAt: deliveredAt, fixCommittedAt: fixAt };
    const until = new Date(deliveredAt.getTime() + FEEDBACK_REOPEN_DAYS * day);

    assert.deepEqual(reopenUntil(done), until);
    assert.equal(reopenUntil({ ...open, status: "triaged" }), null);
    assert.equal(reopenUntil({ ...done, deliveredAt: null }), null, "a fix not here yet cannot be reopened");

    assert.deepEqual(reporterActions(done, newerBuild, until), {
      status: "done",
      canComment: false,
      canReopen: true,
      reopenUntil: until
    });
    assert.equal(reporterActions(done, newerBuild, new Date(until.getTime() + 1)).canReopen, false);

    // The fix was in the build before triage named it, and the worker has not recorded the moment yet (#678).
    const unrecorded = { ...done, deliveredAt: null };
    assert.deepEqual(reporterActions(unrecorded, newerBuild, deliveredAt), {
      status: "done",
      canComment: false,
      canReopen: true,
      reopenUntil: until
    });

    const dismissed = { ...open, status: "dismissed" as const, closedAt: deliveredAt };
    assert.equal(reporterActions(dismissed, null, deliveredAt).canReopen, true);
    assert.equal(reporterActions(dismissed, null, deliveredAt).canComment, false);

    const fixReady = { ...open, status: "resolved" as const, closedAt: deliveredAt, fixCommittedAt: fixAt };
    assert.deepEqual(reporterActions(fixReady, olderBuild, deliveredAt), {
      status: "fix_ready",
      canComment: true,
      canReopen: false,
      reopenUntil: null
    });
  });

  test("a question waits on the reporter and their answer returns the report where it was", () => {
    assert.deepEqual(statusAfterAdminComment("in_progress", undefined), { status: "waiting", resumeStatus: "in_progress" });
    assert.deepEqual(statusAfterAdminComment("waiting", undefined), { status: "waiting", resumeStatus: undefined });
    assert.deepEqual(statusAfterAdminComment("triaged", "in_progress"), { status: "in_progress", resumeStatus: null });

    assert.equal(statusAfterReporterComment("waiting", "in_progress"), "in_progress");
    assert.equal(statusAfterReporterComment("waiting", null), "triaged");
    assert.equal(statusAfterReporterComment("in_progress", null), "in_progress");
  });

  test("a fix commit is a SHA and a committer time, both or neither", () => {
    assert.equal(normalizeFixCommit({}), undefined);
    assert.deepEqual(normalizeFixCommit({ sha: " ", committedAt: "" }), { fixCommitSha: null, fixCommittedAt: null });
    assert.deepEqual(normalizeFixCommit({ sha: "ABCDEF1", committedAt: "2026-12-10T13:00:00+01:00" }), {
      fixCommitSha: "abcdef1",
      fixCommittedAt: fixAt
    });

    for (const bad of [
      { sha: "abcdef1" },
      { committedAt: "2026-12-10T12:00:00Z" },
      { sha: "abc", committedAt: "2026-12-10T12:00:00Z" },
      { sha: "xyz1234", committedAt: "2026-12-10T12:00:00Z" },
      { sha: "abcdef1", committedAt: "yesterday" },
      { sha: "abcdef1", committedAt: "2026-12-10" }
    ]) {
      assert.throws(() => normalizeFixCommit(bad), /invalid-fix-commit/, JSON.stringify(bad));
    }
  });
});
