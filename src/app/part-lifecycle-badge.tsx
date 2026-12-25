import { isPartLifecycleWarning, type PartLifecycleStatus } from "@/lib/partLifecycle";

export type PartLifecycleBadgeLabels = Record<Exclude<PartLifecycleStatus, "ACTIVE">, string>;

export type PartLifecycleCopy = {
  lifecycleStatusLabels: Record<PartLifecycleStatus, string>;
  lifecycleBadgeLabels: PartLifecycleBadgeLabels;
};

/** The statuses' names, the same on every page that marks a part (#634). */
export const partLifecycleCopy: PartLifecycleCopy = {
  lifecycleStatusLabels: {
    ACTIVE: "Active",
    NRND: "Not recommended for new designs",
    LAST_TIME_BUY: "Last time buy",
    OBSOLETE: "Obsolete"
  },
  lifecycleBadgeLabels: {
    NRND: "NRND",
    LAST_TIME_BUY: "Last time buy",
    OBSOLETE: "Obsolete"
  }
};

/**
 * The mark of a part that is not recommended for new designs, in its last time buy or obsolete
 * (#628). An active part and one whose status is unknown carry none, so the mark stands out.
 */
export function PartLifecycleBadge({
  status,
  labels,
  badgeLabels
}: {
  status: PartLifecycleStatus | null;
  /** The statuses' full names, shown while the mark is hovered. */
  labels: Record<PartLifecycleStatus, string>;
  /** The short names the mark itself carries. */
  badgeLabels: PartLifecycleBadgeLabels;
}) {
  if (!isPartLifecycleWarning(status)) {
    return null;
  }

  return (
    <span
      className={`rounded border px-1.5 py-0.5 text-xs font-medium ${
        status === "OBSOLETE"
          ? "border-[var(--color-error-border)] bg-[var(--color-error-soft)] text-[var(--color-error)]"
          : "border-[var(--color-warning-border)] bg-[var(--color-warning-soft)] text-[var(--color-warning)]"
      }`}
      title={labels[status]}
    >
      {badgeLabels[status]}
    </span>
  );
}
