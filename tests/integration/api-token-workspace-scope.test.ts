import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";

import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";

import { POST as mcpPost } from "../../src/app/api/mcp/route";
import { GET as getMe } from "../../src/app/api/v1/me/route";
import {
  GET as listOrganizationsRoute,
  POST as createOrganizationRoute
} from "../../src/app/api/v1/organizations/route";
import { GET as getWorkspaceRoute } from "../../src/app/api/v1/workspace/route";
import { GET as listWorkspacesRoute } from "../../src/app/api/v1/workspaces/route";
import { POST as archiveWorkspaceRoute } from "../../src/app/api/v1/workspaces/[id]/archive/route";
import { restEndpoints } from "../../src/server/api/restEndpoints";
import { prisma } from "./ownerPrisma";
import { adminMcpTools, mcpTools } from "../../src/server/mcp/tools";
import {
  ApiTokenDomainError,
  createApiToken,
  listApiTokensForUser,
  type CreateApiTokenInput
} from "../../src/server/api-tokens/apiTokens";
import { hashApiTokenValue } from "../../src/server/api-tokens/apiTokenValue";
import { deleteWorkspaceRows } from "../../src/server/workspaces/deletionMutations";
import { createWorkspaceWithPreset } from "../../src/server/workspaces/workspaceLifecycle";
import { bearer, createApiTestWorkspace, uniqueSuffix } from "./apiFixtures";

/**
 * A personal API token reaches the workspaces chosen when it was created, or all of them, and every
 * call acts in exactly one: named by the `workspace` argument over MCP and by the `OSO-Workspace`
 * header over REST (#349, ADR 0032 § 3).
 */

const base = "http://localhost/api/v1";
const mcpUrl = "http://localhost/api/mcp";
const HEADER = "OSO-Workspace";

type Workspace = { id: string; slug: string; name: string };

/** A user with `count` workspaces of their own (owner role in each). */
async function createUserWithWorkspaces(label: string, count: number) {
  const first = await createApiTestWorkspace(`${label}-0`);
  const workspaces: Workspace[] = [first.workspace];

  for (let index = 1; index < count; index += 1) {
    workspaces.push(await joinNewWorkspace(first.owner.id, `${label}-${index}`, "owner"));
  }

  return { owner: first.owner, workspaces };
}

/** Another workspace, which `userId` joins with `role`. */
async function joinNewWorkspace(userId: string, label: string, role: "owner" | "reader") {
  const { workspace } = await createApiTestWorkspace(label);
  const roleRow = await prisma.role.findFirstOrThrow({
    where: { workspaceId: workspace.id, name: role },
    select: { id: true }
  });

  await prisma.workspaceMember.create({
    data: { userId, workspaceId: workspace.id, roles: { create: { roleId: roleRow.id } } }
  });

  return workspace;
}

async function createToken(
  userId: string,
  scope: "all" | string[],
  access: "read-only" | "read-write" = "read-write"
) {
  const input: CreateApiTokenInput =
    scope === "all"
      ? { name: `scope ${uniqueSuffix()}`, allWorkspaces: true, access }
      : { name: `scope ${uniqueSuffix()}`, workspaceIds: scope, access };

  return createApiToken(userId, input);
}

// --- REST ---------------------------------------------------------------------------------------

type RestAnswer = { status: number; body: Record<string, unknown> };

type RouteHandler = (
  request: Request,
  context?: { params: Promise<Record<string, string | string[] | undefined>> }
) => Promise<Response>;

async function rest(
  handler: RouteHandler,
  path: string,
  token: string,
  {
    workspace,
    body,
    params = {}
  }: { workspace?: string; body?: unknown; params?: Record<string, string> } = {}
): Promise<RestAnswer> {
  const headers: Record<string, string> = {
    ...(bearer(token) as Record<string, string>),
    ...(workspace === undefined ? {} : { [HEADER]: workspace }),
    ...(body === undefined ? {} : { "content-type": "application/json" })
  };
  const response = await handler(
    new Request(`${base}${path}`, {
      method: body === undefined ? "GET" : "POST",
      headers,
      ...(body === undefined ? {} : { body: JSON.stringify(body) })
    }),
    { params: Promise.resolve(params) }
  );

  return { status: response.status, body: (await response.json()) as Record<string, unknown> };
}

