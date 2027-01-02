import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { describe, test } from "node:test";

import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";

import { POST as mcpPost } from "../../src/app/api/mcp/route";
import { POST as registerPost } from "../../src/app/api/oauth/register/route";
import { POST as tokenPost } from "../../src/app/api/oauth/token/route";
import { getAppVersion } from "../../src/lib/version";
import { revokeApiToken } from "../../src/server/api-tokens/apiTokens";
import { prisma } from "./ownerPrisma";
import { mcpTools } from "../../src/server/mcp/tools";
import { decideAuthorization, getOAuthBaseUrl } from "../../src/server/oauth/oauthServer";
import { oauthUrls, pkceS256Challenge } from "../../src/server/oauth/oauthValues";
import { bearer, createApiTestWorkspace, createTestToken } from "./apiFixtures";

// In-app feedback is on here (#546), so the full tool catalogue is offered; with it off, the
// feedback tools are left out (feedback-setting.test.ts).
process.env.OSO_FEEDBACK_ENABLED = "1";
// The file store is set too (#911), so that the tools over files are in the list; nothing here opens it.
process.env.OSO_FILE_STORE = "directory";
process.env.OSO_FILE_STORE_DIRECTORY = "/nowhere";

/**
 * Both generations of the MCP protocol on one address (#346, ADR 0032 § 2).
 *
 * A client of revision 2026-07-28 and a client of 2025-11-25 — the official SDK's client, in its
 * two negotiation modes — each discover the server, list its tools and call `whoami`, with a
 * personal API token and with an OAuth access token; and each is refused with the documented 401,
 * before the SDK runs, when it brings no token or a revoked one. Every HTTP exchange is recorded
 * as it crossed the wire, so the tests also see what the client library would hide: status, media
 * type and raw body.
 */

const urls = oauthUrls(getOAuthBaseUrl());
const endpoint = new URL(urls.resource);
const REDIRECT_URI = "https://claude.ai/api/mcp/auth_callback";

type Generation = {
  revision: string;
  era: "modern" | "legacy";
  /** How the client negotiates: pinned to 2026-07-28, or the plain 2025 `initialize` handshake. */
  versionNegotiation?: { mode: { pin: string } | "auto" | "legacy" };
};

const GENERATIONS: Generation[] = [
  { revision: "2026-07-28", era: "modern", versionNegotiation: { mode: { pin: "2026-07-28" } } },
  { revision: "2025-11-25", era: "legacy" }
];

type Exchange = {
  method: string | null;
  requestHeaders: Headers;
  requestBody: Record<string, unknown> | null;
  status: number;
  contentType: string | null;
  wwwAuthenticate: string | null;
  body: Record<string, unknown> | null;
};

/** A real MCP client whose HTTP requests go straight to the route handler, each one recorded. */
async function connect(
  token: string | null,
  versionNegotiation: Generation["versionNegotiation"],
  exchanges: Exchange[] = []
) {
  const transport = new StreamableHTTPClientTransport(endpoint, {
    requestInit: { headers: token ? bearer(token) : {} },
    fetch: async (input, init) => {
      const request = new Request(input, init);
      const requestText = request.method === "POST" ? await request.clone().text() : "";
      const requestBody = requestText ? (JSON.parse(requestText) as Record<string, unknown>) : null;
      const response = await mcpPost(request);
      const text = await response.clone().text();
      const contentType = response.headers.get("content-type")?.split(";")[0] ?? null;

      exchanges.push({
        method: typeof requestBody?.method === "string" ? requestBody.method : null,
        requestHeaders: request.headers,
        requestBody,
        status: response.status,
        contentType,
        wwwAuthenticate: response.headers.get("www-authenticate"),
        body: text && contentType === "application/json" ? (JSON.parse(text) as Record<string, unknown>) : null
      });

      return response;
    }
  });
  const client = new Client(
    { name: "oso-protocol-test", version: "1.0.0" },
    versionNegotiation ? { versionNegotiation } : {}
  );

  await client.connect(transport);

  return client;
}

