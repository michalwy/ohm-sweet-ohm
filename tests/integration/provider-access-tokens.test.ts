import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { after, before, describe, test } from "node:test";

import { TestIssuer, type AccessTokenOptions, type IssuerPerson } from "./testIssuer";

/**
 * The provider's access tokens for MCP and the REST API in external identity mode (#555,
 * ADR 0045 § 7, § 8), against the test issuer. The installation is configured before any of the app
 * is loaded, as a process is at its start; every other suite keeps running in local mode in its own
 * process.
 */

const PUBLIC_URL = "http://localhost:3000";
const ACCOUNT_URL = "https://id.example.test/account";
const EXTRA_AUDIENCE = "https://gateway.example.test/oso";
const MCP_AUDIENCE = `${PUBLIC_URL}/api/mcp`;
const API_AUDIENCE = `${PUBLIC_URL}/api/v1`;
const suffix = randomBytes(4).toString("hex");
const issuer = new TestIssuer({ clientId: `oso-test-${suffix}`, clientSecret: `secret-${suffix}` });

type App = Awaited<ReturnType<typeof loadApp>>;
let app: App;

async function loadApp() {
  const [identity, prisma, fixtures, mcpRoute, meRoute, organizationsRoute, tools, members, apiTokens, oauthRoutes, plugin] =
    await Promise.all([
      import("../../src/server/auth/identitySource"),
      import("./ownerPrisma"),
      import("./apiFixtures"),
      import("../../src/app/api/mcp/route"),
      import("../../src/app/api/v1/me/route"),
      import("../../src/app/api/v1/organizations/route"),
      import("../../src/server/mcp/tools"),
      import("../../src/server/members/workspaceMembers"),
      import("../../src/server/api-tokens/apiTokens"),
      Promise.all([
        import("../../src/app/.well-known/oauth-authorization-server/route"),
        import("../../src/app/.well-known/oauth-protected-resource/route"),
        import("../../src/app/.well-known/oauth-protected-resource/api/mcp/route"),
        import("../../src/app/.well-known/oauth-protected-resource/api/v1/route"),
        import("../../src/app/api/oauth/register/route"),
        import("../../src/app/api/oauth/token/route"),
        import("../../src/app/api/oauth/revoke/route"),
        import("../../src/app/api/oauth/authorize/route")
      ]),
      import("../../src/app/api/plugin/route")
    ]);
  const [asMetadata, prMetadata, prMcpMetadata, prApiMetadata, register, token, revoke, authorize] = oauthRoutes;

  return {
    ...identity,
    prisma: prisma.prisma,
    ...fixtures,
    mcpPost: mcpRoute.POST,
    meGet: meRoute.GET,
    organizationsPost: organizationsRoute.POST,
    ...tools,
    ...members,
    ...apiTokens,
    oauth: { asMetadata, prMetadata, prMcpMetadata, prApiMetadata, register, token, revoke, authorize },
    pluginGet: plugin.GET
  };
}

before(async () => {
  await issuer.start();

  process.env.OSO_IDENTITY_SOURCE = "external";
  process.env.OSO_OIDC_ISSUER = issuer.issuer;
  process.env.OSO_OIDC_CLIENT_ID = issuer.clientId;
  process.env.OSO_OIDC_CLIENT_SECRET = issuer.clientSecret;
  process.env.OSO_OIDC_ACCOUNT_URL = ACCOUNT_URL;
  process.env.OSO_OIDC_API_AUDIENCE = EXTRA_AUDIENCE;
  process.env.BETTER_AUTH_URL = PUBLIC_URL;
  delete process.env.OSO_FEEDBACK_ENABLED;
  // So that the tools over files are in the list, as they are in the record (#911).
  process.env.OSO_FILE_STORE = "directory";
  process.env.OSO_FILE_STORE_DIRECTORY = "/nowhere";

  app = await loadApp();
});

after(async () => {
  await issuer.stop();
});

function person(label: string, overrides: Partial<IssuerPerson> = {}): IssuerPerson {
  return {
    sub: `sub-${label}-${suffix}`,
    email: `tok-${label}-${suffix}@example.test`,
    email_verified: true,
    name: `Person ${label}`,
    ...overrides
  };
}

