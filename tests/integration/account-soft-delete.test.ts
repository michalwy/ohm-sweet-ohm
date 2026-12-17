import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { after, describe, test } from "node:test";

import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";

import { POST as mcpPost } from "../../src/app/api/mcp/route";
import { ACCOUNT_RESTORE_DAYS } from "../../src/server/admin/accountDeletionPolicy";
import { purgeDeletedAccounts } from "../../src/server/admin/accountPurge";
import { attachUserAs, deleteUserAs, detachUserAs, restoreUserAs } from "../../src/server/admin/adminActionCore";
import { getAdminUser, listAdminUsers } from "../../src/server/admin/adminUsers";
import { getAdminWorkspace } from "../../src/server/admin/adminWorkspaces";
import { resolveTokenActor } from "../../src/server/api-tokens/apiTokenAccess";
import { auth } from "../../src/server/auth/auth";
import { prisma } from "../../src/server/db/prisma";
import { bearer, createApiTestWorkspace, createTestToken, uniqueSuffix } from "./apiFixtures";

/** Soft deletion of accounts, their restore and their purge after 30 days (#513, ADR 0040). */

const DAY_MS = 24 * 60 * 60 * 1000;
const endpoint = new URL("http://localhost/api/mcp");
const originalSignUp = process.env.OSO_AUTH_ALLOW_SIGN_UP;
const password = "correct-horse-battery";

after(() => {
  if (originalSignUp === undefined) {
    delete process.env.OSO_AUTH_ALLOW_SIGN_UP;
  } else {
    process.env.OSO_AUTH_ALLOW_SIGN_UP = originalSignUp;
  }
});

async function createAdmin() {
  const { workspace, owner } = await createApiTestWorkspace("soft-admin");

  await prisma.user.update({ where: { id: owner.id }, data: { isInstanceAdmin: true } });

  return { workspace, admin: owner };
}

async function addMember(workspaceId: string, userId: string, roleName: "owner" | "reader") {
  const role = await prisma.role.findFirstOrThrow({ where: { workspaceId, name: roleName } });

  await prisma.workspaceMember.create({ data: { userId, workspaceId, roles: { create: { roleId: role.id } } } });
}

/** An account with a password, signed up through Better Auth, so it can sign in. */
async function signUpAccount(label: string) {
  process.env.OSO_AUTH_ALLOW_SIGN_UP = "1";
  const email = `${label}-${randomBytes(4).toString("hex")}@example.test`;
  const { user } = await auth.api.signUpEmail({ body: { name: label, email, password } });

  return { id: user.id, email };
}

function signIn(email: string) {
  return auth.api.signInEmail({ body: { email, password } });
}

async function createGrant(userId: string, workspaceId: string) {
  const client = await prisma.oAuthClient.create({
    data: {
      clientId: `soft-delete-${uniqueSuffix()}`,
      tokenEndpointAuthMethod: "none",
      name: "Test client",
      redirectUris: ["https://example.test/callback"]
    }
  });

  return prisma.oAuthGrant.create({ data: { clientId: client.id, userId, workspaceId, access: "read-only" } });
}

async function connect(token: string) {
  const transport = new StreamableHTTPClientTransport(endpoint, {
    requestInit: { headers: bearer(token) },
    fetch: async (input, init) => mcpPost(new Request(input, init))
  });
  const client = new Client({ name: "oso-soft-delete-test", version: "1.0.0" });

  await client.connect(transport);

  return client;
}

