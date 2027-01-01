"use client";

import Link from "next/link";
import { useSelectedLayoutSegments } from "next/navigation";
import { Fragment, type ReactNode } from "react";

import { ContentSkeleton, ListSkeleton, LoadingState } from "@/app/loading-state";
import { EquipmentNavLink } from "@/app/equipment-nav-link";
import { NavIcon } from "@/app/nav-icons";
import { SidebarItem } from "@/app/sidebar";
import { SidebarPageLink } from "@/app/sidebar-page-link";
import { sidebarLabelClass, sidebarLinkClass } from "@/app/sidebar-classes";
import {
  findWorkspacePage,
  isSettingsPage,
  SETTINGS_ENTRY_PATH,
  workspaceNavGroups,
  workspacePages,
  workspaceSettingsGroups,
  type WorkspacePagePath
} from "@/app/workspace-pages";

/**
 * The parts of the workspace frame that follow the address (#578). They change in the moment a link
 * is clicked, together with the loading state, while the page's data is still being read; the
 * page itself never says which link is current or what its heading is.
 *
 * All of them read the segments below the frame's own layout, so they are used only there.
 */

const copy = {
  settings: "Settings",
  settingsNavigation: "Settings"
};

/**
 * The sidebar's links: the groups, which scroll when the window is low, and under them the one link
 * to the settings, always in sight.
 */
export function WorkspaceNav({
  workspaceSlug,
  label,
  hiddenPages
}: {
  workspaceSlug: string;
  label: string;
  hiddenPages: readonly WorkspacePagePath[];
}) {
  const segments = useSelectedLayoutSegments();
  const activePath = segments.join("/");
  const inSettings = isSettingsPage(segments);

  return (
    <nav className="flex min-h-0 flex-1 flex-col" aria-label={label}>
      <div className="flex min-h-0 flex-1 flex-col overflow-auto p-3 sidebar-collapsed:px-2 sidebar-collapsed:[scrollbar-width:thin]">
        {workspaceNavGroups.map((group, index) => (
          <Fragment key={group.label}>
            {index > 0 ? <div className="my-2 shrink-0 border-t border-[var(--color-border)]" /> : null}
            <div aria-label={group.label} className="flex flex-col gap-1" role="group">
              <p
                aria-hidden="true"
                className="px-3 pb-1 pt-1 text-xs font-semibold uppercase tracking-wide text-[var(--color-text-muted)] sidebar-collapsed:hidden"
              >
                {group.label}
              </p>
              {group.pages.filter((path) => !hiddenPages.includes(path)).map((path) => {
                const PageLink = path === "equipment" ? EquipmentNavLink : SidebarPageLink;
                return <PageLink key={path} isActive={path === activePath} path={path} workspaceSlug={workspaceSlug} />;
              })}
            </div>
          </Fragment>
        ))}
      </div>
      <div className="border-t border-[var(--color-border)] px-3 py-2 sidebar-collapsed:px-2">
        <SidebarItem label={copy.settings}>
          <Link
            aria-current={inSettings ? "true" : undefined}
            className={sidebarLinkClass(inSettings)}
            href={`/w/${workspaceSlug}/${SETTINGS_ENTRY_PATH}`}
          >
            <NavIcon name="cog" />
            <span className={sidebarLabelClass}>{copy.settings}</span>
          </Link>
        </SidebarItem>
      </div>
    </nav>
  );
}

function getSettingsLinkClass(isActive: boolean) {
  const base =
    "flex min-h-9 items-center gap-2 rounded-md px-3 text-sm transition focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-ring-strong)]";

  return isActive
    ? `${base} bg-[var(--color-accent-soft)] font-semibold text-[var(--color-text-primary)]`
    : `${base} font-medium text-[var(--color-text-secondary)] hover:bg-[var(--color-bg-hover)]`;
}

function SettingsNav({ workspaceSlug, activePath }: { workspaceSlug: string; activePath: string }) {
  return (
    <nav aria-label={copy.settingsNavigation} className="w-48 shrink-0 space-y-4 overflow-auto p-1">
      {workspaceSettingsGroups.map((group) => (
        <div aria-label={group.label} className="flex flex-col gap-1" key={group.label} role="group">
          <p
            aria-hidden="true"
            className="px-3 pb-1 text-xs font-semibold uppercase tracking-wide text-[var(--color-text-muted)]"
          >
            {group.label}
          </p>
          {group.pages.map((path) => (
            <Link
              aria-current={path === activePath ? "page" : undefined}
              className={getSettingsLinkClass(path === activePath)}
              href={`/w/${workspaceSlug}/${path}`}
              key={path}
            >
              <NavIcon name={workspacePages[path].icon} />
              <span>{workspacePages[path].label}</span>
            </Link>
          ))}
        </div>
      ))}
    </nav>
  );
}

/**
 * The place of the page under its heading. A settings page has the list of all settings beside it and
 * scrolls next to it; the list is here, not in a layout of its own under `settings/`, so that a click
 * on it is answered by the one loading state the pages share.
 */
export function WorkspacePageBody({ workspaceSlug, children }: { workspaceSlug: string; children: ReactNode }) {
  const segments = useSelectedLayoutSegments();
  const inSettings = isSettingsPage(segments);

  return (
    <div className="flex min-h-0 flex-1 gap-6">
      {inSettings ? <SettingsNav activePath={segments.join("/")} workspaceSlug={workspaceSlug} /> : null}
      <div className={`flex min-h-0 min-w-0 flex-1 flex-col gap-4 ${inSettings ? "overflow-auto p-1" : ""}`}>
        {children}
      </div>
    </div>
  );
}

export function WorkspacePageHeader({
  external,
  hiddenPages
}: {
  external: boolean;
  hiddenPages: readonly WorkspacePagePath[];
}) {
  const segments = useSelectedLayoutSegments();
  const page = findWorkspacePage(segments);

  if (!page || hiddenPages.some((path) => path === segments.join("/"))) {
    return null;
  }

  return (
    <header className="flex items-end justify-between gap-2 border-b border-[var(--color-border)] pb-4">
      <div>
        <h1 className="text-2xl font-semibold tracking-normal text-[var(--color-text-primary)]">{page.title}</h1>
        <p className="mt-1 max-w-3xl text-sm leading-6 text-[var(--color-text-secondary)]">
          {external ? (page.externalIntro ?? page.intro) : page.intro}
        </p>
      </div>
    </header>
  );
}

/** What stands in for a workspace page until it is ready: the shape of the page that was asked for. */
export function WorkspacePageLoading() {
  const page = findWorkspacePage(useSelectedLayoutSegments());

  return (
    <LoadingState className="flex min-h-0 flex-1 flex-col">
      {page?.loadingShape === "content" ? <ContentSkeleton /> : <ListSkeleton />}
    </LoadingState>
  );
}
