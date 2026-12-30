import "server-only";

import type { Prisma } from "@/generated/prisma/client";
import { isExternalIdentity } from "@/server/auth/identitySource";
import { instanceTaskDb, prisma, userDb, workspaceDb } from "@/server/db/prisma";

import { isInvitationToken, pendingInvitationWhere } from "./invitationPolicy";
import { asAlreadyMember, invitationTokenHash } from "./workspaceMembers";
import { countUse } from "@/server/telemetry/usage";

/**
 * The invited person's side of workspace invitations (#58): finding an invitation before they are a
 * member, and accepting or declining it.
 *
 * An invitation is its workspace's data (row-level security, ADR 0047). Before the person is a
 * member it is found through the named read `workspace-invitation` — by its link's token, or by the
 * person's email — which shows the invitation and the name of the workspace it is for, nothing else.
 * Accepting, declining and claiming then act for that one workspace.
 *
 * An invitation to an archived workspace cannot be accepted (the workspace admits nobody until it is
 * restored), so it is not offered and does not admit anyone in external mode.
 */

export type InvitationForInvitee = {
  id: string;
  workspaceId: string;
  workspaceName: string;
  email: string;
  /** The member who invited; null when that account is gone or the operator invited. */
  invitedBy: string | null;
  /** The operator of the installation invited, not a member (#685). */
  invitedByOperator: boolean;
  expiresAt: Date;
};

const inviteeSelect = {
  id: true,
  workspaceId: true,
  email: true,
  expiresAt: true,
  workspace: { select: { name: true, archivedAt: true } },
  createdByOperator: true,
  createdBy: { select: { name: true, email: true } }
} as const;

type InviteeRow = {
  id: string;
  workspaceId: string;
  email: string;
  expiresAt: Date;
  workspace: { name: string; archivedAt: Date | null };
  createdByOperator: boolean;
  createdBy: { name: string | null; email: string } | null;
};

function toInvitee(row: InviteeRow): InvitationForInvitee {
  return {
    id: row.id,
    workspaceId: row.workspaceId,
    workspaceName: row.workspace.name,
    email: row.email,
    invitedBy: row.createdBy ? row.createdBy.name || row.createdBy.email : null,
    invitedByOperator: row.createdByOperator,
    expiresAt: row.expiresAt
  };
}

/** Pending invitations to an active workspace. */
function pendingToActiveWorkspace(now: Date) {
  return { ...pendingInvitationWhere(now), workspace: { archivedAt: null } };
}

/** The pending invitation a link's token belongs to, or null (unknown, used, cancelled, expired). */
export async function findInvitationByToken(token: string): Promise<InvitationForInvitee | null> {
  if (isExternalIdentity() || !isInvitationToken(token)) {
    return null;
  }

  const row = await instanceTaskDb("workspace-invitation").workspaceInvitation.findFirst({
    where: { tokenHash: invitationTokenHash(token), ...pendingToActiveWorkspace(new Date()) },
    select: inviteeSelect
  });

  return row ? toInvitee(row) : null;
}

/** The email an account's pending invitations are matched against, or null when it has none to match. */
async function inviteeEmail(userId: string): Promise<string | null> {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: { email: true, emailVerified: true, deletedAt: true }
  });

  if (!user || user.deletedAt) {
    return null;
  }

  // In external mode the row's address is the one the provider reported at the last sign-in; only a
  // verified one stands for the person (ADR 0045 § 4).
  if (isExternalIdentity() && !user.emailVerified) {
    return null;
  }

  return user.email.trim().toLowerCase();
}

/** The pending invitations for an account's email, oldest first, to accept or decline. */
export async function listInvitationsForUser(userId: string): Promise<InvitationForInvitee[]> {
  const email = await inviteeEmail(userId);

  if (!email) {
    return [];
  }

  const rows = await instanceTaskDb("workspace-invitation").workspaceInvitation.findMany({
    where: { email, ...pendingToActiveWorkspace(new Date()) },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    select: inviteeSelect
  });
  const memberOf = new Set(
    (
      await userDb(userId).workspaceMember.findMany({ where: { userId }, select: { workspaceId: true } })
    ).map(({ workspaceId }) => workspaceId)
  );

  return rows.filter((row) => !memberOf.has(row.workspaceId)).map(toInvitee);
}

