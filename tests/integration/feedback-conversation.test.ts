import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";

import { POST as mcpPost } from "../../src/app/api/mcp/route";
import { commentFeedbackAs, updateFeedbackAs } from "../../src/server/admin/adminActionCore";
import { prisma } from "./ownerPrisma";
import {
  addAdminFeedbackComment,
  commentOnMyFeedback,
  countFeedbackWaitingOnReporter,
  getMyFeedback,
  listMyFeedback,
  reopenMyFeedback
} from "../../src/server/feedback/feedbackConversation";
import { feedbackNumber } from "../../src/server/feedback/feedbackNumber";
import {
  countNewFeedbackReports,
  deliverFeedbackFixes,
  getFeedbackReport,
  listFeedbackReports,
  submitFeedback,
  updateFeedbackReport
} from "../../src/server/feedback/feedbackReports";
import { setRateLimitNamespace } from "../../src/server/db/rateLimits";
import { bearer, createApiTestWorkspace, createTestToken, uniqueSuffix } from "./apiFixtures";

// In-app feedback is on for this suite (#546); the off state has its own suite, feedback-setting.test.ts.
process.env.OSO_FEEDBACK_ENABLED = "1";

// This file counts its own feedback limits, as it did when they lived in memory (#550).
setRateLimitNamespace(`feedback-conversation-${uniqueSuffix()}:`);

/** Following a feedback report (#514): the conversation, the reporter's statuses, reopening, delivery. */

const endpoint = new URL("http://localhost/api/mcp");
const day = 24 * 60 * 60 * 1000;

async function connect(token: string, revision?: string) {
  const transport = new StreamableHTTPClientTransport(endpoint, {
    requestInit: { headers: bearer(token) },
    fetch: async (input, init) => mcpPost(new Request(input, init))
  });
  const client = new Client(
    { name: "oso-feedback-conversation-test", version: "1.0.0" },
    revision ? { versionNegotiation: { mode: { pin: revision } } } : undefined
  );

  await client.connect(transport);

  return client;
}

async function createAdmin() {
  const { workspace, owner } = await createApiTestWorkspace("conversation-admin");

  await prisma.user.update({ where: { id: owner.id }, data: { isInstanceAdmin: true } });

  return { workspace, admin: owner };
}

/** A report sent by a new signed-in user, with its id. */
async function sendReport(label: string) {
  const reporter = await createApiTestWorkspace(label);
  const message = `${label} ${uniqueSuffix()}`;

  await submitFeedback({ userId: reporter.owner.id, clientKey: "x", submission: { kind: "problem", message } });
  const row = await prisma.feedbackReport.findFirstOrThrow({ where: { message } });

  return { ...reporter, reportId: row.id };
}

