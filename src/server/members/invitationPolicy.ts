/**
 * Pure rules for workspace invitations (#58). No Prisma or server infrastructure here, so the rules
 * are unit-testable; `workspaceInvitations.ts` supplies the live inputs.
 */

/** How long a workspace invitation can be accepted after it is made: as a sign-up invitation (#439). */
export const WORKSPACE_INVITATION_LIFETIME_DAYS = 7;

/** How long an invitation is kept after it was accepted, declined or cancelled, or ran out (#667). */
export const INVITATION_KEPT_DAYS = 90;

/** The longest address accepted (RFC 5321's limit on a path). */
export const INVITATION_EMAIL_MAX_LENGTH = 254;

export type InvitationState = "pending" | "accepted" | "declined" | "cancelled" | "expired";

export type InvitationStateInput = {
  expiresAt: Date;
  acceptedAt: Date | null;
  declinedAt: Date | null;
  cancelledAt: Date | null;
};

/** What became of an invitation; only a pending one can be accepted, declined or cancelled. */
export function invitationState(invitation: InvitationStateInput, now: Date): InvitationState {
  if (invitation.acceptedAt) {
    return "accepted";
  }

  if (invitation.declinedAt) {
    return "declined";
  }

  if (invitation.cancelledAt) {
    return "cancelled";
  }

  return invitation.expiresAt > now ? "pending" : "expired";
}

/** The `where` of a pending invitation at `now`, for the queries that find or claim one. */
export function pendingInvitationWhere(now: Date) {
  return { acceptedAt: null, declinedAt: null, cancelledAt: null, expiresAt: { gt: now } };
}

/** An invitation that ended at this moment or before is removed at `now` (#667). */
export function invitationRemovalCutoff(now: Date): Date {
  return new Date(now.getTime() - INVITATION_KEPT_DAYS * 24 * 60 * 60 * 1000);
}

/**
 * The `where` of an invitation that ended at `cutoff` or before: when it was accepted, declined or
 * cancelled, else when it ran out. Never a pending one, for a `cutoff` that is not in the future.
 */
export function endedInvitationWhere(cutoff: Date) {
  return {
    OR: [
      { acceptedAt: { lte: cutoff } },
      { declinedAt: { lte: cutoff } },
      { cancelledAt: { lte: cutoff } },
      { acceptedAt: null, declinedAt: null, cancelledAt: null, expiresAt: { lte: cutoff } }
    ]
  };
}

/**
 * The address an invitation is for: trimmed and lower-cased, or null when it is not one. Only the
 * shape is checked (one `@`, something on both sides, no spaces); whether it is someone's address
 * is not the app's to know, as it sends no email.
 */
export function normalizeInvitationEmail(value: unknown): string | null {
  if (typeof value !== "string") {
    return null;
  }

  const email = value.trim().toLowerCase();

  if (email.length === 0 || email.length > INVITATION_EMAIL_MAX_LENGTH) {
    return null;
  }

  return /^[^\s@]+@[^\s@]+$/.test(email) ? email : null;
}

/** The page an invitation link opens. */
export const JOIN_PATH_PREFIX = "/join/";

/** A link's token: 32 random bytes, base64url without padding. */
const TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/;

export function isInvitationToken(value: unknown): value is string {
  return typeof value === "string" && TOKEN_PATTERN.test(value);
}

/** The path of the page an invitation link opens. */
export function joinPath(token: string) {
  return `${JOIN_PATH_PREFIX}${token}`;
}

/**
 * A join page to return to after signing in, or null: only `/join/<token>`, nothing around it, so
 * it cannot be an open redirect.
 */
export function safeJoinPath(value: unknown): string | null {
  if (typeof value !== "string" || !value.startsWith(JOIN_PATH_PREFIX)) {
    return null;
  }

  const token = value.slice(JOIN_PATH_PREFIX.length);

  return isInvitationToken(token) ? joinPath(token) : null;
}
