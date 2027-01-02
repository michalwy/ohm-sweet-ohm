import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { afterEach, describe, test } from "node:test";

import { POST as mcpPost } from "../../src/app/api/mcp/route";
import { POST as feedbackPost } from "../../src/app/api/feedback/route";
import { prisma } from "./ownerPrisma";
import { serveFeedbackAttachment } from "../../src/server/feedback/feedbackAttachmentServing";
import { commentOnMyFeedback, listMyFeedback } from "../../src/server/feedback/feedbackConversation";
import { getFeedbackReport, listFeedbackReports, submitFeedback } from "../../src/server/feedback/feedbackReports";
import { bearer, createApiTestWorkspace, createTestToken, uniqueSuffix } from "./apiFixtures";

/**
 * The installation's in-app feedback setting (#546), off by default. Off: nothing can be sent,
 * followed or administered, `POST /api/feedback` refuses, and no feedback tool is in anyone's MCP
 * tool list — the recorded lists (`records/`, taken with the setting on) minus the feedback tools.
 * Reports stored while it was on are kept, and are there again once it is turned back on.
 */

const FEEDBACK_TOOLS = new Set([
  "send_feedback",
  "list_my_feedback",
  "get_my_feedback",
  "comment_on_my_feedback",
  "reopen_my_feedback",
  "admin_list_feedback",
  "admin_get_feedback",
  "admin_get_feedback_attachment",
  "admin_update_feedback",
  "admin_comment_feedback"
]);

const endpoint = new URL("http://localhost/api/mcp");
const recordsDir = new URL("./records/", import.meta.url);

// The file store is set too (#911), so that the tools over files are in the list; nothing here opens it.
process.env.OSO_FILE_STORE = "directory";
process.env.OSO_FILE_STORE_DIRECTORY = "/nowhere";

function turnOff() {
  delete process.env.OSO_FEEDBACK_ENABLED;
}

function turnOn() {
  process.env.OSO_FEEDBACK_ENABLED = "1";
}

type Tool = { name: string } & Record<string, unknown>;

async function toolsList(token: string): Promise<Tool[]> {
  const response = await mcpPost(
    new Request(endpoint, {
      method: "POST",
      headers: {
        ...bearer(token),
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        "mcp-protocol-version": "2025-11-25"
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} })
    })
  );

  assert.equal(response.status, 200);

  return ((await response.json()) as { result: { tools: Tool[] } }).result.tools;
}

async function recordedTools(name: string): Promise<Tool[]> {
  const record = JSON.parse(await readFile(new URL(`${name}.json`, recordsDir), "utf8")) as { result: { tools: Tool[] } };

  return record.result.tools;
}

async function createAdmin(label: string) {
  const { workspace, owner } = await createApiTestWorkspace(label);

  await prisma.user.update({ where: { id: owner.id }, data: { isInstanceAdmin: true } });

  return { workspace, admin: owner };
}

describe("in-app feedback setting (#546)", () => {
  afterEach(turnOff);

  test("off by default: a report cannot be sent, followed or administered", async () => {
    turnOff();
    const { owner } = await createApiTestWorkspace("feedback-off");

    await assert.rejects(
      submitFeedback({ userId: owner.id, clientKey: `off-${uniqueSuffix()}`, submission: { kind: "idea", message: "Hello" } }),
      /^Error: feedback-disabled$/
    );
    await assert.rejects(listMyFeedback(owner.id), /feedback-disabled/);
    await assert.rejects(listFeedbackReports(), /feedback-disabled/);
  });

  test("off: POST /api/feedback refuses before reading anything", async () => {
    turnOff();

    const response = await feedbackPost(
      new Request("http://localhost/api/feedback", {
        method: "POST",
        headers: { "x-oso-feedback": "1", "sec-fetch-site": "same-origin" },
        body: new FormData()
      })
    );

    assert.equal(response.status, 404);
    assert.deepEqual(await response.json(), { ok: false, error: "feedback-disabled" });
  });

  test("off: no feedback tool for a member or an administrator, everything else as recorded", async () => {
    turnOff();
    const member = await createApiTestWorkspace("feedback-off-member");
    const memberToken = await createTestToken(member.owner.id, member.workspace.id, { access: "read-write" });
    const { workspace, admin } = await createAdmin("feedback-off-admin");
    const adminToken = await createTestToken(admin.id, workspace.id, { access: "read-write" });

    const recordedMember = await recordedTools("mcp-tools-list-member");
    const recordedAdmin = await recordedTools("mcp-tools-list-admin");
    const withoutFeedback = (tools: Tool[]) => tools.filter((tool) => !FEEDBACK_TOOLS.has(tool.name));

    assert.ok(recordedMember.some((tool) => FEEDBACK_TOOLS.has(tool.name)), "the records hold the feedback tools");
    assert.deepEqual(await toolsList(memberToken.value), withoutFeedback(recordedMember));
    assert.deepEqual(await toolsList(adminToken.value), withoutFeedback([...recordedMember, ...recordedAdmin]));
  });

  test("off: no new triage token, and an existing one is offered no tool", async () => {
    turnOn();
    const { workspace, admin } = await createAdmin("feedback-off-triage");
    const existing = await createTestToken(admin.id, workspace.id, { access: "feedback-triage" });

    turnOff();
    await assert.rejects(
      createTestToken(admin.id, workspace.id, { access: "feedback-triage" }),
      /api-token-feedback-triage-disabled/
    );
    assert.deepEqual(await toolsList(existing.value), []);
  });

  test("a report stored while on is kept while off and listed again when turned back on", async () => {
    turnOn();
    const { owner } = await createApiTestWorkspace("feedback-kept");
    const { admin } = await createAdmin("feedback-kept-admin");
    const message = `Kept across the setting ${uniqueSuffix()}`;

    await submitFeedback({ userId: owner.id, clientKey: `kept-${uniqueSuffix()}`, submission: { kind: "problem", message } });
    const row = await prisma.feedbackReport.findFirst({ where: { message }, select: { id: true } });
    assert.ok(row);
    const attachment = await prisma.feedbackAttachment.create({
      data: {
        reportId: row.id,
        fileName: "note.txt",
        contentType: "text/plain",
        size: 2,
        data: new Uint8Array([104, 105])
      },
      select: { id: true }
    });

    turnOff();
    await assert.rejects(getFeedbackReport(row.id), /feedback-disabled/);
    await assert.rejects(commentOnMyFeedback(owner.id, row.id, "Still there?"), /feedback-disabled/);
    assert.equal((await serveFeedbackAttachment(admin.id, row.id, attachment.id)).status, 404);
    assert.ok(await prisma.feedbackReport.findUnique({ where: { id: row.id } }), "the report is kept");

    turnOn();
    const mine = await listMyFeedback(owner.id);
    assert.ok(mine.reports.some((report) => report.id === row.id), "the reporter sees it again");
    const listed = await listFeedbackReports({ limit: 500 });
    assert.ok(listed.reports.some((report) => report.id === row.id), "the administrator sees it again");
    assert.equal((await getFeedbackReport(row.id)).message, message);
    assert.equal((await serveFeedbackAttachment(admin.id, row.id, attachment.id)).status, 200);
  });
});
