/**
 * Who waits for a background job, and so which one a free worker takes first (#617, ADR 0017).
 *
 * pg-boss takes the highest `priority` of a queue first, then the oldest job. The priority is the
 * class of the job; a job that higher classes have held back for its class's limit is raised above
 * every class (`duePriority`), by the worker (`raiseOverdueJobs`).
 */

/** From the highest. */
export const JOB_CLASSES = ["interactive", "soon", "background", "housekeeping"] as const;

export type JobClass = (typeof JOB_CLASSES)[number];

/** Every kind of job; each is a queue of its own. */
export const JOB_KINDS = [
  "workspace-deletion",
  "retention-check",
  "account-purge",
  "feedback-fix-delivery",
  "ended-records-removal",
  "feedback-retention",
  "picture-preparation",
  "file-removal",
  "file-clean-up"
] as const;

export type JobKind = (typeof JOB_KINDS)[number];

/** The class of a job queued without one of its own. A new kind does not compile until it has one. */
export const DEFAULT_JOB_CLASS: Record<JobKind, JobClass> = {
  // Who asks has their answer already; the sweep queues its own as `housekeeping` (`deletionJobClass`).
  "workspace-deletion": "background",
  "retention-check": "housekeeping",
  "account-purge": "housekeeping",
  "feedback-fix-delivery": "housekeeping",
  "ended-records-removal": "housekeeping",
  "feedback-retention": "housekeeping",
  // The search for pictures that wait; one somebody has just added is `interactive` (`queuePicturePreparation`).
  "picture-preparation": "background",
  "file-removal": "housekeeping",
  "file-clean-up": "housekeeping"
};

const MINUTE_MS = 60_000;

/** How long higher classes may hold back a job of each class. Nothing is above `interactive`. */
export const MAX_HELD_BACK_MS: Record<JobClass, number | null> = {
  interactive: null,
  soon: 10 * MINUTE_MS,
  background: 60 * MINUTE_MS,
  housekeeping: 24 * 60 * MINUTE_MS
};

const CLASS_PRIORITY: Record<JobClass, number> = {
  interactive: 40,
  soon: 30,
  background: 20,
  housekeeping: 10
};

/**
 * The priority of a job that has waited its limit. The lower the class, the higher it is: otherwise
 * a long line of overdue `background` jobs would hold a `housekeeping` one back past its own limit.
 * One value per class, so that a raised job still says which class it has.
 */
const OVERDUE_PRIORITY: Record<JobClass, number> = {
  interactive: CLASS_PRIORITY.interactive,
  soon: 110,
  background: 120,
  housekeeping: 130
};

export function jobPriority(jobClass: JobClass): number {
  return CLASS_PRIORITY[jobClass];
}

/** The class a priority stands for, raised or not; null for a job queued without a class. */
export function classOfPriority(priority: number): JobClass | null {
  return (
    JOB_CLASSES.find((jobClass) => CLASS_PRIORITY[jobClass] === priority || OVERDUE_PRIORITY[jobClass] === priority) ??
    null
  );
}

/**
 * The priority a waiting job of `jobClass` has after waiting `waitedMs`. It is raised `marginMs`
 * before the limit, so that it is in front by the time the limit is reached.
 */
export function duePriority(jobClass: JobClass, waitedMs: number, marginMs: number): number {
  const limit = MAX_HELD_BACK_MS[jobClass];
  return limit !== null && waitedMs >= limit - marginMs ? OVERDUE_PRIORITY[jobClass] : CLASS_PRIORITY[jobClass];
}