/** An account row of external mode for `who`, the owner of a fresh workspace. */
async function createMember(who: IssuerPerson, label: string) {
  const { workspace, owner } = await app.createApiTestWorkspace(`tok-${label}`);
  await app.prisma.user.update({ where: { id: owner.id }, data: { email: who.email!, name: who.name ?? null } });
  await app.prisma.account.create({
    data: {
      userId: owner.id,
      providerId: app.EXTERNAL_PROVIDER_ID,
      accountId: app.externalAccountKey(issuer.issuer, who.sub)
    }
  });

  return { workspace, user: owner };
}

/** Makes `userId` a member of `workspaceId` with the system role `roleName`. */
async function addMember(workspaceId: string, userId: string, roleName: string) {
  const role = await app.prisma.role.findFirstOrThrow({ where: { workspaceId, name: roleName }, select: { id: true } });
  await app.prisma.workspaceMember.create({
    data: { userId, workspaceId, roles: { create: { roleId: role.id } } }
  });
}

function token(who: IssuerPerson, audience: string | string[], options?: AccessTokenOptions) {
  return issuer.signAccessToken(who, audience, options);
}

function rest(value: string, path = "/api/v1/me", init: { method?: string; workspace?: string; body?: unknown } = {}) {
  return new Request(`${PUBLIC_URL}${path}`, {
    method: init.method ?? "GET",
    headers: {
      authorization: `Bearer ${value}`,
      ...(init.workspace ? { "oso-workspace": init.workspace } : {}),
      ...(init.body ? { "content-type": "application/json" } : {})
    },
    ...(init.body ? { body: JSON.stringify(init.body) } : {})
  });
}

async function me(value: string) {
  return app.meGet(rest(value));
}

