import Link from "next/link";

import { NavIcon } from "@/app/nav-icons";
import { SidebarItem } from "@/app/sidebar";
import { sidebarCountText, sidebarLabelClass, sidebarLinkClass, sidebarRowCountClass } from "@/app/sidebar-classes";
import { workspacePages, type WorkspacePagePath } from "@/app/workspace-pages";

export type SidebarPageLinkProps = { isActive: boolean; path: WorkspacePagePath; workspaceSlug: string };

/** The sidebar's link to a page; `notice` is a number beside it that asks for attention, and what it counts. */
export function SidebarPageLink({
  isActive,
  notice,
  path,
  workspaceSlug
}: SidebarPageLinkProps & { notice?: { count: number; text: string } }) {
  const { icon, label } = workspacePages[path];

  return (
    <SidebarItem label={notice ? `${label}: ${notice.text}` : label}>
      <Link
        aria-current={isActive ? "page" : undefined}
        className={sidebarLinkClass(isActive)}
        href={`/w/${workspaceSlug}/${path}`}
      >
        <NavIcon name={icon} />
        <span className={sidebarLabelClass}>{label}</span>
        {notice ? (
          <>
            <span aria-hidden="true" className={sidebarRowCountClass} title={notice.text}>
              {sidebarCountText(notice.count)}
            </span>
            <span className="sr-only">, {notice.text}</span>
          </>
        ) : null}
      </Link>
    </SidebarItem>
  );
}
