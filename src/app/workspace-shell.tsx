import Link from "next/link";
import type { ReactNode } from "react";

import { signOut } from "@/server/auth/actions";
import { MyFeedbackLink } from "@/app/feedback/my-feedback-link";
import { SendFeedback } from "@/app/feedback/send-feedback";
import { NavIcon } from "@/app/nav-icons";
import { SidebarAccountMenu, SidebarCollapseButton, SidebarIconItem } from "@/app/sidebar";
import { sidebarIconButtonClass, sidebarMenuItemClass } from "@/app/sidebar-classes";
import { ThemeToggle } from "@/app/theme-toggle";
import { WorkspaceProvider } from "@/app/workspace-context";
import { WorkspaceNav, WorkspacePageBody, WorkspacePageHeader } from "@/app/workspace-page-frame";
import type { WorkspacePagePath } from "@/app/workspace-pages";
import { getAppVersionLabel } from "@/lib/version";
import { getExternalIdentityConfig } from "@/server/auth/identitySource";
import { workspaceListAddress } from "@/server/workspaces/workspaceListAddress";

type WorkspaceShellProps = {
  workspaceSlug: string;
  workspaceName: string;
  userEmail: string;
  userId: string;
  /** What this person has no right to see at all. */
  hiddenPages: readonly WorkspacePagePath[];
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
  userId,
  hiddenPages,
  children
}: WorkspaceShellProps) {
  // In external identity mode the person's account lives at the provider (ADR 0045 § 8).
  const external = getExternalIdentityConfig();
  const accountUrl = external?.accountUrl ?? null;

  return (
    <main className="h-screen overflow-hidden bg-[var(--color-bg-page)] text-[var(--color-text-primary)]">
      <div className="flex h-full min-h-0">
        <aside className="flex h-full w-60 shrink-0 flex-col border-r border-[var(--color-border)] bg-[var(--color-bg-elevated)] sidebar-collapsed:w-14">
          <div className="flex min-h-14 items-center gap-3 border-b border-[var(--color-border)] pl-4 pr-2 sidebar-collapsed:flex-col sidebar-collapsed:justify-center sidebar-collapsed:gap-1 sidebar-collapsed:px-0 sidebar-collapsed:pb-1 sidebar-collapsed:pt-3">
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
            <SidebarCollapseButton />
          </div>
          <WorkspaceNav hiddenPages={hiddenPages} label={copy.navigation} workspaceSlug={workspaceSlug} />
          <div className="border-t border-[var(--color-border)] px-3 py-2 sidebar-collapsed:px-2">
            <div className="flex items-center gap-1 pl-1 sidebar-collapsed:flex-col sidebar-collapsed:pl-0">
              <SendFeedback variant="sidebar" workspace={{ slug: workspaceSlug, name: workspaceName }} />
              <MyFeedbackLink variant="sidebar" />
              <SidebarIconItem label={copy.userGuide}>
                <Link
                  className={sidebarIconButtonClass}
                  href="https://github.com/michalwy/ohm-sweet-ohm/blob/main/docs/user-guide/index.md"
                  target="_blank"
                  rel="noreferrer"
                >
                  <NavIcon name="document" />
                  <span className="sr-only">{copy.userGuide}</span>
                </Link>
              </SidebarIconItem>
              <p className="ml-auto min-w-0 truncate pr-3 text-[11px] leading-4 text-[var(--color-text-muted)] sidebar-collapsed:hidden">
                {copy.appShortName} {getAppVersionLabel()}
              </p>
            </div>
            <SidebarAccountMenu userEmail={userEmail}>
              <ThemeToggle />
              <Link className={sidebarMenuItemClass} href={workspaceListAddress()}>
                <NavIcon name="arrows-right-left" />
                {copy.switchWorkspace}
              </Link>
              {accountUrl ? (
                <a className={sidebarMenuItemClass} href={accountUrl} rel="noreferrer">
                  <NavIcon name="user-circle" />
                  {copy.account}
                </a>
              ) : null}
              <form action={signOut}>
                <button className={sidebarMenuItemClass} type="submit">
                  <NavIcon name="sign-out" />
                  {copy.signOut}
                </button>
              </form>
            </SidebarAccountMenu>
          </div>
        </aside>

        <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
          <div className="flex min-h-0 flex-1 flex-col gap-4 p-6">
            <WorkspacePageHeader external={external !== null} hiddenPages={hiddenPages} />

            <WorkspaceProvider personId={userId} workspaceSlug={workspaceSlug}>
              <WorkspacePageBody workspaceSlug={workspaceSlug}>{children}</WorkspacePageBody>
            </WorkspaceProvider>
          </div>
        </div>
      </div>
    </main>
  );
}
