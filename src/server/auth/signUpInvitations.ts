import "server-only";

import { AsyncLocalStorage } from "node:async_hooks";
import { createHash, randomBytes } from "node:crypto";

import { prisma } from "@/server/db/prisma";
import { normalizeBaseUrl } from "@/server/oauth/oauthValues";

import { isExternalIdentity } from "./identitySource";
import { INVITATION_LIFETIME_DAYS, isInvitationUsable } from "./registrationPolicy";

/**
 * Sign-up invitations (#439): a one-time link that lets one person create an account while
 * registration is closed. Only the SHA-256 hash of a token is stored, so the link is shown once,
 * when the invitation is created.
 *
 * The sign-up server action claims the invitation before it creates the account and runs the
 * creation inside `runWithInvitation`; the Better Auth hook that refuses accounts while registration
 * is closed lets that one creation through (`hasClaimedInvitation`). The public sign-up API never
 * runs inside it, so it stays closed.
 *
 * In external identity mode (ADR 0045 § 9) sign-up invitations do not exist: none can be made and
 * no link is usable. Existing rows only grow old: in every mode the worker removes an invitation
 * 90 days after it ended (#671, `endedRecords.ts`).
 */

const DAY_MS = 24 * 60 * 60 * 1000;

export type SignUpInvitationSummary = {
  id: string;
  note: string | null;
  createdAt: Date;
  expiresAt: Date;
  createdByEmail: string | null;
};

const claimed = new AsyncLocalStorage<{ invitationId: string }>();

function hashToken(token: string) {
  return createHash("sha256").update(token, "utf8").digest("hex");
}

/** The sign-up address carrying an invitation token, on the instance's public URL. */
export function invitationUrl(token: string) {
  const base = normalizeBaseUrl(process.env.BETTER_AUTH_URL ?? "http://localhost:3000");

  return `${base}/sign-up?invitation=${encodeURIComponent(token)}`;
}

const summarySelect = {
  id: true,
  note: true,
  createdAt: true,
  expiresAt: true,
  createdBy: { select: { email: true } }
} as const;

function toSummary(row: {
  id: string;
  note: string | null;
  createdAt: Date;
  expiresAt: Date;
  createdBy: { email: string } | null;
}): SignUpInvitationSummary {
  return {
    id: row.id,
    note: row.note,
    createdAt: row.createdAt,
    expiresAt: row.expiresAt,
    createdByEmail: row.createdBy?.email ?? null
  };
}

/** Creates an invitation; the token and its link are returned only here. */
export async function createSignUpInvitation(
  createdByUserId: string,
  note: string | null
): Promise<{ invitation: SignUpInvitationSummary; token: string; url: string }> {
  if (isExternalIdentity()) {
    throw new Error("sign-up-invitations-unavailable");
  }

  const token = randomBytes(32).toString("base64url");
  const trimmed = note?.trim().slice(0, 200) || null;
  const row = await prisma.signUpInvitation.create({
    data: {
      tokenHash: hashToken(token),
      note: trimmed,
      createdByUserId,
      expiresAt: new Date(Date.now() + INVITATION_LIFETIME_DAYS * DAY_MS)
    },
    select: summarySelect
  });

  console.log(JSON.stringify({ event: "sign-up-invitation-created", actingUserId: createdByUserId, invitationId: row.id }));

  return { invitation: toSummary(row), token, url: invitationUrl(token) };
}

/** The invitations that can still be used, newest first. */
export async function listUsableSignUpInvitations(): Promise<SignUpInvitationSummary[]> {
  const rows = await prisma.signUpInvitation.findMany({
    where: { usedAt: null, revokedAt: null, expiresAt: { gt: new Date() } },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    select: summarySelect
  });

  return rows.map(toSummary);
}

/** Withdraws an invitation that can still be used; throws `invitation-not-found` otherwise. */
export async function revokeSignUpInvitation(actingUserId: string, invitationId: string): Promise<void> {
  const { count } = await prisma.signUpInvitation.updateMany({
    where: { id: invitationId, usedAt: null, revokedAt: null, expiresAt: { gt: new Date() } },
    data: { revokedAt: new Date() }
  });

  if (count === 0) {
    throw new Error("invitation-not-found");
  }

  console.log(JSON.stringify({ event: "sign-up-invitation-revoked", actingUserId, invitationId }));
}

/** Whether the token belongs to an invitation that can still be used. */
export async function isSignUpInvitationUsable(token: string): Promise<boolean> {
  if (isExternalIdentity()) {
    return false;
  }

  const row = await prisma.signUpInvitation.findUnique({
    where: { tokenHash: hashToken(token) },
    select: { usedAt: true, revokedAt: true, expiresAt: true }
  });

  return row !== null && isInvitationUsable(row, new Date());
}

/**
 * Takes an invitation for one sign-up, atomically, so two people cannot use one link: returns its
 * id, or null when the token is unknown, used, revoked or expired.
 */
export async function claimSignUpInvitation(token: string): Promise<string | null> {
  if (isExternalIdentity()) {
    return null;
  }

  const now = new Date();
  const row = await prisma.signUpInvitation.findUnique({ where: { tokenHash: hashToken(token) }, select: { id: true } });

  if (!row) {
    return null;
  }

  const { count } = await prisma.signUpInvitation.updateMany({
    where: { id: row.id, usedAt: null, revokedAt: null, expiresAt: { gt: now } },
    data: { usedAt: now }
  });

  return count === 1 ? row.id : null;
}

/** Gives a claimed invitation back when the account could not be created (e.g. the email is taken). */
export async function releaseSignUpInvitation(invitationId: string): Promise<void> {
  await prisma.signUpInvitation.update({ where: { id: invitationId }, data: { usedAt: null } });
}

/** Records which account used a claimed invitation. */
export async function recordSignUpInvitationUse(invitationId: string, email: string): Promise<void> {
  const user = await prisma.user.findFirst({
    where: { email: { equals: email.trim(), mode: "insensitive" } },
    select: { id: true }
  });

  await prisma.signUpInvitation.update({ where: { id: invitationId }, data: { usedByUserId: user?.id ?? null } });
}

/**
 * Runs `create` as the sign-up of a claimed invitation — a sign-up invitation, or a workspace
 * invitation link (#58), claimed by its own module: the closed-registration hook lets it through.
 */
export function runWithInvitation<T>(invitationId: string, create: () => Promise<T>): Promise<T> {
  return claimed.run({ invitationId }, create);
}

/** Whether the current account creation runs for a claimed invitation (`runWithInvitation`). */
export function hasClaimedInvitation(): boolean {
  return claimed.getStore() !== undefined;
}