describe("following a feedback report (#514)", () => {
  test("a question waits on the reporter, whose answer returns the report and asks for attention", async () => {
    const { admin } = await createAdmin();
    const { owner, reportId } = await sendReport("conversation-question");

    assert.deepEqual(await updateFeedbackAs(admin.id, reportId, { status: "in_progress" }), {
      ok: true,
      data: { status: "in_progress", issueUrl: null }
    });
    assert.deepEqual(await commentFeedbackAs(owner.id, reportId, { body: "Hi" }), {
      ok: false,
      error: "not-instance-admin"
    });
    assert.deepEqual(await commentFeedbackAs(admin.id, reportId, { body: "  " }), { ok: false, error: "invalid-comment" });
    assert.deepEqual(await commentFeedbackAs(admin.id, reportId, { body: "Which browser?" }), {
      ok: true,
      data: { status: "waiting" }
    });

    const mine = await getMyFeedback(owner.id, reportId);
    assert.equal(mine.status, "waiting");
    assert.equal(mine.lastCommentBy, "admin");
    assert.equal(mine.canComment, true);
    assert.deepEqual(
      mine.comments.map((comment) => [comment.author, comment.body]),
      [["admin", "Which browser?"]]
    );

    // Of this reporter only: test files that run beside this one send reports too.
    assert.equal(await countNewFeedbackReports({ userId: owner.id }), 0, "a question waits for the reporter");
    const answered = await commentOnMyFeedback(owner.id, reportId, "Firefox 140");
    assert.equal(answered.status, "in_progress", "back to where the question found it");
    assert.equal(await countNewFeedbackReports({ userId: owner.id }), 1, "the reporter wrote last: it needs attention");

    const attention = await listFeedbackReports({ needsAttention: true, limit: 200 });
    assert.ok(attention.reports.some((report) => report.id === reportId && report.lastCommentBy === "reporter"));

    await addAdminFeedbackComment(reportId, admin.id, { body: "Thanks, on it.", status: "in_progress" });
    const after = await listFeedbackReports({ needsAttention: true, limit: 200 });
    assert.ok(!after.reports.some((report) => report.id === reportId), "an answer clears the attention");

    const detail = await getFeedbackReport(reportId);
    assert.deepEqual(
      detail.comments.map((comment) => comment.author),
      ["admin", "reporter", "admin"]
    );
  });

  test("a reporter reads and writes only their own reports", async () => {
    const { reportId } = await sendReport("conversation-own");
    const stranger = await createApiTestWorkspace("conversation-stranger");

    await assert.rejects(getMyFeedback(stranger.owner.id, reportId), /feedback-not-found/);
    await assert.rejects(commentOnMyFeedback(stranger.owner.id, reportId, "Me too"), /feedback-not-found/);
    await assert.rejects(reopenMyFeedback(stranger.owner.id, reportId, "Again"), /feedback-not-found/);
    assert.equal((await listMyFeedback(stranger.owner.id)).total, 0);
    assert.equal((await prisma.feedbackComment.count({ where: { reportId } })), 0);
  });

  test("an anonymous report has nobody to talk to", async () => {
    const { admin } = await createAdmin();
    const message = `Anonymous ${uniqueSuffix()}`;

    await submitFeedback({ userId: null, clientKey: "x", submission: { kind: "idea", message } });
    const row = await prisma.feedbackReport.findFirstOrThrow({ where: { message } });

    assert.deepEqual(await commentFeedbackAs(admin.id, row.id, { body: "Hello?" }), {
      ok: false,
      error: "feedback-not-followable"
    });
    assert.equal((await getFeedbackReport(row.id)).followable, false);
  });

  test("a fix is done once this build contains it, and can be reopened for 30 days", async (t) => {
    const { owner, reportId } = await sendReport("conversation-fix");
    const now = new Date();
    const committedAt = new Date(now.getTime() + day).toISOString();
    const runBuildOf = (time: Date) => {
      process.env.OSO_COMMIT_DATE = time.toISOString();
    };
    t.after(() => {
      delete process.env.OSO_COMMIT_DATE;
    });

    runBuildOf(new Date(now.getTime() - day));
    await updateFeedbackReport(reportId, { status: "resolved", fixCommitSha: "abcdef1", fixCommittedAt: committedAt }, now);

    const waitingForRelease = await getMyFeedback(owner.id, reportId, now);
    assert.equal(waitingForRelease.status, "fix_ready");
    assert.equal(waitingForRelease.canComment, true);
    assert.equal(waitingForRelease.canReopen, false);
    assert.equal(waitingForRelease.reopenUntil, null);
    await assert.rejects(reopenMyFeedback(owner.id, reportId, "Too early", now), /feedback-not-reopenable/);

    // A build with the fix, before the worker has recorded it: done, and nothing waits for the worker (#678).
    runBuildOf(new Date(now.getTime() + 2 * day));
    const unrecorded = await getMyFeedback(owner.id, reportId, now);
    assert.equal((await getFeedbackReport(reportId)).deliveredAt, null);
    assert.equal(unrecorded.status, "done");
    assert.equal(unrecorded.canReopen, true);
    assert.deepEqual(unrecorded.reopenUntil, new Date(now.getTime() + 30 * day));

    await deliverFeedbackFixes(now, new Date(now.getTime() - day));
    assert.equal((await getFeedbackReport(reportId)).deliveredAt, null, "an older build does not deliver it");
    assert.ok((await deliverFeedbackFixes(now, new Date(now.getTime() + 2 * day))) >= 1);

    const done = await getMyFeedback(owner.id, reportId, now);
    assert.equal(done.status, "done");
    assert.equal(done.canComment, false);
    assert.equal(done.canReopen, true);
    assert.deepEqual(done.reopenUntil, new Date(now.getTime() + 30 * day));

    await assert.rejects(commentOnMyFeedback(owner.id, reportId, "Thanks"), /feedback-closed/);
    await assert.rejects(
      reopenMyFeedback(owner.id, reportId, "Late", new Date(now.getTime() + 31 * day)),
      /feedback-not-reopenable/
    );

    const reopened = await reopenMyFeedback(owner.id, reportId, "Still slow", now);
    assert.equal(reopened.status, "new");
    assert.equal(reopened.comments.at(-1)?.kind, "reopened");

    const report = await getFeedbackReport(reportId);
    assert.equal(report.fixCommitSha, null);
    assert.equal(report.closedAt, null);
    assert.equal(report.deliveredAt, null);
  });

  test("a report done before the worker has recorded it can be reopened (#678)", async () => {
    const { owner, reportId } = await sendReport("conversation-unrecorded");
    const now = new Date();

    // As it is left when triage arrives from outside the app, naming a fix this build already has.
    await updateFeedbackReport(reportId, { status: "resolved", fixCommitSha: "abcdef1", fixCommittedAt: now.toISOString() }, now);
    await prisma.feedbackReport.update({ where: { id: reportId }, data: { deliveredAt: null } });

    const reopened = await reopenMyFeedback(owner.id, reportId, "Still slow", now);
    assert.equal(reopened.status, "new");
    assert.deepEqual([reopened.canComment, reopened.canReopen, reopened.reopenUntil], [true, false, null]);
  });

  test("a fix commit must be well formed, and the internal note is not the reporter's to read", async () => {
    const { admin } = await createAdmin();
    const { owner, reportId } = await sendReport("conversation-note");

    assert.deepEqual(
      await updateFeedbackAs(admin.id, reportId, { status: "resolved", fixCommitSha: "nope", fixCommittedAt: "x" }),
      { ok: false, error: "invalid-fix-commit" }
    );
    await updateFeedbackAs(admin.id, reportId, { adminNote: "Reporter is the owner's neighbour" });

    assert.equal((await getFeedbackReport(reportId)).adminNote, "Reporter is the owner's neighbour");
    assert.equal(JSON.stringify(await getMyFeedback(owner.id, reportId)).includes("neighbour"), false);
  });

  test("the menu's number counts the person's own reports that wait for them, and goes with the answer (#654)", async () => {
    const { admin } = await createAdmin();
    const { owner, reportId } = await sendReport("conversation-count");
    const stranger = await sendReport("conversation-count-stranger");

    assert.equal(await countFeedbackWaitingOnReporter(owner.id), 0, "a new report waits for nobody");

    await addAdminFeedbackComment(stranger.reportId, admin.id, { body: "Which browser?" });
    assert.equal(await countFeedbackWaitingOnReporter(owner.id), 0, "another person's question is not theirs");

    // Sent from no workspace at all: the number is the person's, not a workspace's.
    await submitFeedback({ userId: owner.id, clientKey: "x", submission: { kind: "idea", message: "Second" } });
    const second = await prisma.feedbackReport.findFirstOrThrow({ where: { userId: owner.id, message: "Second" } });

    await addAdminFeedbackComment(reportId, admin.id, { body: "Which browser?" });
    await addAdminFeedbackComment(second.id, admin.id, { body: "What for?" });
    assert.equal(await countFeedbackWaitingOnReporter(owner.id), 2);

    await addAdminFeedbackComment(second.id, admin.id, { body: "Never mind, done.", status: "resolved" });
    assert.equal(await countFeedbackWaitingOnReporter(owner.id), 1, "an answer alone is not a question");

    await commentOnMyFeedback(owner.id, reportId, "Firefox");
    assert.equal(await countFeedbackWaitingOnReporter(owner.id), 0, "answered");
    assert.equal(await countFeedbackWaitingOnReporter(stranger.owner.id), 1);
  });

  test("a reporter sees the files they sent by name and size, and which way each report was sent", async () => {
    const { owner } = await createApiTestWorkspace("conversation-files");
    const send = (message: string, extra: object) =>
      submitFeedback({ userId: owner.id, clientKey: "x", submission: { kind: "problem", message }, ...extra });

    await send("From the app", { attachments: [{ name: "notes.txt", bytes: new Uint8Array(3000) }] });
    await send("From an assistant", { source: "mcp" });

    const { reports } = await listMyFeedback(owner.id);
    assert.deepEqual(
      new Map(reports.map((report) => [report.message, report.source])),
      new Map([["From an assistant", "mcp"], ["From the app", "app"]])
    );

    const fromApp = await getMyFeedback(owner.id, reports.find((report) => report.source === "app")!.id);
    assert.deepEqual(fromApp.files, [{ name: "notes.txt", size: 3000 }]);
    assert.equal(fromApp.source, "app");

    const fromMcp = await getMyFeedback(owner.id, reports.find((report) => report.source === "mcp")!.id);
    assert.deepEqual(fromMcp.files, []);
    assert.equal(fromMcp.source, "mcp");
  });

  test("over MCP a reporter follows their report and an administrator comments", async () => {
    const { workspace, admin } = await createAdmin();
    const { owner, workspace: reporterWorkspace, reportId } = await sendReport("conversation-mcp");

    const adminToken = await createTestToken(admin.id, workspace.id, { access: "read-write" });
    const adminClient = await connect(adminToken.value);
    const commented = await adminClient.callTool({
      name: "admin_comment_feedback",
      arguments: { feedbackId: reportId, body: "Can you send a screenshot?" }
    });
    assert.ok(!commented.isError, JSON.stringify(commented));
    assert.equal((commented.structuredContent as { status: string }).status, "waiting");
    await adminClient.close();

    // Following one's own report is allowed on a read-only connection, like sending it.
    const reporterToken = await createTestToken(owner.id, reporterWorkspace.id, { access: "read-only" });
    const client = await connect(reporterToken.value);

    const listed = await client.callTool({ name: "list_my_feedback", arguments: {} });
    assert.ok(!listed.isError, JSON.stringify(listed));
    const page = listed.structuredContent as { reports: Array<{ id: string; number: string; status: string }>; total: number };
    assert.deepEqual(
      page.reports.map((report) => [report.id, report.number, report.status]),
      [[reportId, feedbackNumber(reportId), "waiting"]]
    );
    assert.equal(page.total, 1);

    const answered = await client.callTool({
      name: "comment_on_my_feedback",
      arguments: { feedbackId: reportId, body: "Attached below." }
    });
    assert.ok(!answered.isError, JSON.stringify(answered));

    const got = await client.callTool({ name: "get_my_feedback", arguments: { feedbackId: reportId } });
    const detail = got.structuredContent as { number: string; comments: Array<{ author: string }>; canReopen: boolean };
    assert.equal(detail.number, feedbackNumber(reportId));
    assert.deepEqual(detail.comments.map((comment) => comment.author), ["admin", "reporter"]);
    assert.equal(detail.canReopen, false);

    const refused = await client.callTool({ name: "reopen_my_feedback", arguments: { feedbackId: reportId, body: "x" } });
    assert.equal(refused.isError, true);

    const other = await client.callTool({ name: "get_my_feedback", arguments: { feedbackId: "missing" } });
    assert.equal(other.isError, true);
    await client.close();
  });

  for (const [negotiated, pin] of [["2025-11-25", undefined], ["2026-07-28", "2026-07-28"]] as const) {
    test(`a report sent over MCP is opened by the id in the answer, long message and all (${negotiated}, #650)`, async () => {
      const { owner, workspace } = await createApiTestWorkspace("conversation-mcp-sent");
      const token = await createTestToken(owner.id, workspace.id, { access: "read-only" });
      const client = await connect(token.value, pin);
      assert.equal(client.getNegotiatedProtocolVersion(), negotiated);

      const message = `The list of parts\nis slow. ${"It takes a while to open. ".repeat(40)}The end.`;
      const sent = await client.callTool({ name: "send_feedback", arguments: { kind: "problem", message } });
      assert.ok(!sent.isError, JSON.stringify(sent));
      const answer = sent.structuredContent as { saved: boolean; id: string; number: string; status: string };
      assert.deepEqual(answer, { saved: true, id: answer.id, number: feedbackNumber(answer.id), status: "new" });

      const got = await client.callTool({ name: "get_my_feedback", arguments: { feedbackId: answer.id } });
      assert.ok(!got.isError, JSON.stringify(got));
      const detail = got.structuredContent as { id: string; message: string; status: string };
      assert.deepEqual([detail.id, detail.message, detail.status], [answer.id, message, answer.status]);

      const listed = await client.callTool({ name: "list_my_feedback", arguments: {} });
      assert.ok(!listed.isError, JSON.stringify(listed));
      const { reports } = listed.structuredContent as { reports: Array<{ id: string; message: string }> };
      assert.deepEqual(reports.map((report) => report.id), [answer.id]);
      assert.equal(reports[0].message.length, 120);
      assert.match(reports[0].message, /^The list of parts is slow\. It takes .*…$/);
      await client.close();
    });
  }
});
