/**
 * The look of a feedback entry point outside the workspace sidebar (#325), and of the link that
 * replaces it while in-app feedback is off (#546). In the sidebar both are a `SidebarIconItem`.
 */
export const linkButtonClass =
  "text-xs text-[var(--color-text-muted)] underline-offset-2 transition hover:text-[var(--color-text-secondary)] hover:underline focus:outline-none focus:ring-2 focus:ring-[var(--color-ring)]";

/** A feedback entry point as a button of its own, on the reporter's feedback pages (#651). */
export const solidButtonClass =
  "inline-flex min-h-9 w-fit items-center justify-center rounded-md border border-[var(--color-action-primary)] bg-[var(--color-action-primary)] px-3 py-1.5 text-sm font-semibold text-white transition hover:border-[var(--color-action-primary-hover)] hover:bg-[var(--color-action-primary-hover)] focus:outline-none focus:ring-2 focus:ring-[var(--color-action-focus)] focus:ring-offset-2 disabled:opacity-60";
