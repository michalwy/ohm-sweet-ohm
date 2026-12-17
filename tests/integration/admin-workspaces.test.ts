import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";

import { POST as mcpPost } from "../../src/app/api/mcp/route";
import {
  archiveWorkspaceAs,
  attachUserAs,
  deleteWorkspaceAs,
  detachUserAs,
  restoreWorkspaceAs,
  setMemberRolesAs
} from "../../src/server/admin/adminActionCore";
import { getAdminWorkspace, listAdminWorkspaces, listAttachableWorkspaces } from "../../src/server/admin/adminWorkspaces";
import { prisma } from "../../src/server/db/prisma";
import { bearer, createApiTestWorkspace, createTestToken, uniqueSuffix } from "./apiFixtures";

/** The admin panel's workspaces (#437) and memberships (#438), and their MCP tools. */

const endpoint = new URL("http://localhost/api/mcp");

async function connect(token: string) {
  const transport = new StreamableHTTPClientTransport(endpoint, {
    requestInit: { headers: bearer(token) },
    fetch: async (input, init) => mcpPost(new Request(input, init))
  });
  const client = new Client({ name: "oso-admin-workspaces-test", version: "1.0.0" });

  await client.connect(transport);

  return client;
}

async function createAdmin() {
  const { workspace, owner } = await createApiTestWorkspace("adminws");

  await prisma.user.update({ where: { id: owner.id }, data: { isInstanceAdmin: true } });

  return { adminWorkspace: workspace, admin: owner };
}

async function createUser(label: string) {
  return prisma.user.create({
    data: { email: `adminws-${label}-${uniqueSuffix()}@ohmsweetohm.local`, name: label }
  });
}

function structured<T>(result: Awaited<ReturnType<Client["callTool"]>>): T {
  assert.notEqual(result.isError, true, JSON.stringify(result.content));
  return result.structuredContent as T;
}

/** Records the workspaces whose deletion was "scheduled", instead of starting a queue. */
function recordingScheduler() {
  const scheduled: string[] = [];

  return {
    scheduled,
    schedule: async (workspaceId: string) => {
      scheduled.push(workspaceId);
      await prisma.workspace.update({ where: { id: workspaceId }, data: { deletionScheduledAt: new Date() } });
    }
  };
}

