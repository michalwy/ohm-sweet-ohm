import { notFound, redirect } from "next/navigation";

import { feedbackCopy as copy } from "@/app/feedback/feedback-copy";
import { MyFeedbackActions } from "@/app/feedback/my-feedback-actions";
import { MyFeedbackLayout, myFeedbackCardClass } from "@/app/feedback/my-feedback-layout";
import { getCurrentSession } from "@/server/auth/currentContext";
import { getMyFeedback } from "@/server/feedback/feedbackConversation";
import { isFeedbackEnabled } from "@/server/feedback/feedbackSetting";

export const dynamic = "force-dynamic";

/**
 * One of the signed-in user's own reports (#514): what they sent, its status as they see it, the
 * conversation, and a comment box or Reopen. Anybody else's report is "page not found".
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

  const help = copy.statusHelp[report.status];

  return (
    <MyFeedbackLayout backHref="/feedback" backLabel={copy.backToMyFeedback}>
      <div className="py-6">
        <h1 className="text-2xl font-semibold tracking-normal">{copy.reportTitle(copy.kinds[report.kind])}</h1>
        <p className="mt-1 text-sm leading-6 text-[var(--color-text-secondary)]">
          {report.createdAt.toISOString().slice(0, 10)} · {copy.status[report.status]}
          {help ? ` · ${help}` : ""}
        </p>
      </div>
      <div className="grid gap-6">
        <section aria-labelledby="my-feedback-message" className={myFeedbackCardClass}>
          <h2 id="my-feedback-message" className="mb-3 text-lg font-semibold">
            {copy.yourMessage}
          </h2>
          <p className="text-sm leading-6 whitespace-pre-wrap">{report.message}</p>
        </section>
        <section aria-labelledby="my-feedback-conversation" className={myFeedbackCardClass}>
          <h2 id="my-feedback-conversation" className="mb-3 text-lg font-semibold">
            {copy.conversation}
          </h2>
          {report.comments.length === 0 ? (
            <p className="mb-4 text-sm text-[var(--color-text-muted)]">{copy.noComments}</p>
          ) : (
            <ol className="mb-4 grid gap-3">
              {report.comments.map((comment) => (
                <li key={comment.id} className="rounded-md border border-[var(--color-border)] bg-[var(--color-bg-subtle)] p-3">
                  <p className="mb-1 text-xs text-[var(--color-text-muted)]">
                    {copy.author[comment.author]}
                    {comment.kind === "reopened" ? ` · ${copy.reopenedMark}` : ""} ·{" "}
                    {comment.createdAt.toISOString().slice(0, 16).replace("T", " ")} UTC
                  </p>
                  <p className="text-sm leading-6 whitespace-pre-wrap">{comment.body}</p>
                </li>
              ))}
            </ol>
          )}
          <MyFeedbackActions
            canComment={report.canComment}
            canReopen={report.canReopen}
            feedbackId={report.id}
            reopenUntil={report.reopenUntil?.toISOString().slice(0, 10) ?? null}
          />
        </section>
      </div>
    </MyFeedbackLayout>
  );
}
