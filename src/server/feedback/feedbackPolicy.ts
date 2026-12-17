import { z } from "zod";

/**
 * Pure rules of in-app feedback (#325): what a report may carry, how its page is redacted, what an
 * issue URL looks like, and how often one reporter may send. No Prisma or server infrastructure
 * here, so the rules are unit-testable; `feedbackReports.ts` applies them.
 */

export const FEEDBACK_KINDS = ["problem", "idea", "question"] as const;
/**
 * The stored statuses (#325, #514). `new` and `triaged` keep their values; the reporter sees them
 * under other names (`REPORTER_STATUSES`).
 */
export const FEEDBACK_STATUSES = ["new", "triaged", "in_progress", "waiting", "resolved", "dismissed"] as const;

/**
 * How a report reached OSO (#352): the app's "Send feedback" dialog, or the `send_feedback` MCP
 * tool. Set by the server from the way the report arrived, never taken from what the sender says.
 */
export const FEEDBACK_SOURCES = ["app", "mcp"] as const;

export type FeedbackKind = (typeof FEEDBACK_KINDS)[number];
export type FeedbackSource = (typeof FEEDBACK_SOURCES)[number];
export type FeedbackStatus = (typeof FEEDBACK_STATUSES)[number];

export const FEEDBACK_COMMENT_AUTHORS = ["reporter", "admin"] as const;
export type FeedbackCommentAuthor = (typeof FEEDBACK_COMMENT_AUTHORS)[number];

/**
 * The status as the reporter sees it (#514), never stored: `accepted` is `triaged`; a `resolved`
 * report is `fix_ready` until this instance runs a build that contains its fix, then `done`;
 * `closed` is `dismissed`.
 */
export const REPORTER_STATUSES = ["new", "accepted", "in_progress", "waiting", "fix_ready", "done", "closed"] as const;
export type ReporterStatus = (typeof REPORTER_STATUSES)[number];

