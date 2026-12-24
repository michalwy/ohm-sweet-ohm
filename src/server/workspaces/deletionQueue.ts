import "server-only";

import type { PgBoss } from "pg-boss";

import { workspaceDb } from "@/server/db/prisma";
import type { JobClass, JobKind } from "@/server/jobs/jobClasses";
import { sendJob } from "@/server/jobs/jobQueue";

/** What scheduled a deletion; `scheduled-without-job` is the sweep finding a scheduled workspace with no job (#571). */
export type DeletionTrigger = "manual" | "retention-expiry" | "scheduled-without-job";

export const WORKSPACE_DELETION_JOB = "workspace-deletion" satisfies JobKind;

/** A person who asked has their answer; nobody waits for the sweep's deletions (#617). */
export function deletionJobClass(triggeredBy: DeletionTrigger): JobClass {
  return triggeredBy === "manual" ? "background" : "housekeeping";
}

export type WorkspaceDeletionJobData = {
  workspaceId: string;
  triggeredBy: DeletionTrigger;
};

export async function enqueueWorkspaceDeletion(
  workspaceId: string,
  triggeredBy: DeletionTrigger,
  boss: PgBoss
): Promise<void> {
  const workspace = await workspaceDb(workspaceId).workspace.findUnique({
    where: { id: workspaceId },
    select: { archivedAt: true, deletionScheduledAt: true }
  });

  if (!workspace) {
    throw new Error(`Workspace ${workspaceId} not found`);
  }

  if (!workspace.archivedAt) {
    throw new Error(`Workspace ${workspaceId} must be archived before scheduling deletion`);
  }

  if (workspace.deletionScheduledAt) {
    return;
  }

  // Ensure queue exists (idempotent) then enqueue.
  // Enqueue first: if it fails, no visible state change. If the stamp below fails, the
  // worker's safety guard (deletionScheduledAt must be non-null) prevents execution.
  await boss.createQueue(WORKSPACE_DELETION_JOB);
  await sendJob(
    boss,
    WORKSPACE_DELETION_JOB,
    { workspaceId, triggeredBy } satisfies WorkspaceDeletionJobData,
    deletionJobClass(triggeredBy)
  );

  await workspaceDb(workspaceId).workspace.update({
    where: { id: workspaceId },
    data: { deletionScheduledAt: new Date() }
  });
}
