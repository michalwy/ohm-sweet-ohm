"use client";

import { useSyncExternalStore } from "react";

import { formatLocalTime } from "@/lib/localTime";

const subscribeToNothing = () => () => undefined;

/**
 * An instant (ISO 8601) in the reader's own time zone. The server does not know that zone, so the
 * page arrives with the time in UTC, marked as such, and the browser replaces it.
 */
export function LocalTime({ value }: { value: string }) {
  const shown = useSyncExternalStore(
    subscribeToNothing,
    () => formatLocalTime(new Date(value)),
    () => `${formatLocalTime(new Date(value), "UTC")} UTC`
  );

  return <time dateTime={value}>{shown}</time>;
}
