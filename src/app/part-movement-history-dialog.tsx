"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import {
  createColumnHelper,
  flexRender,
  getCoreRowModel,
  getSortedRowModel,
  useReactTable
} from "@tanstack/react-table";
import { useQuery } from "@tanstack/react-query";

import type { InventoryHistoryItem } from "@/server/inventory/entryMutations";
import { getPartInventoryHistoryForWorkspace } from "@/server/inventory/entryActions";
import { useListTableConfiguration } from "@/app/list-table-config";
import type { ListColumnDefinition } from "@/app/list-table-config";
import {
  ListPageToolbar,
  ListTableHeaderCell,
  useColumnDragReorder,
  useColumnResizeCursor
} from "@/app/list-page-toolbar";
import {
  DialogBody,
  DialogFooter,
  DialogSecondaryButton,
  DialogShell,
  closeDialog,
  openDialog
} from "@/app/dialog-shell";
import { DateDisplay, formatDate } from "@/app/date-display";
import { useDateFormatPrefs } from "@/app/date-format-context";
import { BuildLink, PoLink } from "@/app/entity-links";
import { STOCK_CONDITION_LABELS } from "@/app/stock-condition-copy";
import {
  INVENTORY_ADJUSTMENT_REASONS,
  type InventoryAdjustmentReason
} from "@/lib/adjustmentReasons";
import { isSameLocalDay } from "@/lib/orderDateField";

type Copy = {
  close: string;
  movementHistory: string;
  noHistory: string;
  loadingParts: string;
  requestFailed: string;
  historyColType: string;
  historyColQuantity: string;
  historyColFrom: string;
  historyColTo: string;
  historyColNote: string;
  historyColReason: string;
  historyColCondition: string;
  historyColUnitCost: string;
  historyCostFromAverage: string;
  historyReasonFilter: string;
  historyAllMovements: string;
  noHistoryForReason: string;
  adjustmentReasonLabels: Record<InventoryAdjustmentReason, string>;
  historyColDate: string;
  /** `{date}` is filled in; said of a movement entered on another day than it happened (#788). */
  historyEntered: string;
  historyColAuthor: string;
  historyColExchangeRate: string;
  historyRateManual: string;
  historyColSource: string;
  historyReturnedTo: string;
  historyReceiptUndone: string;
  historyReturnUndone: string;
  configureList: string;
  visibleColumns: string;
};

const columnHelper = createColumnHelper<InventoryHistoryItem>();

