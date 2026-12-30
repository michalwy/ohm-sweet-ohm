/** The colours of a build's state, wherever it is named. */
export const BUILD_STATE_BADGE_CLASS: Record<string, string> = {
  ALLOCATING: "bg-[var(--color-bg-subtle)] text-[var(--color-text-secondary)]",
  STARTED: "bg-[var(--color-warning-soft)] text-[var(--color-warning)]",
  IN_PROGRESS: "bg-[var(--color-warning-soft)] text-[var(--color-warning)]",
  COMPLETED: "bg-[var(--color-success-soft)] text-[var(--color-success)]",
  CANCELLED: "bg-[var(--color-error-soft)] text-[var(--color-error)]"
};
