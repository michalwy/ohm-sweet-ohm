"use client";

import { Fragment, useMemo, useState, type ReactNode } from "react";
import { flushSync } from "react-dom";
import { getCoreRowModel, useReactTable, type ColumnDef, type ColumnSizingState, type SortingState, type Table } from "@tanstack/react-table";

import { MEASURED_QUANTITY_CELL_CLASS } from "@/app/list-column-align";
import { InnerListColumnsMenu } from "@/app/inner-list-columns-menu";
import {
  getInnerListLayout,
  INNER_LIST_COLUMN_WIDTH,
  INNER_LIST_END_WIDTH,
  keepInnerListOrder,
  sortInnerListRows,
  type SortValue
} from "@/app/inner-list-layout";
import { ListTableHeaderCell, useColumnDragReorder, useColumnResizeCursor } from "@/app/list-page-toolbar";
import {
  useListTableConfiguration,
  type ListColumnDefinition,
  type UseListTableConfigurationResult
} from "@/app/list-table-config";
import { useWorkspaceSlug } from "@/app/workspace-context";

// A list inside a details panel, a record or a dialog (#30). It has what the main lists have: the width and the
// order of its columns, which of them are shown and what the rows are sorted by, remembered by the same
// `useListTableConfiguration`. It differs from `ListTable` in what a list inside another thing needs: all its rows
// are there at once, so it sorts them itself, one column takes the free width, and the columns are chosen at the
// end of the heading.

/** What the settings of a list need to know of a column. */
type InnerListSetting = Pick<ListColumnDefinition, "id" | "defaultVisible" | "defaultWidth"> & {
  /** The column takes the width that is free, until somebody sets one. `defaultWidth` is then its least width. */
  grows?: boolean;
};

export type InnerListColumnBase = InnerListSetting &
  Pick<ListColumnDefinition, "label" | "align" | "measuredQuantity"> & {
    /** In the heading in place of `label`. */
    heading?: ReactNode;
    /**
     * Not for this record or this person: neither shown nor offered. Say it so rather than leave the column out,
     * which would forget its settings.
     */
    isAbsent?: boolean;
    /** What a dialog is there to have filled in: it cannot be hidden, and so it is not offered. */
    isAlwaysShown?: boolean;
  };

export type InnerListColumn<Row> = InnerListColumnBase & {
  cell: (row: Row) => ReactNode;
  cellClassName?: string;
  cellTitle?: (row: Row) => string | undefined;
  /** What the rows are sorted by; left out, the column does not sort. */
  sortBy?: (row: Row) => SortValue;
  /** In place of `sortBy`, where the list has only the first of its rows: they come in the order of the sorting chosen. */
  comesSorted?: boolean;
};

export type InnerListSettings = UseListTableConfigurationResult;

const NO_COLUMN_IDS: string[] = [];
const NO_ROWS: unknown[] = [];

/**
 * The remembered settings of a list. `InnerList` asks for them by itself; a page does where several lists on it
 * share them, such as the matching parts under each line of a BOM.
 */
export function useInnerListSettings(listKey: string, columns: InnerListSetting[]): InnerListSettings {
  const workspaceSlug = useWorkspaceSlug();
  // By value, because the columns are made anew with every render.
  const signature = JSON.stringify(
    columns.map(({ id, defaultVisible, defaultWidth, grows }) => ({
      id,
      defaultVisible,
      defaultWidth: grows ? undefined : (defaultWidth ?? INNER_LIST_COLUMN_WIDTH)
    }))
  );
  const definitions = useMemo(
    () => (JSON.parse(signature) as InnerListSetting[]).map((column) => ({ ...column, label: column.id })),
    [signature]
  );

  return useListTableConfiguration({
    storageKey: `oso:list-config:${listKey}:${workspaceSlug}`,
    columns: definitions,
    fixedColumnIds: NO_COLUMN_IDS
  });
}

