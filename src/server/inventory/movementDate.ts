import { calendarDay } from "@/server/currency/exchangeRates";

/**
 * When something happened that is entered now (#788): the date given, or null for now. It cannot be on a
 * later day than today, in the caller's time zone (UTC without one). A later time today, which a caller
 * who knows only the day may send, is now.
 *
 * The date is for the history and for the exchange rate. Stock, average costs and undoing go by the order
 * in which movements were entered, their `createdAt`, whatever date they carry.
 */
export function toMovementDate(
  date: Date | null | undefined,
  { now, timeZone, futureCode }: { now: Date; timeZone?: string | null; futureCode: string }
): Date | null {
  if (!date) return null;
  if (Number.isNaN(date.getTime())) throw new Error("invalid-date");
  if (calendarDay(date, timeZone) > calendarDay(now, timeZone)) throw new Error(futureCode);
  return date < now ? date : null;
}
