/**
 * An instant as people read it in OSO: "2026-12-25 10:07", in `timeZone` (an IANA name), or in the
 * zone of the machine it runs on when none is given (in the browser, the reader's own). Pure, so unit
 * tests can load it; `src/app/local-time.tsx` shows it on a page.
 */
export function formatLocalTime(instant: Date, timeZone?: string): string {
  const parts = new Intl.DateTimeFormat("en-GB", {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
    timeZone
  }).formatToParts(instant);
  const part = (type: Intl.DateTimeFormatPartTypes) => parts.find((value) => value.type === type)?.value ?? "";

  return `${part("year")}-${part("month")}-${part("day")} ${part("hour")}:${part("minute")}`;
}
