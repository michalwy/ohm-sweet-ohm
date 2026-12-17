import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { describe, test } from "node:test";

import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";

import { POST as mcpPost } from "../../src/app/api/mcp/route";
import { createInvitationAs, revokeInvitationAs } from "../../src/server/admin/adminActionCore";
import { auth } from "../../src/server/auth/auth";
import {
  claimSignUpInvitation,
  hasClaimedInvitation,
  isSignUpInvitationUsable,
  listUsableSignUpInvitations,
  recordSignUpInvitationUse,
  releaseSignUpInvitation,
  runWithInvitation
} from "../../src/server/auth/signUpInvitations";
import { prisma } from "../../src/server/db/prisma";
import { bearer, createApiTestWorkspace, createTestToken } from "./apiFixtures";

/** Sign-up invitations (#439). */

const endpoint = new URL("http://localhost/api/mcp");
const suffix = randomBytes(4).toString("hex");

async function createAdmin() {
  const { workspace, owner } = await createApiTestWorkspace("admininv");

  await prisma.user.update({ where: { id: owner.id }, data: { isInstanceAdmin: true } });

  return { adminWorkspace: workspace, admin: owner };
}

function tokenOf(url: string) {
  const token = new URL(url).searchParams.get("invitation");
  assert.ok(token);
  return token;
}

describe("sign-up invitations (#439)", () => {
  test("only an administrator creates or revokes one", async () => {
    // Flag an administrator first: while none is flagged, the oldest account is one (#444).
    await createAdmin();
    const { owner } = await createApiTestWorkspace("admininv-denied");

    assert.deepEqual(await createInvitationAs(owner.id, "x"), { ok: false, error: "not-instance-admin" });
    assert.deepEqual(await createInvitationAs(null, null), { ok: false, error: "not-instance-admin" });
    assert.deepEqual(await revokeInvitationAs(owner.id, "whatever"), { ok: false, error: "not-instance-admin" });
  });

  test("an invitation lets one sign-up through, once; it is listed until used", async () => {
    const { admin } = await createAdmin();
    const created = await createInvitationAs(admin.id, "  For Ada  ");
    assert.ok(created.ok);
    const { invitation, url } = created.data;
    const token = tokenOf(url);

    assert.equal(invitation.note, "For Ada");
    assert.equal(invitation.createdByEmail, admin.email);
    assert.ok(invitation.expiresAt.getTime() - Date.now() > 6.9 * 24 * 60 * 60 * 1000);
    assert.match(url, /\/sign-up\?invitation=/);
    // Only the hash is stored.
    assert.equal(await prisma.signUpInvitation.count({ where: { tokenHash: token } }), 0);
    assert.equal(await isSignUpInvitationUsable(token), true);
    assert.ok((await listUsableSignUpInvitations()).some((entry) => entry.id === invitation.id));

    const id = await claimSignUpInvitation(token);
    assert.equal(id, invitation.id);
    // Claimed once: a second claim of the same link gets nothing.
    assert.equal(await claimSignUpInvitation(token), null);
    assert.equal(await isSignUpInvitationUsable(token), false);

    assert.equal(hasClaimedInvitation(), false);
    const email = `invited-${suffix}@example.test`;
    const result = await runWithInvitation(invitation.id, () => {
      assert.equal(hasClaimedInvitation(), true);
      return auth.api.signUpEmail({ body: { name: "Invited", email, password: "correct-horse-battery" } });
    });
    assert.equal(result.user.email, email);
    await recordSignUpInvitationUse(invitation.id, email);

    const stored = await prisma.signUpInvitation.findUniqueOrThrow({ where: { id: invitation.id } });
    assert.equal(stored.usedByUserId, result.user.id);
    assert.ok(stored.usedAt);
    assert.ok(!(await listUsableSignUpInvitations()).some((entry) => entry.id === invitation.id));
  });

  test("a failed sign-up gives the invitation back; revoked and expired ones are refused", async () => {
    const { admin } = await createAdmin();
    const created = await createInvitationAs(admin.id, null);
    assert.ok(created.ok);
    const token = tokenOf(created.data.url);

    const id = await claimSignUpInvitation(token);
    assert.ok(id);
    await releaseSignUpInvitation(id);
    assert.equal(await isSignUpInvitationUsable(token), true);

    assert.deepEqual(await revokeInvitationAs(admin.id, created.data.invitation.id), {
      ok: true,
      data: { id: created.data.invitation.id }
    });
    assert.equal(await isSignUpInvitationUsable(token), false);
    assert.equal(await claimSignUpInvitation(token), null);
    assert.deepEqual(await revokeInvitationAs(admin.id, created.data.invitation.id), {
      ok: false,
      error: "invitation-not-found"
    });

    const expiring = await createInvitationAs(admin.id, null);
    assert.ok(expiring.ok);
    await prisma.signUpInvitation.update({
      where: { id: expiring.data.invitation.id },
      data: { expiresAt: new Date(Date.now() - 1000) }
    });
    const expiredToken = tokenOf(expiring.data.url);
    assert.equal(await isSignUpInvitationUsable(expiredToken), false);
    assert.equal(await claimSignUpInvitation(expiredToken), null);
    assert.equal(await claimSignUpInvitation("not-a-token"), null);
  });

  test("the MCP tools create, list and revoke; a read-only token only lists", async () => {
    const { admin, adminWorkspace } = await createAdmin();
    const readWrite = await createTestToken(admin.id, adminWorkspace.id, { access: "read-write" });
    const transport = new StreamableHTTPClientTransport(endpoint, {
      requestInit: { headers: bearer(readWrite.value) },
      fetch: async (input, init) => mcpPost(new Request(input, init))
    });
    const client = new Client({ name: "oso-admin-invitations-test", version: "1.0.0" });
    await client.connect(transport);

    const created = await client.callTool({ name: "admin_create_invitation", arguments: { note: "Bob" } });
    assert.notEqual(created.isError, true, JSON.stringify(created.content));
    const invitation = created.structuredContent as { id: string; url: string; note: string };
    assert.equal(invitation.note, "Bob");
    assert.equal(await isSignUpInvitationUsable(tokenOf(invitation.url)), true);

    const listed = await client.callTool({ name: "admin_list_invitations", arguments: {} });
    const { invitations } = listed.structuredContent as { invitations: { id: string }[] };
    assert.ok(invitations.some((entry) => entry.id === invitation.id));
    assert.equal(JSON.stringify(listed.structuredContent).includes(tokenOf(invitation.url)), false);
    await client.close();

    const readOnly = await createTestToken(admin.id, adminWorkspace.id, { access: "read-only" });
    const readOnlyClient = new Client({ name: "oso-admin-invitations-test", version: "1.0.0" });
    await readOnlyClient.connect(
      new StreamableHTTPClientTransport(endpoint, {
        requestInit: { headers: bearer(readOnly.value) },
        fetch: async (input, init) => mcpPost(new Request(input, init))
      })
    );
    const refused = await readOnlyClient.callTool({
      name: "admin_revoke_invitation",
      arguments: { invitationId: invitation.id }
    });
    assert.equal(refused.isError, true);
    await readOnlyClient.close();
    assert.equal(await isSignUpInvitationUsable(tokenOf(invitation.url)), true);
  });
});
