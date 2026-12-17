/** Class names shared by the admin panel's server pages and client components. */

export const adminCardClass =
  "rounded-lg border border-[var(--color-border)] bg-[var(--color-bg-elevated)] p-5 shadow-sm";
export const adminTableClass = "w-full text-left text-sm";
export const adminThClass =
  "border-b border-[var(--color-border)] px-3 py-2 text-xs font-semibold uppercase tracking-wide text-[var(--color-text-muted)]";
export const adminTdClass = "border-b border-[var(--color-border)] px-3 py-2 text-[var(--color-text-secondary)]";
export const adminNumericClass = "text-right tabular-nums";

export function adminFilterClass(active: boolean) {
  return active
    ? "rounded-md bg-[var(--color-accent-soft)] px-3 py-1.5 text-sm font-semibold text-[var(--color-text-primary)]"
    : "rounded-md px-3 py-1.5 text-sm font-medium text-[var(--color-text-secondary)] transition hover:bg-[var(--color-bg-subtle)]";
}

/**
 * The column every admin page is laid out in: the full width of the window, with the page padding
 * (the owner, 2026-12-17, #512). Wide tables (accounts, workspaces, feedback, the integrity report)
 * need the room.
 */
export const adminPageClass = "flex min-h-screen w-full flex-col px-6 py-6";