/** An OAuth access token for `userId` in `workspaceId`, through registration, consent and PKCE. */
async function oauthAccessToken(userId: string, workspaceId: string) {
  const registered = await registerPost(
    new Request(urls.registrationEndpoint, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        redirect_uris: [REDIRECT_URI],
        token_endpoint_auth_method: "none",
        client_name: "Claude"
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
      state: "state-346",
      scope: "mcp",
      resource: urls.resource
    },
    { approve: true, workspaces: [workspaceId], access: "read-only" }
  );

  assert.ok(decided.ok, JSON.stringify(decided));

  const code = new URL(decided.redirect).searchParams.get("code") ?? "";
  const exchanged = await tokenPost(
    new Request(urls.tokenEndpoint, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "authorization_code",
        code,
        redirect_uri: REDIRECT_URI,
        client_id: clientId,
        code_verifier: verifier
      }).toString()
    })
  );
  const body = (await exchanged.json()) as { access_token?: string };

  assert.equal(exchanged.status, 200, JSON.stringify(body));
  assert.ok(body.access_token);

  return body.access_token;
}

async function credentials(label: string) {
  const { workspace, owner } = await createApiTestWorkspace(label);
  const apiToken = await createTestToken(owner.id, workspace.id, { access: "read-only" });

  return {
    workspace,
    owner,
    apiToken,
    tokens: {
      "a personal API token": apiToken.value,
      "an OAuth access token": await oauthAccessToken(owner.id, workspace.id)
    }
  };
}

