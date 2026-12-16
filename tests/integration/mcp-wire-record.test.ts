import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { describe, test } from "node:test";

import { prisma } from "../../src/server/db/prisma";
import { POST as mcpPost } from "../../src/app/api/mcp/route";
import { bearer, createApiTestWorkspace, createTestToken } from "./apiFixtures";

/**
 * What an MCP client sees on the wire, recorded (#345).
 *
 * Taken on the SDK's first generation before the server moved to the second, so that the move can
 * be shown to change nothing a client sees: the complete `tools/list` answer for an ordinary member
 * and for an instance administrator (names, titles, descriptions, schemas, annotations), the
 * `initialize` answer and the error for an unknown tool. Each is the raw JSON-RPC answer read from
 * the HTTP response, not a client's parsed copy, so no client library can hide a difference.
 *
 * The records are JSON with one tool per line, so that a change shows as the lines of the tools it
 * touches. The administrator's record holds only the tools added for an administrator: their
 * answer must be the member's answer with those appended, in that order.
 *
 * A change that is meant to alter what a client sees updates the record in the same pull request:
 * `OSO_UPDATE_MCP_RECORD=1 pnpm test:integration` rewrites the files under `records/`, and the
 * diff of those files is the reviewable change.
 */

const endpoint = new URL("http://localhost/api/mcp");
const recordsDir = new URL("./records/", import.meta.url);
const updating = process.env.OSO_UPDATE_MCP_RECORD === "1";

/** The protocol revision a current 2025-era client negotiates, and sends on every later request. */
const PROTOCOL_VERSION = "2025-11-25";

async function rpc(token: string, method: string, params: Record<string, unknown> = {}) {
  const response = await mcpPost(
    new Request(endpoint, {
      method: "POST",
      headers: {
        ...bearer(token),
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        ...(method === "initialize" ? {} : { "mcp-protocol-version": PROTOCOL_VERSION })
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params })
    })
  );

  assert.equal(response.status, 200, `${method} answered ${response.status}`);
  assert.match(response.headers.get("content-type") ?? "", /^application\/json/);

  return (await response.json()) as Record<string, unknown>;
}

type ToolsListAnswer = { result: { tools: unknown[] } } & Record<string, unknown>;

/** JSON, two-space indented, except that each tool of a `tools/list` answer stays on one line. */
function formatRecord(value: unknown) {
  const answer = value as Partial<ToolsListAnswer>;

  if (!Array.isArray(answer.result?.tools)) {
    return `${JSON.stringify(value, null, 2)}\n`;
  }

  const placeholder = "__TOOLS__";
  const outline = JSON.stringify({ ...answer, result: { ...answer.result, tools: placeholder } }, null, 2);
  const tools = answer.result.tools.map((tool) => `      ${JSON.stringify(tool)}`).join(",\n");

  return `${outline.replace(`"${placeholder}"`, `[\n${tools}\n    ]`)}\n`;
}

async function matchesRecord(name: string, actual: unknown) {
  const file = new URL(`${name}.json`, recordsDir);

  if (updating) {
    await writeFile(file, formatRecord(actual));
    return;
  }

  assert.deepEqual(actual, await readRecord(name), `${name} differs from its record`);
}

async function readRecord(name: string) {
  return JSON.parse(await readFile(new URL(`${name}.json`, recordsDir), "utf8")) as unknown;
}

describe("MCP wire record (#345)", () => {
  test("initialize answers as recorded", async () => {
    const { workspace, owner } = await createApiTestWorkspace("mcp-record-init");
    const { value } = await createTestToken(owner.id, workspace.id, { access: "read-write" });

    const answer = await rpc(value, "initialize", {
      protocolVersion: PROTOCOL_VERSION,
      capabilities: {},
      clientInfo: { name: "oso-record", version: "1.0.0" }
    });

    await matchesRecord("mcp-initialize", answer);
  });

  test("tools/list for an ordinary member answers as recorded", async () => {
    const { workspace, owner } = await createApiTestWorkspace("mcp-record-member");
    const { value } = await createTestToken(owner.id, workspace.id, { access: "read-write" });

    await matchesRecord("mcp-tools-list-member", await rpc(value, "tools/list"));
  });

  test("tools/list for an instance administrator answers as recorded", async () => {
    const { workspace, owner } = await createApiTestWorkspace("mcp-record-admin");

    await prisma.user.update({ where: { id: owner.id }, data: { isInstanceAdmin: true } });

    const { value } = await createTestToken(owner.id, workspace.id, { access: "read-write" });

    const answer = (await rpc(value, "tools/list")) as ToolsListAnswer;
    const member = (await readRecord("mcp-tools-list-member")) as ToolsListAnswer;
    const memberCount = member.result.tools.length;

    assert.deepEqual(
      { ...answer, result: { ...answer.result, tools: answer.result.tools.slice(0, memberCount) } },
      member,
      "an administrator's answer starts with the member's answer"
    );

    await matchesRecord("mcp-tools-list-admin", {
      ...answer,
      result: { ...answer.result, tools: answer.result.tools.slice(memberCount) }
    });
  });

  test("an unknown tool answers with the recorded error", async () => {
    const { workspace, owner } = await createApiTestWorkspace("mcp-record-unknown");
    const { value } = await createTestToken(owner.id, workspace.id, { access: "read-only" });

    await matchesRecord(
      "mcp-unknown-tool",
      await rpc(value, "tools/call", { name: "no_such_tool", arguments: {} })
    );
  });
});
