import "server-only";

import { prisma } from "@/server/db/prisma";
import type { JobKind } from "@/server/jobs/jobClasses";

import { accountPurgeCutoff } from "./accountDeletionPolicy";
import { purgeAccount } from "./adminUsers";
import { reportError } from "@/server/telemetry/telemetry";

/** The worker's daily job that purges accounts deleted 30 or more days ago (#513, ADR 0040). */
export const ACCOUNT_PURGE_JOB = "account-purge" satisfies JobKind;
/** Daily at 02:30 UTC, after the workspace retention sweep. */
export const ACCOUNT_PURGE_CRON = "30 2 * * *";

/**
 * Purges every account deleted at least `ACCOUNT_RESTORE_DAYS` before `now` (#513). Each purge
 * starts by setting `purgeStartedAt` — from then on `restoreAdminUser` refuses, so a restore and a
 * purge cannot both win — then removes the account as "Delete permanently now" does. An account
 * whose purge started but did not finish (a crash) is picked up again by the next run. One failing
 * account does not stop the others. Returns the ids purged.
 */
export async function purgeDeletedAccounts(now: Date = new Date()): Promise<string[]> {
  const due = await prisma.user.findMany({
    where: { deletedAt: { not: null, lte: accountPurgeCutoff(now) } },
    select: { id: true },
    orderBy: { deletedAt: "asc" }
  });
  const purged: string[] = [];

  for (const { id } of due) {
    // Only a still-deleted account is purged: a restore that won the race cleared `deletedAt`, and
    // once `purgeStartedAt` is set no restore can win any more. A purge left half done keeps its mark.
    await prisma.user.updateMany({
      where: { id, deletedAt: { not: null }, purgeStartedAt: null },
      data: { purgeStartedAt: now }
    });
    const account = await prisma.user.findUnique({ where: { id }, select: { deletedAt: true, purgeStartedAt: true } });

    if (!account?.deletedAt || !account.purgeStartedAt) {
      continue;
    }

    try {
      const workspaces = await purgeAccount(id);

      purged.push(id);
      console.log(
        JSON.stringify({ event: "account-purged", userId: id, workspaceIds: workspaces.map((workspace) => workspace.id) })
      );
    } catch (error) {
      console.error(JSON.stringify({ event: "account-purge-error", userId: id, error: String(error) }));
      reportError(error);
    }
  }

  return purged;
}
