// Moving through an open row menu with the keyboard. Pure, so unit tests can reach it without a DOM.

/** The entry a key moves to from `current` (-1: none has the focus), or `null` for any other key. */
export function nextMenuIndex(key: string, current: number, count: number): number | null {
  if (count === 0) return null;

  switch (key) {
    case "ArrowDown":
      return (current + 1) % count;
    case "ArrowUp":
      return current <= 0 ? count - 1 : current - 1;
    case "Home":
      return 0;
    case "End":
      return count - 1;
    default:
      return null;
  }
}