/** The columns as they are shown: the chosen ones in the chosen order. */
export function useInnerListColumns<Column extends InnerListColumnBase>(settings: InnerListSettings, columns: Column[]) {
  // eslint-disable-next-line react-hooks/incompatible-library
  const table = useReactTable<unknown>({
    data: NO_ROWS,
    columns: columns.map(
      ({ id, defaultWidth, heading, label }): ColumnDef<unknown> => ({
        id,
        header: () => heading ?? label,
        size: defaultWidth ?? INNER_LIST_COLUMN_WIDTH,
        minSize: 40
      })
    ),
    state: {
      columnOrder: settings.columnOrder,
      columnSizing: settings.columnSizing,
      columnVisibility: {
        ...settings.columnVisibility,
        ...Object.fromEntries(
          columns.filter(({ isAbsent, isAlwaysShown }) => isAbsent || isAlwaysShown).map(({ id, isAbsent }) => [id, !isAbsent])
        )
      },
      sorting: settings.sorting
    },
    onColumnSizingChange: settings.setColumnSizing,
    columnResizeMode: "onChange",
    enableColumnResizing: true,
    manualSorting: true,
    getCoreRowModel: getCoreRowModel()
  });
  const visibleColumns = table
    .getVisibleLeafColumns()
    .flatMap(({ id }) => columns.find((column) => column.id === id) ?? []);

  return { table, visibleColumns };
}

const withoutWidth = (sizing: ColumnSizingState, id: string): ColumnSizingState =>
  Object.fromEntries(Object.entries(sizing).filter(([columnId]) => columnId !== id));

/**
 * The rows as they are sorted. Where they are typed in, their order is worked out when the sorting is chosen and
 * then kept, so that no row moves away under the cursor; one that is added stands last.
 */
export function useInnerListRows<Row>({
  columns,
  getRowKey,
  isTypedIn,
  rows,
  sorting
}: {
  columns: ReadonlyArray<{ id: string; isAbsent?: boolean; sortBy?: (row: Row) => SortValue }>;
  getRowKey: (row: Row) => string;
  isTypedIn: boolean;
  rows: Row[];
  sorting: SortingState;
}): Row[] {
  const [kept, setKept] = useState<{ sorting: SortingState; keys: string[] } | null>(null);
  // Without a row there was nothing to keep: they may have come only now.
  const isKept = kept !== null && kept.sorting === sorting && (kept.keys.length > 0 || rows.length === 0);
  if (isTypedIn && isKept) return sorting.length > 0 ? keepInnerListOrder(rows, kept.keys, getRowKey) : rows;

  const sorted = sortInnerListRows(rows, columns.filter(({ isAbsent }) => !isAbsent), sorting);
  if (isTypedIn) setKept({ sorting, keys: sorted.map(getRowKey) });
  return sorted;
}

