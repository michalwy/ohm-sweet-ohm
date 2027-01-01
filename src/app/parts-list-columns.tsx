"use client";

import {
  createColumnHelper,
  type ColumnDef
} from "@tanstack/react-table";

import type { PartsListItem } from "@/server/parts/getParts";
import type { PartFigure } from "@/server/parts/partFigurePermissions";
import type { AttributeColumn, AttributeListItem } from "@/server/parts/attributeMutations";
import { Tooltip } from "@/app/floating";
import { RowActionsMenu } from "@/app/row-actions-menu";
import { attributeColumnFlags, partValueColumnFlags } from "@/app/list-column-align";
import type { ListColumnDefinition } from "@/app/list-table-config";
import {
  compareNumericDisplayValues,
  compareQuantityDisplayValues
} from "@/app/parts-list-sort-utils";
import { DateDisplay } from "@/app/date-display";
import { EmptyCell } from "@/app/list-table-cell";
import { BooleanIndicator } from "@/app/boolean-indicator";
import { PartLifecycleBadge, type PartLifecycleBadgeLabels } from "@/app/part-lifecycle-badge";
import type { PartLifecycleStatus } from "@/lib/partLifecycle";

// A stock/quantity column shows nothing for an absent value *or* a numeric zero, so an empty
// shelf reads as blank rather than a noisy "0".
export function nonZeroQuantity(value: string | null): string | null {
  if (!value) return null;
  const numeric = Number(value);
  return Number.isFinite(numeric) && numeric === 0 ? null : value;
}

// ---------------------------------------------------------------------------
// Copy types
// ---------------------------------------------------------------------------

export type PartsListCategoriesCopy = {
  noCategory: string;
};

export type PartsListColumnsCopy = PartsListCategoriesCopy & {
  categories: string;
  manufacturer: string;
  catalogNumber: string;
  description: string;
  value: string;
  source: string;
  stock: string;
  reserved: string;
  allocated: string;
  available: string;
  balance: string;
  planned: string;
  onOrder: string;
  inProduction: string;
  avgNetCost: string;
  avgGrossCost: string;
  defaultLocation: string;
  /** The parts list has this column; the part picker leaves it out (#872). */
  createdAt?: string;
  // Full-mode action button labels
  editPart?: string;
  deletePart?: string;
  archivePart?: string;
  unarchivePart?: string;
  /** Shown beside an archived part's catalog number (#410). */
  archivedBadge?: string;
  /** Names of the lifecycle statuses, for the mark beside the catalog number (#628). */
  lifecycleStatusLabels?: Record<PartLifecycleStatus, string>;
  lifecycleBadgeLabels?: PartLifecycleBadgeLabels;
  addToPurchaseOrder?: string;
  addToShoppingList?: string;
};

// ---------------------------------------------------------------------------
// PartCategoriesSummary helper
// ---------------------------------------------------------------------------

export function PartCategoriesSummary({
  copy,
  part
}: {
  copy: PartsListCategoriesCopy;
  part: Pick<PartsListItem, "primaryCategoryPath" | "secondaryCategoryPath">;
}) {
  if (!part.primaryCategoryPath && !part.secondaryCategoryPath) {
    return <span className="text-[var(--color-text-placeholder)]">{copy.noCategory}</span>;
  }

  return (
    <div className="grid gap-1">
      {part.primaryCategoryPath ? (
        <span>{part.primaryCategoryPath}</span>
      ) : null}
      {part.secondaryCategoryPath &&
      part.secondaryCategoryPath !== part.primaryCategoryPath ? (
        <span className="text-[var(--color-text-muted)]">{part.secondaryCategoryPath}</span>
      ) : null}
    </div>
  );
}

/** The mark of a part that a design makes. */
export function AssembledBadge() {
  return (
    <span className="inline-flex items-center rounded-full bg-[var(--color-accent-soft)] px-2 py-0.5 text-xs font-medium text-[var(--color-accent)]">
      Assembled
    </span>
  );
}

// ---------------------------------------------------------------------------
// Column definition metadata (for useListTableConfiguration)
// ---------------------------------------------------------------------------

