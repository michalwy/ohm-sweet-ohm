import "server-only";

import { prisma } from "@/server/db/prisma";
import type { JobKind } from "@/server/jobs/jobClasses";

import { feedbackRetentionCutoff, readFeedbackRetention } from "./feedbackSetting";

/** The worker's daily job that deletes reports closed longer ago than the setting says (#668). */
export const FEEDBACK_RETENTION_JOB = "feedback-retention" satisfies JobKind;
/** Daily at 03:15 UTC, after the other nightly jobs. */
export const FEEDBACK_RETENTION_CRON = "15 3 * * *";

/**
 * Deletes the reports that were closed (resolved or dismissed) `OSO_FEEDBACK_RETENTION_DAYS` or more
 * before `now`; their files and comments go with them. Without the setting, or with a wrong value,
 * it deletes nothing. Reopening and a question clear `closedAt`, so a report opened again is not due, and a
 * reopening at the same moment wins or loses as a whole: the database checks the row again once it
 * is free. It does not ask whether in-app feedback is on. Returns how many reports went.
 */
export async function deleteOldClosedFeedback(
  now: Date = new Date(),
  env: Record<string, string | undefined> = process.env
): Promise<number> {
  const { days } = readFeedbackRetention(env);

  if (days === null) {
    return 0;
  }

  const { count } = await prisma.feedbackReport.deleteMany({
    where: { status: { in: ["resolved", "dismissed"] }, closedAt: { lte: feedbackRetentionCutoff(days, now) } }
  });

  return count;
}
