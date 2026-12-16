/**
 * Which parts a list shows by archived state (#410): `active` (the default: archived parts are
 * hidden from the parts list, search and pickers), `archived` (only archived parts) or `all`.
 * Pure, so the operations, the parts list's query and the client can all load it.
 */
export const partArchivedFilters = ["active", "archived", "all"] as const;

export type PartArchivedFilter = (typeof partArchivedFilters)[number];

/** A URL or form value as an archived filter; anything else is the default, `active`. */
export function toPartArchivedFilter(value: string | null | undefined): PartArchivedFilter {
  return value === "archived" || value === "all" ? value : "active";
}