/** The labels of the columns. */
export type PartsListColumnLabels = Pick<
  PartsListColumnsCopy,
  | "categories"
  | "manufacturer"
  | "catalogNumber"
  | "description"
  | "value"
  | "source"
  | "stock"
  | "reserved"
  | "allocated"
  | "available"
  | "balance"
  | "planned"
  | "onOrder"
  | "inProduction"
  | "avgNetCost"
  | "avgGrossCost"
  | "defaultLocation"
  | "createdAt"
>;

type BuildColumnDefsOpts = {
  copy: PartsListColumnLabels;
  workspaceAttributes: AttributeColumn[];
  /** The columns left out, because the person gets no figures for them. */
  unreadableFigures?: readonly PartFigure[];
};

const isUnreadable = (figures: readonly PartFigure[], columnId: unknown) => figures.some((figure) => figure === columnId);

export function buildPartsListColumnDefs({
  copy,
  unreadableFigures = [],
  workspaceAttributes
}: BuildColumnDefsOpts): ListColumnDefinition[] {
  const attributeColumnDefs: ListColumnDefinition[] = workspaceAttributes.map(
    (attribute) => ({
      id: `attribute:${attribute.id}`,
      label: attribute.name,
      group: "attribute" as const,
      defaultVisible: false,
      defaultWidth: 160,
      minWidth: 80,
      sortable: true,
      ...attributeColumnFlags(attribute)
    })
  );

  const columnDefs: ListColumnDefinition[] = [
    {
      id: "categories",
      label: copy.categories,
      group: "base" as const,
      defaultWidth: 300,
      minWidth: 120,
      sortable: true
    },
    {
      id: "manufacturerName",
      label: copy.manufacturer,
      group: "base" as const,
      defaultWidth: 160,
      minWidth: 72,
      sortable: true
    },
    {
      id: "catalogNumber",
      label: copy.catalogNumber,
      group: "base" as const,
      defaultWidth: 190,
      minWidth: 64,
      sortable: true
    },
    {
      id: "description",
      label: copy.description,
      group: "base" as const,
      defaultWidth: 360,
      minWidth: 96,
      sortable: true
    },
    {
      id: "valueDisplayValue",
      label: copy.value,
      group: "base" as const,
      defaultWidth: 110,
      minWidth: 64,
      sortable: true,
      ...partValueColumnFlags()
    },
    {
      id: "source",
      label: copy.source,
      group: "base" as const,
      defaultVisible: false,
      defaultWidth: 120,
      minWidth: 80,
      align: "center" as const
    },
    {
      id: "currentStock",
      label: copy.stock,
      group: "base" as const,
      defaultWidth: 120,
      minWidth: 72,
      sortable: true,
      align: "right" as const
    },
    {
      id: "reservedQuantity",
      label: copy.reserved,
      group: "base" as const,
      defaultVisible: false,
      defaultWidth: 120,
      minWidth: 72,
      sortable: true,
      align: "right" as const
    },
    {
      id: "allocatedQuantity",
      label: copy.allocated,
      group: "base" as const,
      defaultVisible: false,
      defaultWidth: 120,
      minWidth: 72,
      sortable: true,
      align: "right" as const
    },
    {
      id: "availableQuantity",
      label: copy.available,
      group: "base" as const,
      defaultVisible: false,
      defaultWidth: 120,
      minWidth: 72,
      sortable: true,
      align: "right" as const
    },
    {
      id: "plannedQuantity",
      label: copy.planned,
      group: "base" as const,
      defaultVisible: false,
      defaultWidth: 120,
      minWidth: 72,
      sortable: true,
      align: "right" as const
    },
    {
      id: "onOrderQuantity",
      label: copy.onOrder,
      group: "base" as const,
      defaultVisible: false,
      defaultWidth: 120,
      minWidth: 72,
      sortable: true,
      align: "right" as const
    },
    {
      id: "avgNetCost",
      label: copy.avgNetCost,
      group: "base" as const,
      defaultVisible: false,
      defaultWidth: 140,
      minWidth: 80,
      sortable: true,
      align: "right" as const
    },
    {
      id: "avgGrossCost",
      label: copy.avgGrossCost,
      group: "base" as const,
      defaultVisible: false,
      defaultWidth: 140,
      minWidth: 80,
      sortable: true,
      align: "right" as const
    },
    {
      id: "inProductionQuantity",
      label: copy.inProduction,
      group: "base" as const,
      defaultVisible: false,
      defaultWidth: 120,
      minWidth: 72,
      sortable: true,
      align: "right" as const
    },
    {
      id: "balanceQuantity",
      label: copy.balance,
      group: "base" as const,
      defaultVisible: false,
      defaultWidth: 120,
      minWidth: 72,
      sortable: true,
      align: "right" as const
    },
    {
      id: "defaultLocationName",
      label: copy.defaultLocation,
      group: "base" as const,
      defaultVisible: false,
      defaultWidth: 160,
      minWidth: 80
    },
    ...(copy.createdAt
      ? [
          {
            id: "createdAt",
            label: copy.createdAt,
            group: "base" as const,
            defaultWidth: 160,
            minWidth: 100,
            sortable: true
          }
        ]
      : []),
    ...attributeColumnDefs
  ];

  return columnDefs.filter(({ id }) => !isUnreadable(unreadableFigures, id));
}

