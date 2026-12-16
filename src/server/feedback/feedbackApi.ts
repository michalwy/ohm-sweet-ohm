import "server-only";

import { implementUserOperation } from "@/server/api/execute";
import { requireInstanceAdminActor } from "@/server/admin/instanceAdmin";

import {
  adminGetFeedbackOperation,
  adminListFeedbackOperation,
  adminUpdateFeedbackOperation,
  sendFeedbackOperation
} from "./feedbackOperations";
import {
  getFeedbackReport,
  listFeedbackReports,
  submitFeedback,
  updateFeedbackReport,
  type FeedbackReportDetail,
  type FeedbackReportSummary
} from "./feedbackReports";

/**
 * The feedback MCP tools' implementations: the administrator's (#325), each checking the instance
 * administrator first, and sending feedback (#352), open to every connection.
 */

export function toFeedbackSummaryOutput(report: FeedbackReportSummary) {
  return {
    id: report.id,
    kind: report.kind,
    status: report.status,
    message: report.message,
    issueUrl: report.issueUrl,
    createdAt: report.createdAt.toISOString(),
    updatedAt: report.updatedAt.toISOString(),
    reporter: report.reporter,
    workspace: report.workspace
  };
}

export function toFeedbackDetailOutput(report: FeedbackReportDetail) {
  return {
    ...toFeedbackSummaryOutput(report),
    path: report.path,
    appVersion: report.appVersion,
    context: report.context
  };
}

export const adminListFeedbackImplementation = implementUserOperation(
  adminListFeedbackOperation,
  async (actor, input) => {
    await requireInstanceAdminActor(actor, { write: false });

    const { reports, total } = await listFeedbackReports({ status: input.status, limit: input.limit });

    return { reports: reports.map(toFeedbackSummaryOutput), total };
  }
);

export const adminGetFeedbackImplementation = implementUserOperation(
  adminGetFeedbackOperation,
  async (actor, input) => {
    await requireInstanceAdminActor(actor, { write: false });

    return toFeedbackDetailOutput(await getFeedbackReport(input.feedbackId));
  }
);

export const adminUpdateFeedbackImplementation = implementUserOperation(
  adminUpdateFeedbackOperation,
  async (actor, input) => {
    await requireInstanceAdminActor(actor, { write: true });

    return toFeedbackDetailOutput(
      await updateFeedbackReport(input.feedbackId, { status: input.status, issueUrl: input.issueUrl })
    );
  }
);

/**
 * Sends a report as the actor's user, marked as sent through MCP (#352). It names the workspace a
 * call without the `workspace` argument acts in, and none when the connection reaches several (#348).
 * A browser report carries its page and diagnostic context; an MCP client has neither, so the page
 * is left empty and the context holds only the source. The rate limit is the user's, as in the app.
 */
export const sendFeedbackImplementation = implementUserOperation(sendFeedbackOperation, async (actor, input) => {
  await submitFeedback({
    userId: actor.user.id,
    clientKey: `user:${actor.user.id}`,
    submission: { kind: input.kind, message: input.message, workspaceSlug: actor.defaultWorkspace?.slug },
    source: "mcp"
  });

  return { saved: true as const };
});
