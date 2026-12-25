import type { ReactNode } from "react";

import { FeedbackButton, type FeedbackEntryProps } from "@/app/feedback/feedback-dialog";
import { ReportIssueLink } from "@/app/feedback/report-issue-link";
import { getAppVersion } from "@/lib/version";
import { getCurrentSession } from "@/server/auth/currentContext";
import { isFeedbackEnabled } from "@/server/feedback/feedbackSetting";

/**
 * The way into "Send feedback" on a page (#325, #653): who is signed in and what the server adds to a
 * report come from here, so the form can show everything that is sent. While in-app feedback is off
 * (#546) it is the link to the project's issues instead.
 */
export async function SendFeedback({
  variant,
  workspace,
  ...entry
}: FeedbackEntryProps & { workspace?: { slug: string; name: string } }): Promise<ReactNode> {
  if (!isFeedbackEnabled()) {
    return <ReportIssueLink variant={variant === "sidebar" ? "sidebar" : "link"} />;
  }

  const account = (await getCurrentSession())?.user.email;

  return (
    <FeedbackButton
      {...entry}
      addedByServer={{
        ...(account ? { account } : {}),
        ...(account && workspace ? { workspace: `${workspace.name} (/w/${workspace.slug})` } : {}),
        appVersion: getAppVersion()
      }}
      signedIn={account !== undefined}
      variant={variant}
      workspaceSlug={workspace?.slug}
    />
  );
}
