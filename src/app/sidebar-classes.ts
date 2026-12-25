/**
 * The classes of the workspace sidebar's items (#75, #76), beside the components of `sidebar.tsx`
 * because the server renders some of the items. Collapsed, an item is its icon alone, centred; its
 * text stays for screen readers and shows in the tooltip of `SidebarItem`.
 */

const controlClass =
  "relative flex items-center rounded-md transition focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-ring-strong)]";

const rowClass = `${controlClass} min-h-10 w-full gap-3 px-3 text-left text-sm`;

const itemClass = `${rowClass} sidebar-collapsed:justify-center sidebar-collapsed:gap-0 sidebar-collapsed:px-0`;

const quietItemClass = "font-medium text-[var(--color-text-secondary)] hover:bg-[var(--color-bg-subtle)]";

/** A link to a page. */
export function sidebarLinkClass(isActive: boolean) {
  return isActive
    ? `${itemClass} bg-[var(--color-accent-soft)] font-semibold text-[var(--color-text-primary)]`
    : `${itemClass} ${quietItemClass}`;
}

/** An action or a link out of the workspace, in the sidebar's foot. */
export const sidebarButtonClass = `${itemClass} ${quietItemClass}`;

/**
 * An item that is its icon alone in the expanded sidebar too (#679), inside a `SidebarIconItem`; its
 * text is for screen readers (`sr-only`) and the tooltip.
 */
export const sidebarIconButtonClass = `${controlClass} h-9 w-9 shrink-0 justify-center hover:bg-[var(--color-bg-subtle)]`;

/** An entry of the account menu: a full row in the collapsed sidebar too. */
export const sidebarMenuItemClass = `${rowClass} ${quietItemClass}`;

/** The text of an item. */
export const sidebarLabelClass = "min-w-0 truncate sidebar-collapsed:sr-only";
