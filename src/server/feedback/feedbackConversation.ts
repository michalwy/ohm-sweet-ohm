import "server-only";

import { getBuildCommitDate } from "@/lib/version";
import { prisma, type InstanceTransaction } from "@/server/db/prisma";

import { notifyNewFeedback } from "./feedbackNotify";
import { feedbackNumber } from "./feedbackNumber";
import {
  FEEDBACK_COMMENT_MAX,
  feedbackContextSchema,
  reporterActions,
  statusAfterAdminComment,
  statusAfterReporterComment,
  type FeedbackKind,
  type FeedbackSource,
  type FeedbackStatus,
  type ReporterStatus
} from "./feedbackPolicy";
import {
  getFeedbackReport,
  lifecycleAfter,
  type FeedbackCommentView,
  type FeedbackReportDetail
} from "./feedbackReports";
import { isFeedbackEnabled, requireFeedbackEnabled } from "./feedbackSetting";

/**
 * The conversation on a feedback report (#514, ADR 0041): an administrator's comments, and what a
 * reporter reads and does with their own reports. Only a report sent signed in, whose account still
 * exists, has a conversation; a reporter reads only their own reports, and anyone else's answer
 * exactly as a report that does not exist (`feedback-not-found`).
 */

function commentBody(body: string): string {
  const trimmed = body.trim();

  if (trimmed.length === 0 || trimmed.length > FEEDBACK_COMMENT_MAX) {
    throw new Error("invalid-comment");
  }

  return trimmed;
}

/**
 * An administrator's comment (#514). The report becomes `waiting` (on the reporter) unless `status`
 * names another, and remembers what it was, to return to when the reporter answers. Refused on a
 * report nobody can follow (`feedback-not-followable`). Throws `feedback-not-found`,
 * `invalid-comment`, `feedback-not-followable`.
 */
export async function addAdminFeedbackComment(
  reportId: string,
  adminUserId: string,
  input: { body: string; status?: FeedbackStatus },
  now: Date = new Date()
): Promise<FeedbackReportDetail> {
  requireFeedbackEnabled();

  const body = commentBody(input.body);

  await prisma.$transaction(async (tx) => {
    const report = await tx.feedbackReport.findUnique({
      where: { id: reportId },
      select: { userId: true, status: true, closedAt: true, deliveredAt: true, fixCommittedAt: true }
    });

    if (!report) {
      throw new Error("feedback-not-found");
    }

    if (!report.userId) {
      throw new Error("feedback-not-followable");
    }

    const next = statusAfterAdminComment(report.status, input.status);

    await tx.feedbackComment.create({ data: { reportId, author: "admin", authorUserId: adminUserId, body } });
    await tx.feedbackReport.update({
      where: { id: reportId },
      data: {
        status: next.status,
        ...(next.resumeStatus !== undefined ? { resumeStatus: next.resumeStatus } : {}),
        ...lifecycleAfter(report, { status: next.status, fixCommittedAt: report.fixCommittedAt }, now),
        lastCommentBy: "admin",
        lastCommentAt: now
      }
    });
  });

  return getFeedbackReport(reportId);
}

export type MyFeedbackSummary = {
  id: string;
  /** What people call it by (#723). */
  number: string;
  kind: FeedbackKind;
  message: string;
  status: ReporterStatus;
  createdAt: Date;
  updatedAt: Date;
  /** Who wrote last; "admin" means there is an answer to read. */
  lastCommentBy: "reporter" | "admin" | null;
  /** How it was sent, as the server marked it (#352). */
  source: FeedbackSource;
};

export type MyFeedbackDetail = MyFeedbackSummary & {
  /** The files sent with it, by name and size (#651); a reporter does not get them back (ADR 0042). */
  files: { name: string; size: number }[];
  comments: FeedbackCommentView[];
  canComment: boolean;
  canReopen: boolean;
  /** Until when it can be reopened; null while it is open. */
  reopenUntil: Date | null;
};

const reporterSelect = {
  id: true,
  kind: true,
  message: true,
  status: true,
  createdAt: true,
  updatedAt: true,
  lastCommentBy: true,
  closedAt: true,
  deliveredAt: true,
  fixCommittedAt: true
} as const;

/** The reporter's own reports, latest activity first, with the status as they see it (#514). */
export async function listMyFeedback(
  userId: string,
  { limit = 50, now = new Date() }: { limit?: number; now?: Date } = {}
): Promise<{ reports: MyFeedbackSummary[]; total: number }> {
  requireFeedbackEnabled();

  const build = getBuildCommitDate();
  const [rows, throughMcp, total] = await Promise.all([
    prisma.feedbackReport.findMany({
      where: { userId },
      select: reporterSelect,
      orderBy: [{ updatedAt: "desc" }, { id: "desc" }],
      take: limit
    }),
    // Asked as a filter, so that no report's whole context is read for one word of it.
    prisma.feedbackReport.findMany({
      where: { userId, context: { path: ["source"], equals: "mcp" } },
      select: { id: true }
    }),
    prisma.feedbackReport.count({ where: { userId } })
  ]);

  const sentThroughMcp = new Set(throughMcp.map((row) => row.id));

  return {
    reports: rows.map((row) => ({
      id: row.id,
      number: feedbackNumber(row.id),
      kind: row.kind,
      message: row.message,
      status: reporterActions(row, build, now).status,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
      lastCommentBy: row.lastCommentBy,
      source: sentThroughMcp.has(row.id) ? "mcp" : "app"
    })),
    total
  };
}

