import { feedbackCopy as copy } from "@/app/feedback/feedback-copy";
import { linkButtonClass } from "@/app/feedback/feedback-entry-classes";
import { NavIcon } from "@/app/nav-icons";
import { SidebarIconItem } from "@/app/sidebar";
import { sidebarIconButtonClass } from "@/app/sidebar-classes";
import { REPORT_ISSUE_URL } from "@/server/feedback/feedbackSetting";

/**
 * "Report an issue on GitHub" (#546): what the app shows in place of every feedback entry point
 * while in-app feedback is off. A plain link to the project's new-issue page; nothing is pre-filled
 * and nothing is sent anywhere.
 */
export function ReportIssueLink({ variant }: { variant: "sidebar" | "link" }) {
  const link = { href: REPORT_ISSUE_URL, rel: "noreferrer", target: "_blank" };

  if (variant === "sidebar") {
    return (
      <SidebarIconItem label={copy.reportIssue}>
        <a {...link} className={sidebarIconButtonClass}>
          <NavIcon name="chat" />
          <span className="sr-only">{copy.reportIssue}</span>
        </a>
      </SidebarIconItem>
    );
  }

  return (
    <a {...link} className={linkButtonClass}>
      {copy.reportIssue}
    </a>
  );
}
