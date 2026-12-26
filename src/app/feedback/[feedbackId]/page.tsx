import { notFound, redirect } from "next/navigation";

import { feedbackCopy as copy } from "@/app/feedback/feedback-copy";
import { MyFeedbackActions } from "@/app/feedback/my-feedback-actions";
import { MyFeedbackLayout, myFeedbackCardClass } from "@/app/feedback/my-feedback-layout";
import { ReportStatus, reportStatusSentence } from "@/app/feedback/report-status";
import { SendFeedback } from "@/app/feedback/send-feedback";
import { LocalTime } from "@/app/local-time";
import { getCurrentSession } from "@/server/auth/currentContext";
import { getMyFeedback } from "@/server/feedback/feedbackConversation";
import { formatFileSize } from "@/server/feedback/feedbackAttachmentPolicy";
import { feedbackExcerpt } from "@/server/feedback/feedbackPolicy";
import { isFeedbackEnabled } from "@/server/feedback/feedbackSetting";

export const dynamic = "force-dynamic";

/**
 * One of the signed-in user's own reports (#514, #651): what they sent, its status as they see it and
 * what that means, the conversation, and a comment box, Reopen or a new report about it. Anybody else's report is "page not found".
 */
export default async function MyFeedbackReportPage({ params }: { params: Promise<{ feedbackId: string }> }) {
  // Off (#546), feedback pages do not exist; stored reports are kept for when it is turned on.
  if (!isFeedbackEnabled()) {
    notFound();
  }

  const session = await getCurrentSession();

  if (!session) {
    redirect("/sign-in");
  }

  const { feedbackId } = await params;
  const report = await getMyFeedback(session.user.id, feedbackId).catch(() => null);

  if (!report) {
    notFound();
  }

  const sentence = reportStatusSentence(report.status, report.comments);

  return (
    <MyFeedbackLayout backHref="/feedback" backLabel={copy.backToMyFeedback}>
      <div className="flex flex-wrap items-start justify-between gap-4 py-6">
        <div>
          <h1 className="text-2xl font-semibold tracking-normal">{copy.reportTitle(copy.kinds[report.kind])}</h1>
          <p className="mt-1 text-sm leading-6 text-[var(--color-text-muted)]">
            {copy.number} <span className="font-mono">{report.number}</span> · {copy.sentAt}{" "}
            <LocalTime value={report.createdAt.toISOString()} />
            {report.source === "mcp" ? ` · ${copy.viaAssistant}` : ""}
          </p>
          <p className="mt-2 text-sm leading-6 text-[var(--color-text-secondary)]">
            <ReportStatus status={report.status} /> {sentence}
          </p>
        </div>
        {/* About something else; the way to answer this report is in its conversation. */}
        <SendFeedback variant="link" />
      </div>
      <div className="grid gap-6">
        <section aria-labelledby="my-feedback-message" className={myFeedbackCardClass}>
          <h2 id="my-feedback-message" className="mb-3 text-lg font-semibold">
            {copy.yourMessage}
          </h2>
          <p className="text-sm leading-6 break-words whitespace-pre-wrap">{report.message}</p>
          {report.files.length > 0 ? (
            <>
              <h3 className="mt-4 mb-1 text-sm font-semibold">{copy.sentFiles}</h3>
              <ul className="grid gap-1 text-sm text-[var(--color-text-secondary)]">
                {report.files.map((file, index) => (
                  <li key={index} className="break-words">
                    {file.name} · {formatFileSize(file.size)}
                  </li>
                ))}
              </ul>
            </>
          ) : null}
        </section>
        <section aria-labelledby="my-feedback-conversation" className={myFeedbackCardClass}>
          <h2 id="my-feedback-conversation" className="text-lg font-semibold">
            {copy.conversation}
          </h2>
          <p className="mt-1 mb-3 text-xs text-[var(--color-text-muted)]">{copy.assistantNote}</p>
          {report.comments.length === 0 ? (
            <p className="mb-4 text-sm text-[var(--color-text-muted)]">{copy.noComments}</p>
          ) : (
            <ol className="mb-4 grid gap-3">
              {report.comments.map((comment) => (
                <li key={comment.id} className="rounded-md border border-[var(--color-border)] bg-[var(--color-bg-subtle)] p-3">
                  <p className="mb-1 text-xs text-[var(--color-text-muted)]">
                    {copy.author[comment.author]}
                    {comment.kind === "reopened" ? ` · ${copy.reopenedMark}` : ""} ·{" "}
                    <LocalTime value={comment.createdAt.toISOString()} />
                  </p>
                  <p className="text-sm leading-6 break-words whitespace-pre-wrap">{comment.body}</p>
                </li>
              ))}
            </ol>
          )}
          <MyFeedbackActions
            canComment={report.canComment}
            canReopen={report.canReopen}
            feedbackId={report.id}
            followUp={
              <SendFeedback
                initialMessage={copy.followUpMessage(feedbackExcerpt(report.message, 80), report.number)}
                label={copy.followUpOpen}
                variant="button"
              />
            }
            reopenUntil={report.reopenUntil?.toISOString() ?? null}
          />
        </section>
      </div>
    </MyFeedbackLayout>
  );
}