/**
 * How many of a person's reports wait for their answer (#654), for the menu, whichever workspace
 * they were sent from. Every page view asks, so it is one count over the index on the reporter, and
 * nothing at all while in-app feedback is off.
 */
export async function countFeedbackWaitingOnReporter(userId: string): Promise<number> {
  return isFeedbackEnabled() ? prisma.feedbackReport.count({ where: { userId, status: "waiting" } }) : 0;
}

/** One of the reporter's own reports with its conversation (#514); throws `feedback-not-found`. */
export async function getMyFeedback(userId: string, reportId: string, now: Date = new Date()): Promise<MyFeedbackDetail> {
  requireFeedbackEnabled();

  const row = await prisma.feedbackReport.findFirst({
    where: { id: reportId, userId },
    select: {
      ...reporterSelect,
      context: true,
      attachments: {
        orderBy: [{ createdAt: "asc" }, { id: "asc" }],
        select: { fileName: true, size: true }
      },
      comments: {
        orderBy: [{ createdAt: "asc" }, { id: "asc" }],
        select: { id: true, author: true, kind: true, body: true, createdAt: true }
      }
    }
  });

  if (!row) {
    throw new Error("feedback-not-found");
  }

  const actions = reporterActions(row, getBuildCommitDate(), now);

  return {
    id: row.id,
    number: feedbackNumber(row.id),
    kind: row.kind,
    message: row.message,
    status: actions.status,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    lastCommentBy: row.lastCommentBy,
    source: feedbackContextSchema.parse(row.context ?? {}).source ?? "app",
    files: row.attachments.map((file) => ({ name: file.fileName, size: file.size })),
    comments: row.comments,
    canComment: actions.canComment,
    canReopen: actions.canReopen,
    reopenUntil: actions.reopenUntil
  };
}

async function loadOwn(tx: InstanceTransaction, userId: string, reportId: string) {
  const row = await tx.feedbackReport.findFirst({
    where: { id: reportId, userId },
    select: { status: true, resumeStatus: true, closedAt: true, deliveredAt: true, fixCommittedAt: true }
  });

  if (!row) {
    throw new Error("feedback-not-found");
  }

  return row;
}

/**
 * The reporter's comment on their own open report (#514): an answer returns a report waiting on
 * them to the status it had, and a closed one is closed again from then. A done or closed report is
 * reopened instead (`feedback-closed`). Notifies the project, as a new report does. Throws
 * `feedback-not-found`, `invalid-comment`, `feedback-closed`.
 */
export async function commentOnMyFeedback(
  userId: string,
  reportId: string,
  body: string,
  now: Date = new Date()
): Promise<MyFeedbackDetail> {
  requireFeedbackEnabled();

  const text = commentBody(body);

  await prisma.$transaction(async (tx) => {
    const row = await loadOwn(tx, userId, reportId);

    if (!reporterActions(row, getBuildCommitDate(), now).canComment) {
      throw new Error("feedback-closed");
    }

    const status = statusAfterReporterComment(row.status, row.resumeStatus);

    await tx.feedbackComment.create({ data: { reportId, author: "reporter", authorUserId: userId, body: text } });
    await tx.feedbackReport.update({
      where: { id: reportId },
      data: {
        status,
        // An answer that returns the report to a closed status closes it again, now (#729).
        ...(status !== row.status
          ? { resumeStatus: null, ...lifecycleAfter(row, { status, fixCommittedAt: row.fixCommittedAt }, now) }
          : {}),
        lastCommentBy: "reporter",
        lastCommentAt: now
      }
    });
  });

  void notifyNewFeedback();

  return getMyFeedback(userId, reportId, now);
}

/**
 * The reporter reopens their own report within 30 days of it being done here or closed (#514): it
 * returns to `new`, its fix is forgotten, and the reason is kept as a comment marked `reopened`.
 * Notifies the project. Throws `feedback-not-found`, `invalid-comment`, `feedback-not-reopenable`.
 */
export async function reopenMyFeedback(
  userId: string,
  reportId: string,
  body: string,
  now: Date = new Date()
): Promise<MyFeedbackDetail> {
  requireFeedbackEnabled();

  const text = commentBody(body);

  await prisma.$transaction(async (tx) => {
    const row = await loadOwn(tx, userId, reportId);

    if (!reporterActions(row, getBuildCommitDate(), now).canReopen) {
      throw new Error("feedback-not-reopenable");
    }

    await tx.feedbackComment.create({
      data: { reportId, author: "reporter", authorUserId: userId, kind: "reopened", body: text }
    });
    await tx.feedbackReport.update({
      where: { id: reportId },
      data: {
        status: "new",
        resumeStatus: null,
        fixCommitSha: null,
        fixCommittedAt: null,
        closedAt: null,
        deliveredAt: null,
        lastCommentBy: "reporter",
        lastCommentAt: now
      }
    });
  });

  void notifyNewFeedback();

  return getMyFeedback(userId, reportId, now);
}
