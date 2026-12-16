/**
 * Groups keys by the amount each one changes by, so rows that change by the same amount are
 * updated in one `updateMany` instead of one statement per row (#379). A build moves the same
 * number of units of most of its parts (one per designator per unit), so a build of hundreds of
 * parts needs only a handful of statements; a zero amount changes nothing and is left out.
 *
 * Pure, so unit tests can load it. Amounts are compared by their decimal text, so a `number` and a
 * `Prisma.Decimal` of the same value fall into one group only if they print the same.
 */
export function groupByAmount<K, A extends number | { toString(): string; isZero(): boolean }>(
  amounts: Map<K, A>
): Array<{ amount: A; keys: K[] }> {
  const groups = new Map<string, { amount: A; keys: K[] }>();

  for (const [key, amount] of amounts) {
    if (typeof amount === "number" ? amount === 0 : amount.isZero()) {
      continue;
    }

    const text = amount.toString();
    const group = groups.get(text);
    if (group) {
      group.keys.push(key);
    } else {
      groups.set(text, { amount, keys: [key] });
    }
  }

  return [...groups.values()];
}
