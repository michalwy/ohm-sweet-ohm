import type { PgBoss } from "pg-boss";

import { ACCOUNT_PURGE_CRON, ACCOUNT_PURGE_JOB, purgeDeletedAccounts } from "@/server/admin/accountPurge";
import { getPgBoss } from "@/server/db/pgBoss";
import { deliverFeedbackFixes } from "@/server/feedback/feedbackReports";
import {
  FEEDBACK_RETENTION_CRON,
  FEEDBACK_RETENTION_JOB,
  deleteOldClosedFeedback
} from "@/server/feedback/feedbackRetention";
import { FEEDBACK_RETENTION_SETTING, readFeedbackRetention } from "@/server/feedback/feedbackSetting";
import { JOB_KINDS, type JobKind } from "@/server/jobs/jobClasses";
import { raiseOverdueJobs, scheduleJob, sendJob, workJobs } from "@/server/jobs/jobQueue";
import {
  ENDED_RECORDS_CRON,
  ENDED_RECORDS_JOB,
  removeEndedSessions,
  removeOldInvitations,
  removeOldSignUpInvitations
} from "@/server/retention/endedRecords";
import { flushTelemetry, reportError, startTelemetry } from "@/server/telemetry/telemetry";
import { executeWorkspaceDeletion } from "@/server/workspaces/deletionMutations";
import {
  WORKSPACE_DELETION_JOB,
  deletionJobClass,
  type WorkspaceDeletionJobData
} from "@/server/workspaces/deletionQueue";
import { enqueueExpiredArchivedWorkspaces } from "@/server/workspaces/retentionSweep";

/**
 * The background worker (`pnpm worker`): the queues it serves and how it stops (#550, ADR 0046).
 *
 * **Several copies may run against one database.** pg-boss hands each job to one copy, and its
 * schedules send each run once whatever the number of copies. Every job here may run again safely:
 * a deletion that finds its workspace gone skips it, and the sweeps (retention, account purge,
 * feedback delivery, ended records, old feedback) act only on what is still due.
 *
 * **A clean stop** (`stopWorker`): the worker takes no new jobs, lets the jobs in hand finish for up
 * to `WORKER_STOP_TIMEOUT_MS`, and gives back to the queue (fails, to be retried) any still running
 * then. A copy killed without a stop leaves its jobs active; pg-boss retries them once they expire.
 */

/** How long a stopping worker lets its jobs in hand finish; below the stop grace period of the compose file. */
export const WORKER_STOP_TIMEOUT_MS = Number(process.env.OSO_WORKER_STOP_TIMEOUT_MS) || 25_000;

const RETENTION_CHECK_JOB = "retention-check" satisfies JobKind;
const FEEDBACK_DELIVERY_JOB = "feedback-fix-delivery" satisfies JobKind;

/** How often the worker raises the jobs that have waited their class's limit (#617). */
const RAISE_INTERVAL_MS = 60_000;

const raiseTimers = new WeakMap<PgBoss, NodeJS.Timeout>();

/** Registers the queues a worker serves on a started queue. */
export type WorkerQueues = (boss: PgBoss) => Promise<void>;

/** Starts the queue and serves `queues` (by default the app's own, `registerAppQueues`). */
export async function startWorker(queues: WorkerQueues = registerAppQueues): Promise<PgBoss> {
  startTelemetry("worker");
  const boss = await getPgBoss();

  boss.on("error", (err) => {
    console.error(JSON.stringify({ event: "pg-boss-error", error: String(err) }));
    reportError(err);
  });

  await queues(boss);
  console.log(JSON.stringify({ event: "worker-started" }));

  return boss;
}

/**
 * The app's queues: workspace deletion, the retention sweep, the account purge, feedback delivery,
 * the removal of ended records and of old closed feedback.
 */
