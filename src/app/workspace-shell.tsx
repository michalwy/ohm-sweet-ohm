import Link from "next/link";
import type { ReactNode } from "react";

import { signOut } from "@/server/auth/actions";
import { feedbackCopy } from "@/app/feedback/feedback-copy";
import { FeedbackButton } from "@/app/feedback/feedback-dialog";
import { ReportIssueLink } from "@/app/feedback/report-issue-link";
import { NavIcon } from "@/app/nav-icons";
import { SidebarCollapseButton, SidebarItem, SidebarThemeButton } from "@/app/sidebar";
import { sidebarButtonClass, sidebarLabelClass } from "@/app/sidebar-classes";
import { ThemeToggle } from "@/app/theme-toggle";
import { WorkspaceProvider } from "@/app/workspace-context";
import { WorkspaceNav, WorkspacePageBody, WorkspacePageHeader } from "@/app/workspace-page-frame";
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
        <aside className="flex h-full w-60 shrink-0 flex-col border-r border-[var(--color-border)] bg-[var(--color-bg-elevated)] sidebar-collapsed:w-14">
          <div className="flex min-h-14 items-center gap-3 border-b border-[var(--color-border)] px-4 sidebar-collapsed:justify-center sidebar-collapsed:px-0">
            <div className="grid h-8 w-8 shrink-0 place-items-center rounded-md bg-[var(--color-accent)] text-sm font-semibold text-white">
              {copy.appShortName}
            </div>
            <div className="min-w-0 sidebar-collapsed:sr-only">
              <p className="text-sm font-semibold leading-5 text-[var(--color-text-primary)]">
                {copy.appName}
              </p>
              <p className="truncate text-xs leading-4 text-[var(--color-text-muted)]">
                {workspaceName}
              </p>
            </div>
          </div>
          <WorkspaceNav label={copy.navigation} workspaceSlug={workspaceSlug} />
          <div className="border-t border-[var(--color-border)] p-3 sidebar-collapsed:px-2">
            <div className="sidebar-collapsed:hidden">
              <p className="mb-1 truncate px-3 text-xs leading-5 text-[var(--color-text-muted)]">{userEmail}</p>
              <ThemeToggle />
            </div>
            <SidebarThemeButton />
            {isFeedbackEnabled() ? (
              <>
                <FeedbackButton signedIn variant="sidebar" workspaceSlug={workspaceSlug} />
                <SidebarItem label={feedbackCopy.myFeedback}>
                  <Link className={sidebarButtonClass} href="/feedback">
                    <NavIcon name="inbox" />
                    <span className={sidebarLabelClass}>{feedbackCopy.myFeedback}</span>
                  </Link>
                </SidebarItem>
              </>
            ) : (
              <ReportIssueLink variant="sidebar" />
            )}
            <SidebarItem label={copy.userGuide}>
              <Link
                className={sidebarButtonClass}
                href="https://github.com/michalwy/ohm-sweet-ohm/blob/main/docs/user-guide/index.md"
                target="_blank"
                rel="noreferrer"
              >
                <NavIcon name="document" />
                <span className={sidebarLabelClass}>{copy.userGuide}</span>
              </Link>
            </SidebarItem>
            <SidebarItem label={copy.switchWorkspace}>
              <Link className={sidebarButtonClass} href={workspaceListAddress()}>
                <NavIcon name="arrows-right-left" />
                <span className={sidebarLabelClass}>{copy.switchWorkspace}</span>
              </Link>
            </SidebarItem>
            {accountUrl ? (
              <SidebarItem label={copy.account}>
                <a className={sidebarButtonClass} href={accountUrl} rel="noreferrer">
                  <NavIcon name="user-circle" />
                  <span className={sidebarLabelClass}>{copy.account}</span>
                </a>
              </SidebarItem>
            ) : null}
            <form action={signOut}>
              <SidebarItem label={copy.signOut}>
                <button className={sidebarButtonClass} type="submit">
                  <NavIcon name="sign-out" />
                  <span className={sidebarLabelClass}>{copy.signOut}</span>
                </button>
              </SidebarItem>
            </form>
            <SidebarCollapseButton />
            <p className="mt-2 text-center text-[11px] leading-4 text-[var(--color-text-muted)] sidebar-collapsed:hidden">
              {copy.appShortName} {getAppVersionLabel()}
            </p>
          </div>
        </aside>

        <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
          <div className="flex min-h-0 flex-1 flex-col gap-4 p-6">
            <WorkspacePageHeader external={external !== null} />

            <WorkspaceProvider workspaceSlug={workspaceSlug}>
              <WorkspacePageBody workspaceSlug={workspaceSlug}>{children}</WorkspacePageBody>
            </WorkspaceProvider>
          </div>
        </div>
      </div>
    </main>
  );
}