describe("admin workspaces (#437)", () => {
  test("a non-administrator's workspace and membership actions are refused and change nothing", async () => {
    // Flag an administrator first: while none is flagged, the oldest account is one (#444).
    await createAdmin();
    const { owner } = await createApiTestWorkspace("adminws-denied");
    const { workspace } = await createApiTestWorkspace("adminws-victim");
    const stranger = await createUser("stranger");
    const denied = { ok: false, error: "not-instance-admin" };

    assert.deepEqual(await archiveWorkspaceAs(owner.id, workspace.id), denied);
    assert.deepEqual(await restoreWorkspaceAs(owner.id, workspace.id), denied);
    assert.deepEqual(await deleteWorkspaceAs(null, workspace.id, workspace.slug), denied);
    assert.deepEqual(
      await attachUserAs(owner.id, { workspaceId: workspace.id, userId: stranger.id, roleNames: ["owner"] }),
      denied
    );
    assert.deepEqual(await detachUserAs(owner.id, { workspaceId: workspace.id, userId: owner.id }), denied);
    assert.deepEqual(
      await setMemberRolesAs(owner.id, { workspaceId: workspace.id, userId: owner.id, roleNames: ["reader"] }),
      denied
    );

    const after = await prisma.workspace.findUniqueOrThrow({ where: { id: workspace.id } });
    assert.equal(after.archivedAt, null);
    assert.equal(await prisma.workspaceMember.count({ where: { userId: stranger.id } }), 0);
  });

  test("lists every workspace with its state, members and storage, filtered", async () => {
    const { workspace: active } = await createApiTestWorkspace("adminws-list-a");
    const { workspace: archived } = await createApiTestWorkspace("adminws-list-b");
    await prisma.workspace.update({ where: { id: archived.id }, data: { archivedAt: new Date() } });

    const all = await listAdminWorkspaces("all");
    const activeOnly = await listAdminWorkspaces("active");
    const archivedOnly = await listAdminWorkspaces("archived");

    const listedActive = all.find((workspace) => workspace.id === active.id);
    const listedArchived = all.find((workspace) => workspace.id === archived.id);
    assert.equal(listedActive?.state, "active");
    assert.equal(listedActive?.memberCount, 1);
    assert.ok((listedActive?.bytes ?? 0) > 0);
    assert.equal(listedArchived?.state, "archived");
    assert.ok(listedArchived?.deletionDueAt && listedArchived.deletionDueAt > new Date());
    assert.ok(activeOnly.some((workspace) => workspace.id === active.id));
    assert.ok(!activeOnly.some((workspace) => workspace.id === archived.id));
    assert.ok(archivedOnly.some((workspace) => workspace.id === archived.id));
    assert.ok(!archivedOnly.some((workspace) => workspace.id === active.id));
  });

  test("archive, restore and permanent deletion follow the workspace lifecycle", async () => {
    const { admin } = await createAdmin();
    const { workspace, owner } = await createApiTestWorkspace("adminws-life");
    const { scheduled, schedule } = recordingScheduler();

    assert.deepEqual(await deleteWorkspaceAs(admin.id, workspace.id, workspace.slug, schedule), {
      ok: false,
      error: "workspace-not-archived"
    });
    assert.deepEqual(await restoreWorkspaceAs(admin.id, workspace.id), { ok: false, error: "workspace-not-archived" });

    const archived = await archiveWorkspaceAs(admin.id, workspace.id);
    assert.equal(archived.ok && archived.data.state, "archived");
    assert.deepEqual(await archiveWorkspaceAs(admin.id, workspace.id), {
      ok: false,
      error: "workspace-already-archived"
    });

    const restored = await restoreWorkspaceAs(admin.id, workspace.id);
    assert.equal(restored.ok && restored.data.state, "active");
    assert.equal(restored.ok && restored.data.members[0]?.userId, owner.id);

    await archiveWorkspaceAs(admin.id, workspace.id);
    assert.deepEqual(await deleteWorkspaceAs(admin.id, workspace.id, "not-the-slug", schedule), {
      ok: false,
      error: "confirmation-mismatch"
    });
    assert.deepEqual(scheduled, []);

    const deleting = await deleteWorkspaceAs(admin.id, workspace.id, workspace.slug, schedule);
    assert.equal(deleting.ok && deleting.data.state, "deleting");
    assert.deepEqual(scheduled, [workspace.id]);
    assert.deepEqual(await restoreWorkspaceAs(admin.id, workspace.id), {
      ok: false,
      error: "workspace-deletion-scheduled"
    });
    assert.deepEqual(await deleteWorkspaceAs(admin.id, workspace.id, workspace.slug, schedule), {
      ok: false,
      error: "workspace-deletion-scheduled"
    });
    assert.deepEqual(await archiveWorkspaceAs(admin.id, "no-such-workspace"), {
      ok: false,
      error: "workspace-not-found"
    });
  });
});