/** The heading of such a list with the widths of its columns. It goes straight into a `table-fixed` table. */
export function InnerListHead<Column extends InnerListColumnBase>({
  className = "",
  columns,
  edgeClassName = "first:pl-3",
  endWidth = INNER_LIST_END_WIDTH,
  isSortable,
  label,
  layout,
  lead,
  settings,
  stickyClassName = "top-0",
  table
}: {
  className?: string;
  columns: Column[];
  /** The space before the first column. */
  edgeClassName?: string;
  endWidth?: number;
  isSortable: (column: Column) => boolean;
  label: string;
  layout: ReturnType<typeof getInnerListLayout>;
  lead?: { heading: ReactNode; width: number };
  settings: InnerListSettings;
  /** Where the heading stops while the list scrolls. */
  stickyClassName?: string;
  table: Table<unknown>;
}) {
  const { isResizingColumn, setIsResizingColumn } = useColumnResizeCursor();
  const { draggedColumnId, onDragEnd, onDropOnto, onStartDrag } = useColumnDragReorder(settings.setColumnOrder);
  const { setColumnSizing } = settings;
  const offered = columns.filter(({ isAbsent, isAlwaysShown }) => !isAbsent && !isAlwaysShown);
  const definitions = columns.map((column) => ({ ...column, sortable: isSortable(column) }));

  function resetWidth(id: string) {
    const column = columns.find((candidate) => candidate.id === id);
    setColumnSizing((sizing) =>
      column?.grows ? withoutWidth(sizing, id) : { ...sizing, [id]: column?.defaultWidth ?? INNER_LIST_COLUMN_WIDTH }
    );
  }

  /** A column without a width of its own gets the one it is drawn with, so that the drag starts from there. */
  function startResize(id: string, drawnWidth: number) {
    const isFree = columns.some((column) => column.id === id && column.grows) && settings.columnSizing[id] === undefined;
    if (!isFree) return;
    flushSync(() => setColumnSizing((sizing) => ({ ...sizing, [id]: drawnWidth })));
    // A click that did not drag leaves it as it was.
    const release = () =>
      setColumnSizing((sizing) => (sizing[id] === drawnWidth ? withoutWidth(sizing, id) : sizing));
    window.addEventListener("mouseup", release, { once: true });
    window.addEventListener("touchend", release, { once: true });
  }

  return (
    <>
      <colgroup>
        {lead ? <col style={{ width: lead.width }} /> : null}
        {layout.widths.map((width, index) => (
          <col key={index} style={width === null ? undefined : { width }} />
        ))}
        {layout.hasFiller ? <col /> : null}
        <col style={{ width: endWidth }} />
      </colgroup>
      <thead className={`sticky z-10 ${stickyClassName} ${isResizingColumn ? "select-none [&_*]:cursor-col-resize" : ""} ${className}`}>
        <tr>
          {lead ? <th className={`px-2 py-2 text-left ${edgeClassName}`}>{lead.heading}</th> : null}
          {table.getFlatHeaders().map((header, index) => (
            <ListTableHeaderCell
              key={header.id}
              className={edgeClassName}
              columnDefs={definitions}
              draggedColumnId={draggedColumnId}
              header={header}
              isResizingColumn={isResizingColumn}
              isWidthFree={layout.widths[index] === null}
              setColumnSorting={settings.setColumnSorting}
              setColumnWidth={resetWidth}
              setIsResizingColumn={setIsResizingColumn}
              onDragEnd={onDragEnd}
              onDropOnto={onDropOnto}
              onResizeStart={startResize}
              onStartDrag={onStartDrag}
            />
          ))}
          {layout.hasFiller ? <th aria-hidden="true" className="border-b border-[var(--color-border)] p-0" /> : null}
          <th className="sticky right-0 border-b border-[var(--color-border)] px-2 py-1 text-right align-middle">
            {offered.length > 0 ? <InnerListColumnsMenu columns={offered} label={label} settings={settings} /> : null}
          </th>
        </tr>
      </thead>
    </>
  );
}

type InnerListProps<Row> = {
  columns: InnerListColumn<Row>[];
  /** In the list's own order, which it has while no column sorts it. */
  rows: Row[];
  getRowKey: (row: Row) => string;
  /** What the list is of, for a screen reader. */
  label: string;
  /** Before the columns, such as the box that selects a row. It stays first. */
  lead?: { heading: ReactNode; width: number; cell: (row: Row) => ReactNode };
  /** What can be done with a row, in the last column. It stays last and in sight. */
  end?: { width: number; cell: (row: Row) => ReactNode };
  /** The list reaches the edges of the panel. */
  flush?: boolean;
  /** Texts of several lines start on one line with what stands beside them. */
  alignTop?: boolean;
  /** The rows have fields, so they keep the order they were sorted in while somebody types. */
  isTypedIn?: boolean;
  getRowProps?: (row: Row) => { className?: string; isSelected?: boolean; onClick?: () => void };
  /** A second row under the first, over the whole width, or null. */
  renderDetails?: (row: Row) => { id: string; content: ReactNode } | null;
  /** In place of the cells of a row, or null. */
  renderInstead?: (row: Row) => ReactNode;
  /** Under the last row, such as the fields of one being added. */
  after?: ReactNode;
};

/** A list with its settings. `listKey` names it in what this browser remembers, next to the main lists. */
export function InnerList<Row>({ listKey, ...props }: InnerListProps<Row> & { listKey: string }) {
  const settings = useInnerListSettings(listKey, props.columns);
  return <InnerListTable {...props} settings={settings} />;
}

