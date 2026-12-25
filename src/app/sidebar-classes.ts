/**
 * The classes of the workspace sidebar's items (#75, #76), beside the components of `sidebar.tsx`
 * because the server renders some of the items. Collapsed, an item is its icon alone, centred; its
 * text stays for screen readers and shows in the tooltip of `SidebarItem`.
 */

const itemClass =
  "relative flex min-h-10 w-full items-center gap-3 rounded-md px-3 text-left text-sm transition focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-ring-strong)] sidebar-collapsed:justify-center sidebar-collapsed:gap-0 sidebar-collapsed:px-0";

const quietItemClass = "font-medium text-[var(--color-text-secondary)] hover:bg-[var(--color-bg-subtle)]";

/** A link to a page. */
export function sidebarLinkClass(isActive: boolean) {
  return isActive
    ? `${itemClass} bg-[var(--color-accent-soft)] font-semibold text-[var(--color-text-primary)]`
    : `${itemClass} ${quietItemClass}`;
}

/** An action or a link out of the workspace, in the sidebar's foot. */
export const sidebarButtonClass = `${itemClass} ${quietItemClass}`;

/** The text of an item. */
export const sidebarLabelClass = "min-w-0 truncate sidebar-collapsed:sr-only";