/**
 * Whether a pending invitation exists for this verified address: external mode's ground for
 * admission (ADR 0045 § 4). The caller has checked that the provider reports it verified.
 */
export async function hasPendingInvitationForEmail(email: string): Promise<boolean> {
  const normalized = email.trim().toLowerCase();

  if (!normalized) {
    return false;
  }

  const row = await instanceTaskDb("workspace-invitation").workspaceInvitation.findFirst({
    where: { email: normalized, ...pendingToActiveWorkspace(new Date()) },
    select: { id: true }
  });

  return row !== null;
}

/**
 * Makes `userId` a member with the invitation's roles, if the invitation is still pending: claimed
 * and turned into a membership in one transaction, so it is used once. Returns the workspace's slug.
 * Throws `invitation-not-found`, `already-member`, `member-requires-role` (every role it named has
 * been deleted since).
 */
async function acceptPending(invitationId: string, workspaceId: string, userId: string): Promise<string> {
  const now = new Date();

  try {
    const slug = await workspaceDb(workspaceId).$transaction(async (tx) => {
      const { count } = await tx.workspaceInvitation.updateMany({
        where: { id: invitationId, workspaceId, ...pendingInvitationWhere(now) },
        data: { acceptedAt: now, acceptedByUserId: userId }
      });

      if (count !== 1) {
        throw new Error("invitation-not-found");
      }

      return addMember(tx, invitationId, workspaceId, userId);
    });

    countUse("member_joined", { workspaceId, work: invitationId });

    return slug;
  } catch (error) {
    throw asAlreadyMember(error);
  }
}

async function addMember(tx: Prisma.TransactionClient, invitationId: string, workspaceId: string, userId: string) {
  const workspace = await tx.workspace.findUnique({ where: { id: workspaceId }, select: { slug: true, archivedAt: true } });

  if (!workspace || workspace.archivedAt) {
    throw new Error("invitation-not-found");
  }

  const existing = await tx.workspaceMember.findUnique({
    where: { workspaceId_userId: { workspaceId, userId } },
    select: { id: true }
  });

  if (existing) {
    throw new Error("already-member");
  }

  const roles = await tx.workspaceInvitationRole.findMany({ where: { invitationId }, select: { roleId: true } });

  if (roles.length === 0) {
    throw new Error("member-requires-role");
  }

  await tx.workspaceMember.create({
    data: { workspaceId, userId, roles: { create: roles.map(({ roleId }) => ({ roleId })) } }
  });

  console.log(JSON.stringify({ event: "workspace-invitation-accepted", workspaceId, invitationId, userId }));

  return workspace.slug;
}

/** Accepts the invitation of a link for the signed-in account, whatever its email. Returns the slug. */
export async function acceptInvitationByToken(userId: string, token: string): Promise<string> {
  const invitation = await findInvitationByToken(token);

  if (!invitation) {
    throw new Error("invitation-not-found");
  }

  return acceptPending(invitation.id, invitation.workspaceId, userId);
}

/** An invitation addressed to the account's email, or `invitation-not-found`. */
async function findOwnInvitation(userId: string, invitationId: string) {
  const email = await inviteeEmail(userId);

  if (!email) {
    throw new Error("invitation-not-found");
  }

  const row = await instanceTaskDb("workspace-invitation").workspaceInvitation.findFirst({
    where: { id: invitationId, email, ...pendingToActiveWorkspace(new Date()) },
    select: { id: true, workspaceId: true }
  });

  if (!row) {
    throw new Error("invitation-not-found");
  }

  return row;
}

/** Accepts an invitation addressed to the account's email (the workspace picker). Returns the slug. */
export async function acceptOwnInvitation(userId: string, invitationId: string): Promise<string> {
  const invitation = await findOwnInvitation(userId, invitationId);

  return acceptPending(invitation.id, invitation.workspaceId, userId);
}

