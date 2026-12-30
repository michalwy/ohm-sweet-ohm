import "server-only";

import type { Prisma } from "@/generated/prisma/client";
import { getAppVersion, getBuildCommitDate } from "@/lib/version";
import { instanceTaskDb, prisma, userDb } from "@/server/db/prisma";
import { consumeRateLimit } from "@/server/db/rateLimits";

import {
  FEEDBACK_ANONYMOUS_RATE_LIMIT,
  FEEDBACK_RATE_LIMIT,
  feedbackContextSchema,
  feedbackSubmissionSchema,
  isClosingStatus,
  isFixInBuild,
  normalizeFeedbackUpdate,
  normalizeFixCommit,
  reporterStatus,
  type FeedbackCommentAuthor,
  redactFeedbackPath,
  type FeedbackContext,
  type FeedbackKind,
  type FeedbackSource,
  type FeedbackStatus,
  type ReporterStatus
} from "./feedbackPolicy";
import {
  attachmentLimitError,
  detectImageType,
  type FeedbackAttachmentError,
  FEEDBACK_ATTACHMENT_PENDING_MAX_BYTES,
  FEEDBACK_ATTACHMENT_USER_DAILY_BYTES,
  FEEDBACK_DOWNLOAD_TYPE,
  safeAttachmentName
} from "./feedbackAttachmentPolicy";
import { notifyNewFeedback } from "./feedbackNotify";
import { feedbackNumber, parseFeedbackNumber } from "./feedbackNumber";
import { requireFeedbackEnabled } from "./feedbackSetting";
import { countUse } from "@/server/telemetry/usage";

/**
 * In-app feedback (#325): saving a report from anyone, signed in or not, and reading and triaging
 * reports for instance administrators. Callers check the administrator (`adminActionCore.ts`,
 * `feedbackApi.ts`). Saving answers a signed-in reporter with the report's id and number, and anyone
 * else with the number alone; what a signed-in reporter reads back is in `feedbackConversation.ts` (#514).
 */

/**
 * How many reports one reporter, and all anonymous reporters together, may send (#536). Counted in
 * the database, so every copy of the app shares the counts (#550).
 */
