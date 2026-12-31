"use client";

import { useCallback, useMemo, useRef, useState } from "react";
import { flexRender, type Table } from "@tanstack/react-table";

import { MEASURED_QUANTITY_CELL_CLASS } from "@/app/list-column-align";
import type { ListColumnDefinition } from "@/app/list-table-config";
import { isRowOpenKey, nextRowIndex } from "@/app/list-table-keys";
import { InfiniteListViewport } from "@/app/infinite-list";
import {
  ListTableHeaderCell,
  useColumnDragReorder,
  useColumnResizeCursor
} from "@/app/list-page-toolbar";
import { useOpenRecord } from "@/app/use-open-record";

// The active row's frame is drawn cell by cell: an outline on the <tr> is painted over by the
// sticky actions cell, which leaves the frame open on the right (#621).
const ACTIVE_ROW_FRAME_CLASS = [
  // No browser ring on the row either; a transparent one stays for forced-colors mode.
  "outline-hidden",
  "[&>td]:shadow-[inset_0_2px_0_var(--color-accent),inset_0_-2px_0_var(--color-accent)]",
  "[&>td:first-child]:shadow-[inset_0_2px_0_var(--color-accent),inset_0_-2px_0_var(--color-accent),inset_2px_0_0_var(--color-accent)]",
  "[&>td:last-child]:shadow-[inset_0_2px_0_var(--color-accent),inset_0_-2px_0_var(--color-accent),inset_-2px_0_0_var(--color-accent)]"
].join(" ");

export type ListTableProps<TData> = {
  table: Table<TData>;
  columnDefs: ListColumnDefinition[];
  setColumnSorting: (id: string, dir: "asc" | "desc" | "none") => void;
  setColumnWidth: (id: string, width: number) => void;
  hasNextPage: boolean;
  isFetchingNextPage: boolean;
  isInitialLoading: boolean;
  isError: boolean;
  isEmpty: boolean;
  loadMore: () => void;
  loadingLabel: string;
  loadingMoreLabel: string;
  emptyState: React.ReactNode;
  errorState?: React.ReactNode;
  testId?: string;
  onRowClick?: (row: TData) => void;
  /**
   * The record the details panel shows, null while no panel is open. Its row stands out, and the
   * arrow keys then show the record they move to, as a click on it would.
   */
  openRowId?: string | null;
  /** Pass to enable column drag-reorder. */
  setColumnOrder?: (updater: (order: string[]) => string[]) => void;
};

