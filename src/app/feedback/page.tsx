import Link from "next/link";
import { notFound, redirect } from "next/navigation";

import { feedbackCopy as copy } from "@/app/feedback/feedback-copy";
import { MyFeedbackLayout, myFeedbackCardClass } from "@/app/feedback/my-feedback-layout";
import { getCurrentSession } from "@/server/auth/currentContext";
import { listMyFeedback } from "@/server/feedback/feedbackConversation";
import { isFeedbackEnabled } from "@/server/feedback/feedbackSetting";
import { workspaceListAddress } from "@/server/workspaces/workspaceListAddress";

export const dynamic = "force-dynamic";

const thClass =
  "border-b border-[var(--color-border)] px-3 py-2 text-xs font-semibold uppercase tracking-wide text-[var(--color-text-muted)]";
const tdClass = "border-b border-[var(--color-border)] px-3 py-2 text-[var(--color-text-secondary)]";

function excerpt(message: string) {
  const line = message.replace(/\s+/g, " ").trim();

  return line.length > 120 ? `${line.slice(0, 119)}…` : line;
}

/** "My feedback" (#514): the signed-in user's own reports, latest activity first. */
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
      <div className="py-6">
        <h1 className="text-2xl font-semibold tracking-normal">{copy.myFeedback}</h1>
        <p className="mt-1 text-sm leading-6 text-[var(--color-text-secondary)]">{copy.myFeedbackIntro}</p>
      </div>
      <section className={myFeedbackCardClass}>
        {reports.length === 0 ? (
          <p className="text-sm text-[var(--color-text-muted)]">{copy.noReports}</p>
        ) : (
          <table className="w-full text-left text-sm">
            <thead>
              <tr>
                <th className={thClass}>{copy.columnSent}</th>
                <th className={thClass}>{copy.columnKind}</th>
                <th className={thClass}>{copy.columnStatus}</th>
                <th className={thClass}>{copy.columnMessage}</th>
              </tr>
            </thead>
            <tbody>
              {reports.map((report) => (
                <tr key={report.id}>
                  <td className={`${tdClass} whitespace-nowrap tabular-nums`}>{report.createdAt.toISOString().slice(0, 10)}</td>
                  <td className={tdClass}>{copy.kinds[report.kind]}</td>
                  <td className={tdClass}>
                    {copy.status[report.status]}
                    {report.lastCommentBy === "admin" ? (
                      <span className="ml-2 rounded bg-[var(--color-accent-soft)] px-1.5 py-0.5 text-xs font-medium">
                        {copy.newReply}
                      </span>
                    ) : null}
                  </td>
                  <td className={tdClass}>
                    <Link
                      className="font-medium text-[var(--color-text-primary)] underline-offset-2 hover:underline"
                      href={`/feedback/${report.id}`}
                    >
                      {excerpt(report.message)}
                    </Link>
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
