import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { describe, test } from "node:test";

import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";

import { POST as mcpPost } from "../../src/app/api/mcp/route";
import { POST as registerPost } from "../../src/app/api/oauth/register/route";
import { POST as tokenPost } from "../../src/app/api/oauth/token/route";
import { GET as getSupplierIntegrations } from "../../src/app/api/v1/workspace/supplier-integrations/route";
import { resolveTokenActor } from "../../src/server/api-tokens/apiTokenAccess";
import { executeOperation } from "../../src/server/api/execute";
import { prisma } from "./ownerPrisma";
import {
  adminGetFeedbackImplementation,
  adminListFeedbackImplementation
} from "../../src/server/feedback/feedbackApi";
import { feedbackNumber } from "../../src/server/feedback/feedbackNumber";
import { submitFeedback } from "../../src/server/feedback/feedbackReports";
import { upsertWorkspaceDigiKeyIntegration } from "../../src/server/integrations/digikey";
import { setWorkspaceActiveSupplierProvider } from "../../src/server/integrations/providerSettings";
import { upsertWorkspaceTmeIntegration } from "../../src/server/integrations/tme";
import { decideAuthorization, getOAuthBaseUrl } from "../../src/server/oauth/oauthServer";
import { oauthUrls, pkceS256Challenge } from "../../src/server/oauth/oauthValues";
import { setRateLimitNamespace } from "../../src/server/db/rateLimits";
import { bearer, createApiTestWorkspace, createTestToken, uniqueSuffix } from "./apiFixtures";

// In-app feedback is on for this suite (#546); the off state has its own suite, feedback-setting.test.ts.
process.env.OSO_FEEDBACK_ENABLED = "1";

// This file counts its own feedback limits, as it did when they lived in memory (#550).
setRateLimitNamespace(`api-mcp-coverage-gaps-${uniqueSuffix()}:`);

/**
 * The coverage gaps closed by #352: sending feedback, the API-token and connected-app lists with
 * revoking and disconnecting, and the supplier set-up status — each through a real MCP client
 * against the route handler, as a remote client would call it.
 */

const endpoint = new URL("http://localhost/api/mcp");
const urls = oauthUrls(getOAuthBaseUrl());
const REDIRECT_URI = "https://claude.ai/api/mcp/auth_callback";

async function connect(token: string) {
  const transport = new StreamableHTTPClientTransport(endpoint, {
    requestInit: { headers: bearer(token) },
    fetch: async (input, init) => mcpPost(new Request(input, init))
  });
  const client = new Client({ name: "oso-coverage-gaps-test", version: "1.0.0" });

  await client.connect(transport);

  return client;
}

/** A tool call's structured result; fails the test on a tool error. */
async function call<T>(client: Client, name: string, args: Record<string, unknown> = {}) {
  const result = await client.callTool({ name, arguments: args });

  assert.ok(!result.isError, `${name}: ${JSON.stringify(result)}`);

  return { data: result.structuredContent as T, raw: JSON.stringify(result) };
}

/** A tool call that must fail; returns the error code. */
async function callError(client: Client, name: string, args: Record<string, unknown> = {}) {
  const result = await client.callTool({ name, arguments: args });

  assert.equal(result.isError, true, `${name} should fail: ${JSON.stringify(result)}`);

  const [content] = result.content as Array<{ type: string; text: string }>;

  return JSON.parse(content.text).error.code as string;
}

/** The HTTP status of a tools/list request with `token`: 200 while it works, 401 once it does not. */
async function mcpStatus(token: string) {
  const response = await mcpPost(
    new Request(endpoint, {
      method: "POST",
      headers: {
        ...bearer(token),
        "content-type": "application/json",
        accept: "application/json, text/event-stream"
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" })
    })
  );

  return response.status;
}

/** Connects an app through the real OAuth flow and returns its access token. */
async function connectApp(userId: string, workspaceId: string, access: "read-only" | "read-write") {
  const registered = await registerPost(
    new Request(urls.registrationEndpoint, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        redirect_uris: [REDIRECT_URI],
        token_endpoint_auth_method: "none",
        client_name: `Coverage test app ${uniqueSuffix()}`
      })
    })
  );
  const clientId = ((await registered.json()) as { client_id: string }).client_id;
  const verifier = randomBytes(32).toString("base64url");
  const decided = await decideAuthorization(
    userId,
    {
      response_type: "code",
      client_id: clientId,
      redirect_uri: REDIRECT_URI,
      code_challenge: pkceS256Challenge(verifier),
      code_challenge_method: "S256",
      state: "s",
      scope: "mcp",
      resource: urls.resource
    },
    { approve: true, workspaces: [workspaceId], access }
  );

  assert.ok(decided.ok, JSON.stringify(decided));

  const code = new URL(decided.redirect).searchParams.get("code") ?? "";
  const issued = await tokenPost(
    new Request(urls.tokenEndpoint, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "authorization_code",
        code,
        redirect_uri: REDIRECT_URI,
        client_id: clientId,
        code_verifier: verifier,
        resource: urls.resource
      }).toString()
    })
  );
  const body = (await issued.json()) as { access_token: string };

  assert.equal(issued.status, 200, JSON.stringify(body));

  return body.access_token;
}