const allowReport = (rateKey: string) => consumeRateLimit(`feedback-report:${rateKey}`, FEEDBACK_RATE_LIMIT);
const allowAnonymousReport = () => consumeRateLimit("feedback-report:anonymous", FEEDBACK_ANONYMOUS_RATE_LIMIT);
const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Whether `bytes` more of files fit the quotas (#536): the reporter's files of the last 24 hours,
 * and every file on a report still `new`, stay within their caps.
 */
async function attachmentsFitQuota(userId: string, bytes: number): Promise<boolean> {
  const [mine, pending] = await Promise.all([
    prisma.feedbackAttachment.aggregate({
      _sum: { size: true },
      where: { createdAt: { gte: new Date(Date.now() - DAY_MS) }, report: { userId } }
    }),
    prisma.feedbackAttachment.aggregate({ _sum: { size: true }, where: { report: { status: "new" } } })
  ]);

  return (
    (mine._sum.size ?? 0) + bytes <= FEEDBACK_ATTACHMENT_USER_DAILY_BYTES &&
    (pending._sum.size ?? 0) + bytes <= FEEDBACK_ATTACHMENT_PENDING_MAX_BYTES
  );
}

/** What a signed-in reporter learns about the report they have just sent (#653); `number` is for people (#723). */
export type SentFeedback = { id: string; number: string };
/** What an anonymous one learns: never the id. */
export type SentAnonymousFeedback = { id?: undefined; number: string };

type SubmitFeedbackInput = {
  userId: string | null;
  clientKey: string;
  submission: unknown;
  source?: FeedbackSource;
  /** Files sent with the report (#515): at most 5, 10 MB each, 20 MB together. */
  attachments?: readonly FeedbackAttachmentUpload[];
};

export type SubmitFeedbackError = "invalid-feedback" | "feedback-rate-limited" | FeedbackAttachmentError;

/**
 * Saves a report. `userId` is the signed-in reporter, or null when anonymous; `clientKey` names an
 * anonymous reporter for the rate limit (their address). The workspace is kept only when the
 * reporter is signed in and a member of it. `source` is how the report arrived (#352): the app's
 * dialog (the default) or the MCP tool; whatever `source` the submission's context claims is
 * replaced by it. Throws `invalid-feedback` or `feedback-rate-limited`, or an attachment error.
 *
 * Limits (#536): files only from a signed-in reporter, within the reporter's daily quota and the
 * instance's quota of untriaged files; anonymous reports also count against an instance-wide limit,
 * asked before the per-address one.
 *
 * Answers with the report's number (#723), and its id for a signed-in reporter, who can open it; an
 * anonymous one cannot, and gets the number alone.
 */
export async function submitFeedback(input: SubmitFeedbackInput & { userId: string }): Promise<SentFeedback>;
export async function submitFeedback(input: SubmitFeedbackInput): Promise<SentFeedback | SentAnonymousFeedback>;
export async function submitFeedback(input: SubmitFeedbackInput): Promise<SentFeedback | SentAnonymousFeedback> {
  requireFeedbackEnabled();

  const parsed = feedbackSubmissionSchema.safeParse(input.submission);

  if (!parsed.success) {
    throw new Error("invalid-feedback");
  }

  const attachments = input.attachments ?? [];
  const attachmentError = attachmentLimitError(attachments.map((file) => file.bytes.byteLength));

  if (attachmentError) {
    throw new Error(attachmentError);
  }

  if (attachments.length > 0 && !input.userId) {
    throw new Error("feedback-attachments-sign-in");
  }

  const rateKey = input.userId ? `user:${input.userId}` : `client:${input.clientKey}`;

  if ((!input.userId && !(await allowAnonymousReport())) || !(await allowReport(rateKey))) {
    throw new Error("feedback-rate-limited");
  }

  const attachmentBytes = attachments.reduce((sum, file) => sum + file.bytes.byteLength, 0);

  if (input.userId && attachmentBytes > 0 && !(await attachmentsFitQuota(input.userId, attachmentBytes))) {
    throw new Error("feedback-attachments-quota");
  }

  const { kind, message, workspaceSlug, context } = parsed.data;
  const workspace =
    input.userId && workspaceSlug
      ? await userDb(input.userId).workspace.findFirst({
          where: { slug: workspaceSlug, members: { some: { userId: input.userId } } },
          select: { id: true }
        })
      : null;
  // The source is the server's to say; an app report keeps the shape it had before #352.
  const { path, ...rest } = context;
  delete rest.source;
  const stored = input.source === "mcp" ? { ...rest, source: "mcp" as const } : rest;

  const { id } = await prisma.feedbackReport.create({
    select: { id: true },
    data: {
      kind,
      message,
      userId: input.userId,
      workspaceId: workspace?.id ?? null,
      path: redactFeedbackPath(path),
      appVersion: getAppVersion(),
      context: stored as Prisma.InputJsonObject,
      ...(attachments.length > 0
        ? {
            attachments: {
              create: attachments.map((file) => ({
                fileName: safeAttachmentName(file.name),
                declaredType: file.declaredType?.slice(0, 100) || null,
                contentType: detectImageType(file.bytes) ?? FEEDBACK_DOWNLOAD_TYPE,
                size: file.bytes.byteLength,
                data: new Uint8Array(file.bytes)
              }))
            }
          }
        : {})
    }
  });

  // Fire and forget (#326): not awaited, never throws, so it cannot fail or slow the report.
  void notifyNewFeedback();
  countUse("feedback_sent", { workspaceId: workspace?.id ?? null, work: id });

  const number = feedbackNumber(id);

  return input.userId ? { id, number } : { number };
}

export type FeedbackReportSummary = {
  id: string;
  /** What people call it by (#723); two reports can share one. */
  number: string;
  kind: FeedbackKind;
  status: FeedbackStatus;
  message: string;
  issueUrl: string | null;
  createdAt: Date;
  updatedAt: Date;
  reporter: { userId: string; email: string } | null;
  workspace: { id: string; slug: string; name: string } | null;
  /** Who wrote last in the conversation (#514); null when nobody has. */
  lastCommentBy: FeedbackCommentAuthor | null;
};

/** A file as it arrives (#515): its name, what the sender declared it to be, and its bytes. */
export type FeedbackAttachmentUpload = { name: string; declaredType?: string | null; bytes: Uint8Array };

/** A stored file as a report lists it (#515); its bytes are read with `getFeedbackAttachment`. */
export type FeedbackAttachmentView = {
  id: string;
  name: string;
  size: number;
  /** What it is served as: an image type, or application/octet-stream (a download). */
  type: string;
};

export type FeedbackCommentView = {
  id: string;
  author: FeedbackCommentAuthor;
  kind: "comment" | "reopened";
  body: string;
  createdAt: Date;
};

export type FeedbackReportDetail = FeedbackReportSummary & {
  path: string | null;
  appVersion: string;
  context: Omit<FeedbackContext, "path">;
  adminNote: string | null;
  fixCommitSha: string | null;
  fixCommittedAt: Date | null;
  closedAt: Date | null;
  deliveredAt: Date | null;
  /** The status the reporter sees on this instance (#514). */
  reporterStatus: ReporterStatus;
  /** Whether the report has a conversation: it was sent signed in and the account still exists. */
  followable: boolean;
  comments: FeedbackCommentView[];
  attachments: FeedbackAttachmentView[];
};

const reportInclude = {
  user: { select: { id: true, email: true } },
  workspace: { select: { id: true, slug: true, name: true } }
} as const;

const detailInclude = {
  ...reportInclude,
  comments: {
    orderBy: [{ createdAt: "asc" }, { id: "asc" }] as Prisma.FeedbackCommentOrderByWithRelationInput[],
    select: { id: true, author: true, kind: true, body: true, createdAt: true }
  },
  attachments: {
    orderBy: [{ createdAt: "asc" }, { id: "asc" }] as Prisma.FeedbackAttachmentOrderByWithRelationInput[],
    select: { id: true, fileName: true, size: true, contentType: true }
  }
} satisfies Prisma.FeedbackReportInclude;

type ReportRow = Prisma.FeedbackReportGetPayload<{ include: typeof reportInclude }>;
type DetailRow = Prisma.FeedbackReportGetPayload<{ include: typeof detailInclude }>;

function toSummary(row: ReportRow): FeedbackReportSummary {
  return {
    id: row.id,
    number: feedbackNumber(row.id),
    kind: row.kind,
    status: row.status,
    message: row.message,
    issueUrl: row.issueUrl,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    reporter: row.user ? { userId: row.user.id, email: row.user.email } : null,
    workspace: row.workspace,
    lastCommentBy: row.lastCommentBy
  };
}

function toDetail(row: DetailRow): FeedbackReportDetail {
  // The page is stored in its own column, redacted; a `path` in the JSON is never shown.
  const context: Omit<FeedbackContext, "path"> = feedbackContextSchema.parse(row.context ?? {});
  delete (context as FeedbackContext).path;

  return {
    ...toSummary(row),
    path: row.path,
    appVersion: row.appVersion,
    context,
    adminNote: row.adminNote,
    fixCommitSha: row.fixCommitSha,
    fixCommittedAt: row.fixCommittedAt,
    closedAt: row.closedAt,
    deliveredAt: row.deliveredAt,
    reporterStatus: reporterStatus(row, getBuildCommitDate()),
    followable: row.userId !== null,
    comments: row.comments,
    attachments: row.attachments.map((file) => ({
      id: file.id,
      name: file.fileName,
      size: file.size,
      type: file.contentType
    }))
  };
}

/**
 * One stored file of a report, with its bytes (#515), for an administrator; the caller checks that.
 * Throws `feedback-attachment-not-found` when the report has no such file. The type is read from the
 * bytes again, so a row can never serve as an image what is not one.
 */
export async function getFeedbackAttachment(reportId: string, attachmentId: string) {
  requireFeedbackEnabled();

  const row = await prisma.feedbackAttachment.findFirst({
    where: { id: attachmentId, reportId },
    select: { id: true, fileName: true, size: true, data: true }
  });

  if (!row) {
    throw new Error("feedback-attachment-not-found");
  }

  const bytes = new Uint8Array(row.data);
  const image = detectImageType(bytes);

  return { id: row.id, name: row.fileName, size: row.size, type: image ?? FEEDBACK_DOWNLOAD_TYPE, image: image !== null, bytes };
}

/**
 * The ids of every report with this number (#723), however it was typed; two reports can share one.
 * The number is stored nowhere, so each report's is worked out: a hash each, over the ids alone.
 */
async function reportIdsWithNumber(typed: string): Promise<string[]> {
  const number = parseFeedbackNumber(typed);

  if (!number) {
    return [];
  }

  const rows = await prisma.feedbackReport.findMany({ select: { id: true } });

  return rows.map((row) => row.id).filter((id) => feedbackNumber(id) === number);
}

/**
 * Reports, newest first, optionally of one status, with one number (#723), or only those that need
 * attention (#514): new, or whose reporter wrote last. `total` counts every match.
 */
export async function listFeedbackReports({
  status,
  needsAttention = false,
  number,
  limit = 50
}: {
  status?: FeedbackStatus;
  needsAttention?: boolean;
  /** As somebody typed it; one that cannot be a number matches nothing. */
  number?: string;
  limit?: number;
} = {}): Promise<{ reports: FeedbackReportSummary[]; total: number }> {
  requireFeedbackEnabled();

  const where: Prisma.FeedbackReportWhereInput = {
    ...(status ? { status } : {}),
    ...(number !== undefined ? { id: { in: await reportIdsWithNumber(number) } } : {}),
    ...(needsAttention ? { OR: [{ status: "new" }, { lastCommentBy: "reporter" }] } : {})
  };
  // An administrator's list names the workspace each report came from: the directory's way through.
  const [rows, total] = await Promise.all([
    instanceTaskDb("workspace-directory").feedbackReport.findMany({
      where,
      include: reportInclude,
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      take: limit
    }),
    prisma.feedbackReport.count({ where })
  ]);

  return { reports: rows.map(toSummary), total };
}

/** How many reports need attention: new, or the reporter wrote last (#514); of one reporter, if named. */
export function countNewFeedbackReports({ userId }: { userId?: string } = {}): Promise<number> {
  return prisma.feedbackReport.count({ where: { userId, OR: [{ status: "new" }, { lastCommentBy: "reporter" }] } });
}

/** One report with its context and conversation; throws `feedback-not-found`. */
export async function getFeedbackReport(id: string): Promise<FeedbackReportDetail> {
  requireFeedbackEnabled();

  // The report names its workspace, which only the administrators' directory may read by itself.
  const row = await instanceTaskDb("workspace-directory").feedbackReport.findUnique({
    where: { id },
    include: detailInclude
  });

  if (!row) {
    throw new Error("feedback-not-found");
  }

  return toDetail(row);
}

type LifecycleRow = {
  status: FeedbackStatus;
  closedAt: Date | null;
  deliveredAt: Date | null;
  fixCommittedAt: Date | null;
};

/**
 * `closedAt` and `deliveredAt` after a change of status or fix (#514): a report that becomes
 * resolved or dismissed is closed now (and keeps its time while it stays so); a resolved one is
 * delivered once this instance's build contains its fix — at once without one — and keeps that time
 * while nothing about the fix changes. Any other status clears both.
 */
export function lifecycleAfter(
  before: LifecycleRow,
  after: { status: FeedbackStatus; fixCommittedAt: Date | null },
  now: Date,
  buildCommittedAt: Date | null = getBuildCommitDate()
): { closedAt: Date | null; deliveredAt: Date | null } {
  if (!isClosingStatus(after.status)) {
    return { closedAt: null, deliveredAt: null };
  }

  const closedAt = before.status === after.status && before.closedAt ? before.closedAt : now;

  if (after.status !== "resolved") {
    return { closedAt, deliveredAt: null };
  }

  const fixUnchanged =
    before.status === "resolved" && (before.fixCommittedAt?.getTime() ?? null) === (after.fixCommittedAt?.getTime() ?? null);
  const deliveredAt =
    fixUnchanged && before.deliveredAt
      ? before.deliveredAt
      : isFixInBuild(after.fixCommittedAt, buildCommittedAt)
        ? now
        : null;

  return { closedAt, deliveredAt };
}

export type FeedbackUpdate = {
  status?: FeedbackStatus;
  issueUrl?: string;
  adminNote?: string;
  fixCommitSha?: string;
  fixCommittedAt?: string;
};

/**
 * Changes a report (#325, #514): its status, the GitHub issue it became, the triager's note and the
 * fix's commit. An omitted field keeps its value; an empty `issueUrl` or `adminNote` clears it, and
 * an empty SHA with an empty time clears the fix. Throws `feedback-not-found`, `invalid-issue-url`
 * or `invalid-fix-commit`.
 */
export async function updateFeedbackReport(id: string, input: FeedbackUpdate, now: Date = new Date()): Promise<FeedbackReportDetail> {
  requireFeedbackEnabled();

  const data: Prisma.FeedbackReportUpdateInput = {
    ...normalizeFeedbackUpdate({ status: input.status, issueUrl: input.issueUrl })
  };
  const fix = normalizeFixCommit({ sha: input.fixCommitSha, committedAt: input.fixCommittedAt });

  if (input.adminNote !== undefined) {
    data.adminNote = input.adminNote.trim() === "" ? null : input.adminNote.trim();
  }

  await prisma.$transaction(async (tx) => {
    const existing = await tx.feedbackReport.findUnique({
      where: { id },
      select: { status: true, closedAt: true, deliveredAt: true, fixCommittedAt: true }
    });

    if (!existing) {
      throw new Error("feedback-not-found");
    }

    const status = input.status ?? existing.status;
    const fixCommittedAt = fix ? fix.fixCommittedAt : existing.fixCommittedAt;

    await tx.feedbackReport.update({
      where: { id },
      data: {
        ...data,
        ...(fix ?? {}),
        ...lifecycleAfter(existing, { status, fixCommittedAt }, now),
        // A status set by hand ends any question waiting to be answered.
        ...(input.status !== undefined && input.status !== "waiting" ? { resumeStatus: null } : {})
      }
    });
  });

  return getFeedbackReport(id);
}

/**
 * Marks resolved reports whose fix this instance's build contains as delivered (#514, ADR 0041).
 * The worker runs it when it starts — a deploy starts it — and hourly, so a report becomes "Done"
 * here once the release with its fix runs here. Returns how many reports it marked.
 */
export async function deliverFeedbackFixes(
  now: Date = new Date(),
  buildCommittedAt: Date | null = getBuildCommitDate()
): Promise<number> {
  const { count } = await prisma.feedbackReport.updateMany({
    where: {
      status: "resolved",
      deliveredAt: null,
      ...(buildCommittedAt ? { OR: [{ fixCommittedAt: null }, { fixCommittedAt: { lte: buildCommittedAt } }] } : {})
    },
    data: { deliveredAt: now }
  });

  return count;
}
