import type { Job, PgBoss } from "pg-boss";

import {
  DEFAULT_JOB_CLASS,
  classOfPriority,
  duePriority,
  jobPriority,
  type JobClass,
  type JobKind
} from "@/server/jobs/jobClasses";
import { reportError } from "@/server/telemetry/telemetry";

/**
 * Queuing background jobs with their class (#617). The app queues and schedules through here, never
 * with `boss.send` or `boss.schedule`, which would leave a job without a class.
 */

/** Queues one job, in its kind's default class unless `jobClass` says who waits for this one. */
export async function sendJob(
  boss: PgBoss,
  kind: JobKind,
  data: object,
  jobClass: JobClass = DEFAULT_JOB_CLASS[kind]
): Promise<string | null> {
  return boss.send(kind, data, { priority: jobPriority(jobClass) });
}

/** Schedules a kind; each run is queued in its default class. */
export async function scheduleJob(boss: PgBoss, kind: JobKind, cron: string): Promise<void> {
  await boss.schedule(kind, cron, {}, { priority: jobPriority(DEFAULT_JOB_CLASS[kind]) });
}

/**
 * Serves a kind. What its handler throws is reported (#657) and still fails the job, which the queue
 * keeps and retries without a line in the log.
 */
export async function workJobs<T extends object>(
  boss: PgBoss,
  kind: JobKind,
  handler: (jobs: Job<T>[]) => Promise<void>,
  /** More than one job at a time, for a kind that comes in bunches: the queue is only asked every two seconds. */
  batchSize = 1
): Promise<void> {
  await boss.work<T>(kind, { batchSize }, async (jobs) => {
    try {
      await handler(jobs);
    } catch (error) {
      reportError(error, { route: `job:${kind}` });
      throw error;
    }
  });
}

/**
 * Gives every waiting job of `kind` the priority its class and its wait call for: raised once higher
 * classes have held it back for its limit, back to its class after a retry, and the class of its
 * kind (or what `unclassed` reads from its data) for one queued without a class, as the release
 * before did. `marginMs` is how soon the next pass comes.
 */
export async function raiseOverdueJobs<T extends object>(
  boss: PgBoss,
  kind: JobKind,
  marginMs: number,
  unclassed: (data: T) => JobClass = () => DEFAULT_JOB_CLASS[kind]
): Promise<void> {
  const waiting = await boss.findJobs<T>(kind, { queued: true });
  const now = Date.now();

  for (const job of waiting) {
    // The wait that counts starts when the job last became due: when queued, delayed or failed.
    const since = Math.max(
      ...[job.createdOn, job.startAfter, job.completedOn].map((time) => (time ? new Date(time).getTime() : 0))
    );
    const priority = duePriority(classOfPriority(job.priority) ?? unclassed(job.data), now - since, marginMs);

    if (priority !== job.priority) {
      // Changes nothing if a worker has taken the job meanwhile.
      await boss.update(kind, undefined, { id: job.id, priority });
    }
  }
}
