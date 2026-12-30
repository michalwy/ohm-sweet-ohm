// The keys of a list's rows. Pure, so unit tests can reach it without a DOM.

/**
 * Whether a key pressed in a row that can be opened opens it: Enter or Space on the row itself. On a
 * button, link or field inside the row the key belongs to that control.
 */
export function isRowOpenKey(event: { key: string; target: unknown; currentTarget: unknown }): boolean {
  return event.target === event.currentTarget && (event.key === "Enter" || event.key === " ");
}

/**
 * The row a key moves to from `current` (null when no row was active yet), or null when the key does
 * not move through the list or the list is empty.
 */
export function nextRowIndex(key: string, current: number | null, count: number): number | null {
  if (count === 0) return null;

  switch (key) {
    case "ArrowDown":
      return Math.min((current ?? 0) + 1, count - 1);
    case "ArrowUp":
      return Math.max((current ?? 0) - 1, 0);
    case "Home":
      return 0;
    case "End":
      return count - 1;
    default:
      return null;
  }
}

/**
 * Whether moving to a record in the list also shows it: only while the panel is open, and not when it
 * already shows that record.
 */
export function isShownOnMove(targetId: string, openRowId: string | null): boolean {
  return openRowId !== null && targetId !== openRowId;
}