describe("admin memberships (#438)", () => {
  test("attach by email or id, change roles and detach, with the refusals", async () => {
    const { admin } = await createAdmin();
    const { workspace, owner } = await createApiTestWorkspace("adminws-members");
    const helper = await createUser("helper");
    const other = await createUser("other");

    assert.ok((await listAttachableWorkspaces(helper.id)).some((candidate) => candidate.id === workspace.id));

    const attached = await attachUserAs(admin.id, {
      workspaceId: workspace.id,
      email: helper.email.toUpperCase(),
      roleNames: ["reader"]
    });
    assert.equal(attached.ok, true);
    const member = attached.ok ? attached.data.members.find((entry) => entry.userId === helper.id) : undefined;
    assert.deepEqual(member?.roles, ["reader"]);
    assert.equal(member?.administers, false);
    assert.ok(!(await listAttachableWorkspaces(helper.id)).some((candidate) => candidate.id === workspace.id));

    assert.deepEqual(
      await attachUserAs(admin.id, { workspaceId: workspace.id, userId: helper.id, roleNames: ["reader"] }),
      { ok: false, error: "already-member" }
    );
    assert.deepEqual(
      await attachUserAs(admin.id, { workspaceId: workspace.id, email: "nobody@ohmsweetohm.local", roleNames: ["owner"] }),
      { ok: false, error: "user-not-found" }
    );
    assert.deepEqual(
      await attachUserAs(admin.id, { workspaceId: workspace.id, userId: other.id, roleNames: ["no-such-role"] }),
      { ok: false, error: "role-not-in-workspace" }
    );
    assert.deepEqual(await attachUserAs(admin.id, { workspaceId: workspace.id, userId: other.id, roleNames: [] }), {
      ok: false,
      error: "member-requires-role"
    });

    // The only owner cannot be detached or demoted …
    assert.deepEqual(await detachUserAs(admin.id, { workspaceId: workspace.id, userId: owner.id }), {
      ok: false,
      error: "workspace-requires-admin"
    });
    assert.deepEqual(
      await setMemberRolesAs(admin.id, { workspaceId: workspace.id, userId: owner.id, roleNames: ["reader"] }),
      { ok: false, error: "workspace-requires-admin" }
    );

    // … until another member owns the workspace.
    const promoted = await setMemberRolesAs(admin.id, {
      workspaceId: workspace.id,
      userId: helper.id,
      roleNames: ["owner"]
    });
    assert.equal(promoted.ok && promoted.data.members.find((entry) => entry.userId === helper.id)?.administers, true);

    const detached = await detachUserAs(admin.id, { workspaceId: workspace.id, userId: owner.id });
    assert.equal(detached.ok, true);
    assert.deepEqual(
      detached.ok ? detached.data.members.map((entry) => entry.userId) : [],
      [helper.id]
    );
    assert.deepEqual(await detachUserAs(admin.id, { workspaceId: workspace.id, userId: owner.id }), {
      ok: false,
      error: "not-member"
    });
    assert.deepEqual(await detachUserAs(admin.id, { workspaceId: workspace.id, userId: helper.id }), {
      ok: false,
      error: "workspace-requires-admin"
    });

    await prisma.workspace.update({ where: { id: workspace.id }, data: { archivedAt: new Date() } });
    assert.deepEqual(
      await attachUserAs(admin.id, { workspaceId: workspace.id, userId: other.id, roleNames: ["owner"] }),
      { ok: false, error: "workspace-archived" }
    );
    assert.deepEqual(
      await setMemberRolesAs(admin.id, { workspaceId: workspace.id, userId: helper.id, roleNames: ["editor"] }),
      { ok: false, error: "workspace-archived" }
    );
    assert.ok(!(await listAttachableWorkspaces(other.id)).some((candidate) => candidate.id === workspace.id));
  });

  test("the MCP tools list, read, attach and detach; a read-only token cannot change anything", async () => {
    const { admin, adminWorkspace } = await createAdmin();
    const { workspace } = await createApiTestWorkspace("adminws-mcp");
    const helper = await createUser("mcp-helper");
    const readWrite = await createTestToken(admin.id, adminWorkspace.id, { access: "read-write" });
    const client = await connect(readWrite.value);

    const { tools } = await client.listTools();
    const names = tools.map((tool) => tool.name);
    for (const name of [
      "admin_list_workspaces",
      "admin_get_workspace",
      "admin_archive_workspace",
      "admin_restore_workspace",
      "admin_delete_workspace",
      "admin_attach_user",
      "admin_set_member_roles",
      "admin_detach_user"
    ]) {
      assert.ok(names.includes(name), name);
    }

    const listed = structured<{ workspaces: { id: string; state: string }[] }>(
      await client.callTool({ name: "admin_list_workspaces", arguments: { state: "active" } })
    );
    assert.ok(listed.workspaces.some((entry) => entry.id === workspace.id));

    const attached = structured<{ members: { userId: string; roles: string[] }[]; roles: string[] }>(
      await client.callTool({
        name: "admin_attach_user",
        arguments: { workspaceId: workspace.id, userId: helper.id, roleNames: ["editor"] }
      })
    );
    assert.deepEqual(attached.members.find((entry) => entry.userId === helper.id)?.roles, ["editor"]);
    assert.ok(attached.roles.includes("owner"));

    const fetched = structured<{ members: { userId: string }[] }>(
      await client.callTool({ name: "admin_get_workspace", arguments: { workspaceId: workspace.id } })
    );
    assert.equal(fetched.members.length, 2);

    structured(
      await client.callTool({ name: "admin_detach_user", arguments: { workspaceId: workspace.id, userId: helper.id } })
    );
    assert.equal((await getAdminWorkspace(workspace.id)).members.length, 1);

    const mismatch = await client.callTool({
      name: "admin_delete_workspace",
      arguments: { workspaceId: workspace.id, confirmSlug: "wrong" }
    });
    assert.equal(mismatch.isError, true);

    const archived = structured<{ state: string }>(
      await client.callTool({ name: "admin_archive_workspace", arguments: { workspaceId: workspace.id } })
    );
    assert.equal(archived.state, "archived");
    await client.close();

    const readOnly = await createTestToken(admin.id, adminWorkspace.id, { access: "read-only" });
    const readOnlyClient = await connect(readOnly.value);
    const refused = await readOnlyClient.callTool({
      name: "admin_restore_workspace",
      arguments: { workspaceId: workspace.id }
    });
    assert.equal(refused.isError, true);
    assert.match(JSON.stringify(refused.content), /permission-denied/);
    await readOnlyClient.close();

    assert.notEqual((await prisma.workspace.findUniqueOrThrow({ where: { id: workspace.id } })).archivedAt, null);
  });
});
