# ADR 0040 — Soft Delete of Accounts

## Status

Accepted (2026-12-17, #513). The owner asked on 2026-12-17 for the account deletion of his other
app (Darkroom): deleting an account from the admin panel blocks it at once and keeps everything,
restorable for 30 days, after which it is purged for good; he delegated the remaining choices to
"Darkroom's choices or the recommendation" (#513 *Decisions*). The mechanism is recorded here.

## Context

Since #324 the admin panel's **Delete user** removed the account at once, with its memberships and
every workspace it was the only member of. A deletion made by mistake could not be undone.
Workspaces already have a soft lifecycle (archive, restore, retention, deletion worker: ADR 0016 to
0018); accounts did not.

## Decision

1. **Three nullable columns on `User`**: `deletedAt`, `deletedByUserId` (`SET NULL`, a trail) and
   `purgeStartedAt`. Deleting sets the first two; restoring clears them. The migration is expand
   only.
2. **Credentials go at deletion, nothing else.** Sessions, API tokens and OAuth grants (their codes
   and tokens cascade) are deleted in the same transaction: they are what "signed out and
   disconnected at once" means, and they are not data. Memberships, roles, workspaces and records
   are not touched, so a restore brings the account back exactly as it was. A restored account
   signs in again and creates new tokens.
3. **A deleted account gets no session, through any door.** Better Auth's
   `databaseHooks.session.create.before` refuses it, so every sign-in path ends in the same refusal,
   which the sign-in page shows as a wrong password. `resolveApiTokenConnection` and
   `resolveOAuthConnection` also refuse a deleted account's credentials, should one survive.
4. **In workspaces it is inert, not hidden.** A deleted account cannot be attached to a workspace
   (`user-deleted`) and does not count as a member who administers one when another is detached.
   Members are listed only in the admin panel, which marks it *Deleted account* rather than hiding
   it, so the administrator sees why a workspace may be unreachable. Its email stays taken.
5. **The purge is the existing permanent deletion, run by the worker.** A daily pg-boss job,
   `account-purge` (02:30 UTC, `scripts/workspace-deletion-worker.ts`), finds accounts deleted at
   least `ACCOUNT_RESTORE_DAYS` (30) ago, sets `purgeStartedAt`, then removes each as **Delete
   permanently** does (`purgeAccount`): the account, its memberships, and every workspace it was the
   only member of. A purge interrupted after the mark is picked up by the next run.
6. **Restore races the purge on one column.** `restoreAdminUser` clears the mark only where
   `purgeStartedAt` is null, in one conditional update; the purge sets `purgeStartedAt` only where
   `deletedAt` is still set. So a restore and a purge cannot both win, and nothing is restored once
   its purge may have deleted something.
7. **Delete permanently now stays**, behind a typed confirmation of the account's email, for a live
   or a deleted account. `admin_delete_user` deletes softly by default and permanently with
   `permanently: true`; its former `deleteData` option is gone — **Delete data** remains its own
   action. `admin_restore_user` is new; `admin_list_users` filters by state.

The purge date is computed (`deletedAt` + 30 days, `accountDeletionPolicy.ts`), not stored. 30 days
is a constant, not a setting: nothing about an installation makes it differ.

## Consequences

- A new way to sign in or a new credential type must refuse a deleted account, or it is a way back
  in (`tests/integration/account-soft-delete.test.ts`).
- An instance whose worker does not run never purges; deleted accounts then stay deleted and
  restorable, which errs on the side of keeping data.
- Feedback reports keep their reporter until the purge, then are unlinked as before (#325).
- The MCP tool list's `annotations` no longer repeat a tool's `title` or a false `idempotentHint`
  (both are what a client reads without them); that made room for `admin_restore_user` within the
  list's budget.