export function PartMovementHistoryDialog({
  open,
  onClose,
  workspaceSlug,
  partId,
  partTitle,
  copy
}: {
  open: boolean;
  onClose: () => void;
  workspaceSlug: string;
  partId: string | null;
  partTitle: string;
  copy: Copy;
}) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const { dateFormat } = useDateFormatPrefs();
  // Only the adjustments made for this reason (#416); "" shows every movement.
  const [reasonFilter, setReasonFilter] = useState<InventoryAdjustmentReason | "">("");

  useEffect(() => {
    if (!open) {
      return;
    }
    setReasonFilter("");
  }, [open, partId]);

  useEffect(() => {
    if (open) {
      openDialog(dialogRef.current);
    } else {
      closeDialog(dialogRef.current);
    }
  }, [open]);

  const historyQuery = useQuery({
    queryKey: ["part-inventory-history", workspaceSlug, partId, reasonFilter],
    enabled: open && Boolean(partId),
    queryFn: async () => {
      const result = await getPartInventoryHistoryForWorkspace({
        workspaceSlug,
        partId: partId as string,
        adjustmentReason: reasonFilter || null
      });
      if (!result.ok) throw new Error(result.error);
      return result.data;
    }
  });

  const columnDefs = useMemo<ListColumnDefinition[]>(
    () => [
      { id: "type", label: copy.historyColType, defaultWidth: 120, minWidth: 80, sortable: true },
      { id: "quantity", label: copy.historyColQuantity, defaultWidth: 80, minWidth: 60, sortable: true, align: "right" },
      { id: "from", label: copy.historyColFrom, defaultWidth: 150, minWidth: 100, sortable: true },
      { id: "to", label: copy.historyColTo, defaultWidth: 150, minWidth: 100, sortable: true },
      { id: "condition", label: copy.historyColCondition, defaultWidth: 130, minWidth: 90, sortable: true },
      { id: "reason", label: copy.historyColReason, defaultWidth: 120, minWidth: 80, sortable: true },
      { id: "unitCost", label: copy.historyColUnitCost, defaultWidth: 130, minWidth: 90, sortable: true, align: "right" },
      { id: "note", label: copy.historyColNote, defaultWidth: 200, minWidth: 120, sortable: true },
      { id: "date", label: copy.historyColDate, defaultWidth: 130, minWidth: 90, sortable: true },
      { id: "author", label: copy.historyColAuthor, defaultWidth: 140, minWidth: 100, sortable: true },
      { id: "exchangeRate", label: copy.historyColExchangeRate, defaultWidth: 170, minWidth: 100, sortable: false },
      { id: "source", label: copy.historyColSource, defaultWidth: 170, minWidth: 100, sortable: false }
    ],
    [
      copy.historyColType,
      copy.historyColQuantity,
      copy.historyColFrom,
      copy.historyColTo,
      copy.historyColCondition,
      copy.historyColReason,
      copy.historyColUnitCost,
      copy.historyColNote,
      copy.historyColDate,
      copy.historyColAuthor,
      copy.historyColExchangeRate,
      copy.historyColSource
    ]
  );

  const tableConfig = useListTableConfiguration({
    storageKey: "oso:list-config:part-movement-history",
    columns: columnDefs
  });

  const historyData = historyQuery.data ?? [];

  // eslint-disable-next-line react-hooks/incompatible-library
  const table = useReactTable({
    data: historyData,
    columns: useMemo(
      () => [
        columnHelper.accessor("entryType", {
          id: "type",
          header: () => copy.historyColType,
          enableSorting: true,
          sortingFn: "alphanumeric",
          cell: (info) => (
            <span className="inline-block rounded bg-[var(--color-bg-muted)] px-1.5 py-0.5 font-mono text-xs font-medium text-[var(--color-text-secondary)]">
              {info.getValue()}
            </span>
          )
        }),
        columnHelper.accessor("quantity", {
          id: "quantity",
          header: () => copy.historyColQuantity,
          enableSorting: true,
          sortingFn: (rowA, rowB) =>
            Number(rowA.original.quantity) - Number(rowB.original.quantity),
          cell: (info) => (
            <span className="font-semibold tabular-nums text-[var(--color-text-primary)]">
              {info.getValue()}
            </span>
          )
        }),
        columnHelper.accessor((row) => row.fromLocationName ?? "", {
          id: "from",
          header: () => copy.historyColFrom,
          enableSorting: true,
          sortingFn: "alphanumeric",
          cell: (info) => (
            <span className="text-[var(--color-text-secondary)]">{info.getValue() || null}</span>
          )
        }),
        columnHelper.accessor((row) => row.toLocationName ?? "", {
          id: "to",
          header: () => copy.historyColTo,
          enableSorting: true,
          sortingFn: "alphanumeric",
          cell: (info) => (
            <span className="text-[var(--color-text-secondary)]">{info.getValue() || null}</span>
          )
        }),
        // Two conditions where the movement changed it (#627).
        columnHelper.accessor(
          (row) =>
            row.toCondition
              ? `${STOCK_CONDITION_LABELS[row.condition]} → ${STOCK_CONDITION_LABELS[row.toCondition]}`
              : STOCK_CONDITION_LABELS[row.condition],
          {
            id: "condition",
            header: () => copy.historyColCondition,
            enableSorting: true,
            sortingFn: "alphanumeric",
            cell: (info) => <span className="text-[var(--color-text-secondary)]">{info.getValue()}</span>
          }
        ),
        columnHelper.accessor(
          (row) => (row.adjustmentReason ? copy.adjustmentReasonLabels[row.adjustmentReason] : ""),
          {
            id: "reason",
            header: () => copy.historyColReason,
            enableSorting: true,
            sortingFn: "alphanumeric",
            cell: (info) => (
              <span className="text-[var(--color-text-secondary)]">{info.getValue() || null}</span>
            )
          }
        ),
        // The cost recorded with the movement; one taken from the average says so (#412).
        columnHelper.accessor("unitCost", {
          id: "unitCost",
          header: () => copy.historyColUnitCost,
          enableSorting: true,
          sortingFn: (rowA, rowB) =>
            Number(rowA.original.unitCost ?? -1) - Number(rowB.original.unitCost ?? -1),
          cell: (info) =>
            info.row.original.unitCost === null ? null : (
              <span className="tabular-nums text-[var(--color-text-secondary)]">
                {info.row.original.unitCost}
                {info.row.original.costFromAverage ? (
                  <span className="ml-1 text-xs text-[var(--color-text-placeholder)]">
                    ({copy.historyCostFromAverage})
                  </span>
                ) : null}
              </span>
            )
        }),
        columnHelper.accessor((row) => row.note ?? "", {
          id: "note",
          header: () => copy.historyColNote,
          enableSorting: true,
          sortingFn: "alphanumeric",
          cell: (info) => (
            <span className="text-[var(--color-text-placeholder)]">{info.getValue() || null}</span>
          )
        }),
        columnHelper.accessor("occurredAt", {
          id: "date",
          header: () => copy.historyColDate,
          enableSorting: true,
          sortingFn: (rowA, rowB) =>
            new Date(rowA.original.occurredAt).getTime() - new Date(rowB.original.occurredAt).getTime() ||
            new Date(rowA.original.createdAt).getTime() - new Date(rowB.original.createdAt).getTime(),
          cell: (info) => {
            const { createdAt } = info.row.original;
            return (
              <span className="text-[var(--color-text-secondary)]">
                <DateDisplay value={info.getValue()} className="whitespace-nowrap" />
                {isSameLocalDay(info.getValue(), createdAt) ? null : (
                  <span className="block text-xs text-[var(--color-text-placeholder)]">
                    {copy.historyEntered.replace("{date}", formatDate(new Date(createdAt), dateFormat))}
                  </span>
                )}
              </span>
            );
          }
        }),
        columnHelper.accessor((row) => row.authorName ?? "", {
          id: "author",
          header: () => copy.historyColAuthor,
          enableSorting: true,
          sortingFn: "alphanumeric",
          cell: (info) => (
            <span className="text-[var(--color-text-secondary)]">{info.getValue() || null}</span>
          )
        }),
        // The rate a foreign-currency receipt was costed at, with its day and source (#411).
        columnHelper.accessor("exchangeRate", {
          id: "exchangeRate",
          header: () => copy.historyColExchangeRate,
          enableSorting: false,
          cell: (info) => {
            const rate = info.getValue();
            if (!rate) return null;
            return (
              <span className="whitespace-nowrap font-mono text-xs text-[var(--color-text-secondary)]">
                1 {rate.currency} = {rate.rate} · {rate.date}
                {rate.source === "MANUAL" ? ` · ${copy.historyRateManual}` : ""}
              </span>
            );
          }
        }),
        // The order or build that booked the movement (#468); none for one recorded by hand.
        columnHelper.display({
          id: "source",
          header: () => copy.historyColSource,
          enableSorting: false,
          cell: (info) => {
            const { purchaseOrder, build, entryType, undoesEntryId } = info.row.original;
            if (purchaseOrder) {
              const link = (
                <PoLink
                  poId={purchaseOrder.id}
                  reference={purchaseOrder.orderNumber ?? purchaseOrder.id.slice(0, 8)}
                />
              );
              // An order takes pieces out of stock by a return to its supplier (#423) or by undoing a receipt
              // (#713), and brings them in by a receipt or by undoing a return (#748).
              const label =
                entryType === "ISSUE"
                  ? undoesEntryId ? copy.historyReceiptUndone : copy.historyReturnedTo
                  : undoesEntryId ? copy.historyReturnUndone : null;
              return label ? (
                <span className="text-[var(--color-text-secondary)]">
                  {label} {link}
                </span>
              ) : (
                link
              );
            }
            if (build) {
              return <BuildLink buildId={build.id} label={`${build.designName} r${build.revisionNumber}`} />;
            }
            return null;
          }
        })
      ],
      [
        copy.historyColType,
        copy.historyColQuantity,
        copy.historyColFrom,
        copy.historyColTo,
        copy.historyColCondition,
        copy.historyColReason,
        copy.adjustmentReasonLabels,
        copy.historyColUnitCost,
        copy.historyCostFromAverage,
        copy.historyColNote,
        copy.historyColDate,
        copy.historyEntered,
        dateFormat,
        copy.historyColAuthor,
        copy.historyColExchangeRate,
        copy.historyRateManual,
        copy.historyColSource,
        copy.historyReturnedTo,
        copy.historyReceiptUndone,
        copy.historyReturnUndone
      ]
    ),
    state: {
      columnVisibility: tableConfig.columnVisibility,
      columnOrder: tableConfig.columnOrder,
      columnSizing: tableConfig.columnSizing,
      sorting: tableConfig.sorting
    },
    onColumnVisibilityChange: tableConfig.setColumnVisibility,
    onColumnOrderChange: tableConfig.setColumnOrder,
    onColumnSizingChange: tableConfig.setColumnSizing,
    onSortingChange: tableConfig.setSorting,
    columnResizeMode: "onChange",
    enableColumnResizing: true,
    manualSorting: false,
    getCoreRowModel: getCoreRowModel(),
    getSortedRowModel: getSortedRowModel()
  });

  const { isResizingColumn, setIsResizingColumn, containerClassName } =
    useColumnResizeCursor();
  const { draggedColumnId, onDragEnd, onStartDrag, onDropOnto } =
    useColumnDragReorder(tableConfig.setColumnOrder);

  return (
    <DialogShell
      ref={dialogRef}
      closeLabel={copy.close}
      title={`${copy.movementHistory}: ${partTitle}`}
      titleId="movement-history-dialog-title"
      widthClassName="w-[min(72rem,calc(100vw-3rem))]"
      heightClassName="h-[min(calc(100vh-2rem),520px)]"
      onClose={onClose}
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
      onCloseClick={() => onClose()}
    >
      <DialogBody className="flex min-h-0 flex-1 flex-col overflow-hidden p-0">
        <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
          <ListPageToolbar
            configurableColumns={tableConfig.configurableColumns}
            columnVisibility={tableConfig.columnVisibility}
            configureListLabel={copy.configureList}
            visibleColumnsLabel={copy.visibleColumns}
            setColumnVisible={tableConfig.setColumnVisible}
            filterContent={
              <label className="inline-flex items-center gap-2 text-sm">
                <span className="font-medium text-[var(--color-text-secondary)]">
                  {copy.historyReasonFilter}
                </span>
                <select
                  className="min-h-9 rounded-md border border-[var(--color-border-strong)] bg-[var(--color-bg-elevated)] px-3 py-1.5 text-sm text-[var(--color-text-primary)] outline-none"
                  onChange={(event) =>
                    setReasonFilter(event.currentTarget.value as InventoryAdjustmentReason | "")
                  }
                  value={reasonFilter}
                >
                  <option value="">{copy.historyAllMovements}</option>
                  {INVENTORY_ADJUSTMENT_REASONS.map((reason) => (
                    <option key={reason} value={reason}>
                      {copy.adjustmentReasonLabels[reason]}
                    </option>
                  ))}
                </select>
              </label>
            }
            primaryAction={null}
          />
          <div className={`flex-1 overflow-auto ${containerClassName}`}>
            {historyQuery.isLoading ? (
              <p className="px-4 py-6 text-sm text-[var(--color-text-muted)]">{copy.loadingParts}</p>
            ) : historyQuery.isError ? (
              <p className="px-4 py-6 text-sm text-[var(--color-text-muted)]">{copy.requestFailed}</p>
            ) : historyData.length === 0 ? (
              <p className="px-4 py-6 text-sm text-[var(--color-text-muted)]">
                {reasonFilter ? copy.noHistoryForReason : copy.noHistory}
              </p>
            ) : (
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
                          draggedColumnId={draggedColumnId}
                          header={header}
                          isResizingColumn={isResizingColumn}
                          setColumnSorting={tableConfig.setColumnSorting}
                          setColumnWidth={tableConfig.setColumnWidth}
                          setIsResizingColumn={setIsResizingColumn}
                          onDragEnd={onDragEnd}
                          onDropOnto={onDropOnto}
                          onStartDrag={onStartDrag}
                        />
                      ))}
                    </tr>
                  ))}
                </thead>
                <tbody className="bg-[var(--color-bg-elevated)]">
                  {table.getRowModel().rows.map((row) => (
                    <tr key={row.id} className="border-b border-[var(--color-border)]">
                      {row.getVisibleCells().map((cell) => {
                        const colDef = columnDefs.find((d) => d.id === cell.column.id);
                        const alignClass =
                          colDef?.align === "right"
                            ? "text-right"
                            : colDef?.align === "center"
                              ? "text-center"
                              : "";
                        return (
                          <td
                            key={cell.id}
                            className={`px-2 py-2.5 align-top text-sm ${alignClass}`}
                            style={{ width: cell.column.getSize() }}
                          >
                            {flexRender(cell.column.columnDef.cell, cell.getContext())}
                          </td>
                        );
                      })}
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
        </div>
      </DialogBody>
      <DialogFooter>
        <DialogSecondaryButton onClick={onClose}>
          {copy.close}
        </DialogSecondaryButton>
      </DialogFooter>
    </DialogShell>
  );
}