describe("account soft deletion (#513)", () => {
  test("deleting signs the account out, removes its credentials, keeps the rest; restoring brings it back", async () => {
    const { admin } = await createAdmin();
    const account = await signUpAccount("soft-deleted");
    const { workspace } = await createApiTestWorkspace("soft-delete-member");
    await addMember(workspace.id, account.id, "reader");
    await signIn(account.email);
    const token = await createTestToken(account.id, workspace.id, { access: "read-only" });
    await createGrant(account.id, workspace.id);

    assert.ok(await prisma.session.count({ where: { userId: account.id } }));
    assert.ok(await resolveTokenActor(token.value));

    const before = Date.now();
    const deleted = await deleteUserAs(admin.id, account.id);

    assert.ok(deleted.ok, JSON.stringify(deleted));
    assert.equal(deleted.data.state, "deleted");
    assert.ok(deleted.data.deletedAt && deleted.data.deletedAt.getTime() >= before);
    assert.equal(deleted.data.purgeAt?.getTime(), deleted.data.deletedAt!.getTime() + ACCOUNT_RESTORE_DAYS * DAY_MS);
    assert.equal(await prisma.session.count({ where: { userId: account.id } }), 0);
    assert.equal(await prisma.apiToken.count({ where: { userId: account.id } }), 0);
    assert.equal(await prisma.oAuthGrant.count({ where: { userId: account.id } }), 0);
    assert.equal(await resolveTokenActor(token.value), null);
    // Everything else is kept.
    assert.equal(await prisma.workspaceMember.count({ where: { userId: account.id, workspaceId: workspace.id } }), 1);
    assert.equal((await getAdminWorkspace(workspace.id)).members.find((m) => m.userId === account.id)?.deleted, true);

    await assert.rejects(() => signIn(account.email));
    assert.equal(await prisma.session.count({ where: { userId: account.id } }), 0);
    assert.deepEqual(await deleteUserAs(admin.id, account.id), { ok: false, error: "user-already-deleted" });

    const restored = await restoreUserAs(admin.id, account.id);

    assert.ok(restored.ok, JSON.stringify(restored));
    assert.equal(restored.data.state, "active");
    assert.equal(restored.data.purgeAt, null);
    assert.deepEqual(
      restored.data.workspaces.map(({ id, roles }) => ({ id, roles })),
      [{ id: workspace.id, roles: ["reader"] }]
    );
    assert.ok((await signIn(account.email)).user);
    assert.deepEqual(await restoreUserAs(admin.id, account.id), { ok: false, error: "user-not-deleted" });
  });

  test("a deleted account's credentials left behind are refused anyway", async () => {
    const { workspace, owner } = await createApiTestWorkspace("soft-delete-stray-token");
    const token = await createTestToken(owner.id, workspace.id, { access: "read-only" });

    await prisma.user.update({ where: { id: owner.id }, data: { deletedAt: new Date() } });

    assert.equal(await resolveTokenActor(token.value), null);
  });

  test("a deleted account joins no workspace, administers none, and is listed by state", async () => {
    const { admin } = await createAdmin();
    const { workspace, owner } = await createApiTestWorkspace("soft-delete-attach");
    const other = await createApiTestWorkspace("soft-delete-other");
    const coOwner = other.owner;
    await addMember(workspace.id, coOwner.id, "owner");

    assert.ok((await deleteUserAs(admin.id, coOwner.id)).ok);

    const attach = await attachUserAs(admin.id, { workspaceId: workspace.id, userId: other.owner.id, roleNames: ["reader"] });
    assert.deepEqual(attach, { ok: false, error: "user-deleted" });
    // The only other administrator is deleted: the live owner cannot be taken out.
    assert.deepEqual(await detachUserAs(admin.id, { workspaceId: workspace.id, userId: owner.id }), {
      ok: false,
      error: "workspace-requires-admin"
    });

    const deletedIds = (await listAdminUsers("deleted")).map((user) => user.id);
    const activeIds = (await listAdminUsers("active")).map((user) => user.id);

    assert.ok(deletedIds.includes(coOwner.id));
    assert.ok(!activeIds.includes(coOwner.id));
    assert.ok(activeIds.includes(owner.id));
  });

  test("the purge removes accounts deleted 30 or more days ago, and a started purge cannot be restored", async () => {
    const { admin } = await createAdmin();
    const due = await createApiTestWorkspace("soft-delete-due");
    const shared = await createApiTestWorkspace("soft-delete-shared");
    await addMember(shared.workspace.id, due.owner.id, "owner");
    const recent = await createApiTestWorkspace("soft-delete-recent");
    const now = new Date();

    assert.ok((await deleteUserAs(admin.id, due.owner.id)).ok);
    assert.ok((await deleteUserAs(admin.id, recent.owner.id)).ok);
    await prisma.user.update({
      where: { id: due.owner.id },
      data: { deletedAt: new Date(now.getTime() - ACCOUNT_RESTORE_DAYS * DAY_MS - 1000) }
    });

    const purged = await purgeDeletedAccounts(now);

    assert.ok(purged.includes(due.owner.id));
    assert.ok(!purged.includes(recent.owner.id));
    assert.equal(await prisma.user.count({ where: { id: due.owner.id } }), 0);
    // Its own workspace (it was the only member) goes with it; the shared one stays.
    assert.equal(await prisma.workspace.count({ where: { id: due.workspace.id } }), 0);
    assert.equal(await prisma.workspace.count({ where: { id: shared.workspace.id } }), 1);
    assert.equal(await prisma.user.count({ where: { id: recent.owner.id } }), 1);
    assert.equal(await prisma.workspace.count({ where: { id: recent.workspace.id } }), 1);

    // A purge that has started (here: marked, as a crashed run would leave it) refuses a restore.
    await prisma.user.update({ where: { id: recent.owner.id }, data: { purgeStartedAt: now } });
    assert.equal((await getAdminUser(recent.owner.id)).state, "purging");
    assert.deepEqual(await restoreUserAs(admin.id, recent.owner.id), { ok: false, error: "user-purge-started" });
  });

  test("admin_delete_user deletes softly or permanently, and admin_restore_user restores, over MCP", async () => {
    const { workspace, admin } = await createAdmin();
    const soft = await createApiTestWorkspace("soft-delete-mcp");
    const hard = await createApiTestWorkspace("soft-delete-mcp-hard");
    const token = await createTestToken(admin.id, workspace.id, { access: "read-write" });
    const client = await connect(token.value);

    const deleted = await client.callTool({ name: "admin_delete_user", arguments: { userId: soft.owner.id } });
    assert.ok(!deleted.isError, JSON.stringify(deleted));
    const result = deleted.structuredContent as { userDeleted: boolean; deletedWorkspaces: unknown[]; purgeAt: string };
    assert.equal(result.userDeleted, false);
    assert.deepEqual(result.deletedWorkspaces, []);
    assert.ok(Date.parse(result.purgeAt) > Date.now());

    const listed = await client.callTool({ name: "admin_list_users", arguments: { state: "deleted" } });
    const users = (listed.structuredContent as { users: Array<{ id: string; state: string }> }).users;
    assert.equal(users.find((user) => user.id === soft.owner.id)?.state, "deleted");

    const restored = await client.callTool({ name: "admin_restore_user", arguments: { userId: soft.owner.id } });
    assert.ok(!restored.isError, JSON.stringify(restored));
    assert.equal((restored.structuredContent as { state: string }).state, "active");

    const again = await client.callTool({ name: "admin_restore_user", arguments: { userId: soft.owner.id } });
    assert.equal(again.isError, true);
    assert.match(JSON.stringify(again.content), /user-not-deleted/);

    const permanent = await client.callTool({
      name: "admin_delete_user",
      arguments: { userId: hard.owner.id, permanently: true }
    });
    assert.ok(!permanent.isError, JSON.stringify(permanent));
    assert.equal((permanent.structuredContent as { userDeleted: boolean }).userDeleted, true);
    assert.equal(await prisma.user.count({ where: { id: hard.owner.id } }), 0);
    await client.close();
  });
});
