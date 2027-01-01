/**
 * The states of a record of workshop equipment (#893, ADR 0056), and the rules on them that need no
 * database. Pure, so pages, the API's schemas and unit tests can load it.
 */
export const EQUIPMENT_STATES = [
  "WORKING",
  "BROKEN",
  "IN_REPAIR",
  "LENT",
  "SOLD",
  "RETIRED",
  "RETURNED"
] as const;

export type EquipmentState = (typeof EQUIPMENT_STATES)[number];

/** What a person may set. RETURNED (to the supplier) comes only from a return on a purchase order. */
export const SETTABLE_EQUIPMENT_STATES = EQUIPMENT_STATES.filter(
  (state): state is Exclude<EquipmentState, "RETURNED"> => state !== "RETURNED"
);

/** No longer in the workshop: it holds no location, and a list leaves it out unless asked for. */
export const GONE_EQUIPMENT_STATES = ["SOLD", "RETIRED", "RETURNED"] as const satisfies readonly EquipmentState[];

export const isEquipmentGone = (state: EquipmentState) =>
  (GONE_EQUIPMENT_STATES as readonly EquipmentState[]).includes(state);

/**
 * The day that many months after a day, both `YYYY-MM-DD`. A month without that day ends it: a warranty
 * of a month from 31 January ends with February.
 */
export function addMonthsToDay(day: string, months: number): string {
  const [year, month, dayOfMonth] = day.split("-").map(Number);
  const lastOfMonth = new Date(Date.UTC(year, month - 1 + months + 1, 0));
  lastOfMonth.setUTCDate(Math.min(dayOfMonth, lastOfMonth.getUTCDate()));
  return lastOfMonth.toISOString().slice(0, 10);
}