/** The same for settings that several lists share (`useInnerListSettings`). */
export function InnerListTable<Row>({
  after,
  alignTop = false,
  columns,
  end,
  flush = false,
  getRowKey,
  getRowProps,
  isTypedIn = false,
  label,
  lead,
  renderDetails,
  renderInstead,
  rows,
  settings
}: InnerListProps<Row> & { settings: InnerListSettings }) {
  const { table, visibleColumns } = useInnerListColumns(settings, columns);
  const sortedRows = useInnerListRows({ columns, getRowKey, isTypedIn, rows, sorting: settings.sorting });
  const endWidth = Math.max(end?.width ?? 0, INNER_LIST_END_WIDTH);
  const layout = getInnerListLayout(visibleColumns, settings.columnSizing, endWidth + (lead?.width ?? 0));
  const cellCount = visibleColumns.length + (lead ? 1 : 0) + (layout.hasFiller ? 1 : 0) + 1;
  const edgeClassName = flush ? "first:pl-4" : "first:pl-3";
  const cellClassName = `px-2 py-2 ${edgeClassName} ${alignTop ? "align-top" : "align-middle"}`;
  const borderClassName = "border-t border-[var(--color-border)] first:border-t-0";

  const list = (
    <table
      data-inner-list
      aria-label={label}
      className="w-full table-fixed border-collapse text-left text-sm"
      style={{ minWidth: layout.minWidth }}
    >
      <InnerListHead
        columns={columns}
        edgeClassName={edgeClassName}
        endWidth={endWidth}
        isSortable={(column) => column.sortBy !== undefined || column.comesSorted === true}
        label={label}
        layout={layout}
        lead={lead}
        settings={settings}
        table={table}
      />
      <tbody className="text-[var(--color-text-secondary)]">
        {sortedRows.map((row) => {
          const key = getRowKey(row);
          const instead = renderInstead?.(row) ?? null;
          if (instead !== null) {
            return (
              <tr key={key} className={borderClassName}>
                <td className={cellClassName} colSpan={cellCount}>
                  {instead}
                </td>
              </tr>
            );
          }

          const { className = "", isSelected, onClick } = getRowProps?.(row) ?? {};
          const details = renderDetails?.(row) ?? null;
          return (
            <Fragment key={key}>
              <tr
                aria-selected={isSelected}
                className={`group ${borderClassName} ${onClick ? "cursor-pointer" : ""} ${className}`}
                onClick={onClick}
              >
                {lead ? <td className={cellClassName}>{lead.cell(row)}</td> : null}
                {visibleColumns.map((column) => (
                  <td
                    key={column.id}
                    className={`${cellClassName} [overflow-wrap:anywhere] ${
                      column.measuredQuantity
                        ? MEASURED_QUANTITY_CELL_CLASS
                        : column.align === "right"
                          ? "text-right"
                          : column.align === "center"
                            ? "text-center"
                            : ""
                    } ${column.cellClassName ?? ""}`}
                    title={column.cellTitle?.(row)}
                  >
                    {column.cell(row)}
                  </td>
                ))}
                {layout.hasFiller ? <td className="p-0" /> : null}
                <td className={`sticky right-0 z-[1] bg-inherit px-2 py-1.5 text-right ${alignTop ? "align-top" : "align-middle"}`}>
                  {end?.cell(row)}
                </td>
              </tr>
              {details ? (
                <tr id={details.id}>
                  <td className="px-3 pb-3 pt-1" colSpan={cellCount}>
                    {details.content}
                  </td>
                </tr>
              ) : null}
            </Fragment>
          );
        })}
        {after ? (
          <tr className={borderClassName}>
            <td className={cellClassName} colSpan={cellCount}>
              {after}
            </td>
          </tr>
        ) : null}
      </tbody>
    </table>
  );

  return flush ? list : <div className="overflow-x-auto rounded-md border border-[var(--color-border)]">{list}</div>;
}
