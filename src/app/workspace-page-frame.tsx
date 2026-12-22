"use client";

import Link from "next/link";
import { useSelectedLayoutSegments } from "next/navigation";
import { Fragment } from "react";

import { ContentSkeleton, ListSkeleton, LoadingState } from "@/app/loading-state";
import { findWorkspacePage, workspaceNavSections, workspacePages } from "@/app/workspace-pages";

/**
 * The parts of the workspace frame that follow the address (#578). They change in the moment a link
 * is clicked, together with the loading state, while the page's data is still being read; the
 * page itself never says which link is current or what its heading is.
 *
 * All three read the segments below the frame's own layout, so they are used only there.
 */

function getNavLinkClass(isActive: boolean) {
  if (isActive) {
    return "flex min-h-10 items-center rounded-md bg-[var(--color-accent-soft)] px-3 text-sm font-semibold text-[var(--color-text-primary)]";
  }

  return "flex min-h-10 items-center rounded-md px-3 text-sm font-medium text-[var(--color-text-secondary)] transition hover:bg-[var(--color-bg-subtle)]";
}

export function WorkspaceNav({ workspaceSlug, label }: { workspaceSlug: string; label: string }) {
  const activePath = useSelectedLayoutSegments().join("/");

  return (
    <nav className="flex min-h-0 flex-1 flex-col gap-1 overflow-auto p-3" aria-label={label}>
      {workspaceNavSections.map((section, index) => (
        <Fragment key={section.label}>
          {index > 0 ? <div className="my-2 border-t border-[var(--color-border)]" /> : null}
          <p className="px-3 pb-1 pt-1 text-xs font-semibold uppercase tracking-wide text-[var(--color-text-muted)]">
            {section.label}
          </p>
          {section.pages.map((path) => (
            <Link
              key={path}
              className={getNavLinkClass(path === activePath)}
              href={`/w/${workspaceSlug}/${path}`}
              aria-current={path === activePath ? "page" : undefined}
            >
              {workspacePages[path].label}
            </Link>
          ))}
        </Fragment>
      ))}
    </nav>
  );
}

export function WorkspacePageHeader({ external }: { external: boolean }) {
  const page = findWorkspacePage(useSelectedLayoutSegments());

  if (!page) {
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
