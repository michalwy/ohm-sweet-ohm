/**
 * The order date as a `datetime-local` field holds it (#520): the user's own wall clock, to the
 * minute. The stored value is an instant; the field has no time zone, so both directions go through
 * the browser's local time. A value that goes out and comes back unchanged is the same field text,
 * which is how the order dialog knows the date was not touched and leaves it out of the save.
 */

function pad(value: number, length = 2) {
  return String(value).padStart(length, "0");
}

/** The field text for a stored instant, in local time; empty when there is none or it is not a date. */
export function toOrderDateFieldValue(stored: string | Date | null | undefined): string {
  if (!stored) return "";
  const date = stored instanceof Date ? stored : new Date(stored);
  if (Number.isNaN(date.getTime())) return "";
  return `${pad(date.getFullYear(), 4)}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

/** The instant (ISO, UTC) a field text stands for, read as local time; null when empty or not a date. */
export function fromOrderDateFieldValue(value: string): string | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?/.exec(value.trim());
  if (!match) return null;
  const [, year, month, day, hour, minute, second] = match;
  const date = new Date(Number(year), Number(month) - 1, Number(day), Number(hour), Number(minute), Number(second ?? 0));
  if (Number.isNaN(date.getTime())) return null;
  return date.toISOString();
}

/** The calendar day (YYYY-MM-DD) of a field text; empty when it has none. */
export function orderDateFieldDay(value: string): string {
  return /^(\d{4}-\d{2}-\d{2})T/.exec(value.trim())?.[1] ?? "";
}

/** Whether two stored instants fall on one day of the user's own calendar. */
export function isSameLocalDay(a: string | Date, b: string | Date): boolean {
  return orderDateFieldDay(toOrderDateFieldValue(a)) === orderDateFieldDay(toOrderDateFieldValue(b));
}

/** The browser's IANA time zone, whose calendar day picks the exchange rate (#411). */
export function browserTimeZone() {
  return Intl.DateTimeFormat().resolvedOptions().timeZone;
}

/** Today (YYYY-MM-DD) on the user's own calendar. */
export const localToday = () => orderDateFieldDay(toOrderDateFieldValue(new Date()));
