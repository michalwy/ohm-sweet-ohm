/**
 * Pure rules for workspace invitations (#58). No Prisma or server infrastructure here, so the rules
 * are unit-testable; `workspaceInvitations.ts` supplies the live inputs.
 */

/** How long a workspace invitation can be accepted after it is made: as a sign-up invitation (#439). */
export const WORKSPACE_INVITATION_LIFETIME_DAYS = 7;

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
