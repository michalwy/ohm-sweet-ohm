/**
 * Pure rules for new-account registration (#323). No Prisma or server infrastructure here, so the
 * rules are unit-testable; `registration.ts` supplies the live inputs.
 */

/** The configuration default: registration is closed unless `OSO_AUTH_ALLOW_SIGN_UP=1`. */
export function isRegistrationOpenByDefault(env: Record<string, string | undefined>): boolean {
  return env.OSO_AUTH_ALLOW_SIGN_UP === "1";
}

/**
 * Whether a new account may be created. An instance with no accounts always lets the first one be
 * created, whatever the setting; after that, only open registration does.
 */
export function canCreateAccountNow(input: { registrationOpen: boolean; userCount: number }): boolean {
  return input.registrationOpen || input.userCount === 0;
}

/** How long a sign-up invitation (#439) can be used after it is created. */
export const INVITATION_LIFETIME_DAYS = 7;

/** Whether a sign-up invitation (#439) can still be used: not used, not revoked, not expired. */
export function isInvitationUsable(
  invitation: { usedAt: Date | null; revokedAt: Date | null; expiresAt: Date },
  now: Date
): boolean {
  return invitation.usedAt === null && invitation.revokedAt === null && invitation.expiresAt > now;
}

/**
 * The `where` of a sign-up invitation that ended at `cutoff` or before (#671): when it was used or
 * revoked, else when it ran out. Never a usable one, for a `cutoff` that is not in the future.
 */
export function endedSignUpInvitationWhere(cutoff: Date) {
  return {
    OR: [
      { usedAt: { lte: cutoff } },
      { revokedAt: { lte: cutoff } },
      { usedAt: null, revokedAt: null, expiresAt: { lte: cutoff } }
    ]
  };
}
