import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";

import { POST as mcpPost } from "../../src/app/api/mcp/route";
import { GET as getMe } from "../../src/app/api/v1/me/route";
import { GET as listParts } from "../../src/app/api/v1/parts/route";
import { requireInstanceAdminActor } from "../../src/server/admin/instanceAdmin";
import { prisma } from "../../src/server/db/prisma";
import { REPORTER_TEXT_NOTICE } from "../../src/server/feedback/feedbackApi";
import { submitFeedback } from "../../src/server/feedback/feedbackReports";
import { setRateLimitNamespace } from "../../src/server/db/rateLimits";
import { bearer, createApiTestWorkspace, createTestToken, uniqueSuffix } from "./apiFixtures";

// In-app feedback is on for this suite (#546); the off state has its own suite, feedback-setting.test.ts.
process.env.OSO_FEEDBACK_ENABLED = "1";

// This file counts its own feedback limits, as it did when they lived in memory (#550).
setRateLimitNamespace(`feedback-triage-token-${uniqueSuffix()}:`);

/** A feedback triage token (#537): the feedback administration tools over MCP, and nothing else. */

const endpoint = new URL("http://localhost/api/mcp");

async function connect(token: string) {
  const transport = new StreamableHTTPClientTransport(endpoint, {
    requestInit: { headers: bearer(token) },
    fetch: async (input, init) => mcpPost(new Request(input, init))
  });
  const client = new Client({ name: "oso-feedback-triage-test", version: "1.0.0" });

  await client.connect(transport);

  return client;
}

async function createAdmin() {
  const { workspace, owner } = await createApiTestWorkspace("triage-admin");

  await prisma.user.update({ where: { id: owner.id }, data: { isInstanceAdmin: true } });

  return { workspace, admin: owner };
}

const FEEDBACK_TOOLS = [
  "admin_comment_feedback",
  "admin_get_feedback",
  "admin_get_feedback_attachment",
  "admin_list_feedback",
  "admin_update_feedback"
];

describe("feedback triage token (#537)", () => {
  test("only an instance administrator creates one", async () => {
    const member = await createApiTestWorkspace("triage-member");

    await assert.rejects(
      createTestToken(member.owner.id, member.workspace.id, { access: "feedback-triage" }),
      /api-token-feedback-triage-admin-only/
    );
  });

  test("it is offered the feedback tools only, and triages a report end to end", async () => {
    const { workspace, admin } = await createAdmin();
    const token = await createTestToken(admin.id, workspace.id, { access: "feedback-triage" });
    const client = await connect(token.value);

    const tools = (await client.listTools()).tools.map((tool) => tool.name).sort();
    assert.deepEqual(tools, FEEDBACK_TOOLS);

    const message = `Triage me ${uniqueSuffix()} \u202Egnp.exe\u200B\u{E0041}`;
    await submitFeedback({ userId: null, clientKey: `triage-${uniqueSuffix()}`, submission: { kind: "problem", message } });
    const row = await prisma.feedbackReport.findFirst({ where: { message }, select: { id: true } });
    assert.ok(row);

    const got = await client.callTool({ name: "admin_get_feedback", arguments: { feedbackId: row.id } });
    assert.ok(!got.isError, JSON.stringify(got));
    const content = got.content as Array<{ type: string; text?: string }>;
    assert.equal(content[0].text, REPORTER_TEXT_NOTICE, "the answer starts with the untrusted-content notice");
    const detail = got.structuredContent as { message: string };
    assert.equal(detail.message, message.replace(/[\u202E\u200B]|\u{E0041}/gu, ""), "invisible characters are stripped");

    const listed = await client.callTool({ name: "admin_list_feedback", arguments: { needsAttention: true } });
    assert.ok(!listed.isError, JSON.stringify(listed));
    assert.equal((listed.content as Array<{ text?: string }>)[0].text, REPORTER_TEXT_NOTICE);

    // A triage token writes to feedback, though it holds no workspace permission.
    const updated = await client.callTool({
      name: "admin_update_feedback",
      arguments: { feedbackId: row.id, status: "triaged", issueUrl: "https://github.com/example/repo/issues/1" }
    });
    assert.ok(!updated.isError, JSON.stringify(updated));
    assert.equal((await prisma.feedbackReport.findUniqueOrThrow({ where: { id: row.id } })).status, "triaged");

    // Every other tool is unknown to it.
    const whoami = await client.callTool({ name: "whoami", arguments: {} }).catch((error: unknown) => error);
    assert.ok(whoami instanceof Error || (whoami as { isError?: boolean }).isError, JSON.stringify(whoami));
    const users = await client.callTool({ name: "admin_list_users", arguments: {} }).catch((error: unknown) => error);
    assert.ok(users instanceof Error || (users as { isError?: boolean }).isError, JSON.stringify(users));
    await client.close();
  });

  test("the other administration tools refuse it, and so does the REST API", async () => {
    const { workspace, admin } = await createAdmin();
    const token = await createTestToken(admin.id, workspace.id, { access: "feedback-triage" });
    const user = await prisma.user.findUniqueOrThrow({ where: { id: admin.id } });
    const actor = { user, permissions: new Set<never>(), feedbackTriageOnly: true as const };

    await assert.rejects(requireInstanceAdminActor(actor, { write: false }), /permission-denied/);
    await assert.rejects(requireInstanceAdminActor(actor, { write: true }), /permission-denied/);
    await requireInstanceAdminActor(actor, { write: true, feedback: true });

    const base = "http://localhost/api/v1";
    assert.equal((await getMe(new Request(`${base}/me`, { headers: bearer(token.value) }))).status, 401);
    assert.equal((await listParts(new Request(`${base}/parts`, { headers: bearer(token.value) }))).status, 401);
  });

  test("a triage token of an account that is no administrator is offered nothing", async () => {
    const { workspace, admin } = await createAdmin();
    const token = await createTestToken(admin.id, workspace.id, { access: "feedback-triage" });
    await prisma.user.update({ where: { id: admin.id }, data: { isInstanceAdmin: false } });

    // Without the flag, the oldest account is the administrator; this one is not the oldest.
    const client = await connect(token.value);
    assert.deepEqual((await client.listTools()).tools, []);
    await client.close();
  });
});