// ---------------------------------------------------------------------------
// TanStack column definitions (for useReactTable)
// ---------------------------------------------------------------------------

type CommonOpts = {
  copy: PartsListColumnsCopy;
  workspaceAttributes: AttributeListItem[];
  unreadableFigures: readonly PartFigure[];
};

type FullModeOpts = CommonOpts & {
  mode: "full";
  isDatabaseAvailable: boolean;
  isDeletePending: boolean;
  isArchivePending: boolean;
  canWriteShoppingLists: boolean;
  canWritePurchaseOrders: boolean;
  onEditPart: (part: PartsListItem) => void;
  onDeletePart: (part: PartsListItem) => void;
  /** Archives (true) or unarchives (false) the part (#410). */
  onSetPartArchived: (part: PartsListItem, isArchived: boolean) => void;
  onAddToPO?: (part: PartsListItem) => void;
  onAddToSL?: (part: PartsListItem) => void;
};

type PickerModeOpts = CommonOpts & {
  mode: "picker";
  selectedPartIds: ReadonlySet<string>;
  alreadyAddedPartIds: ReadonlySet<string>;
  onToggle: (partId: string) => void;
};

export function buildPartsListColumns(
  opts: FullModeOpts | PickerModeOpts
): ColumnDef<PartsListItem>[] {
  const { copy, workspaceAttributes } = opts;

  const columnHelper = createColumnHelper<PartsListItem>();

  const attributeColumns = workspaceAttributes.map((attribute) =>
    columnHelper.accessor(
      (row) =>
        row.attributeValues.find(
          (attributeValue) => attributeValue.attributeId === attribute.id
        )?.displayValue ?? "",
      {
        id: `attribute:${attribute.id}`,
        header: attribute.name,
        size: 160,
        minSize: 80,
        sortingFn: (rowA, rowB) => {
          const valueA =
            rowA.original.attributeValues.find(
              (attributeValue) => attributeValue.attributeId === attribute.id
            )?.displayValue ?? "";
          const valueB =
            rowB.original.attributeValues.find(
              (attributeValue) => attributeValue.attributeId === attribute.id
            )?.displayValue ?? "";

          if (attribute.type === "QUANTITY") {
            return compareQuantityDisplayValues(valueA, valueB);
          }

          if (attribute.type === "NUMBER") {
            return compareNumericDisplayValues(valueA, valueB);
          }

          return valueA.localeCompare(valueB, "en", { sensitivity: "base", numeric: true });
        },
        cell: ({ getValue }) => {
          const value = getValue();

          if (value && attribute.type === "BOOLEAN") {
            return <BooleanIndicator value={value === "Yes"} label={value} />;
          }

          return value ? (
            <span className="text-[var(--color-text-secondary)]">{value}</span>
          ) : (
            <EmptyCell />
          );
        }
      }
    )
  );

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const allDataColumns: ColumnDef<PartsListItem, any>[] = [
    columnHelper.display({
      id: "categories",
      header: copy.categories,
      size: 300,
      minSize: 120,
      enableSorting: true,
      cell: ({ row }) => (
        <PartCategoriesSummary copy={copy} part={row.original} />
      )
    }),
    columnHelper.accessor("manufacturerName", {
      header: copy.manufacturer,
      size: 160,
      minSize: 72,
      cell: ({ getValue }) => (
        <span className="text-[var(--color-text-primary)]">{getValue()}</span>
      )
    }),
    columnHelper.accessor("catalogNumber", {
      header: copy.catalogNumber,
      size: 190,
      minSize: 64,
      cell: ({ getValue, row }) => (
        <span className="inline-flex items-center gap-2">
          <span className="font-mono text-[var(--color-text-primary)]">{getValue()}</span>
          {row.original.isArchived && copy.archivedBadge ? (
            <span className="rounded border border-[var(--color-border-strong)] bg-[var(--color-bg-subtle)] px-1.5 py-0.5 text-xs font-medium text-[var(--color-text-secondary)]">
              {copy.archivedBadge}
            </span>
          ) : null}
          {copy.lifecycleStatusLabels && copy.lifecycleBadgeLabels ? (
            <PartLifecycleBadge
              badgeLabels={copy.lifecycleBadgeLabels}
              labels={copy.lifecycleStatusLabels}
              status={row.original.lifecycleStatus}
            />
          ) : null}
        </span>
      )
    }),
    columnHelper.accessor("description", {
      header: copy.description,
      size: 360,
      minSize: 96,
      cell: ({ getValue }) => {
        const value = getValue();

        return value ? (
          <span className="text-[var(--color-text-secondary)]">{value}</span>
        ) : (
          <EmptyCell />
        );
      }
    }),
    columnHelper.accessor("valueDisplayValue", {
      header: copy.value,
      size: 110,
      minSize: 64,
      sortingFn: (rowA, rowB) =>
        compareQuantityDisplayValues(
          rowA.original.valueDisplayValue ?? "",
          rowB.original.valueDisplayValue ?? ""
        ),
      cell: ({ getValue }) => {
        const value = getValue();

        return value ? (
          <span className="text-[var(--color-text-primary)]">{value}</span>
        ) : (
          <EmptyCell />
        );
      }
    }),
    columnHelper.accessor("isAssembled", {
      id: "source",
      header: copy.source,
      size: 120,
      minSize: 80,
      enableSorting: false,
      cell: ({ getValue }) =>
        getValue() ? <AssembledBadge /> : <EmptyCell />
    }),
    columnHelper.accessor("currentStock", {
      header: () => (
        <span className="block w-full text-right">{copy.stock}</span>
      ),
      size: 120,
      minSize: 72,
      sortingFn: (rowA, rowB) =>
        compareNumericDisplayValues(
          rowA.original.currentStock ?? "",
          rowB.original.currentStock ?? ""
        ),
      cell: ({ getValue }) => {
        const value = nonZeroQuantity(getValue());

        return value ? (
          <span className="block text-right text-[var(--color-text-primary)]">{value}</span>
        ) : (
          <span className="block text-right"><EmptyCell /></span>
        );
      }
    }),
    columnHelper.accessor("reservedQuantity", {
      header: () => (
        <span className="block w-full text-right">{copy.reserved}</span>
      ),
      size: 120,
      minSize: 72,
      sortingFn: (rowA, rowB) =>
        compareNumericDisplayValues(
          rowA.original.reservedQuantity ?? "",
          rowB.original.reservedQuantity ?? ""
        ),
      cell: ({ getValue }) => {
        const value = nonZeroQuantity(getValue());

        return value ? (
          <span className="block text-right text-[var(--color-text-secondary)]">{value}</span>
        ) : (
          <span className="block text-right"><EmptyCell /></span>
        );
      }
    }),
    columnHelper.accessor("allocatedQuantity", {
      header: () => (
        <span className="block w-full text-right">{copy.allocated}</span>
      ),
      size: 120,
      minSize: 72,
      sortingFn: (rowA, rowB) =>
        compareNumericDisplayValues(
          rowA.original.allocatedQuantity ?? "",
          rowB.original.allocatedQuantity ?? ""
        ),
      cell: ({ getValue }) => {
        const value = nonZeroQuantity(getValue());

        return value ? (
          <span className="block text-right text-[var(--color-text-secondary)]">{value}</span>
        ) : (
          <span className="block text-right"><EmptyCell /></span>
        );
      }
    }),
    columnHelper.accessor("availableQuantity", {
      header: () => (
        <span className="block w-full text-right">{copy.available}</span>
      ),
      size: 120,
      minSize: 72,
      sortingFn: (rowA, rowB) =>
        compareNumericDisplayValues(
          rowA.original.availableQuantity ?? "",
          rowB.original.availableQuantity ?? ""
        ),
      cell: ({ getValue }) => {
        const value = nonZeroQuantity(getValue());

        return value ? (
          <span className="block text-right text-[var(--color-text-primary)]">{value}</span>
        ) : (
          <span className="block text-right"><EmptyCell /></span>
        );
      }
    }),
    columnHelper.accessor("plannedQuantity", {
      header: () => (
        <span className="block w-full text-right">{copy.planned}</span>
      ),
      size: 120,
      minSize: 72,
      sortingFn: (rowA, rowB) =>
        compareNumericDisplayValues(
          rowA.original.plannedQuantity ?? "",
          rowB.original.plannedQuantity ?? ""
        ),
      cell: ({ getValue }) => {
        const value = nonZeroQuantity(getValue());

        return value ? (
          <span className="block text-right text-[var(--color-text-primary)]">{value}</span>
        ) : (
          <span className="block text-right"><EmptyCell /></span>
        );
      }
    }),
    columnHelper.accessor("onOrderQuantity", {
      header: () => (
        <span className="block w-full text-right">{copy.onOrder}</span>
      ),
      size: 120,
      minSize: 72,
      sortingFn: (rowA, rowB) =>
        compareNumericDisplayValues(
          rowA.original.onOrderQuantity ?? "",
          rowB.original.onOrderQuantity ?? ""
        ),
      cell: ({ getValue }) => {
        const value = nonZeroQuantity(getValue());

        return value ? (
          <span className="block text-right text-[var(--color-text-primary)]">{value}</span>
        ) : (
          <span className="block text-right"><EmptyCell /></span>
        );
      }
    }),
    columnHelper.accessor("avgNetCost", {
      id: "avgNetCost",
      header: () => (
        <span className="block w-full text-right">{copy.avgNetCost}</span>
      ),
      size: 140,
      minSize: 80,
      cell: ({ getValue }) => {
        const value = getValue();
        return value ? (
          <span className="block text-right font-mono text-[var(--color-text-secondary)]">
            {value}
          </span>
        ) : (
          <span className="block text-right"><EmptyCell /></span>
        );
      }
    }),
    columnHelper.accessor("avgGrossCost", {
      id: "avgGrossCost",
      header: () => (
        <span className="block w-full text-right">
          {copy.avgGrossCost}
        </span>
      ),
      size: 140,
      minSize: 80,
      cell: ({ getValue }) => {
        const value = getValue();
        return value ? (
          <span className="block text-right font-mono text-[var(--color-text-secondary)]">
            {value}
          </span>
        ) : (
          <span className="block text-right"><EmptyCell /></span>
        );
      }
    }),
    columnHelper.accessor("inProductionQuantity", {
      header: () => (
        <span className="block w-full text-right">{copy.inProduction}</span>
      ),
      size: 120,
      minSize: 72,
      sortingFn: (rowA, rowB) =>
        compareNumericDisplayValues(
          rowA.original.inProductionQuantity ?? "",
          rowB.original.inProductionQuantity ?? ""
        ),
      cell: ({ getValue }) => {
        const value = nonZeroQuantity(getValue());

        return value ? (
          <span className="block text-right text-[var(--color-text-primary)]">{value}</span>
        ) : (
          <span className="block text-right"><EmptyCell /></span>
        );
      }
    }),
    columnHelper.accessor("balanceQuantity", {
      header: () => (
        <span className="block w-full text-right">{copy.balance}</span>
      ),
      size: 120,
      minSize: 72,
      sortingFn: (rowA, rowB) =>
        compareNumericDisplayValues(
          rowA.original.balanceQuantity ?? "",
          rowB.original.balanceQuantity ?? ""
        ),
      cell: ({ getValue }) => {
        const value = nonZeroQuantity(getValue());

        return value ? (
          <span className="block text-right text-[var(--color-text-primary)]">{value}</span>
        ) : (
          <span className="block text-right"><EmptyCell /></span>
        );
      }
    }),
    columnHelper.accessor("defaultLocationName", {
      header: () => copy.defaultLocation,
      size: 160,
      minSize: 80,
      cell: ({ getValue }) => {
        const value = getValue();
        return value ? (
          <span className="text-[var(--color-text-primary)]">{value}</span>
        ) : (
          <EmptyCell />
        );
      }
    }),
    ...(copy.createdAt
      ? [
          columnHelper.accessor("createdAt", {
            header: copy.createdAt,
            size: 160,
            minSize: 100,
            cell: ({ getValue }) => (
              <DateDisplay value={getValue()} className="text-[var(--color-text-secondary)]" />
            )
          })
        ]
      : []),
    ...attributeColumns
  ];
  const dataColumns = allDataColumns.filter(
    (column) => !("accessorKey" in column && isUnreadable(opts.unreadableFigures, column.accessorKey))
  );

  if (opts.mode === "picker") {
    const { selectedPartIds, alreadyAddedPartIds, onToggle } = opts;

    const selectColumn = columnHelper.display({
      id: "select",
      header: "",
      size: 48,
      minSize: 48,
      maxSize: 48,
      enableResizing: false,
      cell: ({ row }) => {
        const partId = row.original.id;
        const isChecked = selectedPartIds.has(partId);
        const isAlreadyAdded = alreadyAddedPartIds.has(partId);

        return (
          <div className="flex items-center justify-center px-1">
            <input
              aria-label={row.original.catalogNumber}
              checked={isChecked}
              className="h-4 w-4 cursor-pointer rounded border-[var(--color-border-strong)] accent-[var(--color-accent)]"
              type="checkbox"
              onChange={() => onToggle(partId)}
            />
            {isAlreadyAdded && !isChecked ? (
              <span className="sr-only">Already added</span>
            ) : null}
          </div>
        );
      }
    });

    return [selectColumn, ...dataColumns];
  }

  // Full mode
  const {
    isDatabaseAvailable,
    isDeletePending,
    isArchivePending,
    canWriteShoppingLists,
    canWritePurchaseOrders,
    onEditPart,
    onDeletePart,
    onSetPartArchived,
    onAddToPO,
    onAddToSL
  } = opts;

  const actionsColumn = columnHelper.display({
    id: "actions",
    header: "",
    size:
      104 +
      (canWritePurchaseOrders ? 48 : 0) +
      (canWriteShoppingLists ? 48 : 0),
    minSize:
      104 +
      (canWritePurchaseOrders ? 48 : 0) +
      (canWriteShoppingLists ? 48 : 0),
    maxSize:
      104 +
      (canWritePurchaseOrders ? 48 : 0) +
      (canWriteShoppingLists ? 48 : 0),
    enableResizing: false,
    cell: ({ row }) => (
      <div className="flex justify-end gap-2">
        <Tooltip label={copy.editPart}>
          <button
            className="min-h-8 rounded-md border border-[var(--color-border-strong)] bg-[var(--color-bg-elevated)] px-2.5 py-1 text-sm font-medium text-[var(--color-text-secondary)] transition hover:border-[var(--color-border-hover)] hover:bg-[var(--color-bg-hover)] focus:outline-none focus:ring-2 focus:ring-[var(--color-ring-strong)] focus:ring-offset-2 disabled:cursor-not-allowed disabled:bg-[var(--color-bg-subtle)] disabled:text-[var(--color-text-placeholder)]"
            aria-label={copy.editPart}
            disabled={!isDatabaseAvailable}
            type="button"
            onClick={(event) => {
              event.stopPropagation();
              onEditPart(row.original);
            }}
          >
            <svg
              aria-hidden="true"
              className="h-4 w-4"
              viewBox="0 0 20 20"
              fill="none"
              xmlns="http://www.w3.org/2000/svg"
            >
              <path
                d="M13.9 3.3a1.5 1.5 0 0 1 2.1 0l.7.7a1.5 1.5 0 0 1 0 2.1l-8.4 8.4-3.3.8.8-3.3 8.4-8.4Z"
                stroke="currentColor"
                strokeWidth="1.5"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            </svg>
          </button>
        </Tooltip>
        {canWritePurchaseOrders && onAddToPO ? (
          <Tooltip label={copy.addToPurchaseOrder}>
            <button
              className="min-h-8 rounded-md border border-[var(--color-border-strong)] bg-[var(--color-bg-elevated)] px-2.5 py-1 text-sm font-medium text-[var(--color-text-secondary)] transition hover:border-[var(--color-border-hover)] hover:bg-[var(--color-bg-hover)] focus:outline-none focus:ring-2 focus:ring-[var(--color-ring-strong)] focus:ring-offset-2 disabled:cursor-not-allowed disabled:bg-[var(--color-bg-subtle)] disabled:text-[var(--color-text-placeholder)]"
              aria-label={copy.addToPurchaseOrder}
              disabled={!isDatabaseAvailable}
              type="button"
              onClick={(event) => {
                event.stopPropagation();
                onAddToPO(row.original);
              }}
            >
              <svg
                aria-hidden="true"
                className="h-4 w-4"
                viewBox="0 0 20 20"
                fill="none"
                xmlns="http://www.w3.org/2000/svg"
              >
                <path
                  d="M3 4h2l2.5 8h7l2-5.5H6.5M8 15.5a1 1 0 1 0 2 0 1 1 0 0 0-2 0Zm5.5 0a1 1 0 1 0 2 0 1 1 0 0 0-2 0Z"
                  stroke="currentColor"
                  strokeWidth="1.5"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              </svg>
            </button>
          </Tooltip>
        ) : null}
        {canWriteShoppingLists && onAddToSL ? (
          <Tooltip label={copy.addToShoppingList}>
            <button
              className="min-h-8 rounded-md border border-[var(--color-border-strong)] bg-[var(--color-bg-elevated)] px-2.5 py-1 text-sm font-medium text-[var(--color-text-secondary)] transition hover:border-[var(--color-border-hover)] hover:bg-[var(--color-bg-hover)] focus:outline-none focus:ring-2 focus:ring-[var(--color-ring-strong)] focus:ring-offset-2 disabled:cursor-not-allowed disabled:bg-[var(--color-bg-subtle)] disabled:text-[var(--color-text-placeholder)]"
              aria-label={copy.addToShoppingList}
              disabled={!isDatabaseAvailable}
              type="button"
              onClick={(event) => {
                event.stopPropagation();
                onAddToSL(row.original);
              }}
            >
              <svg
                aria-hidden="true"
                className="h-4 w-4"
                viewBox="0 0 20 20"
                fill="none"
                xmlns="http://www.w3.org/2000/svg"
              >
                <path
                  d="M5 5h10M5 8h6M5 11h4M13 11v6m-3-3h6"
                  stroke="currentColor"
                  strokeWidth="1.5"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              </svg>
            </button>
          </Tooltip>
        ) : null}
        <RowActionsMenu
          actions={[
            {
              icon: row.original.isArchived ? "unarchive" : "archive",
              label: (row.original.isArchived ? copy.unarchivePart : copy.archivePart) ?? "",
              disabled: !isDatabaseAvailable || isArchivePending,
              onSelect: () => onSetPartArchived(row.original, !row.original.isArchived)
            },
            {
              icon: "delete",
              label: copy.deletePart ?? "",
              destructive: true,
              disabled: !isDatabaseAvailable || isDeletePending,
              onSelect: () => onDeletePart(row.original)
            }
          ]}
        />
      </div>
    )
  });

  return [...dataColumns, actionsColumn];
}