/** Days after a report is done (here) or closed during which its reporter may reopen it (#514). */
export const FEEDBACK_REOPEN_DAYS = 30;

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Whether a build contains a fix (#514, ADR 0041): `main` takes rebase merges only, so its history
 * is linear and committer times only grow — a commit is in a build of `main` exactly when its time
 * is not later than the build's. A build without a commit time (a local checkout) is taken to
 * contain every fix; a resolution without a fix is delivered at once.
 */
export function isFixInBuild(fixCommittedAt: Date | null, buildCommittedAt: Date | null): boolean {
  return fixCommittedAt === null || buildCommittedAt === null || fixCommittedAt.getTime() <= buildCommittedAt.getTime();
}

type ReporterView = {
  status: FeedbackStatus;
  deliveredAt: Date | null;
  closedAt: Date | null;
  fixCommittedAt: Date | null;
};

/** The reporter's status of a report on an instance whose build is `buildCommittedAt` (#514). */
export function reporterStatus(report: ReporterView, buildCommittedAt: Date | null): ReporterStatus {
  switch (report.status) {
    case "new":
      return "new";
    case "triaged":
      return "accepted";
    case "in_progress":
      return "in_progress";
    case "waiting":
      return "waiting";
    case "dismissed":
      return "closed";
    case "resolved":
      return report.deliveredAt || isFixInBuild(report.fixCommittedAt, buildCommittedAt) ? "done" : "fix_ready";
  }
}

/**
 * Until when the reporter may reopen a report (#514): 30 days after it became done here
 * (`deliveredAt`) or was closed without change (`closedAt`); null while it is open or its fix has
 * not reached this instance yet.
 */
export function reopenUntil(report: ReporterView): Date | null {
  const from = report.status === "dismissed" ? report.closedAt : report.status === "resolved" ? report.deliveredAt : null;

  return from ? new Date(from.getTime() + FEEDBACK_REOPEN_DAYS * DAY_MS) : null;
}

/** What a reporter may do with their own report now (#514). */
export function reporterActions(report: ReporterView, buildCommittedAt: Date | null, now: Date) {
  const status = reporterStatus(report, buildCommittedAt);
  const until = reopenUntil(report);
  const finished = status === "done" || status === "closed";

  return {
    status,
    canComment: !finished,
    canReopen: finished && until !== null && now.getTime() <= until.getTime(),
    reopenUntil: until
  };
}

/**
 * The status a report moves to when an administrator comments (#514): the one named, or `waiting`
 * (on the reporter). When it becomes `waiting`, the status it had is remembered to return to.
 */
export function statusAfterAdminComment(current: FeedbackStatus, named: FeedbackStatus | undefined) {
  const status = named ?? "waiting";

  return {
    status,
    resumeStatus: status === "waiting" ? (current === "waiting" ? undefined : current) : null
  };
}

/** The status a report returns to when its reporter answers (#514): the one a question interrupted. */
export function statusAfterReporterComment(current: FeedbackStatus, resumeStatus: FeedbackStatus | null): FeedbackStatus {
  return current === "waiting" ? (resumeStatus ?? "triaged") : current;
}

/** Whether a status closes a report (#514): resolved or dismissed. */
export function isClosingStatus(status: FeedbackStatus): boolean {
  return status === "resolved" || status === "dismissed";
}

export const FEEDBACK_COMMENT_MAX = 4000;
export const FEEDBACK_NOTE_MAX = 4000;

const COMMIT_SHA = /^[0-9a-f]{7,40}$/;

/**
 * A fix's commit (#514): a hexadecimal SHA (7–40 characters, lower-cased) and an ISO 8601 committer
 * time, both or neither; two empty strings clear it. Throws `invalid-fix-commit`.
 */
export function normalizeFixCommit(input: { sha?: string; committedAt?: string }):
  | { fixCommitSha: string | null; fixCommittedAt: Date | null }
  | undefined {
  if (input.sha === undefined && input.committedAt === undefined) {
    return undefined;
  }

  const sha = (input.sha ?? "").trim().toLowerCase();
  const committedAt = (input.committedAt ?? "").trim();

  if (sha === "" && committedAt === "") {
    return { fixCommitSha: null, fixCommittedAt: null };
  }

  const time = Date.parse(committedAt);

  if (!COMMIT_SHA.test(sha) || !/^\d{4}-\d{2}-\d{2}T/.test(committedAt) || Number.isNaN(time)) {
    throw new Error("invalid-fix-commit");
  }

  return { fixCommitSha: sha, fixCommittedAt: new Date(time) };
}

export const FEEDBACK_MESSAGE_MAX = 4000;
export const FEEDBACK_ISSUE_URL_MAX = 300;
export const FEEDBACK_RECENT_ERRORS_MAX = 5;

/**
 * The diagnostic context the browser attaches to a report. Every field is optional and bounded: the
 * browser is not trusted to send any of it, and an over-long value is cut rather than refused, so
 * a report is never lost to its own context.
 */
const boundedString = (max: number) =>
  z
    .string()
    .transform((value) => value.slice(0, max))
    .optional()
    .catch(undefined);

const dimension = z.number().int().min(0).max(100_000);

export const feedbackContextSchema = z
  .object({
    path: boundedString(2000),
    userAgent: boundedString(500),
    language: boundedString(50),
    timeZone: boundedString(100),
    theme: boundedString(20),
    clientTime: boundedString(40),
    viewport: z.object({ width: dimension, height: dimension }).optional().catch(undefined),
    recentErrors: z
      .array(z.string().transform((value) => value.slice(0, 500)))
      .transform((errors) => errors.slice(-FEEDBACK_RECENT_ERRORS_MAX))
      .optional()
      .catch(undefined),
    /** Set by the server only (`submitFeedback`); absent on reports sent before #352 (the app). */
    source: z.enum(FEEDBACK_SOURCES).optional().catch(undefined)
  })
  .catch({});

export type FeedbackContext = z.output<typeof feedbackContextSchema>;

/** What the browser sends with "Send feedback". */
export const feedbackSubmissionSchema = z.object({
  kind: z.enum(FEEDBACK_KINDS),
  message: z.string().trim().min(1).max(FEEDBACK_MESSAGE_MAX),
  /** The workspace the reporter is in; kept only when the signed-in reporter is a member. */
  workspaceSlug: z.string().max(200).optional(),
  context: feedbackContextSchema.optional().default({})
});

export type FeedbackSubmission = z.input<typeof feedbackSubmissionSchema>;

/** Query parameters whose value is replaced by `[redacted]` before a page is stored. */
const SENSITIVE_PARAM = /token|code|secret|password|passwd|state|key|session|auth|signature|verifier|credential/i;

/**
 * The page a report was sent from, as stored: path and query string, with the value of every
 * parameter that may carry a credential replaced by `[redacted]`, and no fragment. Null when there
 * is no usable path.
 */
export function redactFeedbackPath(raw: string | undefined): string | null {
  if (!raw) {
    return null;
  }

  let url: URL;

  try {
    url = new URL(raw, "http://oso.invalid");
  } catch {
    return null;
  }

  const params = new URLSearchParams();

  for (const [key, value] of url.searchParams) {
    params.append(key, SENSITIVE_PARAM.test(key) ? "[redacted]" : value);
  }

  const query = params.toString().replaceAll("%5Bredacted%5D", "[redacted]");

  return `${url.pathname}${query ? `?${query}` : ""}`.slice(0, 2000);
}

const GITHUB_ISSUE_URL = /^https:\/\/github\.com\/[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})\/[A-Za-z0-9._-]{1,100}\/issues\/[1-9]\d{0,9}$/;