function restCreateOrganization(token: string, workspace: string | undefined, name: string) {
  return rest(createOrganizationRoute, "/organizations", token, {
    workspace,
    body: { name, roles: ["manufacturer"] }
  });
}

function restErrorCode(answer: RestAnswer) {
  return (answer.body.error as { code: string }).code;
}

// --- MCP ----------------------------------------------------------------------------------------

async function connectMcp(token: string) {
  const transport = new StreamableHTTPClientTransport(new URL(mcpUrl), {
    requestInit: { headers: bearer(token) },
    fetch: async (input, init) => mcpPost(new Request(input, init))
  });
  const client = new Client({ name: "oso-token-scope-test", version: "1.0.0" });

  await client.connect(transport);

  return client;
}

type CallResult = { isError?: boolean; structuredContent?: unknown; content?: unknown };

async function call(client: Client, name: string, args: Record<string, unknown> = {}) {
  return (await client.callTool({ name, arguments: args })) as CallResult;
}

function errorOf(result: CallResult) {
  assert.equal(result.isError, true, JSON.stringify(result));
  const [first] = result.content as { type: string; text: string }[];

  return (JSON.parse(first.text) as { error: { code: string; message: string; details?: Record<string, string> } })
    .error;
}

function dataOf<T>(result: CallResult): T {
  assert.ok(!result.isError, JSON.stringify(result.content));

  return result.structuredContent as T;
}

function mcpCreateOrganization(client: Client, workspace: string | undefined, name: string) {
  return call(client, "create_organization", {
    name,
    roles: ["manufacturer"],
    ...(workspace === undefined ? {} : { workspace })
  });
}

