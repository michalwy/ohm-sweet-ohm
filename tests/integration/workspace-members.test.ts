// Before any module that loads Next.js: server actions need its request scope (isolation/requestScope.ts).
import "./isolation/nextRuntime";

import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";

import { POST as mcpPost } from "../../src/app/api/mcp/route";
import { GET as listMembersRoute } from "../../src/app/api/v1/workspace/members/route";
import { DELETE as removeMemberRoute } from "../../src/app/api/v1/workspace/members/[userId]/route";
import { PUT as setRolesRoute } from "../../src/app/api/v1/workspace/members/[userId]/roles/route";
import { POST as inviteRoute } from "../../src/app/api/v1/workspace/invitations/route";
import { DELETE as cancelInvitationRoute } from "../../src/app/api/v1/workspace/invitations/[invitationId]/route";
import { auth } from "../../src/server/auth/auth";
import { signInWithPassword, signUpWithPassword } from "../../src/server/auth/actions";
import { canCreateAccount } from "../../src/server/auth/registration";
import {
  acceptInvitationLink,
  acceptWorkspaceInvitation,
  cancelWorkspaceInvitationAction,
  declineWorkspaceInvitation,
  getWorkspaceMembersForSettings,
  inviteMemberAction,
  removeWorkspaceMemberAction,
  setWorkspaceMemberRolesAction
} from "../../src/server/members/memberActions";
import { findInvitationByToken, listInvitationsForUser } from "../../src/server/members/workspaceInvitations";
import { listWorkspaceMembers } from "../../src/server/members/workspaceMembers";
import { PAGE_BUILD } from "../../src/lib/pageBuild";
import { bearer, createApiTestWorkspace, createTestToken, uniqueSuffix } from "./apiFixtures";
import { runInRequest } from "./isolation/requestScope";
import { prisma } from "./ownerPrisma";

/**
 * Workspace members and invitations (#58), local identity mode: the screen's actions, MCP and the
 * REST API over the same rules — `members:read` to list, `members:write` to change, administration
 * given or taken only by an administrator, the last administrator kept — and the invitation link.
 * External mode's half is in `external-identity.test.ts`.
 */

const endpoint = new URL("http://localhost/api/mcp");
const base = "http://localhost/api/v1";
const password = "correct horse battery staple";

type MembersList = {
  members: { userId: string; email: string; roles: string[]; administers: boolean; memberSince: string }[];
  invitations: { id: string; email: string; roles: string[]; invitedBy: string | null; invitedByOperator: boolean; expiresAt: string }[];
  roles: { name: string; administers: boolean }[];
};

type Invited = { invitation: { id: string; email: string; roles: string[] }; url: string | null };

async function connect(token: string) {
  const transport = new StreamableHTTPClientTransport(endpoint, {
    requestInit: { headers: bearer(token) },
    fetch: async (input, init) => mcpPost(new Request(input, init))
  });
  const client = new Client({ name: "oso-members-test", version: "1.0.0" });

  await client.connect(transport);

  return client;
}

type ToolResult = Awaited<ReturnType<Client["callTool"]>>;

function structured<T>(result: ToolResult): T {
  assert.notEqual(result.isError, true, JSON.stringify(result.content));
  return result.structuredContent as T;
}

function toolError(result: ToolResult) {
  assert.equal(result.isError, true, JSON.stringify(result.structuredContent));
  const content = (result.content ?? []) as Array<{ type: string; text?: string }>;

  return (JSON.parse(content[0]?.text ?? "{}") as { error?: { code?: string } }).error?.code;
}

