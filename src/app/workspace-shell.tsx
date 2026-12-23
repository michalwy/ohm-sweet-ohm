import Link from "next/link";
import type { ReactNode } from "react";

import { signOut } from "@/server/auth/actions";
import { feedbackCopy } from "@/app/feedback/feedback-copy";
import { FeedbackButton } from "@/app/feedback/feedback-dialog";
import { ReportIssueLink } from "@/app/feedback/report-issue-link";
import { ThemeToggle } from "@/app/theme-toggle";
import { WorkspaceProvider } from "@/app/workspace-context";
import { WorkspaceNav, WorkspacePageHeader } from "@/app/workspace-page-frame";
import { getAppVersionLabel } from "@/lib/version";
import { getExternalIdentityConfig } from "@/server/auth/identitySource";
import { isFeedbackEnabled } from "@/server/feedback/feedbackSetting";
import { workspaceListAddress } from "@/server/workspaces/workspaceListAddress";

type WorkspaceShellProps = {
  workspaceSlug: string;
  workspaceName: string;
  userEmail: string;
  children: ReactNode;
};

const copy = {
  appShortName: "OSO",
  appName: "OhmSweetOhm",
  userGuide: "User guide",
  switchWorkspace: "Switch workspace",
  signOut: "Sign out",
  account: "Account",
  navigation: "Main navigation"
};

/**
 * The frame of a workspace: the sidebar and the page's heading. The layout of the workspace's pages
 * renders it once (`w/[workspaceSlug]/(shell)/layout.tsx`), so it stays while the person moves
 * between pages; what follows the address in it is in `workspace-page-frame.tsx` (#578).
 */
export function WorkspaceShell({
  workspaceSlug,
  workspaceName,
  userEmail,
  children
}: WorkspaceShellProps) {
  // In external identity mode the person's account lives at the provider (ADR 0045 § 8).
  const external = getExternalIdentityConfig();
  const accountUrl = external?.accountUrl ?? null;

  return (
    <main className="h-screen overflow-hidden bg-[var(--color-bg-page)] text-[var(--color-text-primary)]">
      <div className="flex h-full min-h-0">
        <aside className="flex h-full w-60 shrink-0 flex-col border-r border-[var(--color-border)] bg-[var(--color-bg-elevated)]">
          <div className="flex min-h-14 items-center gap-3 border-b border-[var(--color-border)] px-4">
            <div className="grid h-8 w-8 place-items-center rounded-md bg-[var(--color-accent)] text-sm font-semibold text-white">
              {copy.appShortName}
            </div>
            <div className="min-w-0">
              <p className="text-sm font-semibold leading-5 text-[var(--color-text-primary)]">
                {copy.appName}
              </p>
              <p className="truncate text-xs leading-4 text-[var(--color-text-muted)]">
                {workspaceName}
              </p>
            </div>
          </div>
          <WorkspaceNav label={copy.navigation} workspaceSlug={workspaceSlug} />
          <div className="border-t border-[var(--color-border)] p-3">
            <p className="mb-2 truncate text-xs leading-5 text-[var(--color-text-muted)]">{userEmail}</p>
            <ThemeToggle />
            {isFeedbackEnabled() ? (
              <>
                <FeedbackButton signedIn variant="sidebar" workspaceSlug={workspaceSlug} />
                <Link
                  className="mb-2 flex min-h-10 items-center gap-2 rounded-md px-3 text-sm font-medium text-[var(--color-text-secondary)] transition hover:bg-[var(--color-bg-subtle)] focus:outline-none focus:ring-2 focus:ring-[var(--color-ring-strong)] focus:ring-offset-2"
                  href="/feedback"
                >
                  {feedbackCopy.myFeedback}
                </Link>
              </>
            ) : (
              <ReportIssueLink variant="sidebar" />
            )}
            <Link
              className="mb-2 flex min-h-10 items-center gap-2 rounded-md border border-[var(--color-border-strong)] bg-[var(--color-bg-elevated)] px-3 text-sm font-medium text-[var(--color-text-secondary)] transition hover:border-[var(--color-border-hover)] hover:bg-[var(--color-bg-subtle)] focus:outline-none focus:ring-2 focus:ring-[var(--color-ring-strong)] focus:ring-offset-2"
              href="https://github.com/michalwy/ohm-sweet-ohm/blob/main/docs/user-guide/index.md"
              target="_blank"
              rel="noreferrer"
            >
              <svg
                aria-hidden="true"
                className="h-4 w-4 text-[var(--color-text-muted)]"
                viewBox="0 0 20 20"
                fill="currentColor"
              >
                <path d="M5 2.5A1.5 1.5 0 0 0 3.5 4v12A1.5 1.5 0 0 0 5 17.5h10A1.5 1.5 0 0 0 16.5 16V7.879a1.5 1.5 0 0 0-.44-1.06l-3.879-3.88A1.5 1.5 0 0 0 11.12 2.5H5Zm6 1.56c.067.02.13.057.182.11l3.648 3.648a.5.5 0 0 1 .11.182H11.5a.5.5 0 0 1-.5-.5V4.06ZM6.75 10a.75.75 0 0 1 .75-.75h5a.75.75 0 0 1 0 1.5h-5a.75.75 0 0 1-.75-.75Zm0 3a.75.75 0 0 1 .75-.75h5a.75.75 0 0 1 0 1.5h-5a.75.75 0 0 1-.75-.75Z" />
              </svg>
              {copy.userGuide}
            </Link>
            <Link
              className="mb-2 flex min-h-10 items-center rounded-md border border-[var(--color-border-strong)] bg-[var(--color-bg-elevated)] px-3 text-sm font-medium text-[var(--color-text-secondary)] transition hover:border-[var(--color-border-hover)] hover:bg-[var(--color-bg-subtle)] focus:outline-none focus:ring-2 focus:ring-[var(--color-ring-strong)] focus:ring-offset-2"
              href={workspaceListAddress()}
            >
              {copy.switchWorkspace}
            </Link>
            {accountUrl ? (
              <a
                className="mb-2 flex min-h-10 items-center rounded-md border border-[var(--color-border-strong)] bg-[var(--color-bg-elevated)] px-3 text-sm font-medium text-[var(--color-text-secondary)] transition hover:border-[var(--color-border-hover)] hover:bg-[var(--color-bg-subtle)] focus:outline-none focus:ring-2 focus:ring-[var(--color-ring-strong)] focus:ring-offset-2"
                href={accountUrl}
                rel="noreferrer"
              >
                {copy.account}
              </a>
            ) : null}
            <form action={signOut}>
              <button
                className="min-h-10 w-full rounded-md border border-[var(--color-border-strong)] bg-[var(--color-bg-elevated)] px-3 text-left text-sm font-medium text-[var(--color-text-secondary)] transition hover:border-[var(--color-border-hover)] hover:bg-[var(--color-bg-subtle)] focus:outline-none focus:ring-2 focus:ring-[var(--color-ring-strong)] focus:ring-offset-2"
                type="submit"
              >
                {copy.signOut}
              </button>
            </form>
            <p className="mt-3 text-center text-[11px] leading-4 text-[var(--color-text-muted)]">
              {copy.appShortName} {getAppVersionLabel()}
            </p>
          </div>
        </aside>

        <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
          <div className="flex min-h-0 flex-1 flex-col gap-4 p-6">
            <WorkspacePageHeader external={external !== null} />

            <WorkspaceProvider workspaceSlug={workspaceSlug}>
              {children}
            </WorkspaceProvider>
          </div>
        </div>
      </div>
    </main>
  );
}