async function mcpStatus(token: string) {
  const response = await mcpPost(
    new Request(mcpUrl, {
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

async function organizationWorkspace(id: unknown) {
  return (await prisma.organization.findUniqueOrThrow({ where: { id: String(id) } })).workspaceId;
}

describe("Personal API tokens reach chosen workspaces (#349)", () => {
  test("a two-workspace token works in both over MCP and REST, and is refused a third or none", async () => {
    const { owner, workspaces } = await createUserWithWorkspaces("tok-two", 3);
    const [a, b, c] = workspaces;
    const { token, value } = await createToken(owner.id, [a.id, b.id]);

    // Settings → API tokens shows the scope.
    assert.equal(token.allWorkspaces, false);
    assert.equal(token.workspace, null);
    assert.deepEqual(token.workspaces.map(({ id }) => id), [a.id, b.id]);
    assert.equal(token.status, "active");

    // MCP: writes land in the workspace named, by slug or by id; a third is not found; none is refused.
    const client = await connectMcp(value);
    const mcpA = dataOf<{ id: string }>(await mcpCreateOrganization(client, a.slug, "Token Maker A"));
    const mcpB = dataOf<{ id: string }>(await mcpCreateOrganization(client, b.id, "Token Maker B"));

    assert.equal(await organizationWorkspace(mcpA.id), a.id);
    assert.equal(await organizationWorkspace(mcpB.id), b.id);

    const mcpThird = errorOf(await mcpCreateOrganization(client, c.slug, "Token Maker C"));

    assert.equal(mcpThird.code, "workspace-not-found");
    assert.deepEqual(mcpThird, errorOf(await mcpCreateOrganization(client, "no-such-workspace", "X")));

    const mcpNone = errorOf(await call(client, "list_organizations"));

    assert.equal(mcpNone.code, "workspace-required");
    assert.deepEqual(mcpNone.details, { workspaces: `${a.slug}, ${b.slug}` });

    const whoami = dataOf<{ workspace: unknown; allWorkspaces: boolean; workspaces: { id: string }[] }>(
      await call(client, "whoami")
    );

    assert.equal(whoami.workspace, null);
    assert.equal(whoami.allWorkspaces, false);
    assert.deepEqual(whoami.workspaces.map(({ id }) => id), [a.id, b.id]);

    // The scope is a boundary for the workspace tools too, as for a connected app.
    const listed = dataOf<{ items: { id: string }[] }>(await call(client, "list_workspaces"));

    assert.deepEqual(listed.items.map(({ id }) => id), [a.id, b.id]);
    assert.equal(errorOf(await call(client, "archive_workspace", { id: c.id })).code, "workspace-not-found");

    const listedTokens = dataOf<{ tokens: { id: string; workspace: unknown; workspaces: { id: string }[] }[] }>(
      await call(client, "list_api_tokens")
    );
    const listedToken = listedTokens.tokens.find(({ id }) => id === token.id);

    assert.ok(listedToken);
    assert.equal(listedToken.workspace, null);
    assert.deepEqual(listedToken.workspaces.map(({ id }) => id), [a.id, b.id]);
    await client.close();

    // REST: the header names the workspace, by slug or by id.
    const restA = await restCreateOrganization(value, a.slug, "Rest Maker A");
    const restB = await restCreateOrganization(value, b.id, "Rest Maker B");

    assert.equal(restA.status, 200, JSON.stringify(restA.body));
    assert.equal(restB.status, 200, JSON.stringify(restB.body));
    assert.equal(await organizationWorkspace(restA.body.id), a.id);
    assert.equal(await organizationWorkspace(restB.body.id), b.id);

    const readA = await rest(listOrganizationsRoute, "/organizations", value, { workspace: a.slug });

    assert.equal(readA.status, 200);
    assert.deepEqual(
      (readA.body.items as { name: string }[]).map(({ name }) => name).sort(),
      ["Rest Maker A", "Token Maker A"]
    );

    // A third workspace is refused exactly like one that does not exist.
    const restThird = await restCreateOrganization(value, c.slug, "Rest Maker C");
    const restMissing = await restCreateOrganization(value, "no-such-workspace", "Rest Maker X");

    assert.equal(restThird.status, 404);
    assert.equal(restErrorCode(restThird), "workspace-not-found");
    assert.deepEqual(restThird, restMissing);
    assert.equal(await prisma.organization.count({ where: { workspaceId: c.id } }), 0);

    // Without the header the request is refused, with the list.
    const restNone = await rest(listOrganizationsRoute, "/organizations", value);

    assert.equal(restNone.status, 400);
    assert.equal(restErrorCode(restNone), "workspace-required");
    assert.match((restNone.body.error as { message: string }).message, /OSO-Workspace header/);
    assert.deepEqual((restNone.body.error as { details: unknown }).details, {
      workspaces: `${a.slug}, ${b.slug}`
    });

    // An empty header is invalid input, not "no header".
    assert.equal(restErrorCode(await rest(listOrganizationsRoute, "/organizations", value, { workspace: "" })), "invalid-input");

    // Endpoints that act for the user take no header and describe the token's scope.
    const me = await rest(getMe, "/me", value);

    assert.equal(me.status, 200);
    assert.equal(me.body.workspace, null);
    assert.deepEqual((me.body.workspaces as { id: string }[]).map(({ id }) => id), [a.id, b.id]);

    const restWorkspaces = await rest(listWorkspacesRoute, "/workspaces", value);

    assert.deepEqual((restWorkspaces.body.items as { id: string }[]).map(({ id }) => id), [a.id, b.id]);

    const archiveThird = await rest(archiveWorkspaceRoute, `/workspaces/${c.id}/archive`, value, {
      body: {},
      params: { id: c.id }
    });

    assert.equal(archiveThird.status, 404, "the scope is a boundary over REST too");
    assert.equal((await prisma.workspace.findUniqueOrThrow({ where: { id: c.id } })).archivedAt, null);
  });

  test("an all-workspaces token reaches a workspace created later, and stops reaching one left", async () => {
    const { owner, workspaces } = await createUserWithWorkspaces("tok-all", 2);
    const [a, b] = workspaces;
    const { token, value } = await createToken(owner.id, "all");

    assert.equal(token.allWorkspaces, true);
    assert.deepEqual(token.workspaces, []);
    assert.equal(token.workspace, null);

    const later = await createWorkspaceWithPreset({
      userId: owner.id,
      name: `Token later ${uniqueSuffix()}`,
      primaryCurrency: "EUR",
      preset: "empty"
    });

    // Over REST and over MCP.
    const restLater = await restCreateOrganization(value, later.slug, "Later Rest Maker");

    assert.equal(restLater.status, 200, JSON.stringify(restLater.body));
    assert.equal(await organizationWorkspace(restLater.body.id), later.id);

    const client = await connectMcp(value);

    dataOf(await mcpCreateOrganization(client, later.id, "Later Mcp Maker"));
    assert.equal(await prisma.organization.count({ where: { workspaceId: later.id } }), 2);

    const whoami = dataOf<{ allWorkspaces: boolean; workspaces: { id: string }[] }>(await call(client, "whoami"));

    assert.equal(whoami.allWorkspaces, true);
    assert.deepEqual(whoami.workspaces.map(({ id }) => id), [a.id, b.id, later.id]);

    // Leaving a workspace ends the token's access to it on the next call.
    await prisma.workspaceMember.deleteMany({ where: { userId: owner.id, workspaceId: b.id } });

    assert.equal(errorOf(await mcpCreateOrganization(client, b.slug, "Left Maker")).code, "workspace-not-found");
    assert.equal((await restCreateOrganization(value, b.slug, "Left Maker")).status, 404);
    await client.close();
  });

  test("a token's set is intersected with the user's role in the workspace of each call", async () => {
    const { owner, workspaces } = await createUserWithWorkspaces("tok-role", 1);
    const [a] = workspaces;
    const readerWorkspace = await joinNewWorkspace(owner.id, "tok-reader", "reader");
    const { value } = await createToken(owner.id, [a.id, readerWorkspace.id], "read-write");

    assert.equal((await restCreateOrganization(value, a.slug, "Role Maker")).status, 200);

    const denied = await restCreateOrganization(value, readerWorkspace.slug, "Role Maker");

    assert.equal(denied.status, 403);
    assert.equal(restErrorCode(denied), "permission-denied");
    assert.equal(
      (await rest(listOrganizationsRoute, "/organizations", value, { workspace: readerWorkspace.slug })).status,
      200
    );

    const readOnly = await createToken(owner.id, [a.id, readerWorkspace.id], "read-only");
    const client = await connectMcp(readOnly.value);

    for (const workspace of [a, readerWorkspace]) {
      assert.equal(errorOf(await mcpCreateOrganization(client, workspace.slug, "RO Maker")).code, "permission-denied");
    }

    await client.close();
  });

  test("a token made before the migration behaves exactly as before, over MCP and REST", async () => {
    const { owner, workspaces } = await createUserWithWorkspaces("tok-legacy", 2);
    const [a, other] = workspaces;
    const { token, value } = await createApiToken(owner.id, {
      workspaceId: a.id,
      name: "legacy",
      access: "read-write"
    });

    // The token as it was before the migration: one workspace in its own column and nothing else.
    await prisma.apiTokenWorkspace.deleteMany({ where: { tokenId: token.id } });

    const before = await prisma.apiToken.findUniqueOrThrow({ where: { id: token.id } });

    assert.equal(before.workspaceId, a.id);
    assert.equal(before.allWorkspaces, false);

    // The migration's own fill statement, limited to this token (other tests' tokens share the database).
    const migrationsDir = join(process.cwd(), "prisma", "migrations");
    const migration = readdirSync(migrationsDir).find((name) => name.endsWith("_api_token_workspace_scope"));

    assert.ok(migration);

    const sql = readFileSync(join(migrationsDir, migration, "migration.sql"), "utf8");
    const fill = /INSERT INTO "ApiTokenWorkspace"[^;]*FROM "ApiToken"/.exec(sql)?.[0];

    assert.ok(fill, "the migration fills the new table from the existing tokens");
    assert.doesNotMatch(sql, /\bDROP\b/i, "the migration drops nothing");
    assert.doesNotMatch(sql, /^\s*(UPDATE|DELETE|TRUNCATE)\b/im, "the migration changes no existing row");

    await prisma.$executeRawUnsafe(`${fill} WHERE "id" = $1`, token.id);

    const after = await prisma.apiToken.findUniqueOrThrow({ where: { id: token.id } });

    assert.equal(after.workspaceId, a.id, "the token's own workspace column stays");
    assert.equal(after.tokenHash, before.tokenHash, "the token's hash is unchanged");
    assert.equal(after.tokenHash, hashApiTokenValue(value));

    const [listed] = (await listApiTokensForUser(owner.id)).filter(({ id }) => id === token.id);

    assert.equal(listed.workspace?.id, a.id);
    assert.deepEqual(listed.workspaces.map(({ id }) => id), [a.id]);
    assert.equal(listed.status, "active");

    // REST, with no header, exactly as before.
    const restWorkspace = await rest(getWorkspaceRoute, "/workspace", value);

    assert.equal(restWorkspace.status, 200);
    assert.equal(restWorkspace.body.id, a.id);

    const restCreated = await restCreateOrganization(value, undefined, "Legacy Rest Maker");

    assert.equal(restCreated.status, 200);
    assert.equal(await organizationWorkspace(restCreated.body.id), a.id);

    const me = await rest(getMe, "/me", value);

    assert.deepEqual(me.body.workspace, { id: a.id, name: a.name, slug: a.slug });
    assert.ok((me.body.permissions as string[]).includes("organizations:write"));

    // MCP, with no argument, exactly as before.
    const client = await connectMcp(value);
    const whoami = dataOf<{ workspace: { id: string } | null; workspaces: { id: string }[] }>(
      await call(client, "whoami")
    );

    assert.equal(whoami.workspace?.id, a.id);
    assert.deepEqual(whoami.workspaces.map(({ id }) => id), [a.id]);

    const mcpCreated = dataOf<{ id: string }>(await mcpCreateOrganization(client, undefined, "Legacy Mcp Maker"));

    assert.equal(await organizationWorkspace(mcpCreated.id), a.id);

    // The header and the argument may still name that one workspace, and nothing else.
    assert.equal((await rest(listOrganizationsRoute, "/organizations", value, { workspace: a.slug })).status, 200);
    assert.equal((await rest(listOrganizationsRoute, "/organizations", value, { workspace: other.slug })).status, 404);
    dataOf(await call(client, "list_organizations", { workspace: a.slug }));
    assert.equal(
      errorOf(await call(client, "list_organizations", { workspace: other.slug })).code,
      "workspace-not-found"
    );
    await client.close();
  });

  test("creation checks the workspaces chosen; a token whose workspaces are all archived stays valid and reaches none (#586)", async () => {
    const { owner, workspaces } = await createUserWithWorkspaces("tok-check", 2);
    const [a, b] = workspaces;
    const foreign = await createApiTestWorkspace("tok-foreign");

    for (const input of [
      { workspaceIds: [] },
      { workspaceIds: [a.id, foreign.workspace.id] },
      { workspaceIds: ["no-such-workspace"] }
    ]) {
      await assert.rejects(
        createApiToken(owner.id, { name: "bad", access: "read-only", ...input }),
        (error: unknown) => error instanceof ApiTokenDomainError && error.code === "workspace-not-found"
      );
    }

    // A user with no workspace cannot create an all-workspaces token.
    const loner = await prisma.user.create({
      data: { email: `tok-loner-${uniqueSuffix()}@ohmsweetohm.local`, emailVerified: true, name: "Loner" }
    });

    await assert.rejects(
      createApiToken(loner.id, { name: "bad", access: "read-only", allWorkspaces: true }),
      (error: unknown) => error instanceof ApiTokenDomainError && error.code === "workspace-not-found"
    );

    const { token, value } = await createToken(owner.id, [a.id, b.id]);

    await prisma.workspace.updateMany({ where: { id: { in: [a.id, b.id] } }, data: { archivedAt: new Date() } });

    assert.equal(await mcpStatus(value), 200);

    const me = await rest(getMe, "/me", value);

    assert.equal(me.status, 200);
    assert.deepEqual(me.body.workspaces, []);

    const refused = await restCreateOrganization(value, undefined, "Nowhere");

    assert.equal(refused.status, 409);
    assert.equal(restErrorCode(refused), "workspace-archived");
    assert.match(
      (refused.body.error as { message: string }).message, new RegExp(`no active workspace: ${a.slug} .* is archived, ${b.slug} .* is archived`)
    );

    const [listed] = (await listApiTokensForUser(owner.id)).filter(({ id }) => id === token.id);

    assert.equal(listed.status, "workspace-archived");

    // An archived workspace inside the scope is created against nothing either.
    await assert.rejects(
      createApiToken(owner.id, { name: "bad", access: "read-only", workspaceIds: [a.id] }),
      (error: unknown) => error instanceof ApiTokenDomainError && error.code === "workspace-not-found"
    );
  });

  test("deleting the workspace a token's own column names keeps a token that reaches others", async () => {
    const { owner, workspaces } = await createUserWithWorkspaces("tok-del", 1);
    const [a] = workspaces;

    for (const scope of ["chosen", "all"] as const) {
      const extra = await joinNewWorkspace(owner.id, `tok-del-${scope}`, "owner");
      const { token, value } = await createToken(owner.id, scope === "all" ? "all" : [extra.id, a.id]);

      await prisma.apiToken.update({ where: { id: token.id }, data: { workspaceId: extra.id } });
      await prisma.$transaction((tx) => deleteWorkspaceRows(tx, extra.id));

      const kept = await prisma.apiToken.findUnique({ where: { id: token.id }, select: { workspaceId: true } });

      assert.ok(kept, `the ${scope} token survives`);
      assert.equal(kept.workspaceId, a.id);
      assert.equal(await mcpStatus(value), 200);
      assert.equal((await rest(getWorkspaceRoute, "/workspace", value)).status, 200);
    }

    // A token whose only workspace is deleted goes with it, as before.
    const only = await joinNewWorkspace(owner.id, "tok-del-only", "owner");
    const { token } = await createToken(owner.id, [only.id]);

    await prisma.$transaction((tx) => deleteWorkspaceRows(tx, only.id));

    assert.equal(await prisma.apiToken.findUnique({ where: { id: token.id } }), null);
  });

  test("every REST endpoint marked as acting for the user is one, and no other is", () => {
    const implementations = new Map(
      [...mcpTools, ...adminMcpTools].map((tool) => [tool.implementation.operation.name, tool.implementation])
    );

    for (const endpoint of restEndpoints) {
      const implementation = implementations.get(endpoint.operation.name);

      assert.ok(implementation, `${endpoint.operation.name} has an implementation`);
      assert.equal(
        endpoint.actsFor === "user",
        implementation.actsIn === "user",
        `${endpoint.method} ${endpoint.path}: actsFor matches the implementation`
      );
    }
  });
});