async function mcp(value: string, method: string, params: Record<string, unknown> = {}) {
  return app.mcpPost(
    new Request(`${PUBLIC_URL}/api/mcp`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${value}`,
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        "mcp-protocol-version": "2025-11-25"
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params })
    })
  );
}

/** A tool call over MCP; its structured result, or the error it answered with. */
async function callTool(value: string, name: string, args: Record<string, unknown> = {}) {
  const response = await mcp(value, "tools/call", { name, arguments: args });
  assert.equal(response.status, 200, `tools/call ${name} answered ${response.status}`);
  const body = (await response.json()) as {
    result?: { isError?: boolean; structuredContent?: Record<string, unknown>; content?: Array<{ text?: string }> };
    error?: { message: string };
  };

  return body;
}

type Me = { workspaces: Array<{ slug: string; permissions: string[] }>; allWorkspaces: boolean; user: { id: string } };

describe("the provider's access tokens (#555, ADR 0045 § 7)", () => {
  test("a valid token reaches exactly the workspaces it names, at its access level and within the person's roles", async () => {
    const who = person("scope");
    const own = await createMember(who, "scope-own");
    const other = await createMember(person("scope-other"), "scope-other");
    const unnamed = await createMember(person("scope-unnamed"), "scope-unnamed");
    await addMember(other.workspace.id, own.user.id, "reader");
    await addMember(unnamed.workspace.id, own.user.id, "owner");

    const value = await token(who, API_AUDIENCE, {
      workspaces: [own.workspace.slug, other.workspace.slug, `no-such-workspace-${suffix}`]
    });
    const response = await me(value);
    assert.equal(response.status, 200);
    const body = (await response.json()) as Me;

    assert.equal(body.user.id, own.user.id);
    assert.equal(body.allWorkspaces, false);
    assert.deepEqual(body.workspaces.map(({ slug }) => slug).sort(), [own.workspace.slug, other.workspace.slug].sort());
    const inOther = body.workspaces.find(({ slug }) => slug === other.workspace.slug)!;
    assert.ok(inOther.permissions.length > 0);
    assert.ok(inOther.permissions.every((key) => key.endsWith(":read")), "a reader stays a reader");

    // A write: allowed where the person may write, refused where their role does not allow it, and
    // a workspace the token does not name is not found.
    const create = (workspace: string) =>
      app.organizationsPost(rest(value, "/api/v1/organizations", { method: "POST", workspace, body: { name: `Org ${workspace}`, roles: ["manufacturer"] } }));
    assert.equal((await create(own.workspace.slug)).status, 200);
    assert.equal((await create(other.workspace.slug)).status, 403);
    assert.equal((await create(unnamed.workspace.slug)).status, 404);

    // The same over MCP, with a token for MCP.
    const overMcp = await token(who, MCP_AUDIENCE, { workspaces: [own.workspace.slug] });
    const whoami = await callTool(overMcp, "whoami");
    assert.equal(whoami.result?.isError ?? false, false);
    assert.deepEqual(
      (whoami.result?.structuredContent as unknown as Me).workspaces.map(({ slug }) => slug),
      [own.workspace.slug]
    );
    const outside = await callTool(overMcp, "create_organization", { workspace: unnamed.workspace.slug, name: "Outside", roles: ["manufacturer"] });
    assert.equal(outside.result?.isError, true);
    assert.match(JSON.stringify(outside.result?.structuredContent ?? outside.result?.content), /workspace-not-found/);
  });

  test("a read-only token reads and does not write, whatever the person's roles", async () => {
    const who = person("readonly");
    const { workspace } = await createMember(who, "readonly");
    const value = await token(who, API_AUDIENCE, { access: "read-only" });

    const body = (await (await me(value)).json()) as Me;
    assert.ok(body.workspaces[0].permissions.every((key) => key.endsWith(":read")));
    const response = await app.organizationsPost(
      rest(value, "/api/v1/organizations", { method: "POST", workspace: workspace.slug, body: { name: "Nope", roles: ["manufacturer"] } })
    );
    assert.equal(response.status, 403);
  });

  test('"*" reaches every workspace the person is a member of when the call is made, and no archived one', async () => {
    const who = person("all");
    const first = await createMember(who, "all-first");
    const value = await token(who, API_AUDIENCE, { workspaces: "*" });

    const before = (await (await me(value)).json()) as Me;
    assert.equal(before.allWorkspaces, true);
    assert.deepEqual(before.workspaces.map(({ slug }) => slug), [first.workspace.slug]);

    const later = await createMember(person("all-later"), "all-later");
    await addMember(later.workspace.id, first.user.id, "editor");
    const after = (await (await me(value)).json()) as Me;
    assert.deepEqual(after.workspaces.map(({ slug }) => slug).sort(), [first.workspace.slug, later.workspace.slug].sort());

    await app.prisma.workspace.update({ where: { id: later.workspace.id }, data: { archivedAt: new Date() } });
    const archived = (await (await me(value)).json()) as Me;
    assert.deepEqual(archived.workspaces.map(({ slug }) => slug), [first.workspace.slug]);
  });

  test("an expired token, one without a claim it needs, another issuer's or another audience's is refused, over both surfaces", async () => {
    const who = person("refused");
    await createMember(who, "refused");

    const refusedOn = async (surface: "api" | "mcp", options: AccessTokenOptions = {}, audience?: string | string[]) => {
      const value = await token(who, audience ?? (surface === "api" ? API_AUDIENCE : MCP_AUDIENCE), options);
      const response = surface === "api" ? await me(value) : await mcp(value, "tools/list");
      return response.status === 401;
    };

    const cases: Array<[string, AccessTokenOptions, string | string[] | undefined]> = [
      ["expired", { issuedAt: -600, lifetime: 300 }, undefined],
      ["another issuer", { claims: { iss: "https://other-issuer.example.test" } }, undefined],
      ["another audience", {}, "https://elsewhere.example.test/api"],
      ["lives longer than an hour", { lifetime: 3601 }, undefined],
      ["an ID token, not an access token", { typ: "JWT" }, undefined],
      ["signed with an unpublished key", { unpublishedKey: true }, undefined],
      ["no access level", { claims: { oso_access: undefined } }, undefined],
      ["an unknown access level", { access: "admin" }, undefined],
      ["no workspaces claim", { claims: { oso_workspaces: undefined } }, undefined],
      ["an empty workspace list", { workspaces: [] }, undefined],
      ["issued in the future", { issuedAt: 600 }, undefined]
    ];

    for (const [label, options, audience] of cases) {
      assert.equal(await refusedOn("api", options, audience), true, `REST API: ${label}`);
      assert.equal(await refusedOn("mcp", options, audience), true, `MCP: ${label}`);
    }

    // Each surface has its own audience: a token for one does not open the other.
    assert.equal(await refusedOn("api", {}, MCP_AUDIENCE), true, "an MCP token at the REST API");
    assert.equal(await refusedOn("mcp", {}, API_AUDIENCE), true, "a REST API token at MCP");
  });

  test("a token may name both surfaces, the configured extra audience opens both, and clocks may differ by a minute", async () => {
    const who = person("audiences");
    await createMember(who, "audiences");

    const both = await token(who, [MCP_AUDIENCE, API_AUDIENCE]);
    assert.equal((await me(both)).status, 200);
    assert.equal((await mcp(both, "tools/list")).status, 200);

    const extra = await token(who, EXTRA_AUDIENCE);
    assert.equal((await me(extra)).status, 200);
    assert.equal((await mcp(extra, "tools/list")).status, 200);

    const justExpired = await token(who, API_AUDIENCE, { issuedAt: -330, lifetime: 300 });
    assert.equal((await me(justExpired)).status, 200);
  });

  test("a refusal says nothing about which check failed and points at the provider", async () => {
    const response = await me("not-a-token");
    assert.equal(response.status, 401);
    assert.match(
      response.headers.get("www-authenticate") ?? "",
      new RegExp(`resource_metadata="${PUBLIC_URL}/\\.well-known/oauth-protected-resource/api/v1"`)
    );
    const body = (await response.json()) as { error: { code: string; message: string } };
    assert.equal(body.error.code, "unauthorized");
    assert.match(body.error.message, /identity provider/);

    const overMcp = await mcp("not-a-token", "tools/list");
    assert.equal(overMcp.status, 401);
    assert.match(
      overMcp.headers.get("www-authenticate") ?? "",
      new RegExp(`resource_metadata="${PUBLIC_URL}/\\.well-known/oauth-protected-resource/api/mcp"`)
    );
  });

  test("the app's own tokens are unknown, and none can be made", async () => {
    const who = person("own-tokens");
    const { workspace, user } = await createMember(who, "own-tokens");
    const { value } = await app.insertTestTokenRow(user.id, workspace.id);

    assert.equal((await me(value)).status, 401);
    assert.equal((await mcp(value, "tools/list")).status, 401);
    await assert.rejects(
      () => app.createApiToken(user.id, { name: "new", access: "read-only", allWorkspaces: true }),
      /api-tokens-unavailable/
    );
  });

  test("a deleted account's tokens are refused", async () => {
    const who = person("deleted");
    const { user } = await createMember(who, "deleted");
    const value = await token(who, API_AUDIENCE);
    assert.equal((await me(value)).status, 200);

    await app.prisma.user.update({ where: { id: user.id }, data: { deletedAt: new Date() } });
    assert.equal((await me(value)).status, 401);
  });

  test("a valid token that names only another person's workspace reaches nothing, and is told no more than that", async () => {
    const who = person("foreign-only");
    await createMember(who, "foreign-only");
    const stranger = await createMember(person("foreign-stranger"), "foreign-stranger");
    const value = await token(who, MCP_AUDIENCE, { workspaces: [stranger.workspace.slug] });

    const whoami = (await callTool(value, "whoami")).result?.structuredContent as unknown as Me;
    assert.deepEqual(whoami.workspaces, []);

    const listed = (await callTool(value, "list_workspaces", { includeArchived: true })).result?.structuredContent as { items: unknown[] };
    assert.deepEqual(listed.items, []);

    for (const args of [{ workspace: stranger.workspace.slug }, { workspace: stranger.workspace.id }, {}]) {
      const { result } = await callTool(value, "list_organizations", args);
      assert.equal(result?.isError, true);
      assert.match(result?.content?.[0]?.text ?? "", /"workspace-not-found"/);
      assert.doesNotMatch(result?.content?.[0]?.text ?? "", new RegExp(stranger.workspace.slug));
    }

    const overRest = await token(who, API_AUDIENCE, { workspaces: [stranger.workspace.slug] });
    const response = await app.organizationsPost(
      rest(overRest, "/api/v1/organizations", { method: "POST", body: { name: "Org", roles: ["manufacturer"] } })
    );
    assert.equal(response.status, 404);
  });

  test("a token whose only workspace is archived or being deleted stays valid: the call is refused, not the token (#586)", async () => {
    const who = person("archived-only");
    const { workspace } = await createMember(who, "archived-only");
    const stranger = await createMember(person("archived-stranger"), "archived-stranger");
    const overMcp = await token(who, MCP_AUDIENCE, { workspaces: [workspace.slug, stranger.workspace.slug] });
    const overRest = await token(who, API_AUDIENCE, { workspaces: [workspace.slug, stranger.workspace.slug] });
    const refusal = async (args: Record<string, unknown>) => {
      const { result } = await callTool(overMcp, "list_organizations", args);
      assert.equal(result?.isError, true);
      return (JSON.parse(result?.content?.[0]?.text ?? "{}") as { error: { code: string; message: string } }).error;
    };
    const restRefusal = async (named?: string) => {
      const response = await app.organizationsPost(
        rest(overRest, "/api/v1/organizations", { method: "POST", workspace: named, body: { name: "Org", roles: ["manufacturer"] } })
      );
      return { status: response.status, error: ((await response.json()) as { error: { code: string; message: string } }).error };
    };

    await app.prisma.workspace.update({ where: { id: workspace.id }, data: { archivedAt: new Date() } });

    // The connection stays up: the client can still connect, list the tools and ask who it is.
    assert.equal((await mcp(overMcp, "tools/list")).status, 200);
    const whoami = (await callTool(overMcp, "whoami")).result?.structuredContent as unknown as Me;
    assert.deepEqual(whoami.workspaces, []);
    assert.deepEqual(((await (await me(overRest)).json()) as Me).workspaces, []);

    for (const named of [workspace.slug, workspace.id, undefined]) {
      const error = await refusal(named === undefined ? {} : { workspace: named });
      assert.equal(error.code, "workspace-archived");
      assert.match(error.message, /is archived/);
      const overHttp = await restRefusal(named);
      assert.equal(overHttp.status, 409);
      assert.equal(overHttp.error.code, "workspace-archived");
    }

    await app.prisma.workspace.update({ where: { id: workspace.id }, data: { deletionScheduledAt: new Date() } });

    const deleting = await refusal({ workspace: workspace.slug });
    assert.equal(deleting.code, "workspace-deletion-scheduled");
    assert.match(deleting.message, /being deleted/);
    assert.equal((await restRefusal(workspace.slug)).status, 409);

    // Another person's workspace is told apart from one that does not exist by nobody, archived or not.
    const unknown = await refusal({ workspace: `no-such-workspace-${suffix}` });
    assert.equal(unknown.code, "workspace-not-found");
    assert.deepEqual(await refusal({ workspace: stranger.workspace.slug }), unknown);
    await app.prisma.workspace.update({ where: { id: stranger.workspace.id }, data: { archivedAt: new Date() } });
    assert.deepEqual(await refusal({ workspace: stranger.workspace.slug }), unknown);
    assert.deepEqual(await refusal({ workspace: stranger.workspace.id }), unknown);

    // A token that is not valid is still refused as one, for the same person.
    const expired = await token(who, MCP_AUDIENCE, { workspaces: [workspace.slug], issuedAt: -600, lifetime: 300 });
    assert.equal((await mcp(expired, "tools/list")).status, 401);
  });

  test("the row follows a verified email and a name the token carries", async () => {
    const who = person("follows");
    const { user } = await createMember(who, "follows");
    const moved = { ...who, email: `tok-follows-new-${suffix}@example.test`, name: "Renamed person" };

    assert.equal((await me(await token(moved, API_AUDIENCE, { withProfile: true }))).status, 200);
    const row = await app.prisma.user.findUniqueOrThrow({ where: { id: user.id } });
    assert.equal(row.email, moved.email);
    assert.equal(row.name, "Renamed person");

    // An address the token does not report as verified changes nothing.
    const unverified = { ...moved, email: `tok-follows-unverified-${suffix}@example.test`, email_verified: false };
    assert.equal((await me(await token(unverified, API_AUDIENCE, { withProfile: true }))).status, 200);
    assert.equal((await app.prisma.user.findUniqueOrThrow({ where: { id: user.id } })).email, moved.email);
  });
});

describe("a first arrival by token (#555, ADR 0045 § 4)", () => {
  async function rows(who: IssuerPerson) {
    return app.prisma.account.count({
      where: { providerId: app.EXTERNAL_PROVIDER_ID, accountId: app.externalAccountKey(issuer.issuer, who.sub) }
    });
  }

  async function invite(label: string, email: string) {
    const host = await createMember(person(`${label}-host`), `${label}-host`);
    await app.inviteWorkspaceMember({
      workspaceId: host.workspace.id,
      actingUserId: host.user.id,
      email,
      roles: ["editor"]
    });

    return host.workspace;
  }

  test("a person with no row and a pending invitation for the token's verified email gets a row and joins", async () => {
    const newcomer = person("arrival-invited");
    const workspace = await invite("arrival-invited", newcomer.email!);

    const response = await me(await token(newcomer, API_AUDIENCE, { withProfile: true }));
    assert.equal(response.status, 200);
    const body = (await response.json()) as Me;
    assert.deepEqual(body.workspaces.map(({ slug }) => slug), [workspace.slug]);

    assert.equal(await rows(newcomer), 1);
    const user = await app.prisma.user.findUniqueOrThrow({ where: { email: newcomer.email! } });
    assert.equal(user.emailVerified, true);
    assert.equal(user.name, newcomer.name);
    assert.equal(user.id, body.user.id);

    // The next call finds the same row.
    assert.equal((await me(await token(newcomer, API_AUDIENCE))).status, 200);
    assert.equal(await rows(newcomer), 1);
  });

  test("a person with no ground for admission is refused and gets no row", async () => {
    const nobody = person("arrival-nobody");
    assert.equal((await me(await token(nobody, API_AUDIENCE, { withProfile: true }))).status, 401);
    assert.equal(await rows(nobody), 0);
  });

  test("an invitation admits nobody whose token carries no email, or no verified one", async () => {
    const silent = person("arrival-silent");
    await invite("arrival-silent", silent.email!);
    assert.equal((await me(await token(silent, API_AUDIENCE))).status, 401);
    assert.equal(await rows(silent), 0);

    const unverified = person("arrival-unverified", { email_verified: false });
    await invite("arrival-unverified", unverified.email!);
    assert.equal((await me(await token(unverified, API_AUDIENCE, { withProfile: true }))).status, 401);
    assert.equal(await rows(unverified), 0);
  });

  test("two first calls at the same moment make one row", async () => {
    const twin = person("arrival-twin");
    await invite("arrival-twin", twin.email!);
    const value = await token(twin, API_AUDIENCE, { withProfile: true });

    const statuses = await Promise.all([me(value), me(value), me(value)].map(async (response) => (await response).status));
    assert.ok(statuses.includes(200), `one call at least gets through: ${statuses.join(", ")}`);
    assert.equal(await rows(twin), 1);
  });
});

describe("what external mode switches off (#555, ADR 0045 § 7, § 8)", () => {
  test("the app's own authorization server answers not found at every address", async () => {
    const post = (path: string) => new Request(`${PUBLIC_URL}${path}`, { method: "POST", body: "" });

    assert.equal(app.oauth.asMetadata.GET().status, 404);
    assert.equal((await app.oauth.register.POST(post("/api/oauth/register"))).status, 404);
    assert.equal((await app.oauth.token.POST(post("/api/oauth/token"))).status, 404);
    assert.equal((await app.oauth.revoke.POST(post("/api/oauth/revoke"))).status, 404);
    assert.equal((await app.oauth.authorize.POST(post("/api/oauth/authorize"))).status, 404);
    assert.equal((await app.oauth.register.OPTIONS()).status, 404);
  });

  test("the protected resource metadata names the provider, for MCP and for the REST API", async () => {
    for (const [route, resource] of [
      [app.oauth.prMetadata, MCP_AUDIENCE],
      [app.oauth.prMcpMetadata, MCP_AUDIENCE],
      [app.oauth.prApiMetadata, API_AUDIENCE]
    ] as const) {
      const response = route.GET();
      assert.equal(response.status, 200);
      const body = (await response.json()) as { resource: string; authorization_servers: string[] };
      assert.equal(body.resource, resource);
      assert.deepEqual(body.authorization_servers, [issuer.issuer]);
    }
  });

  test("the plugin download is not offered", async () => {
    assert.equal((await app.pluginGet()).status, 404);
  });

  test("the tool list is the member's recorded list without the tools for the app's own tokens and connected apps", async () => {
    const who = person("tools");
    await createMember(who, "tools");
    const value = await token(who, MCP_AUDIENCE);

    const response = await mcp(value, "tools/list");
    assert.equal(response.status, 200);
    const listed = ((await response.json()) as { result: { tools: Array<{ name: string }> } }).result.tools;

    const recorded = (
      JSON.parse(readFileSync(new URL("./records/mcp-tools-list-member.json", import.meta.url), "utf8")) as {
        result: { tools: Array<{ name: string }> };
      }
    ).result.tools;
    // In-app feedback is off in this suite (#546), and its tools with it.
    const left = new Set(
      app.mcpTools
        .filter((tool) => app.isLocalCredentialTool(tool) || app.isFeedbackTool(tool))
        .map((tool) => tool.implementation.operation.name)
    );
    assert.deepEqual(
      [...left].filter((name) => ["list_api_tokens", "revoke_api_token", "list_connected_apps", "disconnect_connected_app"].includes(name)).sort(),
      ["disconnect_connected_app", "list_api_tokens", "list_connected_apps", "revoke_api_token"]
    );
    assert.deepEqual(listed, recorded.filter(({ name }) => !left.has(name)));

    const call = await callTool(value, "list_api_tokens");
    assert.ok(call.error || call.result?.isError, "a tool not offered cannot be called");
  });
});
