import Link from "next/link";
import { notFound, redirect } from "next/navigation";

import { feedbackCopy as copy } from "@/app/feedback/feedback-copy";
import { FeedbackButton } from "@/app/feedback/feedback-dialog";
import { MyFeedbackLayout, myFeedbackCardClass } from "@/app/feedback/my-feedback-layout";
import { myFeedbackNotes } from "@/app/feedback/my-feedback-notes";
import { ReportStatus } from "@/app/feedback/report-status";
import { LocalTime } from "@/app/local-time";
import { getCurrentSession } from "@/server/auth/currentContext";
import { getExternalIdentityConfig } from "@/server/auth/identitySource";
import { listMyFeedback } from "@/server/feedback/feedbackConversation";
import { feedbackExcerpt } from "@/server/feedback/feedbackPolicy";
import { isFeedbackEnabled } from "@/server/feedback/feedbackSetting";
import { workspaceListAddress } from "@/server/workspaces/workspaceListAddress";

export const dynamic = "force-dynamic";

const thClass =
  "border-b border-[var(--color-border)] px-3 py-2 text-xs font-semibold uppercase tracking-wide text-[var(--color-text-muted)]";
/** On a phone a row is a small block: the report on a line of its own, the rest under it (#652). */
const rowClass =
  "relative transition hover:bg-[var(--color-bg-subtle)] max-sm:flex max-sm:flex-wrap max-sm:items-center max-sm:gap-x-3 max-sm:gap-y-1 max-sm:border-b max-sm:border-[var(--color-border)] max-sm:py-3";
const tdClass =
  "align-top text-[var(--color-text-secondary)] sm:border-b sm:border-[var(--color-border)] sm:px-3 sm:py-2";
const mutedClass = "text-xs text-[var(--color-text-muted)]";

/** "My feedback" (#514, #652): the signed-in user's own reports, latest activity first. */
export default async function MyFeedbackPage() {
  // Off (#546), feedback pages do not exist; stored reports are kept for when it is turned on.
  if (!isFeedbackEnabled()) {
    notFound();
  }

  const session = await getCurrentSession();

  if (!session) {
    redirect("/sign-in");
  }

  const { reports } = await listMyFeedback(session.user.id, { limit: 200 });

  return (
    <MyFeedbackLayout backHref={workspaceListAddress()} backLabel={copy.backToWorkspaces}>
      <div className="flex flex-wrap items-start justify-between gap-4 py-6">
        <div className="max-w-3xl">
          <h1 className="text-2xl font-semibold tracking-normal">{copy.myFeedback}</h1>
          {reports.length > 0 ? (
            <p className="mt-1 text-sm leading-6 text-[var(--color-text-secondary)]">{copy.myFeedbackIntro}</p>
          ) : null}
          {myFeedbackNotes(getExternalIdentityConfig()).map((note) => (
            <p key={note} className="mt-1 text-sm leading-6 text-[var(--color-text-secondary)]">
              {note}
            </p>
          ))}
        </div>
        {reports.length > 0 ? <FeedbackButton signedIn variant="button" /> : null}
      </div>
      <section className={myFeedbackCardClass}>
        {reports.length === 0 ? (
          <div className="grid justify-items-start gap-4">
            <p className="text-sm leading-6 text-[var(--color-text-secondary)]">{copy.noReports}</p>
            <FeedbackButton signedIn variant="button" />
          </div>
        ) : (
          <table className="w-full text-left text-sm max-sm:block">
            <thead className="max-sm:sr-only">
              <tr>
                <th className={thClass}>{copy.columnReport}</th>
                <th className={thClass}>{copy.columnKind}</th>
                <th className={thClass}>{copy.columnStatus}</th>
                <th className={thClass}>{copy.columnLastChange}</th>
              </tr>
            </thead>
            <tbody className="max-sm:block">
              {reports.map((report) => (
                <tr key={report.id} className={rowClass}>
                  <td className={`${tdClass} max-sm:w-full`}>
                    {/* The link covers the whole row, so a click anywhere in it opens the report. */}
                    <Link
                      className="font-medium break-words text-[var(--color-text-primary)] underline-offset-2 after:absolute after:inset-0 hover:underline"
                      href={`/feedback/${report.id}`}
                    >
                      {feedbackExcerpt(report.message)}
                    </Link>
                    <p className={mutedClass}>
                      {copy.sentAt} <LocalTime value={report.createdAt.toISOString()} />
                      {report.source === "mcp" ? ` · ${copy.viaAssistant}` : ""}
                    </p>
                  </td>
                  <td className={tdClass}>{copy.kinds[report.kind]}</td>
                  <td className={tdClass}>
                    <ReportStatus status={report.status} />
                    {report.lastCommentBy === "admin" ? (
                      <span className="ml-2 rounded bg-[var(--color-accent-soft)] px-1.5 py-0.5 text-xs font-medium">
                        {copy.reply}
                      </span>
                    ) : null}
                  </td>
                  <td className={`${tdClass} whitespace-nowrap tabular-nums`}>
                    <LocalTime value={report.updatedAt.toISOString()} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>
    </MyFeedbackLayout>
  );
}
