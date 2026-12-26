import { notFound, redirect } from "next/navigation";

import { adminCopy as copy } from "@/app/admin/admin-copy";
import { AdminHeader, adminCardClass, adminPageClass } from "@/app/admin/admin-header";
import { FeedbackCommentForm, FeedbackTriageForm } from "@/app/admin/feedback-triage-form";
import { getSessionInstanceAdmin } from "@/server/admin/instanceAdminSession";
import { getCurrentSession } from "@/server/auth/currentContext";
import { feedbackAttachmentPath } from "@/server/feedback/feedbackAttachmentPaths";
import { getFeedbackReport } from "@/server/feedback/feedbackReports";
import { isFeedbackEnabled } from "@/server/feedback/feedbackSetting";

export const dynamic = "force-dynamic";

function ContextRow({ label, value }: { label: string; value: string | null | undefined }) {
  return (
    <div className="grid grid-cols-[12rem_1fr] gap-3 border-b border-[var(--color-border)] py-2 text-sm">
      <dt className="text-[var(--color-text-muted)]">{label}</dt>
      <dd className="break-all text-[var(--color-text-secondary)]">{value || copy.contextNone}</dd>
    </div>
  );
}

/**
 * One feedback report in the instance admin panel (#325): the message, its context, triage, and the
 * conversation with its reporter (#514).
 */
