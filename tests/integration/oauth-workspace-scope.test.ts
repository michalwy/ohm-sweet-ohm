import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";

import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";

import { POST as registerPost } from "../../src/app/api/oauth/register/route";
import { POST as tokenPost } from "../../src/app/api/oauth/token/route";
import { POST as mcpPost } from "../../src/app/api/mcp/route";
import { prisma } from "../../src/server/db/prisma";
import {
  decideAuthorization,
  disconnectConnectedApp,
  getOAuthBaseUrl,
  listConnectedApps
} from "../../src/server/oauth/oauthServer";
import { hashOAuthValue, oauthUrls, pkceS256Challenge } from "../../src/server/oauth/oauthValues";
import { deleteWorkspaceRows } from "../../src/server/workspaces/deletionMutations";
import { createWorkspaceWithPreset } from "../../src/server/workspaces/workspaceLifecycle";
import { bearer, createApiTestWorkspace, uniqueSuffix } from "./apiFixtures";

/**
 * A connected app reaches the workspaces chosen at consent, or all of them, and every call acts in
 * exactly one (#348, ADR 0032 § 3).
 */

const urls = oauthUrls(getOAuthBaseUrl());
const REDIRECT_URI = "https://claude.ai/api/mcp/auth_callback";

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

/** Registers an app, approves it with `workspaces` and `access`, and exchanges the code. */
async function connectApp(
  userId: string,
  workspaces: "all" | string[],
  access: "read-only" | "read-write"
) {
  const registered = await registerPost(
    new Request(urls.registrationEndpoint, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        redirect_uris: [REDIRECT_URI],
        token_endpoint_auth_method: "none",
        client_name: `Scope test app ${uniqueSuffix()}`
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
    { approve: true, workspaces, access }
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

  const grant = await prisma.oAuthGrant.findFirstOrThrow({
    where: { userId, client: { clientId } },
    select: { id: true }
  });

  return { accessToken: body.access_token, grantId: grant.id };
}

async function connectMcp(accessToken: string) {
  const transport = new StreamableHTTPClientTransport(new URL(urls.resource), {
    requestInit: { headers: bearer(accessToken) },
    fetch: async (input, init) => mcpPost(new Request(input, init))
  });
  const client = new Client({ name: "oso-scope-test", version: "1.0.0" });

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

async function mcpStatus(accessToken: string) {
  const response = await mcpPost(
    new Request(urls.resource, {
      method: "POST",
      headers: {
        ...bearer(accessToken),
        "content-type": "application/json",
        accept: "application/json, text/event-stream"
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" })
    })
  );

  return response.status;
}

function createOrganization(client: Client, workspace: string | undefined, name: string) {
  return call(client, "create_organization", {
    name,
    roles: ["manufacturer"],
    ...(workspace === undefined ? {} : { workspace })
  });
}

describe("Connected apps reach chosen workspaces (#348)", () => {
  test("a two-workspace connection reads and writes in each by name, and nowhere else", async () => {
    const { owner, workspaces } = await createUserWithWorkspaces("scope-two", 3);
    const [a, b, c] = workspaces;
    const { accessToken } = await connectApp(owner.id, [a.id, b.id], "read-write");
    const client = await connectMcp(accessToken);

    // Writes land in the workspace named, by slug or by id.
    const inA = dataOf<{ id: string }>(await createOrganization(client, a.slug, "Scope Maker A"));
    const inB = dataOf<{ id: string }>(await createOrganization(client, b.id, "Scope Maker B"));

    assert.equal((await prisma.organization.findUniqueOrThrow({ where: { id: inA.id } })).workspaceId, a.id);
    assert.equal((await prisma.organization.findUniqueOrThrow({ where: { id: inB.id } })).workspaceId, b.id);

    // Reads see only the workspace named.
    const listA = dataOf<{ items: { name: string }[] }>(
      await call(client, "list_organizations", { workspace: a.slug })
    );
    assert.deepEqual(listA.items.map(({ name }) => name), ["Scope Maker A"]);

    // A record of the other workspace is not found in this one.
    assert.equal(errorOf(await call(client, "get_organization", { id: inB.id, workspace: a.slug })).code, "organization-not-found");

    // A third workspace of the same user is refused exactly like one that does not exist.
    const third = errorOf(await createOrganization(client, c.slug, "Scope Maker C"));
    const missing = errorOf(await createOrganization(client, "no-such-workspace", "Scope Maker X"));

    assert.equal(third.code, "workspace-not-found");
    assert.deepEqual(third, missing);
    assert.equal(await prisma.organization.count({ where: { workspaceId: c.id } }), 0);

    // Without the argument, the call fails and lists the two workspaces.
    const required = errorOf(await call(client, "list_organizations"));

    assert.equal(required.code, "workspace-required");
    assert.match(required.message, new RegExp(a.slug));
    assert.match(required.message, new RegExp(b.slug));
    assert.doesNotMatch(required.message, new RegExp(c.slug));
    assert.deepEqual(required.details, { workspaces: `${a.slug}, ${b.slug}` });

    // whoami and list_workspaces describe the connection: the two workspaces and the permissions in each.
    const whoami = dataOf<{
      workspace: unknown;
      allWorkspaces: boolean;
      workspaces: { id: string; permissions: string[] }[];
    }>(await call(client, "whoami"));

    assert.equal(whoami.workspace, null);
    assert.equal(whoami.allWorkspaces, false);
    assert.deepEqual(whoami.workspaces.map(({ id }) => id), [a.id, b.id]);
    assert.ok(whoami.workspaces.every(({ permissions }) => permissions.includes("organizations:write")));

    const listed = dataOf<{ items: { id: string; isTokenWorkspace: boolean; permissions: string[] }[] }>(
      await call(client, "list_workspaces")
    );

    assert.deepEqual(listed.items.map(({ id }) => id), [a.id, b.id]);
    assert.ok(listed.items.every(({ isTokenWorkspace }) => !isTokenWorkspace));

    // The scope is a boundary for the workspace tools too (the owner, 2026-12-16).
    assert.equal(errorOf(await call(client, "archive_workspace", { id: c.id })).code, "workspace-not-found");
    assert.equal(
      (await prisma.workspace.findUniqueOrThrow({ where: { id: c.id } })).archivedAt,
      null,
      "a workspace outside the scope is not archived"
    );

    // A workspace created through a connection with chosen workspaces is not added to them.
    const created = dataOf<{ id: string; permissions: string[] }>(
      await call(client, "create_workspace", { name: `Scope created ${uniqueSuffix()}`, primaryCurrency: "EUR" })
    );

    assert.deepEqual(created.permissions, []);
    assert.equal(errorOf(await call(client, "list_organizations", { workspace: created.id })).code, "workspace-not-found");

    // Settings → Connected apps shows the scope.
    const [app] = await listConnectedApps(owner.id);

    assert.equal(app.allWorkspaces, false);
    assert.deepEqual(app.workspaces.map(({ id }) => id), [a.id, b.id]);

    const listedApps = dataOf<{ apps: { workspace: unknown; workspaces: { id: string }[] }[] }>(
      await call(client, "list_connected_apps")
    );

    assert.equal(listedApps.apps[0].workspace, null);
    assert.deepEqual(listedApps.apps[0].workspaces.map(({ id }) => id), [a.id, b.id]);

    await client.close();
  });

  test("an all-workspaces connection reaches a workspace created later, and stops reaching one left", async () => {
    const { owner, workspaces } = await createUserWithWorkspaces("scope-all", 2);
    const [a, b] = workspaces;
    const { accessToken } = await connectApp(owner.id, "all", "read-write");
    const client = await connectMcp(accessToken);

    const later = await createWorkspaceWithPreset({
      userId: owner.id,
      name: `Scope later ${uniqueSuffix()}`,
      primaryCurrency: "EUR",
      preset: "empty"
    });

    dataOf(await createOrganization(client, later.slug, "Later Maker"));
    assert.equal(await prisma.organization.count({ where: { workspaceId: later.id } }), 1);

    const whoami = dataOf<{ allWorkspaces: boolean; workspaces: { id: string }[] }>(await call(client, "whoami"));

    assert.equal(whoami.allWorkspaces, true);
    assert.deepEqual(whoami.workspaces.map(({ id }) => id), [a.id, b.id, later.id]);

    // A workspace created through the connection is reached at once.
    const created = dataOf<{ id: string; permissions: string[] }>(
      await call(client, "create_workspace", { name: `Scope via app ${uniqueSuffix()}`, primaryCurrency: "EUR" })
    );

    assert.ok(created.permissions.includes("organizations:write"));
    dataOf(await createOrganization(client, created.id, "Created Maker"));

    // Leaving a workspace ends the app's access to it on the next call.
    await prisma.workspaceMember.deleteMany({ where: { userId: owner.id, workspaceId: b.id } });

    assert.equal(errorOf(await createOrganization(client, b.slug, "Left Maker")).code, "workspace-not-found");
    assert.equal(
      dataOf<{ items: unknown[] }>(await call(client, "list_organizations", { workspace: a.slug })).items.length,
      0
    );

    const [app] = await listConnectedApps(owner.id);

    assert.equal(app.allWorkspaces, true);
    await client.close();
  });

  test("a read-only grant writes nowhere; a read-write grant writes only where the user's role writes", async () => {
    const { owner, workspaces } = await createUserWithWorkspaces("scope-ro", 2);
    const [a, b] = workspaces;
    const readOnly = await connectMcp((await connectApp(owner.id, [a.id, b.id], "read-only")).accessToken);

    for (const workspace of [a, b]) {
      assert.equal(errorOf(await createOrganization(readOnly, workspace.slug, "RO Maker")).code, "permission-denied");
      dataOf(await call(readOnly, "list_organizations", { workspace: workspace.slug }));
    }

    await readOnly.close();

    const readerWorkspace = await joinNewWorkspace(owner.id, "scope-reader", "reader");
    const readWrite = await connectMcp(
      (await connectApp(owner.id, [a.id, readerWorkspace.id], "read-write")).accessToken
    );

    dataOf(await createOrganization(readWrite, a.slug, "RW Maker"));
    assert.equal(
      errorOf(await createOrganization(readWrite, readerWorkspace.slug, "RW Maker")).code,
      "permission-denied"
    );
    dataOf(await call(readWrite, "list_organizations", { workspace: readerWorkspace.slug }));

    const whoami = dataOf<{ workspaces: { id: string; permissions: string[] }[] }>(await call(readWrite, "whoami"));
    const inReader = whoami.workspaces.find(({ id }) => id === readerWorkspace.id);

    assert.ok(inReader);
    assert.ok(inReader.permissions.length > 0);
    assert.ok(inReader.permissions.every((key) => key.endsWith(":read")));
    assert.ok(whoami.workspaces.every(({ permissions }) => !permissions.includes("admin")));
    await readWrite.close();
  });

  test("a grant made before the migration keeps working with no argument, with the tokens it had", async () => {
    const { owner, workspaces } = await createUserWithWorkspaces("scope-legacy", 2);
    const [a] = workspaces;
    const { accessToken, grantId } = await connectApp(owner.id, [a.id], "read-write");

    // The grant as it was before the migration: one workspace in its own column and nothing else.
    await prisma.oAuthGrantWorkspace.deleteMany({ where: { grantId } });

    const before = await prisma.oAuthGrant.findUniqueOrThrow({
      where: { id: grantId },
      select: { workspaceId: true, allWorkspaces: true, tokens: { select: { accessTokenHash: true } } }
    });

    assert.equal(before.workspaceId, a.id);
    assert.equal(before.allWorkspaces, false);

    // The migration's own fill statement, limited to this grant (other tests' grants share the database).
    const migrationsDir = join(process.cwd(), "prisma", "migrations");
    const migration = readdirSync(migrationsDir).find((name) => name.endsWith("_oauth_grant_workspace_scope"));

    assert.ok(migration);

    const sql = readFileSync(join(migrationsDir, migration, "migration.sql"), "utf8");
    const fill = /INSERT INTO "OAuthGrantWorkspace"[^;]*FROM "OAuthGrant"/.exec(sql)?.[0];

    assert.ok(fill, "the migration fills the new table from the existing grants");
    assert.doesNotMatch(sql, /\bDROP\b/i, "the migration drops nothing");
    assert.doesNotMatch(sql, /^\s*(UPDATE|DELETE|TRUNCATE)\b/im, "the migration changes no existing row");

    await prisma.$executeRawUnsafe(`${fill} WHERE "id" = $1`, grantId);

    const after = await prisma.oAuthGrant.findUniqueOrThrow({
      where: { id: grantId },
      select: { workspaceId: true, tokens: { select: { accessTokenHash: true } } }
    });

    assert.equal(after.workspaceId, a.id, "the grant's own workspace column stays");
    assert.deepEqual(after.tokens, before.tokens, "no token was replaced");
    assert.equal(after.tokens[0].accessTokenHash, hashOAuthValue(accessToken));

    // The token issued before still works, in its one workspace, with no argument.
    const client = await connectMcp(accessToken);
    const whoami = dataOf<{ workspace: { id: string } | null; workspaces: { id: string }[] }>(
      await call(client, "whoami")
    );

    assert.equal(whoami.workspace?.id, a.id);
    assert.deepEqual(whoami.workspaces.map(({ id }) => id), [a.id]);

    const created = dataOf<{ id: string }>(await createOrganization(client, undefined, "Legacy Maker"));

    assert.equal((await prisma.organization.findUniqueOrThrow({ where: { id: created.id } })).workspaceId, a.id);

    // The argument may still name that one workspace, and nothing else.
    dataOf(await call(client, "list_organizations", { workspace: a.slug }));
    assert.equal(
      errorOf(await call(client, "list_organizations", { workspace: workspaces[1].slug })).code,
      "workspace-not-found"
    );
    await client.close();
  });

  test("disconnecting the app ends its access to every workspace at once", async () => {
    const { owner, workspaces } = await createUserWithWorkspaces("scope-off", 2);
    const { accessToken, grantId } = await connectApp(owner.id, workspaces.map(({ id }) => id), "read-write");

    assert.equal(await mcpStatus(accessToken), 200);

    await disconnectConnectedApp(owner.id, grantId);

    assert.equal(await mcpStatus(accessToken), 401);
    assert.equal(await prisma.oAuthGrantWorkspace.count({ where: { grantId } }), 0);
  });

  test("approval checks the workspaces chosen, and deleting one workspace keeps the rest of the connection", async () => {
    const { owner, workspaces } = await createUserWithWorkspaces("scope-del", 2);
    const [a, b] = workspaces;
    const foreign = await createApiTestWorkspace("scope-foreign");
    const registered = await registerPost(
      new Request(urls.registrationEndpoint, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ redirect_uris: [REDIRECT_URI], token_endpoint_auth_method: "none" })
      })
    );
    const clientId = ((await registered.json()) as { client_id: string }).client_id;
    const params = {
      response_type: "code",
      client_id: clientId,
      redirect_uri: REDIRECT_URI,
      code_challenge: pkceS256Challenge(randomBytes(32).toString("base64url")),
      code_challenge_method: "S256",
      resource: urls.resource
    };

    for (const chosen of [[], [a.id, foreign.workspace.id]]) {
      assert.deepEqual(
        await decideAuthorization(owner.id, params, { approve: true, workspaces: chosen, access: "read-only" }),
        { ok: false, show: "workspace-not-found" }
      );
    }

    assert.equal((await listConnectedApps(owner.id)).length, 0);

    // Both kinds of scope survive the deletion of the workspace their own column names.
    for (const scope of ["chosen", "all"] as const) {
      const extra = await joinNewWorkspace(owner.id, `scope-del-${scope}`, "owner");
      const { accessToken, grantId } = await connectApp(
        owner.id,
        scope === "all" ? "all" : [extra.id, b.id],
        "read-only"
      );

      await prisma.oAuthGrant.update({ where: { id: grantId }, data: { workspaceId: extra.id } });
      await prisma.$transaction((tx) => deleteWorkspaceRows(tx, extra.id));

      const grant = await prisma.oAuthGrant.findUnique({ where: { id: grantId }, select: { workspaceId: true } });

      assert.ok(grant, `the ${scope} connection survives`);
      assert.notEqual(grant.workspaceId, extra.id);
      assert.equal(await mcpStatus(accessToken), 200);
    }
  });
});