export async function registerAppQueues(boss: PgBoss): Promise<void> {
  await boss.createQueue(WORKSPACE_DELETION_JOB);

  await boss.createQueue(RETENTION_CHECK_JOB);
  await scheduleJob(boss, RETENTION_CHECK_JOB, "0 2 * * *");

  await workJobs(boss, RETENTION_CHECK_JOB, async () => {
    const count = await enqueueExpiredArchivedWorkspaces(boss);
    console.log(JSON.stringify({ event: "retention-sweep-complete", enqueuedCount: count }));
  });

  // Accounts deleted 30 or more days ago are purged (#513, ADR 0040).
  await boss.createQueue(ACCOUNT_PURGE_JOB);
  await scheduleJob(boss, ACCOUNT_PURGE_JOB, ACCOUNT_PURGE_CRON);

  await workJobs(boss, ACCOUNT_PURGE_JOB, async () => {
    const purged = await purgeDeletedAccounts();
    console.log(JSON.stringify({ event: "account-purge-complete", purgedCount: purged.length }));
  });

  // Feedback fixes this build contains become "Done" for their reporters (#514, ADR 0041): once
  // when the worker starts, which every deploy does, and hourly after that, for a fix that triage
  // records after the build that has it began to run (#678).
  await boss.createQueue(FEEDBACK_DELIVERY_JOB);
  await scheduleJob(boss, FEEDBACK_DELIVERY_JOB, "45 * * * *");
  await workJobs(boss, FEEDBACK_DELIVERY_JOB, async () => {
    const delivered = await deliverFeedbackFixes();
    console.log(JSON.stringify({ event: "feedback-fix-delivery-complete", deliveredCount: delivered }));
  });
  await sendJob(boss, FEEDBACK_DELIVERY_JOB, {});

  // Sessions that have ended, and workspace and sign-up invitations 90 days after they did (#667, #671).
  await boss.createQueue(ENDED_RECORDS_JOB);
  await scheduleJob(boss, ENDED_RECORDS_JOB, ENDED_RECORDS_CRON);
  await workJobs(boss, ENDED_RECORDS_JOB, async () => {
    const sessionCount = await removeEndedSessions();
    const invitationCount = await removeOldInvitations();
    const signUpInvitationCount = await removeOldSignUpInvitations();
    console.log(
      JSON.stringify({ event: "ended-records-removed", sessionCount, invitationCount, signUpInvitationCount })
    );
  });

  // Feedback reports closed longer ago than the installation keeps them (#668); off by default.
  if (readFeedbackRetention().ignored) {
    console.warn(
      JSON.stringify({
        event: "setting-ignored",
        setting: FEEDBACK_RETENTION_SETTING,
        reason: "Not a whole number above zero; closed feedback reports are kept."
      })
    );
  }
  await boss.createQueue(FEEDBACK_RETENTION_JOB);
  await scheduleJob(boss, FEEDBACK_RETENTION_JOB, FEEDBACK_RETENTION_CRON);
  await workJobs(boss, FEEDBACK_RETENTION_JOB, async () => {
    const deleted = await deleteOldClosedFeedback();
    console.log(JSON.stringify({ event: "feedback-retention-complete", deletedCount: deleted }));
  });

  const allJobs = await boss.findJobs<WorkspaceDeletionJobData>(WORKSPACE_DELETION_JOB);
  const failedIds = allJobs.filter((j) => j.state === "failed").map((j) => j.id);
  if (failedIds.length > 0) {
    await boss.retry(WORKSPACE_DELETION_JOB, failedIds);
    console.log(JSON.stringify({ event: "failed-jobs-rescheduled", count: failedIds.length, ids: failedIds }));
  }

  // Before the first deletion is taken, so that those queued without a class or retried are in order.
  await raiseAllOverdueJobs(boss);
  raiseTimers.set(
    boss,
    setInterval(() => {
      raiseAllOverdueJobs(boss).catch((err) => {
        console.error(JSON.stringify({ event: "job-priority-raise-failed", error: String(err) }));
        reportError(err);
      });
    }, RAISE_INTERVAL_MS)
  );

  await workJobs<WorkspaceDeletionJobData>(boss, WORKSPACE_DELETION_JOB, async (jobs) => {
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

/** Puts the waiting jobs of every queue in the order of their classes and their wait (#617). */
export async function raiseAllOverdueJobs(boss: PgBoss): Promise<void> {
  for (const kind of JOB_KINDS) {
    if (kind === WORKSPACE_DELETION_JOB) {
      await raiseOverdueJobs<WorkspaceDeletionJobData>(boss, kind, RAISE_INTERVAL_MS, (data) =>
        deletionJobClass(data.triggeredBy)
      );
    } else {
      await raiseOverdueJobs(boss, kind, RAISE_INTERVAL_MS);
    }
  }
}

/**
 * Stops the worker cleanly: no new jobs, the jobs in hand finish (up to `timeoutMs`), any still
 * running are given back to the queue, and the connection closes.
 */
export async function stopWorker(boss: PgBoss, timeoutMs: number = WORKER_STOP_TIMEOUT_MS): Promise<void> {
  console.log(JSON.stringify({ event: "worker-stopping", timeoutMs }));
  clearInterval(raiseTimers.get(boss));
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
        reportError(err);
        void flushTelemetry(2_000).finally(() => process.exit(1));
      }
    );
  };

  process.on("SIGTERM", shutdown);
  process.on("SIGINT", shutdown);
}