export default async function AdminFeedbackReportPage({ params }: { params: Promise<{ feedbackId: string }> }) {
  // Off (#546), feedback pages do not exist; stored reports are kept for when it is turned on.
  if (!isFeedbackEnabled()) {
    notFound();
  }

  if (!(await getCurrentSession())) {
    redirect("/sign-in");
  }

  if (!(await getSessionInstanceAdmin())) {
    notFound();
  }

  const { feedbackId } = await params;
  const report = await getFeedbackReport(feedbackId).catch(() => null);

  if (!report) {
    notFound();
  }

  const { context } = report;

  return (
    <main className="min-h-screen bg-[var(--color-bg-page)] text-[var(--color-text-primary)]">
      <div className={adminPageClass}>
        <AdminHeader backHref="/admin/feedback" backLabel={copy.backToFeedback} />

        <div className="py-6">
          <h1 className="text-2xl font-semibold tracking-normal">
            {copy.feedbackReportTitle(copy.feedbackKind[report.kind])}
          </h1>
          <p className="mt-1 text-sm leading-6 text-[var(--color-text-secondary)]">
            {copy.columnNumber} <span className="font-mono">{report.number}</span> ·{" "}
            {report.createdAt.toISOString().slice(0, 16).replace("T", " ")} UTC ·{" "}
            {report.reporter?.email ?? copy.anonymous} · {copy.feedbackStatus[report.status]}
          </p>
          <p className="text-sm leading-6 text-[var(--color-text-secondary)]">
            {copy.reporterSeesTitle}: {copy.reporterStatus[report.reporterStatus]}
          </p>
        </div>

        <div className="grid grid-cols-[2fr_1fr] gap-6">
          <div className="grid gap-6">
            <section aria-labelledby="feedback-message-heading" className={adminCardClass}>
              <h2 id="feedback-message-heading" className="mb-3 text-lg font-semibold">
                {copy.feedbackMessage}
              </h2>
              <p className="text-sm leading-6 whitespace-pre-wrap text-[var(--color-text-primary)]">{report.message}</p>
            </section>

            {report.attachments.length > 0 ? (
              <section aria-labelledby="feedback-attachments-heading" className={adminCardClass}>
                <h2 id="feedback-attachments-heading" className="mb-1 text-lg font-semibold">
                  {copy.attachmentsTitle}
                </h2>
                <p className="mb-3 text-xs text-[var(--color-text-muted)]">{copy.attachmentsNote}</p>
                <ul className="grid gap-3">
                  {report.attachments.map((file) => {
                    const href = feedbackAttachmentPath(report.id, file.id);
                    const image = file.type.startsWith("image/");

                    return (
                      <li key={file.id} className="grid gap-2">
                        {image ? (
                          <a href={href} rel="noreferrer" target="_blank">
                            {/* eslint-disable-next-line @next/next/no-img-element -- a stored upload, served as is */}
                            <img
                              alt={file.name}
                              className="max-h-80 max-w-full rounded-md border border-[var(--color-border)]"
                              src={href}
                            />
                          </a>
                        ) : null}
                        <a
                          className="text-sm font-medium underline-offset-2 hover:underline"
                          download={image ? undefined : file.name}
                          href={href}
                        >
                          {file.name}
                        </a>
                        <span className="text-xs text-[var(--color-text-muted)]">
                          {copy.attachmentSize(file.size)}
                          {image ? "" : ` · ${copy.attachmentDownloadOnly}`}
                        </span>
                      </li>
                    );
                  })}
                </ul>
              </section>
            ) : null}

            <section aria-labelledby="feedback-conversation-heading" className={adminCardClass}>
              <h2 id="feedback-conversation-heading" className="mb-3 text-lg font-semibold">
                {copy.conversationTitle}
              </h2>
              {!report.followable ? (
                <p className="text-sm text-[var(--color-text-muted)]">{copy.conversationNotFollowable}</p>
              ) : (
                <>
                  {report.comments.length === 0 ? (
                    <p className="text-sm text-[var(--color-text-muted)]">{copy.conversationEmpty}</p>
                  ) : (
                    <ol className="mb-4 grid gap-3">
                      {report.comments.map((comment) => (
                        <li
                          key={comment.id}
                          className="rounded-md border border-[var(--color-border)] bg-[var(--color-bg-subtle)] p-3"
                        >
                          <p className="mb-1 text-xs text-[var(--color-text-muted)]">
                            {copy.commentAuthor[comment.author]}
                            {comment.kind === "reopened" ? ` · ${copy.commentReopened}` : ""} ·{" "}
                            {comment.createdAt.toISOString().slice(0, 16).replace("T", " ")} UTC
                          </p>
                          <p className="text-sm leading-6 whitespace-pre-wrap">{comment.body}</p>
                        </li>
                      ))}
                    </ol>
                  )}
                  <FeedbackCommentForm feedbackId={report.id} />
                </>
              )}
            </section>

            <section aria-labelledby="feedback-context-heading" className={adminCardClass}>
              <h2 id="feedback-context-heading" className="mb-2 text-lg font-semibold">
                {copy.feedbackContext}
              </h2>
              <dl>
                {context.source === "mcp" ? (
                  <ContextRow label={copy.contextSource} value={copy.contextSourceMcp} />
                ) : null}
                <ContextRow label={copy.contextPage} value={report.path} />
                <ContextRow label={copy.contextVersion} value={report.appVersion} />
                <ContextRow
                  label={copy.contextWorkspace}
                  value={report.workspace ? `${report.workspace.name} (/w/${report.workspace.slug})` : null}
                />
                <ContextRow label={copy.contextBrowser} value={context.userAgent} />
                <ContextRow
                  label={copy.contextWindow}
                  value={context.viewport ? `${context.viewport.width} × ${context.viewport.height}` : null}
                />
                <ContextRow label={copy.contextLanguage} value={context.language} />
                <ContextRow label={copy.contextTimeZone} value={context.timeZone} />
                <ContextRow label={copy.contextTheme} value={context.theme} />
                <ContextRow label={copy.contextClientTime} value={context.clientTime} />
              </dl>
              <h3 className="mt-4 mb-1 text-sm font-semibold">{copy.contextRecentErrors}</h3>
              {context.recentErrors && context.recentErrors.length > 0 ? (
                <pre className="overflow-auto rounded-md bg-[var(--color-bg-subtle)] p-2 font-mono text-xs whitespace-pre-wrap break-all">
                  {context.recentErrors.join("\n")}
                </pre>
              ) : (
                <p className="text-sm text-[var(--color-text-muted)]">{copy.contextNone}</p>
              )}
            </section>
          </div>

          <section aria-labelledby="feedback-triage-heading" className={`${adminCardClass} h-fit`}>
            <h2 id="feedback-triage-heading" className="mb-3 text-lg font-semibold">
              {copy.triageTitle}
            </h2>
            <FeedbackTriageForm
              adminNote={report.adminNote ?? ""}
              feedbackId={report.id}
              fixCommitSha={report.fixCommitSha ?? ""}
              fixCommittedAt={report.fixCommittedAt?.toISOString() ?? ""}
              issueUrl={report.issueUrl ?? ""}
              status={report.status}
            />
          </section>
        </div>
      </div>
    </main>
  );
}
