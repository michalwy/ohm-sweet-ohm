import { feedbackCopy as copy } from "@/app/feedback/feedback-copy";
import { linkButtonClass, sidebarButtonClass } from "@/app/feedback/feedback-entry-classes";
import { REPORT_ISSUE_URL } from "@/server/feedback/feedbackSetting";

/**
 * "Report an issue on GitHub" (#546): what the app shows in place of every feedback entry point
 * while in-app feedback is off. A plain link to the project's new-issue page; nothing is pre-filled
 * and nothing is sent anywhere.
 */
export function ReportIssueLink({ variant }: { variant: "sidebar" | "link" }) {
  return (
    <a
      className={variant === "sidebar" ? sidebarButtonClass : linkButtonClass}
      href={REPORT_ISSUE_URL}
      rel="noreferrer"
      target="_blank"
    >
      {variant === "sidebar" ? (
        <svg aria-hidden="true" className="h-4 w-4 text-[var(--color-text-muted)]" viewBox="0 0 20 20" fill="currentColor">
          <path d="M3.5 4.75A2.25 2.25 0 0 1 5.75 2.5h8.5a2.25 2.25 0 0 1 2.25 2.25v6.5a2.25 2.25 0 0 1-2.25 2.25H9.06l-3.28 2.95A.75.75 0 0 1 4.5 15.9V13.5h-.25A.75.75 0 0 1 3.5 12.75v-8Z" />
        </svg>
      ) : null}
      {copy.reportIssue}
    </a>
  );
}