function rest(path: string, method: string, token: string, body?: unknown) {
  return new Request(`${base}${path}`, {
    method,
    headers: { ...bearer(token), "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body)
  });
}

const noParams = { params: Promise.resolve({}) };
const userParams = (userId: string) => ({ params: Promise.resolve({ userId }) });
const invitationParams = (invitationId: string) => ({ params: Promise.resolve({ invitationId }) });

async function restError(response: Response) {
  return ((await response.json()) as { error: { code: string } }).error.code;
}

/** The redirect a server action ended with, as its path. */
async function redirectOf(run: () => Promise<unknown>): Promise<string> {
  try {
    await run();
  } catch (error) {
    const digest = (error as { digest?: unknown }).digest;

    if (typeof digest === "string" && digest.startsWith("NEXT_REDIRECT")) {
      return digest.split(";")[2];
    }

    throw error;
  }

  throw new Error("The action did not redirect.");
}

function form(values: Record<string, string>) {
  const data = new FormData();

  for (const [name, value] of Object.entries(values)) {
    data.set(name, value);
  }

  return data;
}

/** A person with a password and a session cookie. */
async function signedUp(label: string) {
  const previous = process.env.OSO_AUTH_ALLOW_SIGN_UP;
  process.env.OSO_AUTH_ALLOW_SIGN_UP = "1";
  const email = `members-${label}-${uniqueSuffix()}@example.test`;

  try {
    const { user } = await auth.api.signUpEmail({ body: { name: `Members ${label}`, email, password } });
    const signedIn = await auth.api.signInEmail({ body: { email, password }, returnHeaders: true });
    const cookie = (signedIn.headers.get("set-cookie") ?? "").split(";")[0];

    assert.ok(cookie.includes("session_token"), cookie);

    return { user, email, cookie };
  } finally {
    if (previous === undefined) {
      delete process.env.OSO_AUTH_ALLOW_SIGN_UP;
    } else {
      process.env.OSO_AUTH_ALLOW_SIGN_UP = previous;
    }
  }
}

async function addMember(workspaceId: string, userId: string, roleNames: string[]) {
  const roles = await prisma.role.findMany({ where: { workspaceId, name: { in: roleNames } }, select: { id: true } });

  await prisma.workspaceMember.create({
    data: { workspaceId, userId, roles: { create: roles.map(({ id }) => ({ roleId: id })) } }
  });
}

async function rolesOf(workspaceId: string, userId: string) {
  const member = await prisma.workspaceMember.findUnique({
    where: { workspaceId_userId: { workspaceId, userId } },
    select: { roles: { select: { role: { select: { name: true } } } } }
  });

  return member ? member.roles.map(({ role }) => role.name).sort() : null;
}

async function createPerson(label: string) {
  return prisma.user.create({ data: { email: `members-${label}-${uniqueSuffix()}@example.test`, name: `Person ${label}` } });
}

function tokenFromUrl(url: string | null) {
  assert.ok(url, "a link in local mode");
  const match = /\/join\/([A-Za-z0-9_-]{43})$/.exec(url);
  assert.ok(match, url);

  return match[1];
}

describe("workspace members over MCP (#58)", () => {
  test("an owner lists, invites, cancels, sets roles and removes", async () => {
    const { workspace, owner } = await createApiTestWorkspace("members-mcp");
    const { value } = await createTestToken(owner.id, workspace.id, { access: "read-write" });
    const client = await connect(value);
    const colleague = await createPerson("mcp-colleague");
    await addMember(workspace.id, colleague.id, ["reader"]);

    const listed = structured<MembersList>(await client.callTool({ name: "list_workspace_members", arguments: {} }));
    assert.deepEqual(listed.members.map((member) => member.userId).sort(), [owner.id, colleague.id].sort());
    assert.deepEqual(
      listed.roles.map((role) => [role.name, role.administers]),
      [["editor", false], ["owner", true], ["reader", false]]
    );
    assert.equal(listed.members.find((member) => member.userId === owner.id)?.administers, true);

    const invited = structured<Invited>(
      await client.callTool({
        name: "invite_workspace_member",
        arguments: { email: "  New.Person@Example.TEST ", roles: ["editor"] }
      })
    );
    assert.equal(invited.invitation.email, "new.person@example.test");
    assert.deepEqual(invited.invitation.roles, ["editor"]);
    const token = tokenFromUrl(invited.url);
    const stored = await prisma.workspaceInvitation.findUniqueOrThrow({ where: { id: invited.invitation.id } });
    assert.notEqual(stored.tokenHash, token, "only the token's hash is stored");
    assert.equal(stored.expiresAt.getTime() - stored.createdAt.getTime(), 7 * 24 * 60 * 60 * 1000);

    const again = await client.callTool({
      name: "invite_workspace_member",
      arguments: { email: "new.person@example.test", roles: ["reader"] }
    });
    assert.equal(toolError(again), "invitation-already-pending");
    assert.equal(
      toolError(await client.callTool({ name: "invite_workspace_member", arguments: { email: colleague.email, roles: ["reader"] } })),
      "already-member"
    );
    assert.equal(
      toolError(await client.callTool({ name: "invite_workspace_member", arguments: { email: "not an address", roles: ["reader"] } })),
      "invalid-email"
    );
    assert.equal(
      toolError(await client.callTool({ name: "invite_workspace_member", arguments: { email: "x@example.test", roles: ["nobody"] } })),
      "role-not-in-workspace"
    );

    const pending = structured<MembersList>(await client.callTool({ name: "list_workspace_members", arguments: {} }));
    assert.deepEqual(pending.invitations.map((invitation) => invitation.id), [invited.invitation.id]);

    structured(await client.callTool({ name: "cancel_workspace_invitation", arguments: { invitationId: invited.invitation.id } }));
    assert.equal(await findInvitationByToken(token), null, "a cancelled link is refused");
    assert.equal(
      toolError(await client.callTool({ name: "cancel_workspace_invitation", arguments: { invitationId: invited.invitation.id } })),
      "invitation-not-found"
    );
    // Made again after it was cancelled.
    structured(
      await client.callTool({ name: "invite_workspace_member", arguments: { email: "new.person@example.test", roles: ["reader"] } })
    );

    const promoted = structured<{ roles: string[]; administers: boolean }>(
      await client.callTool({ name: "set_workspace_member_roles", arguments: { userId: colleague.id, roles: ["editor", "reader"] } })
    );
    assert.deepEqual(promoted.roles, ["editor", "reader"]);
    assert.deepEqual(await rolesOf(workspace.id, colleague.id), ["editor", "reader"]);

    structured(await client.callTool({ name: "remove_workspace_member", arguments: { userId: colleague.id } }));
    assert.equal(await rolesOf(workspace.id, colleague.id), null);
    assert.equal(
      toolError(await client.callTool({ name: "remove_workspace_member", arguments: { userId: colleague.id } })),
      "member-not-found"
    );

    await client.close();
  });

  test("the last administrator can be neither removed nor demoted", async () => {
    const { workspace, owner } = await createApiTestWorkspace("members-last-mcp");
    const { value } = await createTestToken(owner.id, workspace.id, { access: "read-write" });
    const client = await connect(value);

    assert.equal(
      toolError(await client.callTool({ name: "remove_workspace_member", arguments: { userId: owner.id } })),
      "last-administrator"
    );
    assert.equal(
      toolError(await client.callTool({ name: "set_workspace_member_roles", arguments: { userId: owner.id, roles: ["editor"] } })),
      "last-administrator"
    );
    assert.deepEqual(await rolesOf(workspace.id, owner.id), ["owner"]);

    // With a second administrator, the first can step down.
    const second = await createPerson("mcp-second-admin");
    await addMember(workspace.id, second.id, ["owner"]);
    structured(await client.callTool({ name: "set_workspace_member_roles", arguments: { userId: owner.id, roles: ["editor"] } }));
    assert.deepEqual(await rolesOf(workspace.id, owner.id), ["editor"]);

    await client.close();
  });

  test("a read-only connection lists but changes nothing", async () => {
    const { workspace, owner } = await createApiTestWorkspace("members-ro-mcp");
    const { value } = await createTestToken(owner.id, workspace.id, { access: "read-only" });
    const client = await connect(value);

    structured(await client.callTool({ name: "list_workspace_members", arguments: {} }));
    assert.equal(
      toolError(await client.callTool({ name: "invite_workspace_member", arguments: { email: "ro@example.test", roles: ["reader"] } })),
      "permission-denied"
    );
    assert.equal(
      toolError(await client.callTool({ name: "set_workspace_member_roles", arguments: { userId: owner.id, roles: ["reader"] } })),
      "permission-denied"
    );
    assert.equal(
      toolError(await client.callTool({ name: "remove_workspace_member", arguments: { userId: owner.id } })),
      "permission-denied"
    );
    assert.equal(await prisma.workspaceInvitation.count({ where: { workspaceId: workspace.id } }), 0);

    await client.close();
  });
});

describe("workspace members over the REST API (#58)", () => {
  test("an owner lists, invites, cancels, sets roles and removes; a reader can do none of it", async () => {
    const { workspace, owner } = await createApiTestWorkspace("members-rest");
    const ownerToken = (await createTestToken(owner.id, workspace.id, { access: "read-write" })).value;
    const reader = await createPerson("rest-reader");
    await addMember(workspace.id, reader.id, ["reader"]);
    const readerToken = (await createTestToken(reader.id, workspace.id, { access: "read-write" })).value;

    const listed = await listMembersRoute(rest("/workspace/members", "GET", ownerToken), noParams);
    assert.equal(listed.status, 200);
    assert.equal(((await listed.json()) as MembersList).members.length, 2);

    // The reader holds members:read, so they see the list, and nothing more.
    assert.equal((await listMembersRoute(rest("/workspace/members", "GET", readerToken), noParams)).status, 200);
    const refusedInvite = await inviteRoute(
      rest("/workspace/invitations", "POST", readerToken, { email: "rest@example.test", roles: ["reader"] }),
      noParams
    );
    assert.equal(refusedInvite.status, 403);
    assert.equal(await restError(refusedInvite), "permission-denied");

    const invitedResponse = await inviteRoute(
      rest("/workspace/invitations", "POST", ownerToken, { email: "rest@example.test", roles: ["reader"] }),
      noParams
    );
    assert.equal(invitedResponse.status, 200);
    const invited = (await invitedResponse.json()) as Invited;
    tokenFromUrl(invited.url);

    assert.equal(
      (await cancelInvitationRoute(rest(`/workspace/invitations/${invited.invitation.id}`, "DELETE", readerToken), invitationParams(invited.invitation.id))).status,
      403
    );
    assert.equal(
      (await cancelInvitationRoute(rest(`/workspace/invitations/${invited.invitation.id}`, "DELETE", ownerToken), invitationParams(invited.invitation.id))).status,
      200
    );

    assert.equal(
      (await setRolesRoute(rest(`/workspace/members/${owner.id}/roles`, "PUT", readerToken, { roles: ["reader"] }), userParams(owner.id))).status,
      403
    );
    const demoteLast = await setRolesRoute(
      rest(`/workspace/members/${owner.id}/roles`, "PUT", ownerToken, { roles: ["reader"] }),
      userParams(owner.id)
    );
    assert.equal(demoteLast.status, 409);
    assert.equal(await restError(demoteLast), "last-administrator");
    const removeLast = await removeMemberRoute(rest(`/workspace/members/${owner.id}`, "DELETE", ownerToken), userParams(owner.id));
    assert.equal(removeLast.status, 409);
    assert.equal(await restError(removeLast), "last-administrator");

    const setReader = await setRolesRoute(
      rest(`/workspace/members/${reader.id}/roles`, "PUT", ownerToken, { roles: ["editor"] }),
      userParams(reader.id)
    );
    assert.equal(setReader.status, 200);
    assert.deepEqual(((await setReader.json()) as { roles: string[] }).roles, ["editor"]);

    assert.equal((await removeMemberRoute(rest(`/workspace/members/${owner.id}`, "DELETE", readerToken), userParams(owner.id))).status, 403);
    assert.equal(
      (await removeMemberRoute(rest(`/workspace/members/${reader.id}`, "DELETE", ownerToken), userParams(reader.id))).status,
      200
    );
    assert.equal(await rolesOf(workspace.id, reader.id), null);

    // Removed: the next request is refused, as for a workspace that does not exist.
    const afterRemoval = await listMembersRoute(rest("/workspace/members", "GET", readerToken), noParams);
    assert.equal(afterRemoval.status, 404);
    assert.equal(await restError(afterRemoval), "workspace-not-found");
    assert.deepEqual(await rolesOf(workspace.id, owner.id), ["owner"]);
  });

  test("someone who manages members without administering gives and takes no administration", async () => {
    const { workspace, owner } = await createApiTestWorkspace("members-editor");
    const editor = await createPerson("rest-editor");
    await addMember(workspace.id, editor.id, ["editor"]);
    const colleague = await createPerson("rest-editor-colleague");
    await addMember(workspace.id, colleague.id, ["reader"]);
    const editorToken = (await createTestToken(editor.id, workspace.id, { access: "read-write" })).value;

    const inviteOwner = await inviteRoute(
      rest("/workspace/invitations", "POST", editorToken, { email: "would-be-owner@example.test", roles: ["owner"] }),
      noParams
    );
    assert.equal(inviteOwner.status, 403);
    assert.equal(await restError(inviteOwner), "workspace-requires-admin");

    for (const [userId, roles] of [
      [editor.id, ["owner"]],
      [colleague.id, ["owner"]],
      [owner.id, ["editor"]],
      [owner.id, ["owner", "editor"]]
    ] as const) {
      const response = await setRolesRoute(
        rest(`/workspace/members/${userId}/roles`, "PUT", editorToken, { roles }),
        userParams(userId)
      );
      assert.equal(response.status, 403, `${userId} ${roles.join(",")}`);
      assert.equal(await restError(response), "workspace-requires-admin");
    }

    const removeOwner = await removeMemberRoute(rest(`/workspace/members/${owner.id}`, "DELETE", editorToken), userParams(owner.id));
    assert.equal(removeOwner.status, 403);
    assert.deepEqual(await rolesOf(workspace.id, owner.id), ["owner"]);
    assert.deepEqual(await rolesOf(workspace.id, editor.id), ["editor"]);

    // What is not administration they may do.
    assert.equal(
      (await inviteRoute(rest("/workspace/invitations", "POST", editorToken, { email: "helper@example.test", roles: ["reader"] }), noParams)).status,
      200
    );
    assert.equal(
      (await setRolesRoute(rest(`/workspace/members/${colleague.id}/roles`, "PUT", editorToken, { roles: ["editor"] }), userParams(colleague.id))).status,
      200
    );
    assert.equal(
      (await removeMemberRoute(rest(`/workspace/members/${colleague.id}`, "DELETE", editorToken), userParams(colleague.id))).status,
      200
    );
  });
});

describe("workspace members on the screen (#58)", () => {
  test("an owner invites, cancels, sets roles and removes; a reader can do none of it", async () => {
    const owner = await signedUp("screen-owner");
    const reader = await signedUp("screen-reader");
    const { workspace, owner: fixtureOwner } = await createApiTestWorkspace("members-screen");
    // The signed-up owner is the workspace's only administrator.
    await prisma.workspaceMember.delete({ where: { workspaceId_userId: { workspaceId: workspace.id, userId: fixtureOwner.id } } });
    await addMember(workspace.id, owner.user.id, ["owner"]);
    await addMember(workspace.id, reader.user.id, ["reader"]);
    const workspaceSlug = workspace.slug;
    const asOwner = <T>(run: () => Promise<T>) => runInRequest(owner.cookie, run);
    const asReader = <T>(run: () => Promise<T>) => runInRequest(reader.cookie, run);

    const listed = await asReader(() => getWorkspaceMembersForSettings({ workspaceSlug }));
    assert.ok(listed.ok);

    const denied = { ok: false, error: "workspace-permission-denied" };
    assert.deepEqual(
      await asReader(() => inviteMemberAction({ workspaceSlug, email: "screen@example.test", roles: ["reader"], pageBuild: PAGE_BUILD })),
      denied
    );
    assert.deepEqual(await asReader(() => setWorkspaceMemberRolesAction({ workspaceSlug, userId: reader.user.id, roles: ["owner"] })), denied);
    assert.deepEqual(await asReader(() => removeWorkspaceMemberAction({ workspaceSlug, userId: owner.user.id })), denied);

    const invited = await asOwner(() => inviteMemberAction({ workspaceSlug, email: "screen@example.test", roles: ["reader"], pageBuild: PAGE_BUILD }));
    assert.ok(invited.ok);
    tokenFromUrl(invited.data.url);
    const invitation = await prisma.workspaceInvitation.findFirstOrThrow({ where: { workspaceId: workspace.id } });
    assert.deepEqual(await asReader(() => cancelWorkspaceInvitationAction({ workspaceSlug, invitationId: invitation.id })), denied);
    assert.deepEqual(await asOwner(() => cancelWorkspaceInvitationAction({ workspaceSlug, invitationId: invitation.id })), {
      ok: true,
      data: null
    });

    assert.deepEqual(await asOwner(() => setWorkspaceMemberRolesAction({ workspaceSlug, userId: owner.user.id, roles: ["reader"] })), {
      ok: false,
      error: "last-administrator"
    });
    assert.deepEqual(await asOwner(() => removeWorkspaceMemberAction({ workspaceSlug, userId: owner.user.id })), {
      ok: false,
      error: "last-administrator"
    });
    assert.ok((await asOwner(() => setWorkspaceMemberRolesAction({ workspaceSlug, userId: reader.user.id, roles: ["editor"] }))).ok);
    assert.deepEqual(await rolesOf(workspace.id, reader.user.id), ["editor"]);
    assert.ok((await asOwner(() => removeWorkspaceMemberAction({ workspaceSlug, userId: reader.user.id }))).ok);

    // Removed: the next request finds no workspace.
    assert.deepEqual(await asReader(() => getWorkspaceMembersForSettings({ workspaceSlug })), {
      ok: false,
      error: "workspace-not-found"
    });
  });
});

describe("invitation links in local identity mode (#58)", () => {
  async function invite(email: string, roles: string[]) {
    const { workspace, owner } = await createApiTestWorkspace("members-link");
    const { value } = await createTestToken(owner.id, workspace.id, { access: "read-write" });
    const response = await inviteRoute(rest("/workspace/invitations", "POST", value, { email, roles }), noParams);
    assert.equal(response.status, 200);
    const invited = (await response.json()) as Invited;

    return { workspace, owner, invited, token: tokenFromUrl(invited.url) };
  }

  test("a new person registers through the link with registration closed, and joins; the link then is used", async () => {
    const email = `members-newcomer-${uniqueSuffix()}@example.test`;
    const { workspace, token } = await invite(email, ["editor"]);
    const previous = process.env.OSO_AUTH_ALLOW_SIGN_UP;
    delete process.env.OSO_AUTH_ALLOW_SIGN_UP;

    try {
      // Registration is closed unless another file has opened it at run time just now.
      const runtimeSetting = await prisma.instanceSettings.findFirst({ select: { registrationOpen: true } });

      if (runtimeSetting?.registrationOpen == null) {
        assert.equal(await canCreateAccount(), false, "registration is closed");
        await assert.rejects(() =>
          auth.api.signUpEmail({ body: { name: "Closed", email: `members-closed-${uniqueSuffix()}@example.test`, password } })
        );
      }

      const location = await redirectOf(() =>
        runInRequest("", () => signUpWithPassword(form({ join: token, name: "Newcomer", email, password })))
      );
      assert.equal(location, `/w/${workspace.slug}/parts`);
    } finally {
      if (previous === undefined) {
        delete process.env.OSO_AUTH_ALLOW_SIGN_UP;
      } else {
        process.env.OSO_AUTH_ALLOW_SIGN_UP = previous;
      }
    }

    const user = await prisma.user.findUniqueOrThrow({ where: { email } });
    assert.deepEqual(await rolesOf(workspace.id, user.id), ["editor"]);
    const invitation = await prisma.workspaceInvitation.findFirstOrThrow({ where: { workspaceId: workspace.id } });
    assert.equal(invitation.acceptedByUserId, user.id);
    assert.equal(await findInvitationByToken(token), null);

    // Used: a second registration through it is refused and creates nothing.
    const secondEmail = `members-second-${uniqueSuffix()}@example.test`;
    const refused = await redirectOf(() =>
      runInRequest("", () => signUpWithPassword(form({ join: token, name: "Second", email: secondEmail, password })))
    );
    assert.match(refused, /^\/sign-up\?error=invitation-invalid/);
    assert.equal(await prisma.user.count({ where: { email: secondEmail } }), 0);
  });

  test("a failed registration gives the link back", async () => {
    const taken = await createPerson("taken");
    const { token } = await invite(`members-taken-${uniqueSuffix()}@example.test`, ["reader"]);
    const location = await redirectOf(() =>
      runInRequest("", () => signUpWithPassword(form({ join: token, name: "Taken", email: taken.email, password })))
    );

    assert.match(location, /^\/sign-up\?error=email-taken/);
    assert.ok(await findInvitationByToken(token), "still usable");
  });

  test("an existing account signs in through the link and joins; any account may use it, once", async () => {
    const person = await signedUp("link-existing");
    const { workspace, token } = await invite(`someone-else-${uniqueSuffix()}@example.test`, ["reader"]);

    const signIn = await redirectOf(() =>
      runInRequest("", () => signInWithPassword(form({ email: person.email, password, next: `/join/${token}` })))
    );
    assert.equal(signIn, `/join/${token}`);

    const joined = await redirectOf(() => runInRequest(person.cookie, () => acceptInvitationLink(form({ token }))));
    assert.equal(joined, `/w/${workspace.slug}/parts`);
    assert.deepEqual(await rolesOf(workspace.id, person.user.id), ["reader"]);

    const other = await signedUp("link-late");
    const used = await redirectOf(() => runInRequest(other.cookie, () => acceptInvitationLink(form({ token }))));
    assert.equal(used, `/join/${token}?error=invitation-not-found`);
    assert.equal(await rolesOf(workspace.id, other.user.id), null);
  });

  test("an expired link is refused", async () => {
    const person = await signedUp("link-expired");
    const { workspace, invited, token } = await invite(`expired-${uniqueSuffix()}@example.test`, ["reader"]);
    await prisma.workspaceInvitation.update({ where: { id: invited.invitation.id }, data: { expiresAt: new Date(Date.now() - 1000) } });

    assert.equal(await findInvitationByToken(token), null);
    const refused = await redirectOf(() => runInRequest(person.cookie, () => acceptInvitationLink(form({ token }))));
    assert.equal(refused, `/join/${token}?error=invitation-not-found`);
    assert.equal(await rolesOf(workspace.id, person.user.id), null);
  });

  test("an account sees invitations to its email on the workspace picker, and accepts or declines them", async () => {
    const person = await signedUp("picker");
    const first = await invite(person.email.toUpperCase(), ["editor"]);
    const second = await invite(person.email, ["reader"]);
    await invite(`not-${person.email}`, ["reader"]);

    const offered = await listInvitationsForUser(person.user.id);
    assert.deepEqual(
      offered.map((invitation) => invitation.workspaceName).sort(),
      [first.workspace.name, second.workspace.name].sort()
    );

    const accepted = await redirectOf(() =>
      runInRequest(person.cookie, () => acceptWorkspaceInvitation(form({ invitationId: first.invited.invitation.id })))
    );
    assert.equal(accepted, `/w/${first.workspace.slug}/parts`);
    assert.deepEqual(await rolesOf(first.workspace.id, person.user.id), ["editor"]);

    const declined = await redirectOf(() =>
      runInRequest(person.cookie, () => declineWorkspaceInvitation(form({ invitationId: second.invited.invitation.id })))
    );
    assert.equal(declined, "/workspaces?notice=invitation-declined");
    assert.equal(await rolesOf(second.workspace.id, person.user.id), null);
    assert.deepEqual(await listInvitationsForUser(person.user.id), []);
    assert.equal(await findInvitationByToken(second.token), null, "a declined link is used up");

    // Another account cannot answer an invitation addressed to someone else.
    const stranger = await signedUp("picker-stranger");
    const third = await invite(person.email, ["reader"]);
    const refused = await redirectOf(() =>
      runInRequest(stranger.cookie, () => acceptWorkspaceInvitation(form({ invitationId: third.invited.invitation.id })))
    );
    assert.equal(refused, "/workspaces?invitationError=invitation-not-found");
    assert.equal(await rolesOf(third.workspace.id, stranger.user.id), null);
  });

  test("an invitation the operator made is shown as theirs, and is accepted like any other (#685)", async () => {
    const person = await signedUp("operator-invited");
    const byMember = await invite(person.email, ["reader"]);
    // As the operator leaves it in the database: no member, no link.
    const { workspace: byOperator } = await createApiTestWorkspace("operator-invited");
    const role = await prisma.role.findFirstOrThrow({ where: { workspaceId: byOperator.id, name: "editor" } });
    const made = await prisma.workspaceInvitation.create({
      data: {
        workspaceId: byOperator.id,
        email: person.email,
        createdByOperator: true,
        expiresAt: new Date(Date.now() + 60_000),
        roles: { create: { roleId: role.id } }
      }
    });

    const inviterOf = async (workspaceId: string) => {
      const [invitation] = (await listWorkspaceMembers(workspaceId)).invitations;
      return [invitation.invitedBy, invitation.invitedByOperator];
    };
    const offered = await listInvitationsForUser(person.user.id);
    const offeredBy = (workspaceId: string) => {
      const found = offered.find((invitation) => invitation.workspaceId === workspaceId);
      return [found?.invitedBy, found?.invitedByOperator];
    };

    assert.deepEqual(await inviterOf(byOperator.id), [null, true]);
    assert.deepEqual(offeredBy(byOperator.id), [null, true]);
    assert.equal((await inviterOf(byMember.workspace.id))[1], false);
    assert.equal(offeredBy(byMember.workspace.id)[1], false);

    // An inviter whose account is gone is not the operator.
    await prisma.workspaceInvitation.update({
      where: { id: byMember.invited.invitation.id },
      data: { createdByUserId: null }
    });
    assert.deepEqual(await inviterOf(byMember.workspace.id), [null, false]);

    const accepted = await redirectOf(() =>
      runInRequest(person.cookie, () => acceptWorkspaceInvitation(form({ invitationId: made.id })))
    );
    assert.equal(accepted, `/w/${byOperator.slug}/parts`);
    assert.deepEqual(await rolesOf(byOperator.id, person.user.id), ["editor"]);
  });
});
