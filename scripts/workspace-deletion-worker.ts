import { ACCOUNT_PURGE_CRON, ACCOUNT_PURGE_JOB, purgeDeletedAccounts } from "@/server/admin/accountPurge";
import { getPgBoss } from "@/server/db/pgBoss";
import { deliverFeedbackFixes } from "@/server/feedback/feedbackReports";
import { executeWorkspaceDeletion } from "@/server/workspaces/deletionMutations";
import {
  WORKSPACE_DELETION_JOB,
  type WorkspaceDeletionJobData
} from "@/server/workspaces/deletionQueue";
import { enqueueExpiredArchivedWorkspaces } from "@/server/workspaces/retentionSweep";

async function main() {
  const boss = await getPgBoss();

  boss.on("error", (err) => {
    console.error(JSON.stringify({ event: "pg-boss-error", error: String(err) }));
  });

  await boss.createQueue(WORKSPACE_DELETION_JOB);

  const RETENTION_CHECK_JOB = "retention-check";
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
  const FEEDBACK_DELIVERY_JOB = "feedback-fix-delivery";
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

  console.log(JSON.stringify({ event: "worker-started", queue: WORKSPACE_DELETION_JOB }));

  async function shutdown() {
    console.log(JSON.stringify({ event: "worker-stopping" }));
    await boss.stop();
    process.exit(0);
  }

  process.on("SIGTERM", shutdown);
  process.on("SIGINT", shutdown);
}

main().catch((err) => {
  console.error(JSON.stringify({ event: "worker-fatal", error: String(err) }));
  process.exit(1);
});
