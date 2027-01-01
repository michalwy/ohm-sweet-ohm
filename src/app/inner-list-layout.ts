// What a list inside a panel or a dialog looks like with its settings (#30). Pure, so unit tests reach it.

import type { ColumnSizingState, SortingState } from "@tanstack/react-table";

/** What a column is sorted by. Nothing to sort by goes last, up and down. */
export type SortValue = string | number | null | undefined;

const collator = new Intl.Collator("en", { numeric: true });

/** A quantity or an amount, which comes from the server as text, as a number to sort by. */
export function sortableNumber(text: string | number | null | undefined): number | null {
  if (text === null || text === undefined || text === "") return null;
  const value = Number(text);
  return Number.isNaN(value) ? null : value;
}

function isEmpty(value: SortValue): value is null | undefined | "" {
  return value === null || value === undefined || value === "";
}

/** The rows in the order the person chose; their own order while none is chosen, and among equal ones. */
export function sortInnerListRows<Row>(
  rows: Row[],
  columns: ReadonlyArray<{ id: string; sortBy?: (row: Row) => SortValue }>,
  sorting: SortingState
): Row[] {
  const sort = sorting[0];
  const sortBy = sort && columns.find(({ id }) => id === sort.id)?.sortBy;
  if (!sortBy) return rows;

  const direction = sort.desc ? -1 : 1;
  return rows
    .map((row) => ({ row, value: sortBy(row) }))
    .sort((left, right) => {
      if (isEmpty(left.value) || isEmpty(right.value)) {
        return Number(isEmpty(left.value)) - Number(isEmpty(right.value));
      }
      return (
        direction *
        (typeof left.value === "number" && typeof right.value === "number"
          ? left.value - right.value
          : collator.compare(String(left.value), String(right.value)))
      );
    })
    .map(({ row }) => row);
}

/** The rows in the order of `keys`; those it does not name are new and come last, in their own order. */
export function keepInnerListOrder<Row>(rows: Row[], keys: readonly string[], getRowKey: (row: Row) => string): Row[] {
  const places = new Map(keys.map((key, index) => [key, index]));
  const placeOf = (row: Row) => places.get(getRowKey(row)) ?? keys.length;
  return [...rows].sort((left, right) => placeOf(left) - placeOf(right));
}

/** The width of a column that says none, and the least one of a column that takes what is free. */
export const INNER_LIST_COLUMN_WIDTH = 160;

/** Room for the button that chooses the columns. */
export const INNER_LIST_END_WIDTH = 44;

/**
 * The widths of the columns shown, in their order; null takes what is free. When no column does, the free width
 * stands before the end column (`hasFiller`), so that what the row's buttons are in stays at the edge.
 */
export function getInnerListLayout(
  columns: ReadonlyArray<{ id: string; defaultWidth?: number; grows?: boolean }>,
  sizing: ColumnSizingState,
  fixedWidth: number
): { widths: Array<number | null>; hasFiller: boolean; minWidth: number } {
  const widths = columns.map(({ id, defaultWidth, grows }) =>
    grows && sizing[id] === undefined ? null : (sizing[id] ?? defaultWidth ?? INNER_LIST_COLUMN_WIDTH)
  );
  const minWidth = columns.reduce(
    (sum, { defaultWidth }, index) => sum + (widths[index] ?? defaultWidth ?? INNER_LIST_COLUMN_WIDTH),
    fixedWidth
  );
  return { widths, hasFiller: !widths.includes(null), minWidth };
}