/** Whether `value` is a GitHub issue URL: https://github.com/<owner>/<repo>/issues/<n>. */
export function isGitHubIssueUrl(value: string): boolean {
  return value.length <= FEEDBACK_ISSUE_URL_MAX && GITHUB_ISSUE_URL.test(value);
}

/**
 * A change to a report. An omitted field keeps its value; an empty `issueUrl` clears it. Throws
 * `invalid-issue-url` for anything else that is not a GitHub issue URL.
 */
export function normalizeFeedbackUpdate(input: { status?: FeedbackStatus; issueUrl?: string }): {
  status?: FeedbackStatus;
  issueUrl?: string | null;
} {
  const update: { status?: FeedbackStatus; issueUrl?: string | null } = {};

  if (input.status !== undefined) {
    update.status = input.status;
  }

  if (input.issueUrl !== undefined) {
    const issueUrl = input.issueUrl.trim();

    if (issueUrl === "") {
      update.issueUrl = null;
    } else if (isGitHubIssueUrl(issueUrl)) {
      update.issueUrl = issueUrl;
    } else {
      throw new Error("invalid-issue-url");
    }
  }

  return update;
}

/** How many reports one reporter (an account, or an address when anonymous) may send per window. */
export const FEEDBACK_RATE_LIMIT = { limit: 5, windowMs: 10 * 60 * 1000 } as const;

/**
 * How many anonymous reports the whole instance takes per window (#536), whatever address each
 * claims: the per-address limit holds only as far as the address can be trusted.
 */
export const FEEDBACK_ANONYMOUS_RATE_LIMIT = { limit: 20, windowMs: 60 * 60 * 1000 } as const;

/**
 * A fixed-window counter per key, in memory. It returns whether one more event is allowed for the
 * key now, and counts it when it is. Old windows are dropped as keys are seen. When `maxKeys` keys
 * hold a current window, a new key is refused (#536) rather than the map cleared: clearing it would
 * reset every key's count, so many keys would buy a reporter a fresh limit.
 */
export function createFixedWindowLimiter({
  limit,
  windowMs,
  maxKeys = 10_000
}: {
  limit: number;
  windowMs: number;
  maxKeys?: number;
}) {
  const windows = new Map<string, { start: number; count: number }>();

  return function allow(key: string, now: number = Date.now()): boolean {
    const current = windows.get(key);

    if (!current || now - current.start >= windowMs) {
      if (!current && windows.size >= maxKeys) {
        for (const [seen, window] of windows) {
          if (now - window.start >= windowMs) {
            windows.delete(seen);
          }
        }

        if (windows.size >= maxKeys) {
          return false;
        }
      }

      windows.set(key, { start: now, count: 1 });
      return true;
    }

    if (current.count >= limit) {
      return false;
    }

    current.count += 1;
    return true;
  };
}

/**
 * Characters a reader cannot see (#537): C0 and C1 controls other than tab and line breaks,
 * zero-width characters, bidirectional overrides and isolates, the byte order mark, line and
 * paragraph separators, and Unicode tag characters. A report's text is handed to an assistant, and
 * text it cannot show a person is text nobody checked.
 */
const INVISIBLE =
  /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2060-\u2069\ufeff]|[\u{e0000}-\u{e007f}]/gu;

export function stripInvisible(text: string): string {
  return text.replace(INVISIBLE, "");
}

/** `value` with `stripInvisible` applied to every string in it, at any depth. */
export function stripInvisibleDeep<T>(value: T): T {
  if (typeof value === "string") {
    return stripInvisible(value) as T;
  }

  if (Array.isArray(value)) {
    return value.map((item) => stripInvisibleDeep(item)) as T;
  }

  if (value !== null && typeof value === "object" && Object.getPrototypeOf(value) === Object.prototype) {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>).map(([key, item]) => [key, stripInvisibleDeep(item)])
    ) as T;
  }

  return value;
}