describe("MCP protocol revisions (#346)", () => {
  for (const generation of GENERATIONS) {
    test(`a ${generation.revision} client discovers the server, lists its tools and calls whoami`, async () => {
      const { workspace, owner, tokens } = await credentials(`mcp-rev-${generation.era}`);

      for (const [kind, token] of Object.entries(tokens)) {
        const exchanges: Exchange[] = [];
        const client = await connect(token, generation.versionNegotiation, exchanges);

        assert.equal(client.getNegotiatedProtocolVersion(), generation.revision, kind);
        assert.equal(client.getProtocolEra(), generation.era, kind);
        assert.deepEqual(
          client.getServerVersion(),
          { name: "ohm-sweet-ohm", title: "OhmSweetOhm", version: getAppVersion() },
          `${kind}: the server reports the app's real version`
        );
        assert.match(client.getInstructions() ?? "", /whoami/);

        const { tools } = await client.listTools();

        assert.deepEqual(
          tools.map((tool) => tool.name),
          mcpTools.map((tool) => tool.implementation.operation.name),
          kind
        );

        const result = await client.callTool({ name: "whoami", arguments: {} });

        assert.ok(!result.isError, `${kind}: ${JSON.stringify(result)}`);

        const whoami = result.structuredContent as { user: { id: string }; workspace: { id: string } };

        assert.equal(whoami.user.id, owner.id, kind);
        assert.equal(whoami.workspace.id, workspace.id, kind);

        await client.close();

        // The handshake each generation uses, as it crossed the wire.
        const opening = exchanges[0];

        assert.equal(opening?.method, generation.era === "modern" ? "server/discover" : "initialize", kind);
        assert.equal(opening?.status, 200, kind);

        // No session and no stream: every answer is one plain JSON body, and no session id is issued.
        for (const exchange of exchanges.filter((entry) => entry.requestBody?.id !== undefined)) {
          assert.equal(exchange.status, 200, `${kind}: ${exchange.method}`);
          assert.equal(exchange.contentType, "application/json", `${kind}: ${exchange.method}`);
        }

        const toolsList = exchanges.find((exchange) => exchange.method === "tools/list");
        const listResult = toolsList?.body?.result as Record<string, unknown> | undefined;

        if (generation.era === "modern") {
          // The tool list differs per caller, so no shared cache may store it (ADR 0032 § 2).
          assert.equal(listResult?.cacheScope, "private", kind);
          assert.equal(listResult?.ttlMs, 0, kind);
        } else {
          assert.equal(listResult?.cacheScope, undefined, `${kind}: 2025-era answers are unchanged`);
        }
      }
    });

    test(`a ${generation.revision} client with no token, or a revoked one, gets the documented 401`, async () => {
      const { owner, apiToken } = await credentials(`mcp-rev-401-${generation.era}`);

      await revokeApiToken(owner.id, apiToken.tokenId);

      for (const [kind, token] of [
        ["no token", null],
        ["a revoked token", apiToken.value]
      ] as const) {
        const exchanges: Exchange[] = [];

        await assert.rejects(connect(token, generation.versionNegotiation, exchanges), kind);

        const [refused] = exchanges;

        assert.equal(refused?.method, generation.era === "modern" ? "server/discover" : "initialize", kind);
        assert.equal(refused?.status, 401, kind);
        assert.equal(refused?.body?.error && (refused.body.error as { code: string }).code, "unauthorized", kind);
        assert.match(refused?.wwwAuthenticate ?? "", /^Bearer realm="OhmSweetOhm", resource_metadata="[^"]+"/, kind);
        assert.equal(/error="invalid_token"/.test(refused?.wwwAuthenticate ?? ""), token !== null, kind);
      }
    });
  }

  test("a client that negotiates automatically is served 2026-07-28", async () => {
    const { workspace, owner } = await createApiTestWorkspace("mcp-rev-auto");
    const { value } = await createTestToken(owner.id, workspace.id, { access: "read-only" });
    const client = await connect(value, { mode: "auto" });

    assert.equal(client.getNegotiatedProtocolVersion(), "2026-07-28");
    assert.ok(!(await client.callTool({ name: "whoami", arguments: {} })).isError);

    await client.close();
  });

  test("an instance administrator's tool list is private to them on 2026-07-28 as well", async () => {
    const { workspace, owner } = await createApiTestWorkspace("mcp-rev-admin");

    await prisma.user.update({ where: { id: owner.id }, data: { isInstanceAdmin: true } });

    const { value } = await createTestToken(owner.id, workspace.id, { access: "read-only" });
    const exchanges: Exchange[] = [];
    const client = await connect(value, GENERATIONS[0].versionNegotiation, exchanges);
    const { tools } = await client.listTools();

    assert.ok(tools.some((tool) => tool.name.startsWith("admin_")));
    assert.equal(
      (exchanges.find((exchange) => exchange.method === "tools/list")?.body?.result as { cacheScope?: string })
        ?.cacheScope,
      "private"
    );

    await client.close();
  });

  test("a 2026-07-28 subscription ends with its acknowledgement: no stream outlives the request", async () => {
    const { workspace, owner } = await createApiTestWorkspace("mcp-rev-listen");
    const { value } = await createTestToken(owner.id, workspace.id, { access: "read-only" });
    const exchanges: Exchange[] = [];
    const client = await connect(value, GENERATIONS[0].versionNegotiation, exchanges);

    await client.listTools();
    await client.close();

    // A real 2026-07-28 request, replayed as `subscriptions/listen` with the same envelope.
    const template = exchanges.find((exchange) => exchange.method === "tools/list");

    assert.ok(template?.requestBody);

    const headers = new Headers(template.requestHeaders);

    headers.set("mcp-method", "subscriptions/listen");
    headers.delete("mcp-name");

    const params = template.requestBody.params as { _meta: unknown };
    const response = await mcpPost(
      new Request(endpoint, {
        method: "POST",
        headers,
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 99,
          method: "subscriptions/listen",
          params: { notifications: { toolsListChanged: true }, _meta: params._meta }
        })
      })
    );

    assert.equal(response.status, 200);

    // The stream is closed by the server at once: reading it to the end returns.
    const frames = await response.text();

    assert.match(frames, /notifications\/subscriptions\/acknowledged/);
    assert.match(frames, /"resultType":"complete"/);
  });
});