export function ListTable<TData extends { id: string }>({
  table,
  columnDefs,
  setColumnSorting,
  setColumnWidth,
  hasNextPage,
  isFetchingNextPage,
  isInitialLoading,
  isError,
  isEmpty,
  loadMore,
  loadingLabel,
  loadingMoreLabel,
  emptyState,
  errorState,
  testId,
  onRowClick,
  openRowId = null,
  setColumnOrder
}: ListTableProps<TData>) {
  const [hoveredRowId, setHoveredRowId] = useState<string | null>(null);
  const [activeRowIndex, setActiveRowIndex] = useState<number | null>(null);
  const rowRefsMap = useRef<Map<string, HTMLTableRowElement>>(new Map());
  const { isResizingColumn, setIsResizingColumn, containerClassName } =
    useColumnResizeCursor();
  const { draggedColumnId, onDragEnd, onStartDrag, onDropOnto } =
    useColumnDragReorder(setColumnOrder ?? (() => {}));
  const measuredQuantityColumnIds = useMemo(
    () =>
      new Set(
        columnDefs.filter((columnDef) => columnDef.measuredQuantity).map((columnDef) => columnDef.id)
      ),
    [columnDefs]
  );

  const getRowElement = useCallback((id: string) => rowRefsMap.current.get(id), []);
  // While the list loads there is no row to keep in sight.
  const showOnMove = useOpenRecord(isInitialLoading ? null : openRowId, getRowElement);

  const handleTbodyKeyDown = useCallback(
    (event: React.KeyboardEvent) => {
      if (!onRowClick) return;
      const rows = table.getRowModel().rows;
      if (rows.length === 0) return;

      const nextIndex = nextRowIndex(event.key, activeRowIndex, rows.length);
      if (nextIndex === null) return;

      event.preventDefault();

      const isDownwards = event.key === "ArrowDown" || event.key === "End";
      if (isDownwards && nextIndex === rows.length - 1 && hasNextPage && !isFetchingNextPage) {
        loadMore();
      }

      const targetRow = rows[nextIndex];
      if (targetRow) {
        const rowData = targetRow.original;
        setActiveRowIndex(nextIndex);
        rowRefsMap.current.get(rowData.id)?.focus();
        showOnMove(rowData.id, () => onRowClick(rowData));
      }
    },
    [activeRowIndex, table, onRowClick, hasNextPage, isFetchingNextPage, loadMore, showOnMove]
  );

  return (
    <div className={["flex min-h-0 flex-1 flex-col overflow-hidden rounded-b-lg", containerClassName].filter(Boolean).join(" ")}>
      <InfiniteListViewport
        emptyState={emptyState}
        errorState={errorState}
        hasNextPage={hasNextPage}
        isEmpty={isEmpty}
        isError={isError}
        isInitialLoading={isInitialLoading}
        isFetchingNextPage={isFetchingNextPage}
        loadingLabel={loadingLabel}
        loadingMoreLabel={loadingMoreLabel}
        loadMore={loadMore}
        testId={testId}
      >
        <table
          className="table-fixed border-separate border-spacing-0 text-left text-sm"
          style={{ width: table.getTotalSize() }}
        >
          <colgroup>
            {table.getVisibleLeafColumns().map((column) => (
              <col key={column.id} style={{ width: column.getSize() }} />
            ))}
          </colgroup>
          <thead className="sticky top-0 z-10 bg-[var(--color-bg-subtle)]">
            {table.getHeaderGroups().map((headerGroup) => (
              <tr key={headerGroup.id}>
                {headerGroup.headers.map((header) => (
                  <ListTableHeaderCell
                    key={header.id}
                    columnDefs={columnDefs}
                    className={
                      header.column.id === "actions"
                        ? "sticky right-0 z-20 bg-[var(--color-bg-subtle)]"
                        : undefined
                    }
                    draggedColumnId={draggedColumnId}
                    header={header}
                    isResizingColumn={isResizingColumn}
                    setColumnSorting={setColumnSorting}
                    setColumnWidth={setColumnWidth}
                    setIsResizingColumn={setIsResizingColumn}
                    onDragEnd={setColumnOrder ? onDragEnd : undefined}
                    onDropOnto={setColumnOrder ? onDropOnto : undefined}
                    onStartDrag={setColumnOrder ? onStartDrag : undefined}
                  />
                ))}
              </tr>
            ))}
          </thead>
          <tbody className="bg-[var(--color-bg-elevated)]" onKeyDown={handleTbodyKeyDown}>
            {table.getRowModel().rows.map((row, rowIndex) => {
              const rowData = row.original;
              const highlightClass = rowData.id === openRowId ? "bg-[var(--color-accent-soft)]" : "";
              const isHovered = hoveredRowId === rowData.id;
              const isKeyboardActive = activeRowIndex === rowIndex;
              const rowClass = highlightClass || (isHovered ? "bg-[var(--color-bg-hover)]" : "");

              return (
                <tr
                  key={row.id}
                  ref={(el) => {
                    if (el) rowRefsMap.current.set(rowData.id, el);
                    else rowRefsMap.current.delete(rowData.id);
                  }}
                  className={`group scroll-mt-10 border-b border-[var(--color-border)] ${rowClass} ${onRowClick ? "cursor-pointer" : ""} ${isKeyboardActive ? ACTIVE_ROW_FRAME_CLASS : ""}`}
                  role={onRowClick ? "button" : undefined}
                  tabIndex={onRowClick ? 0 : undefined}
                  onClick={onRowClick ? () => onRowClick(rowData) : undefined}
                  onFocus={
                    onRowClick
                      ? () => setActiveRowIndex(rowIndex)
                      : undefined
                  }
                  onMouseEnter={() => setHoveredRowId(rowData.id)}
                  onMouseLeave={() =>
                    setHoveredRowId((current) =>
                      current === rowData.id ? null : current
                    )
                  }
                  onKeyDown={
                    onRowClick
                      ? (event) => {
                          if (isRowOpenKey(event)) {
                            event.preventDefault();
                            onRowClick(rowData);
                          }
                        }
                      : undefined
                  }
                >
                  {row.getVisibleCells().map((cell) => {
                    const isActionsCell = cell.column.id === "actions";
                    // Measured quantities (Value, Quantity attributes) are centered here for
                    // every list, so no table opts in (#245). Other columns align in their
                    // own cell renderers, unchanged.
                    const isMeasuredQuantity =
                      measuredQuantityColumnIds.has(cell.column.id);
                    const actionsBackground = isActionsCell
                      ? highlightClass || (isHovered ? "bg-[var(--color-bg-hover)]" : "bg-[var(--color-bg-elevated)]")
                      : "";

                    return (
                      <td
                        key={cell.id}
                        className={`overflow-hidden border-b border-[var(--color-border)] px-2 py-2 text-[var(--color-text-secondary)] ${
                          isActionsCell
                            ? `sticky right-0 z-10 px-1 py-1.5 ${actionsBackground}`
                            : ""
                        }${isMeasuredQuantity ? ` ${MEASURED_QUANTITY_CELL_CLASS}` : ""}`}
                        style={{ width: cell.column.getSize() }}
                      >
                        <div className="overflow-hidden text-ellipsis">
                          {flexRender(
                            cell.column.columnDef.cell,
                            cell.getContext()
                          )}
                        </div>
                      </td>
                    );
                  })}
                </tr>
              );
            })}
          </tbody>
        </table>
      </InfiniteListViewport>
    </div>
  );
}
