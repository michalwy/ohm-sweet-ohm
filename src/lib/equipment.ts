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

/** Fifty years. A lifetime warranty is an end date far away. */
export const MAX_WARRANTY_MONTHS = 600;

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

/** What the equipment list shows until somebody chooses other states: all that is still in the workshop. */
export const EQUIPMENT_START_STATES = EQUIPMENT_STATES.filter((state) => !isEquipmentGone(state));

/** How many days before its end a warranty is reported as ending soon (#894). */
export const WARRANTY_SOON_DAYS = 60;

/** The day that many days after a day, both `YYYY-MM-DD`. */
export function addDaysToDay(day: string, days: number): string {
  const [year, month, dayOfMonth] = day.split("-").map(Number);
  return new Date(Date.UTC(year, month - 1, dayOfMonth + days)).toISOString().slice(0, 10);
}

/** The first and the last day on which a warranty that ends counts as ending soon, both included. */
export const warrantySoonRange = (today: string) => ({ from: today, to: addDaysToDay(today, WARRANTY_SOON_DAYS) });

/** What a warranty of equipment that is still here says today: it ends soon, it has ended, or nothing. */
export function warrantyNotice(
  { state, warrantyEndsOn }: { state: EquipmentState; warrantyEndsOn: string | null },
  today: string
): "ends-soon" | "ended" | null {
  if (!warrantyEndsOn || isEquipmentGone(state)) return null;
  const { from, to } = warrantySoonRange(today);
  if (warrantyEndsOn < from) return "ended";
  return warrantyEndsOn <= to ? "ends-soon" : null;
}

/** What the page can sort its list by. Nothing to sort by stands last, up and down. */
export const EQUIPMENT_SORT_FIELDS = [
  "name",
  "category",
  "manufacturer",
  "model",
  "serialNumber",
  "quantity",
  "state",
  "lentTo",
  "lentUntil",
  "location",
  "warrantyEndsOn",
  "supplier",
  "purchasedOn",
  "orderNumber",
  "createdAt"
] as const;

export type EquipmentSortField = (typeof EQUIPMENT_SORT_FIELDS)[number];

/** Of them, what belongs to the purchase, which not everybody may read. */
export const EQUIPMENT_PURCHASE_SORT_FIELDS: readonly EquipmentSortField[] = ["supplier", "purchasedOn", "orderNumber"];

/** What the page's filters can ask to be missing. */
export const EQUIPMENT_OPTIONAL_FIELDS = ["category", "locationId", "warrantyEndsOn"] as const;
export type EquipmentOptionalField = (typeof EQUIPMENT_OPTIONAL_FIELDS)[number];
