// The keys of a list's rows. Pure, so unit tests can reach it without a DOM.

/**
 * Whether a key pressed in a row that can be opened opens it: Enter or Space on the row itself. On a
 * button, link or field inside the row the key belongs to that control.
 */
export function isRowOpenKey(event: { key: string; target: unknown; currentTarget: unknown }): boolean {
  return event.target === event.currentTarget && (event.key === "Enter" || event.key === " ");
}
