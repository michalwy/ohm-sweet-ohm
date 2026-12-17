/**
 * Pure rules of an account's soft deletion (#513, ADR 0040): how long a deleted account can be
 * restored, when it is purged, and the state the admin panel shows. No Prisma here, so the rules are
 * unit-testable; `adminUsers.ts` and `accountPurge.ts` apply them.
 */

/** Days a deleted account can be restored before the worker purges it (the owner, 2026-12-17). */
export const ACCOUNT_RESTORE_DAYS = 30;

const DAY_MS = 24 * 60 * 60 * 1000;

export const ACCOUNT_STATES = ["active", "deleted", "purging"] as const;
export type AccountState = (typeof ACCOUNT_STATES)[number];

export const ACCOUNT_FILTERS = ["active", "deleted", "all"] as const;
export type AccountFilter = (typeof ACCOUNT_FILTERS)[number];

/** When a deleted account is purged: `ACCOUNT_RESTORE_DAYS` after its deletion. */
export function accountPurgeDate(deletedAt: Date): Date {
  return new Date(deletedAt.getTime() + ACCOUNT_RESTORE_DAYS * DAY_MS);
}

/** Accounts deleted at or before this moment are due for their purge at `now`. */
export function accountPurgeCutoff(now: Date): Date {
  return new Date(now.getTime() - ACCOUNT_RESTORE_DAYS * DAY_MS);
}

/** Active; deleted and restorable; or purging, once the purge has started (no restore any more). */
export function accountState(account: { deletedAt: Date | null; purgeStartedAt: Date | null }): AccountState {
  if (!account.deletedAt) {
    return "active";
  }

  return account.purgeStartedAt ? "purging" : "deleted";
}

/** Whether an account in `state` is listed under `filter`; "deleted" covers purging accounts too. */
export function matchesAccountFilter(state: AccountState, filter: AccountFilter): boolean {
  return filter === "all" || (filter === "active" ? state === "active" : state !== "active");
}