/** Declines an invitation addressed to the account's email; it cannot be used afterwards. */
export async function declineOwnInvitation(userId: string, invitationId: string): Promise<void> {
  const invitation = await findOwnInvitation(userId, invitationId);
  const now = new Date();
  const { count } = await workspaceDb(invitation.workspaceId).workspaceInvitation.updateMany({
    where: { id: invitation.id, workspaceId: invitation.workspaceId, ...pendingInvitationWhere(now) },
    data: { declinedAt: now }
  });

  if (count === 0) {
    throw new Error("invitation-not-found");
  }

  console.log(
    JSON.stringify({ event: "workspace-invitation-declined", workspaceId: invitation.workspaceId, invitationId, userId })
  );
}

/**
 * External identity mode (ADR 0045 § 4): a person admitted because of an invitation becomes a
 * member at that arrival. Runs once the session exists, for a person who is a member of nothing:
 * every pending invitation for the verified address the provider reported is accepted. A person who
 * is already a member somewhere accepts or declines later invitations on the workspace picker.
 */
export async function acceptInvitationsOnArrival(userId: string): Promise<void> {
  if (!isExternalIdentity()) {
    return;
  }

  const memberships = await userDb(userId).workspaceMember.count({ where: { userId } });

  if (memberships > 0) {
    return;
  }

  for (const invitation of await listInvitationsForUser(userId)) {
    try {
      await acceptPending(invitation.id, invitation.workspaceId, userId);
    } catch (error) {
      // One that cannot be accepted stays on the workspace picker; the others still are.
      console.error(
        JSON.stringify({
          event: "workspace-invitation-not-accepted-on-arrival",
          invitationId: invitation.id,
          code: error instanceof Error ? error.message : "unknown"
        })
      );
    }
  }
}

/**
 * Local identity mode, a new account through an invitation link: the invitation is claimed before
 * the account is created (so two people cannot both register through one link) and the membership
 * is made once it exists. Returns the claim, or null when the link is not usable.
 */
export async function claimInvitationForSignUp(
  token: string
): Promise<{ invitationId: string; workspaceId: string } | null> {
  const invitation = await findInvitationByToken(token);

  if (!invitation) {
    return null;
  }

  const now = new Date();
  const { count } = await workspaceDb(invitation.workspaceId).workspaceInvitation.updateMany({
    where: { id: invitation.id, workspaceId: invitation.workspaceId, ...pendingInvitationWhere(now) },
    data: { acceptedAt: now }
  });

  return count === 1 ? { invitationId: invitation.id, workspaceId: invitation.workspaceId } : null;
}

/** Gives a claimed invitation back when the account could not be created. */
export async function releaseInvitationClaim(claim: { invitationId: string; workspaceId: string }): Promise<void> {
  await workspaceDb(claim.workspaceId).workspaceInvitation.updateMany({
    where: { id: claim.invitationId, workspaceId: claim.workspaceId, acceptedByUserId: null },
    data: { acceptedAt: null }
  });
}

/**
 * Makes the new account a member through its claimed invitation. Returns the workspace's slug, or
 * null when that failed: the claim is then given back, so the person can sign in and open the link
 * again.
 */
export async function completeInvitationSignUp(
  claim: { invitationId: string; workspaceId: string },
  userId: string
): Promise<string | null> {
  try {
    const slug = await workspaceDb(claim.workspaceId).$transaction(async (tx) => {
      const { count } = await tx.workspaceInvitation.updateMany({
        where: { id: claim.invitationId, workspaceId: claim.workspaceId, acceptedByUserId: null, acceptedAt: { not: null } },
        data: { acceptedByUserId: userId }
      });

      if (count !== 1) {
        throw new Error("invitation-not-found");
      }

      return addMember(tx, claim.invitationId, claim.workspaceId, userId);
    });

    countUse("member_joined", { workspaceId: claim.workspaceId, work: claim.invitationId });

    return slug;
  } catch (error) {
    console.error(
      JSON.stringify({
        event: "workspace-invitation-sign-up-not-completed",
        invitationId: claim.invitationId,
        code: error instanceof Error ? error.message : "unknown"
      })
    );
    await releaseInvitationClaim(claim);

    return null;
  }
}
