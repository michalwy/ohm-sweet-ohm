import type { PgBoss } from "pg-boss";

import { ACCOUNT_PURGE_CRON, ACCOUNT_PURGE_JOB, purgeDeletedAccounts } from "@/server/admin/accountPurge";
import { getPgBoss } from "@/server/db/pgBoss";
import { deliverFeedbackFixes } from "@/server/feedback/feedbackReports";
import { executeWorkspaceDeletion } from "@/server/workspaces/deletionMutations";
import { WORKSPACE_DELETION_JOB, type WorkspaceDeletionJobData } from "@/server/workspaces/deletionQueue";
import { enqueueExpiredArchivedWorkspaces } from "@/server/workspaces/retentionSweep";

/**
 * The background worker (`pnpm worker`): the queues it serves and how it stops (#550, ADR 0046).
 *
 * **Several copies may run against one database.** pg-boss hands each job to one copy, and its
 * schedules send each run once whatever the number of copies. Every job here may run again safely:
 * a deletion that finds its workspace gone skips it, and the sweeps (retention, account purge,
 * feedback delivery) act only on what is still due.
 *
 * **A clean stop** (`stopWorker`): the worker takes no new jobs, lets the jobs in hand finish for up
 * to `WORKER_STOP_TIMEOUT_MS`, and gives back to the queue (fails, to be retried) any still running
 * then. A copy killed without a stop leaves its jobs active; pg-boss retries them once they expire.
 */

/** How long a stopping worker lets its jobs in hand finish; below the stop grace period of the compose file. */
export const WORKER_STOP_TIMEOUT_MS = Number(process.env.OSO_WORKER_STOP_TIMEOUT_MS) || 25_000;

const RETENTION_CHECK_JOB = "retention-check";
const FEEDBACK_DELIVERY_JOB = "feedback-fix-delivery";

/** Registers the queues a worker serves on a started queue. */
export type WorkerQueues = (boss: PgBoss) => Promise<void>;

/** Starts the queue and serves `queues` (by default the app's own, `registerAppQueues`). */
export async function startWorker(queues: WorkerQueues = registerAppQueues): Promise<PgBoss> {
  const boss = await getPgBoss();

  boss.on("error", (err) => {
    console.error(JSON.stringify({ event: "pg-boss-error", error: String(err) }));
  });

  await queues(boss);
  console.log(JSON.stringify({ event: "worker-started" }));

  return boss;
}

/** The app's queues: workspace deletion, the retention sweep, the account purge, feedback delivery. */
export async function registerAppQueues(boss: PgBoss): Promise<void> {
  await boss.createQueue(WORKSPACE_DELETION_JOB);

  await boss.createQueue(RETENTION_CHECK_JOB);
  await boss.schedule(RETENTION_CHECK_JOB, "0 2 * * *", {});

  await boss.work(RETENTION_CHECK_JOB, async () => {
    const count = await enqueueExpiredArchivedWorkspaces(boss);
    console.log(JSON.stringify({ event: "retention-sweep-complete", enqueuedCount: count }));
  });

  // Accounts deleted 30 or more days ago are purged (#513, ADR 0040).
  await boss.createQueue(ACCOUNT_PURGE_JOB);
  await boss.schedule(ACCOUNT_PURGE_JOB, ACCOUNT_PURGE_CRON, {});

  await boss.work(ACCOUNT_PURGE_JOB, async () => {
    const purged = await purgeDeletedAccounts();
    console.log(JSON.stringify({ event: "account-purge-complete", purgedCount: purged.length }));
  });

  // Feedback fixes this build contains become "Done" for their reporters (#514, ADR 0041): once
  // when the worker starts, which every deploy does, and daily after that.
  await boss.createQueue(FEEDBACK_DELIVERY_JOB);
  await boss.schedule(FEEDBACK_DELIVERY_JOB, "45 2 * * *", {});
  await boss.work(FEEDBACK_DELIVERY_JOB, async () => {
    const delivered = await deliverFeedbackFixes();
    console.log(JSON.stringify({ event: "feedback-fix-delivery-complete", deliveredCount: delivered }));
  });
  await boss.send(FEEDBACK_DELIVERY_JOB, {});

  const allJobs = await boss.findJobs<WorkspaceDeletionJobData>(WORKSPACE_DELETION_JOB);
  const failedIds = allJobs.filter((j) => j.state === "failed").map((j) => j.id);
  if (failedIds.length > 0) {
    await boss.retry(WORKSPACE_DELETION_JOB, failedIds);
    console.log(JSON.stringify({ event: "failed-jobs-rescheduled", count: failedIds.length, ids: failedIds }));
  }

  await boss.work<WorkspaceDeletionJobData>(WORKSPACE_DELETION_JOB, async (jobs) => {
    for (const job of jobs) {
      const { workspaceId, triggeredBy } = job.data;
      console.log(JSON.stringify({ event: "workspace-deletion-started", workspaceId, triggeredBy }));
      try {
        await executeWorkspaceDeletion(workspaceId, triggeredBy);
      } catch (err) {
        console.error(JSON.stringify({ event: "workspace-deletion-error", workspaceId, triggeredBy, error: String(err) }));
        throw err;
      }
    }
  });
}

/**
 * Stops the worker cleanly: no new jobs, the jobs in hand finish (up to `timeoutMs`), any still
 * running are given back to the queue, and the connection closes.
 */
export async function stopWorker(boss: PgBoss, timeoutMs: number = WORKER_STOP_TIMEOUT_MS): Promise<void> {
  console.log(JSON.stringify({ event: "worker-stopping", timeoutMs }));
  await boss.stop({ graceful: true, timeout: timeoutMs });
  console.log(JSON.stringify({ event: "worker-stopped" }));
}

/**
 * Stops the worker on SIGTERM (`docker stop`, an orchestrator) or SIGINT, once, then exits. A second
 * signal while stopping changes nothing; the stop grace period ends it if it must.
 */
export function stopWorkerOnSignals(boss: PgBoss) {
  let stopping = false;

  const shutdown = (signal: NodeJS.Signals) => {
    if (stopping) {
      return;
    }

    stopping = true;
    console.log(JSON.stringify({ event: "worker-signal", signal }));
    stopWorker(boss).then(
      () => process.exit(0),
      (err) => {
        console.error(JSON.stringify({ event: "worker-stop-failed", error: String(err) }));
        process.exit(1);
      }
    );
  };

  process.on("SIGTERM", shutdown);
  process.on("SIGINT", shutdown);
}
