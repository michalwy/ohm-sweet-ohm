import Link from "next/link";
import { notFound, redirect } from "next/navigation";

import { adminCopy as copy } from "@/app/admin/admin-copy";
import {
  AdminHeader,
  adminCardClass,
  adminPageClass,
  adminTableClass,
  adminTdClass,
  adminThClass
} from "@/app/admin/admin-header";
import { getSessionInstanceAdmin } from "@/server/admin/instanceAdminSession";
import { getCurrentSession } from "@/server/auth/currentContext";
import { FEEDBACK_STATUSES } from "@/server/feedback/feedbackPolicy";
import { listFeedbackReports } from "@/server/feedback/feedbackReports";
import { isFeedbackEnabled, readFeedbackRetention } from "@/server/feedback/feedbackSetting";

export const dynamic = "force-dynamic";

const LIMIT = 200;

function filterClass(active: boolean) {
  return active
    ? "rounded-md bg-[var(--color-accent-soft)] px-3 py-1.5 text-sm font-semibold text-[var(--color-text-primary)]"
    : "rounded-md px-3 py-1.5 text-sm font-medium text-[var(--color-text-secondary)] transition hover:bg-[var(--color-bg-subtle)]";
}

function excerpt(message: string) {
  const line = message.replace(/\s+/g, " ").trim();

  return line.length > 120 ? `${line.slice(0, 119)}…` : line;
}

/**
 * Feedback reports in the instance admin panel (#325), newest first, by status or needing attention
 * (new, or the reporter wrote last; #514), or found by number among all of them (#723).
 * Administrators only.
 */
export default async function AdminFeedbackPage({
  searchParams
}: {
  searchParams?: Promise<{ status?: string; attention?: string; number?: string | string[] }>;
}) {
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

  const params = await searchParams;
  // A number is looked for among all reports, so it leaves the filters aside.
  const number = [params?.number ?? ""].flat()[0].trim().toUpperCase().slice(0, 20) || undefined;
  const status = number ? undefined : FEEDBACK_STATUSES.find((value) => value === params?.status);
  const needsAttention = !number && !status && params?.attention === "1";
  const all = !number && !status && !needsAttention;
  const { reports, total } = await listFeedbackReports({ status, needsAttention, number, limit: LIMIT });

  return (
    <main className="min-h-screen bg-[var(--color-bg-page)] text-[var(--color-text-primary)]">
      <div className={adminPageClass}>
        <AdminHeader backHref="/admin" backLabel={copy.backToAdmin} />

        <div className="py-6">
          <h1 className="text-2xl font-semibold tracking-normal">{copy.feedbackTitle}</h1>
          <p className="mt-1 text-sm leading-6 text-[var(--color-text-secondary)]">{copy.feedbackIntro}</p>
        </div>

        <section aria-labelledby="admin-feedback-list-heading" className={adminCardClass}>
          <h2 id="admin-feedback-list-heading" className="sr-only">
            {copy.feedbackTitle}
          </h2>
          <nav aria-label={copy.columnStatus} className="mb-3 flex items-center gap-1">
            <Link
              aria-current={all ? "page" : undefined}
              className={filterClass(all)}
              href="/admin/feedback"
            >
              {copy.feedbackFilterAll}
            </Link>
            <Link
              aria-current={needsAttention ? "page" : undefined}
              className={filterClass(needsAttention)}
              href="/admin/feedback?attention=1"
            >
              {copy.feedbackFilterAttention}
            </Link>
            {FEEDBACK_STATUSES.map((value) => (
              <Link
                key={value}
                aria-current={status === value ? "page" : undefined}
                className={filterClass(status === value)}
                href={`/admin/feedback?status=${value}`}
              >
                {copy.feedbackStatus[value]}
              </Link>
            ))}
            <span className="ml-auto text-xs text-[var(--color-text-muted)]">
              {copy.feedbackShown(reports.length, total)}
            </span>
          </nav>

          <form action="/admin/feedback" className="mb-3 flex items-center gap-2 text-sm">
            <label className="text-[var(--color-text-secondary)]" htmlFor="feedback-number">
              {copy.feedbackNumberLabel}
            </label>
            <input
              autoComplete="off"
              className="min-h-8 w-28 rounded-md border border-[var(--color-border-strong)] bg-[var(--color-bg-elevated)] px-2 py-1 font-mono text-[var(--color-text-primary)] uppercase outline-none transition hover:border-[var(--color-border-hover)] focus:border-[var(--color-border-hover)] focus:ring-2 focus:ring-[var(--color-ring)]"
              defaultValue={number}
              id="feedback-number"
              key={number}
              maxLength={20}
              name="number"
              spellCheck={false}
              type="search"
            />
            <button
              className={`${filterClass(false)} border border-[var(--color-border-strong)]`}
              type="submit"
            >
              {copy.feedbackNumberFind}
            </button>
            {number && reports.length > 0 ? (
              <span className="text-[var(--color-text-muted)]">{copy.feedbackNumberShown(number)}</span>
            ) : null}
          </form>

          {reports.length === 0 ? (
            <p className="text-sm text-[var(--color-text-muted)]">
              {number ? copy.noFeedbackWithNumber(number, readFeedbackRetention().days) : copy.noFeedback}
            </p>
          ) : (
            <table className={adminTableClass}>
              <thead>
                <tr>
                  <th className={adminThClass}>{copy.columnNumber}</th>
                  <th className={adminThClass}>{copy.columnReceived}</th>
                  <th className={adminThClass}>{copy.columnKind}</th>
                  <th className={adminThClass}>{copy.columnStatus}</th>
                  <th className={adminThClass}>{copy.columnMessage}</th>
                  <th className={adminThClass}>{copy.columnReporter}</th>
                  <th className={adminThClass}>{copy.columnIssue}</th>
                </tr>
              </thead>
              <tbody>
                {reports.map((report) => (
                  <tr key={report.id}>
                    <td className={`${adminTdClass} font-mono`}>{report.number}</td>
                    <td className={`${adminTdClass} whitespace-nowrap tabular-nums`}>
                      {report.createdAt.toISOString().slice(0, 16).replace("T", " ")}
                    </td>
                    <td className={adminTdClass}>{copy.feedbackKind[report.kind]}</td>
                    <td className={adminTdClass}>
                      {copy.feedbackStatus[report.status]}
                      {report.lastCommentBy === "reporter" ? (
                        <span className="ml-2 rounded bg-[var(--color-accent-soft)] px-1.5 py-0.5 text-xs font-medium">
                          {copy.reporterWroteLast}
                        </span>
                      ) : null}
                    </td>
                    <td className={adminTdClass}>
                      <Link
                        className="font-medium text-[var(--color-text-primary)] underline-offset-2 hover:underline"
                        href={`/admin/feedback/${report.id}`}
                      >
                        {excerpt(report.message)}
                      </Link>
                    </td>
                    <td className={adminTdClass}>{report.reporter?.email ?? copy.anonymous}</td>
                    <td className={adminTdClass}>
                      {report.issueUrl ? (
                        <a
                          className="underline-offset-2 hover:underline"
                          href={report.issueUrl}
                          rel="noreferrer"
                          target="_blank"
                        >
                          #{report.issueUrl.split("/").pop()}
                        </a>
                      ) : null}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </section>
      </div>
    </main>
  );
}
