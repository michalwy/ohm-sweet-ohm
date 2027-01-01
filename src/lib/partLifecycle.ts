import { readFilterChoices } from "@/lib/filterChoices";

/**
 * A part's lifecycle status (#628, the owner's decision of 2026-12-25): whether its manufacturer
 * still makes it. One fixed list, one status per part, set by hand or, while empty, filled in from
 * DigiKey's answers (#630); a part without one is "unknown". It marks the part and blocks
 * nothing. Pure, so the server, the operations and the client share it.
 */
export const PART_LIFECYCLE_STATUSES = ["ACTIVE", "NRND", "LAST_TIME_BUY", "OBSOLETE"] as const;

export type PartLifecycleStatus = (typeof PART_LIFECYCLE_STATUSES)[number];

/** The filter value for parts whose status is unknown (not set). */
export const PART_LIFECYCLE_UNKNOWN = "__none__";

/** What the parts list can be filtered by: one status, or the parts without one. */
export const partLifecycleFilters = [...PART_LIFECYCLE_STATUSES, PART_LIFECYCLE_UNKNOWN] as const;

export type PartLifecycleFilter = (typeof partLifecycleFilters)[number];

export function isPartLifecycleStatus(value: unknown): value is PartLifecycleStatus {
  return PART_LIFECYCLE_STATUSES.some((status) => status === value);
}

/** A filter's text as the lifecycle statuses it chooses (#881); none when it names none, which is no filter. */
export function toPartLifecycleFilters(value: string | null | undefined): PartLifecycleFilter[] {
  return readFilterChoices(value, partLifecycleFilters);
}

/** Whether the status is one to notice before the part is designed in or ordered. */
export function isPartLifecycleWarning(
  status: PartLifecycleStatus | null
): status is Exclude<PartLifecycleStatus, "ACTIVE"> {
  return status !== null && status !== "ACTIVE";
}
