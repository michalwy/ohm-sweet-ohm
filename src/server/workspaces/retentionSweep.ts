import "server-only";

import type { PgBoss } from "pg-boss";

import { instanceTaskDb } from "@/server/db/prisma";
import { sendJob } from "@/server/jobs/jobQueue";
import {
  WORKSPACE_DELETION_JOB,
  deletionJobClass,
  enqueueWorkspaceDeletion,
  type WorkspaceDeletionJobData
} from "@/server/workspaces/deletionQueue";
import { getRetentionDays } from "@/server/workspaces/retentionConfig";

/**
 * The nightly retention sweep: enqueues the deletion of archived workspaces whose retention has
 * run out (ADR 0018), and of workspaces already scheduled for deletion that have no deletion job
 * (#571). Returns how many deletions it enqueued.
 */
export async function enqueueExpiredArchivedWorkspaces(boss: PgBoss): Promise<number> {
  const retentionDays = getRetentionDays();
  const cutoff = new Date(Date.now() - retentionDays * 24 * 60 * 60 * 1000);

  // The one read of the sweep: which archived workspaces are due. Nothing inside them (#554).
  const expired = await instanceTaskDb("retention-sweep").workspace.findMany({
    where: {
      archivedAt: { not: null, lte: cutoff },
      deletionScheduledAt: null
    },
    select: { id: true }
  });

  for (const { id } of expired) {
    await enqueueWorkspaceDeletion(id, "retention-expiry", boss);
  }

  const recovered = await enqueueScheduledWorkspacesWithoutJob(boss);

  return expired.length + recovered;
}

/** pg-boss states in which a job will still run, or will be retried when the worker starts. */
const LIVE_JOB_STATES = new Set(["created", "retry", "active", "failed"]);

/**
 * Enqueues a deletion job for each archived workspace scheduled for deletion (`deletionScheduledAt`
 * set and not in the future) that has no live job (#571). Such a workspace was scheduled without
 * going through `enqueueWorkspaceDeletion` (written to the database directly, or its job was lost),
 * and nothing else would ever delete it. The worker deletes it as usual; a second job for a
 * workspace already gone is skipped there.
 */
export async function enqueueScheduledWorkspacesWithoutJob(boss: PgBoss): Promise<number> {
  const scheduled = await instanceTaskDb("retention-sweep").workspace.findMany({
    where: {
      archivedAt: { not: null },
      deletionScheduledAt: { not: null, lte: new Date() }
    },
    select: { id: true }
  });

  if (scheduled.length === 0) {
    return 0;
  }

  await boss.createQueue(WORKSPACE_DELETION_JOB);

  let enqueued = 0;

  for (const { id } of scheduled) {
    const jobs = await boss.findJobs<WorkspaceDeletionJobData>(WORKSPACE_DELETION_JOB, {
      data: { workspaceId: id }
    });

    if (jobs.some((job) => LIVE_JOB_STATES.has(job.state))) {
      continue;
    }

    await sendJob(
      boss,
      WORKSPACE_DELETION_JOB,
      { workspaceId: id, triggeredBy: "scheduled-without-job" } satisfies WorkspaceDeletionJobData,
      deletionJobClass("scheduled-without-job")
    );
    console.log(JSON.stringify({ event: "workspace-deletion-recovered", workspaceId: id }));
    enqueued += 1;
  }

  return enqueued;
}