describe("MCP coverage gaps (#352)", () => {
  test("feedback sent over MCP reaches the administrator, marked as sent through MCP", async () => {
    const { workspace, owner } = await createApiTestWorkspace("gap-feedback");
    const { value } = await createTestToken(owner.id, workspace.id, { access: "read-only" });
    const client = await connect(value);
    const message = `MCP feedback ${uniqueSuffix()}`;

    // A read-only connection may send feedback, as anyone may in the app.
    const sent = await call<{ saved: boolean; id: string; number: string; status: string }>(client, "send_feedback", {
      kind: "idea",
      message
    });

    assert.deepEqual(sent.data, { saved: true, id: sent.data.id, number: feedbackNumber(sent.data.id), status: "new" });
    assert.equal(await callError(client, "send_feedback", { kind: "idea", message: "  " }), "invalid-input");
    await client.close();

    const admin = await prisma.user.update({ where: { id: owner.id }, data: { isInstanceAdmin: true } });
    const adminActor = await resolveTokenActor(
      (await createTestToken(admin.id, workspace.id, { access: "read-only" })).value
    );

    assert.ok(adminActor);

    const listed = await executeOperation(adminActor, adminListFeedbackImplementation, { status: "new", limit: 200 });

    assert.ok(listed.ok, JSON.stringify(listed));

    const report = listed.data.reports.find((entry) => entry.message === message);

    assert.ok(report, "the report is in the administrator's list");
    assert.equal(report.id, sent.data.id, "the answer names the report (#650)");
    assert.equal(report.kind, "idea");
    assert.equal(report.reporter?.userId, owner.id);
    assert.equal(report.workspace?.id, workspace.id);

    const detail = await executeOperation(adminActor, adminGetFeedbackImplementation, { feedbackId: report.id });

    assert.ok(detail.ok, JSON.stringify(detail));
    assert.equal(detail.data.path, null, "an MCP client has no page");
    assert.deepEqual(detail.data.context, { source: "mcp" });
  });

  test("a browser report cannot claim to come from MCP", async () => {
    const message = `claims mcp ${uniqueSuffix()}`;

    await submitFeedback({
      userId: null,
      clientKey: `claims-${uniqueSuffix()}`,
      submission: { kind: "problem", message, context: { language: "en", source: "mcp" } }
    });

    const row = await prisma.feedbackReport.findFirstOrThrow({ where: { message } });

    assert.deepEqual(row.context, { language: "en" });
  });

  test("API tokens are listed without values, revoked at once, and a read-only connection cannot revoke", async () => {
    const { workspace, owner } = await createApiTestWorkspace("gap-tokens");
    const caller = await createTestToken(owner.id, workspace.id, { access: "read-write" });
    const target = await createTestToken(owner.id, workspace.id, { access: "read-only" });
    const readOnly = await createTestToken(owner.id, workspace.id, { access: "read-only" });

    // The read-only connection lists, but may not revoke.
    const readOnlyClient = await connect(readOnly.value);
    const seen = await call<{ tokens: Array<{ id: string }> }>(readOnlyClient, "list_api_tokens");

    assert.ok(seen.data.tokens.some((token) => token.id === target.tokenId));
    assert.equal(
      await callError(readOnlyClient, "revoke_api_token", { tokenId: target.tokenId }),
      "permission-denied"
    );
    await readOnlyClient.close();
    assert.equal(await mcpStatus(target.value), 200, "the target still works");

    const client = await connect(caller.value);
    const listed = await call<{
      tokens: Array<{ id: string; name: string; access: string; status: string; workspace: { id: string } }>;
    }>(client, "list_api_tokens");

    assert.deepEqual(
      listed.data.tokens.map((token) => token.id).sort(),
      [caller.tokenId, target.tokenId, readOnly.tokenId].sort()
    );
    assert.ok(listed.data.tokens.every((token) => token.status === "active" && token.workspace.id === workspace.id));

    for (const { value } of [caller, target, readOnly]) {
      assert.ok(!listed.raw.includes(value), "no token value is ever returned");
    }

    assert.deepEqual((await call(client, "revoke_api_token", { tokenId: target.tokenId })).data, { revoked: true });
    assert.equal(await mcpStatus(target.value), 401, "a revoked token stops working at once");
    assert.equal(await resolveTokenActor(target.value), null);
    assert.equal(
      await callError(client, "revoke_api_token", { tokenId: target.tokenId }),
      "api-token-not-found"
    );

    // Another user's token is not found, and keeps working.
    const other = await createApiTestWorkspace("gap-tokens-other");
    const otherToken = await createTestToken(other.owner.id, other.workspace.id, { access: "read-only" });

    assert.equal(
      await callError(client, "revoke_api_token", { tokenId: otherToken.tokenId }),
      "api-token-not-found"
    );
    assert.equal(await mcpStatus(otherToken.value), 200);
    await client.close();

    const tools = await (await connect(caller.value)).listTools();

    assert.ok(
      !tools.tools.some((tool) => /create_api_token|create_token/.test(tool.name)),
      "no tool creates a token"
    );
  });

  test("connected apps are listed, disconnected at once, and a read-only connection cannot disconnect", async () => {
    const { workspace, owner } = await createApiTestWorkspace("gap-apps");
    const readWriteApp = await connectApp(owner.id, workspace.id, "read-write");
    const readOnlyApp = await connectApp(owner.id, workspace.id, "read-only");
    const target = await connectApp(owner.id, workspace.id, "read-only");

    // The read-only app lists, but may not disconnect.
    const readOnlyClient = await connect(readOnlyApp);
    const seen = await call<{ apps: Array<{ id: string; access: string }> }>(readOnlyClient, "list_connected_apps");

    assert.equal(seen.data.apps.length, 3);

    const grants = await prisma.oAuthGrant.findMany({
      where: { userId: owner.id },
      orderBy: { createdAt: "asc" },
      select: { id: true }
    });
    const targetId = grants[2].id;

    assert.equal(
      await callError(readOnlyClient, "disconnect_connected_app", { connectedAppId: targetId }),
      "permission-denied"
    );
    await readOnlyClient.close();
    assert.equal(await mcpStatus(target), 200, "the target still works");

    const client = await connect(readWriteApp);
    const listed = await call<{ apps: Array<{ id: string; workspace: { id: string }; redirectHost: string }> }>(
      client,
      "list_connected_apps"
    );

    assert.deepEqual(listed.data.apps.map((app) => app.id).sort(), grants.map((grant) => grant.id).sort());
    assert.ok(listed.data.apps.every((app) => app.workspace.id === workspace.id && app.redirectHost === "claude.ai"));

    for (const token of [readWriteApp, readOnlyApp, target]) {
      assert.ok(!listed.raw.includes(token), "no OAuth token is ever returned");
    }

    assert.deepEqual(
      (await call(client, "disconnect_connected_app", { connectedAppId: targetId })).data,
      { disconnected: true }
    );
    assert.equal(await mcpStatus(target), 401, "a disconnected app stops working at once");
    assert.equal(
      await callError(client, "disconnect_connected_app", { connectedAppId: targetId }),
      "connected-app-not-found"
    );
    await client.close();
  });

  test("the supplier status is a yes or no per supplier, before and after credentials are set", async () => {
    const { workspace, owner } = await createApiTestWorkspace("gap-suppliers");
    const { value } = await createTestToken(owner.id, workspace.id, { access: "read-only" });
    const client = await connect(value);

    const before = await call(client, "get_supplier_integrations");

    assert.deepEqual(before.data, {
      activeProvider: null,
      suppliers: [
        { provider: "digikey", configured: false },
        { provider: "tme", configured: false }
      ]
    });

    const digikeyId = `dk-client-${uniqueSuffix()}`;
    const digikeySecret = `dk-secret-${uniqueSuffix()}`;
    const tmeToken = `tme-token-${uniqueSuffix()}`;
    const tmeSecret = `tme-secret-${uniqueSuffix()}`;

    await upsertWorkspaceDigiKeyIntegration({ workspaceId: workspace.id, clientId: digikeyId, clientSecret: digikeySecret });
    await setWorkspaceActiveSupplierProvider({ workspaceId: workspace.id, provider: "digikey" });

    const after = await call(client, "get_supplier_integrations");

    assert.deepEqual(after.data, {
      activeProvider: "digikey",
      suppliers: [
        { provider: "digikey", configured: true },
        { provider: "tme", configured: false }
      ]
    });

    await upsertWorkspaceTmeIntegration({ workspaceId: workspace.id, clientId: tmeToken, clientSecret: tmeSecret });

    const both = await call(client, "get_supplier_integrations");
    const rest = await getSupplierIntegrations(
      new Request("http://localhost/api/v1/workspace/supplier-integrations", { headers: bearer(value) })
    );
    const restText = await rest.text();

    assert.equal(rest.status, 200);
    assert.deepEqual(JSON.parse(restText), both.data);
    assert.deepEqual(both.data, {
      activeProvider: "digikey",
      suppliers: [
        { provider: "digikey", configured: true },
        { provider: "tme", configured: true }
      ]
    });

    for (const credential of [digikeyId, digikeySecret, tmeToken, tmeSecret]) {
      for (const text of [before.raw, after.raw, both.raw, restText]) {
        assert.ok(!text.includes(credential), "no response contains a credential, in whole or in part");
      }
    }

    await client.close();
  });
});
