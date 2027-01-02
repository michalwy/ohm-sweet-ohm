"use client";

import { useMemo, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { createColumnHelper, getCoreRowModel, useReactTable } from "@tanstack/react-table";

import { DateDisplay, DayDisplay } from "@/app/date-display";
import { DetailPanel, ListSection, ListWithDetails } from "@/app/detail-panel";
import { DeleteConfirmationDialog } from "@/app/dialog-shell";
import {
  describeEquipmentDeletion,
  describeEquipmentRefusal,
  describeFileRefusal,
  equipmentCopy as copy,
  equipmentStateNames
} from "@/app/equipment-copy";
import { EquipmentPrice, FILES_TAB_ID, getEquipmentDetailTabs, WarrantyEnd } from "@/app/equipment-detail-tabs";
import { EquipmentDialog } from "@/app/equipment-dialog";
import { EquipmentFiles, equipmentFilesKey } from "@/app/equipment-files";
import { EquipmentStateBadge } from "@/app/equipment-state-badge";
import { EquipmentStateDialog } from "@/app/equipment-state-dialog";
import { isAmongRecords, NO_VALUE_CHOICE } from "@/app/filter-values";
import { Tooltip } from "@/app/floating";
import { FilterBar, type FilterBarHandle } from "@/app/list-filter-bar";
import { useListFilterConfiguration, type FilterDefinition } from "@/app/list-filter-config";
import { ListPageToolbar } from "@/app/list-page-toolbar";
import { ListTable } from "@/app/list-table";
import { EmptyCell, OneLineCell } from "@/app/list-table-cell";
import { useListTableConfiguration, type ListColumnDefinition } from "@/app/list-table-config";
import { compactLocationSelectButtonClassName, LocationTreeSelect } from "@/app/location-tree-select";
import { NoMatchesState } from "@/app/no-matches-state";
import { RowActionsMenu } from "@/app/row-actions-menu";
import { writeSelectedRecordParam } from "@/app/selected-record-url";
import { StoredPicture } from "@/app/stored-picture";
import { getNextToastId, ToastNotice, type ToastMessage } from "@/app/toast-notice";
import { buildTree } from "@/app/tree-picker-utils";
import { TREE_SELECT_NONE_ID } from "@/app/tree-select";
import { useFileUploads } from "@/app/use-file-uploads";
import { useFilterUrlState } from "@/app/use-filter-url-state";
import { useListPages } from "@/app/use-list-pages";
import {
  EQUIPMENT_START_STATES,
  EQUIPMENT_STATES,
  type EquipmentOptionalField,
  type EquipmentSortField
} from "@/lib/equipment";
import { equipmentFilesUrl, equipmentFileUrl } from "@/lib/equipmentFiles";
import type { PriceDefaults, SettableState } from "@/lib/equipmentForm";
import { droppedFiles, type ChosenFile } from "@/lib/fileUploads";
import { readFilterChoices } from "@/lib/filterChoices";
import { localToday } from "@/lib/orderDateField";
import {
  deleteEquipmentAction,
  getEquipmentDetailAction,
  getEquipmentNamesAction,
  getEquipmentPageAction
} from "@/server/equipment/equipmentActions";
import type { EquipmentRecord } from "@/server/equipment/equipment";
import type { StorageLocationListItem } from "@/server/inventory/locationMutations";
import type { ListPage } from "@/server/pagination";

/** The Warranty filter's own choice; "No value" comes with every filter of its type. */
const WARRANTY_ENDS_SOON = "soon";

const columnHelper = createColumnHelper<EquipmentRecord>();

const baseColumns: ListColumnDefinition[] = [
  { id: "name", label: copy.name, defaultWidth: 220, minWidth: 120, sortable: true },
  { id: "state", label: copy.state, defaultWidth: 110, minWidth: 80, sortable: true },
  { id: "location", label: copy.location, defaultWidth: 200, minWidth: 96, sortable: true },
  { id: "warrantyEndsOn", label: copy.warrantyEndsOn, defaultWidth: 200, minWidth: 100, sortable: true },
  { id: "category", label: copy.category, defaultWidth: 160, minWidth: 80, sortable: true },
  { id: "manufacturer", label: copy.manufacturer, defaultWidth: 150, minWidth: 80, sortable: true },
  { id: "model", label: copy.model, defaultWidth: 140, minWidth: 80, sortable: true },
  { id: "serialNumber", label: copy.serialNumber, defaultWidth: 150, minWidth: 80, sortable: true },
  { id: "quantity", label: copy.quantity, defaultWidth: 100, minWidth: 64, sortable: true, align: "right" },
  { id: "lentTo", label: copy.lentTo, defaultWidth: 150, minWidth: 80, sortable: true, defaultVisible: false },
  { id: "lentUntil", label: copy.lentUntil, defaultWidth: 130, minWidth: 80, sortable: true, defaultVisible: false }
];
const pictureColumns: ListColumnDefinition[] = [
  { id: "picture", label: copy.files.picture, defaultWidth: 90, minWidth: 64, defaultVisible: false }
];
const purchaseColumns: ListColumnDefinition[] = [
  { id: "supplier", label: copy.supplier, defaultWidth: 160, minWidth: 80, sortable: true, defaultVisible: false },
  { id: "purchasedOn", label: copy.purchasedOn, defaultWidth: 140, minWidth: 80, sortable: true, defaultVisible: false },
  // Not sortable: prices may be in several currencies.
  { id: "netPrice", label: copy.netPrice, defaultWidth: 160, minWidth: 80, align: "right", defaultVisible: false },
  { id: "grossPrice", label: copy.grossPrice, defaultWidth: 160, minWidth: 80, align: "right", defaultVisible: false },
  { id: "orderNumber", label: copy.orderNumber, defaultWidth: 150, minWidth: 80, sortable: true, defaultVisible: false }
];
const lastColumns: ListColumnDefinition[] = [
  { id: "notes", label: copy.notes, defaultWidth: 280, minWidth: 96, defaultVisible: false },
  { id: "createdAt", label: copy.created, defaultWidth: 140, minWidth: 80, sortable: true, defaultVisible: false }
];
const FIXED_COLUMN_IDS = ["actions"];

type EquipmentClientProps = {
  /** Without it nothing on the page changes anything, and no button says it could. */
  canWrite: boolean;
  canReadPurchases: boolean;
  canReadLocations: boolean;
  /** Where the installation keeps files: how large one may be. Otherwise nothing on the page speaks of files (#897). */
  files: { maxBytes: number } | null;
  initialPage?: ListPage<EquipmentRecord>;
  initialSelectedId?: string;
  locations: StorageLocationListItem[];
  /** How a price typed here starts: the workspace's own defaults. */
  priceDefaults: PriceDefaults;
  workspaceSlug: string;
};

type OpenDialog =
  | { kind: "add" }
  | { kind: "edit" | "delete"; equipment: EquipmentRecord }
  | { kind: "state"; equipment: EquipmentRecord; start: SettableState | "" };

export function EquipmentClient({
  canWrite,
  canReadPurchases,
  canReadLocations,
  files,
  initialPage,
  initialSelectedId,
  locations,
  priceDefaults,
  workspaceSlug
}: EquipmentClientProps) {
  const queryClient = useQueryClient();
  const today = localToday();
  const keepsFiles = files !== null;
  const [selectedId, setSelectedId] = useState<string | null>(initialSelectedId ?? null);
  const [dialog, setDialog] = useState<OpenDialog | null>(null);
  const [toastMessages, setToastMessages] = useState<ToastMessage[]>([]);
  const nextToastIdRef = useRef(0);
  const filterBarRef = useRef<FilterBarHandle>(null);
  const locationTree = useMemo(() => buildTree(locations), [locations]);

  const { data: names, isPending: areNamesPending } = useQuery({
    queryKey: ["equipment", workspaceSlug, "names"],
    queryFn: async () => {
      const result = await getEquipmentNamesAction({ workspaceSlug });
      if (!result.ok) throw new Error(result.error);
      return result.data;
    }
  });

  // --- Columns ---

  const listColumns = useMemo(
    () => [
      ...(keepsFiles ? pictureColumns : []),
      ...baseColumns,
      ...(canReadPurchases ? purchaseColumns : []),
      ...lastColumns
    ],
    [canReadPurchases, keepsFiles]
  );
  const listConfig = useListTableConfiguration({
    storageKey: `oso:list-config:equipment:${workspaceSlug}`,
    columns: listColumns,
    fixedColumnIds: FIXED_COLUMN_IDS
  });
  const { sorting } = listConfig;

  // --- Filters ---

  const filterDefs = useMemo<FilterDefinition[]>(() => {
    const filters: FilterDefinition[] = [
      {
        id: "search",
        label: copy.search,
        type: "text",
        urlParam: "q",
        debounceMs: 300,
        isRemembered: false,
        alwaysVisible: true
      },
      {
        id: "state",
        label: copy.state,
        type: "multi-choice",
        urlParam: "state",
        startChoices: EQUIPMENT_START_STATES,
        choiceOptions: EQUIPMENT_STATES.map((id) => ({ id, label: equipmentStateNames[id] }))
      },
      {
        id: "category",
        label: copy.category,
        type: "choice",
        urlParam: "category",
        // One row of filters in a window 1440 px wide; the search finds a category too.
        defaultVisible: false,
        choiceOptions: (names?.categories ?? []).map((category) => ({ id: category, label: category })),
        isKnownValue: (value) =>
          value === NO_VALUE_CHOICE ||
          isAmongRecords(names?.categories, areNamesPending, (category) => category.toLowerCase() === value.toLowerCase())
      },
      {
        id: "warranty",
        label: copy.warrantyFilter,
        type: "choice",
        urlParam: "warranty",
        choiceOptions: [{ id: WARRANTY_ENDS_SOON, label: copy.warrantySoonFilter }]
      }
    ];
    if (canReadLocations) {
      filters.splice(3, 0, {
        id: "location",
        label: copy.location,
        type: "tree",
        urlParam: "location",
        isKnownValue: (value) =>
          value === TREE_SELECT_NONE_ID || isAmongRecords(locations, false, (location) => location.id === value),
        renderControl: ({ value, onChange, disabled }) => (
          <div className="grid gap-1.5">
            <span className="text-sm font-medium text-[var(--color-text-secondary)]">{copy.location}</span>
            <LocationTreeSelect
              allowOrganizational
              buttonClassName={compactLocationSelectButtonClassName}
              className="w-44"
              clearable={Boolean(value)}
              copy={copy.locationSelect}
              disabled={disabled}
              emptyLabel={copy.anyLocation}
              locationTree={locationTree}
              locations={locations}
              name="equipment-location-filter"
              noneOptionLabel={copy.noLocation}
              selectedId={value || ""}
              onClear={() => onChange("")}
              onSelectedIdChange={onChange}
            />
          </div>
        )
      });
    }
    return filters;
  }, [areNamesPending, canReadLocations, locationTree, locations, names]);

  const { filterValues, settledFilterValues, areFiltersLoaded, setFilterValue, clearFilterValues, hasActiveFilters } =
    useFilterUrlState(filterDefs, "equipment");
  const { filterVisibility, filterOrder, configurableFilters, setFilterVisible, setFilterOrder } =
    useListFilterConfiguration({ storageKey: `oso:filter-config:equipment:${workspaceSlug}`, filters: filterDefs });

  const { search, category, location, warranty } = settledFilterValues;
  const states = readFilterChoices(settledFilterValues.state, EQUIPMENT_STATES, EQUIPMENT_START_STATES);
  const without: EquipmentOptionalField[] = [
    ...(category === NO_VALUE_CHOICE ? (["category"] as const) : []),
    ...(location === TREE_SELECT_NONE_ID ? (["locationId"] as const) : []),
    ...(warranty === NO_VALUE_CHOICE ? (["warrantyEndsOn"] as const) : [])
  ];
  const asked = {
    sortBy: (sorting[0]?.id ?? null) as EquipmentSortField | null,
    sortDir: sorting[0]?.desc ? ("desc" as const) : ("asc" as const),
    searchQuery: search || null,
    // None chosen means all of them.
    states: states.length > 0 ? states : [...EQUIPMENT_STATES],
    category: category && category !== NO_VALUE_CHOICE ? category : null,
    locationId: location && location !== TREE_SELECT_NONE_ID ? location : null,
    includeSublocations: true,
    warrantyEndsSoonAsOf: warranty === WARRANTY_ENDS_SOON ? today : null,
    without
  };

  // --- Data ---

  const listQuery = useListPages({
    queryKey: ["equipment", workspaceSlug, "list", asked],
    enabled: listConfig.isLoaded && areFiltersLoaded,
    serverPage: initialPage,
    isPlainList: sorting.length === 0 && Object.values(settledFilterValues).every((value) => !value),
    readPage: async (cursor) => {
      const result = await getEquipmentPageAction({ workspaceSlug, cursor, ...asked });
      if (!result.ok) throw new Error(result.error);
      return result.data;
    }
  });
  const records = useMemo(() => listQuery.data?.pages.flatMap((page) => page.items) ?? [], [listQuery.data]);

  const detailQuery = useQuery({
    queryKey: ["equipment", workspaceSlug, "detail", selectedId],
    queryFn: async () => {
      const result = await getEquipmentDetailAction({ workspaceSlug, id: selectedId! });
      if (!result.ok) throw new Error(result.error);
      return result.data;
    },
    enabled: selectedId !== null
  });
  // A record that the filters leave out, or that is further down the list, has its panel all the same.
  const shown = selectedId
    ? (detailQuery.data?.equipment ?? records.find((record) => record.id === selectedId) ?? null)
    : null;

  function openDetails(id: string) {
    setSelectedId(id);
    writeSelectedRecordParam("selectedEquipmentId", id);
  }

  function closeDetails() {
    setSelectedId(null);
    writeSelectedRecordParam("selectedEquipmentId", null);
  }

  // --- Saves ---

  function addToast(message: string, variant?: ToastMessage["variant"]) {
    setToastMessages((messages) => [...messages, { id: getNextToastId(nextToastIdRef), message, variant }]);
  }

  function finishSave(message: string) {
    setDialog(null);
    addToast(message);
    // The list, the open record, the suggested names and the number in the menu.
    void queryClient.invalidateQueries({ queryKey: ["equipment", workspaceSlug] });
  }

  const deleteMutation = useMutation({
    mutationFn: (equipment: EquipmentRecord) => deleteEquipmentAction({ workspaceSlug, id: equipment.id }),
    onSuccess: (result, equipment) => {
      if (!result.ok) {
        addToast(describeEquipmentRefusal(result.error).text);
        return;
      }
      if (equipment.id === selectedId) closeDetails();
      finishSave(copy.deletedToast);
    }
  });

  // --- Files ---

  const fileUploads = useFileUploads({
    maxBytes: files?.maxBytes ?? 0,
    describe: describeFileRefusal,
    onAdded: (equipmentId) => {
      void queryClient.invalidateQueries({ queryKey: equipmentFilesKey({ workspaceSlug, equipmentId }) });
    },
    // The panel of a record says it beside the file; here for somebody who has gone on to another one.
    onRefused: (equipmentId, name, reason) => {
      if (equipmentId === selectedId) return;
      addToast(copy.files.refusedElsewhere.replace("{name}", () => name).replace("{reason}", () => reason), "error");
    },
    // The number of files and the main picture, in the list and on the record.
    onDone: () => void queryClient.invalidateQueries({ queryKey: ["equipment", workspaceSlug] })
  });

  const addFiles = (equipmentId: string, chosen: ChosenFile[]) =>
    fileUploads.add(equipmentId, equipmentFilesUrl({ workspaceSlug, equipmentId }), chosen);

  // --- Table ---

  const columns = useMemo(() => {
    const text = (value: string | null) => <OneLineCell value={value} />;
    const day = (value: string | null | undefined) => (value ? <DayDisplay day={value} /> : <EmptyCell />);

    return [
      columnHelper.accessor("mainPictureId", {
        id: "picture",
        header: copy.files.picture,
        cell: ({ getValue, row }) => {
          const fileId = getValue();
          if (!fileId) return <EmptyCell />;
          return (
            <StoredPicture
              key={fileId}
              alt=""
              className="h-10 w-full object-contain object-left"
              fallback={<EmptyCell />}
              src={equipmentFileUrl({ workspaceSlug, equipmentId: row.original.id }, fileId, "list")}
            />
          );
        }
      }),
      columnHelper.accessor("name", {
        header: copy.name,
        cell: ({ getValue }) => (
          <span className="font-medium text-[var(--color-text-primary)]">{getValue()}</span>
        )
      }),
      columnHelper.accessor("state", {
        header: copy.state,
        cell: ({ getValue }) => <EquipmentStateBadge state={getValue()} />
      }),
      columnHelper.accessor("locationPath", {
        id: "location",
        header: copy.location,
        cell: ({ getValue }) => text(getValue())
      }),
      columnHelper.accessor("category", { header: copy.category, cell: ({ getValue }) => text(getValue()) }),
      columnHelper.accessor("manufacturerName", {
        id: "manufacturer",
        header: copy.manufacturer,
        cell: ({ getValue }) => text(getValue())
      }),
      columnHelper.accessor("model", { header: copy.model, cell: ({ getValue }) => text(getValue()) }),
      columnHelper.accessor("serialNumber", { header: copy.serialNumber, cell: ({ getValue }) => text(getValue()) }),
      columnHelper.accessor("quantity", {
        header: copy.quantity,
        cell: ({ getValue }) => <span className="block text-right">{getValue()}</span>
      }),
      columnHelper.accessor("warrantyEndsOn", {
        header: copy.warrantyEndsOn,
        cell: ({ row }) => <WarrantyEnd equipment={row.original} today={today} />
      }),
      columnHelper.accessor("lentTo", { header: copy.lentTo, cell: ({ getValue }) => text(getValue()) }),
      columnHelper.accessor("lentUntil", { header: copy.lentUntil, cell: ({ getValue }) => day(getValue()) }),
      columnHelper.accessor((record) => record.purchase?.supplierName ?? null, {
        id: "supplier",
        header: copy.supplier,
        cell: ({ getValue }) => text(getValue())
      }),
      columnHelper.accessor((record) => record.purchase?.purchasedOn, {
        id: "purchasedOn",
        header: copy.purchasedOn,
        cell: ({ getValue }) => day(getValue())
      }),
      ...(["netPrice", "grossPrice"] as const).map((id) =>
        columnHelper.accessor((record) => record.purchase?.[id], {
          id,
          header: copy[id],
          cell: ({ row }) => (
            <span className="block text-right">
              <EquipmentPrice field={id} purchase={row.original.purchase} />
            </span>
          )
        })
      ),
      columnHelper.accessor((record) => record.purchase?.orderNumber ?? null, {
        id: "orderNumber",
        header: copy.orderNumber,
        cell: ({ getValue }) => text(getValue())
      }),
      columnHelper.accessor("notes", { header: copy.notes, cell: ({ getValue }) => text(getValue()) }),
      columnHelper.accessor("createdAt", {
        header: copy.created,
        cell: ({ getValue }) => <DateDisplay value={getValue()} />
      }),
      ...(canWrite
        ? [
            columnHelper.display({
              id: "actions",
              header: "",
              size: 104,
              minSize: 104,
              maxSize: 104,
              enableResizing: false,
              cell: ({ row }) => (
                <div className="flex justify-end gap-2">
                  <Tooltip label={copy.edit}>
                    <button
                      aria-label={copy.edit}
                      className="min-h-8 rounded-md border border-[var(--color-border-strong)] bg-[var(--color-bg-elevated)] px-2.5 py-1 text-sm font-medium text-[var(--color-text-secondary)] transition hover:border-[var(--color-border-hover)] hover:bg-[var(--color-bg-hover)] focus:outline-none focus:ring-2 focus:ring-[var(--color-ring-strong)] focus:ring-offset-2"
                      type="button"
                      onClick={(event) => {
                        event.stopPropagation();
                        setDialog({ kind: "edit", equipment: row.original });
                      }}
                    >
                      <svg aria-hidden="true" className="h-4 w-4" fill="none" viewBox="0 0 20 20">
                        <path d="M13.9 3.3a1.5 1.5 0 0 1 2.1 0l.7.7a1.5 1.5 0 0 1 0 2.1l-8.4 8.4-3.3.8.8-3.3 8.4-8.4Z" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" strokeWidth="1.5" />
                      </svg>
                    </button>
                  </Tooltip>
                  <RowActionsMenu actions={[deleteEntry(row.original)]} />
                </div>
              )
            })
          ]
        : [])
    ];

    function deleteEntry(equipment: EquipmentRecord) {
      return {
        icon: "delete" as const,
        label: copy.delete,
        destructive: true,
        onSelect: () => setDialog({ kind: "delete", equipment })
      };
    }
  }, [canWrite, today, workspaceSlug]);

  // eslint-disable-next-line react-hooks/incompatible-library
  const table = useReactTable({
    data: records,
    columns,
    state: {
      // Those without a right to them are not in `listColumns`, and so have no setting that hides them.
      columnVisibility: {
        picture: keepsFiles,
        ...Object.fromEntries(purchaseColumns.map(({ id }) => [id, canReadPurchases])),
        ...listConfig.columnVisibility
      },
      columnOrder: listConfig.columnOrder,
      sorting,
      columnSizing: listConfig.columnSizing
    },
    onColumnVisibilityChange: listConfig.setColumnVisibility,
    onColumnOrderChange: listConfig.setColumnOrder,
    onSortingChange: listConfig.setSorting,
    onColumnSizingChange: listConfig.setColumnSizing,
    columnResizeMode: "onChange",
    enableColumnResizing: true,
    manualSorting: true,
    getCoreRowModel: getCoreRowModel()
  });

  const firstPage = listQuery.data?.pages[0];
  const hasAny = Boolean(firstPage?.totalCount);

  return (
    <>
      <ListWithDetails>
        <ListSection>
          <ListPageToolbar
            columnVisibility={listConfig.columnVisibility}
            configurableColumns={listConfig.configurableColumns}
            configureListLabel={copy.configureList}
            filterContent={
              <FilterBar
                ref={filterBarRef}
                configurableFilters={configurableFilters}
                disabled={listQuery.isLoading}
                filterOrder={filterOrder}
                filterValues={filterValues}
                filterVisibility={filterVisibility}
                filters={filterDefs}
                setFilterOrder={setFilterOrder}
                setFilterVisible={setFilterVisible}
                onFilterChange={setFilterValue}
              />
            }
            filteredCount={firstPage?.filteredCount}
            formatCount={(visible, total) =>
              copy.countSummary.replace("{visible}", String(visible)).replace("{total}", String(total))
            }
            hasActiveFilters={hasActiveFilters}
            primaryAction={
              canWrite ? (
                <button
                  className="inline-flex min-h-9 items-center rounded-md bg-[var(--color-accent)] px-4 text-sm font-semibold text-white transition hover:brightness-95"
                  type="button"
                  onClick={() => setDialog({ kind: "add" })}
                >
                  {copy.add}
                </button>
              ) : null
            }
            setColumnVisible={listConfig.setColumnVisible}
            totalCount={firstPage?.totalCount}
            visibleColumnsLabel={copy.visibleColumns}
            onClearFilters={clearFilterValues}
            onConfigureFilters={() => filterBarRef.current?.openConfigure()}
          />
          <ListTable
            columnDefs={listColumns}
            emptyState={
              hasActiveFilters && hasAny ? (
                <NoMatchesState onClearFilters={clearFilterValues} />
              ) : (
                <p className="px-4 py-10 text-sm text-[var(--color-text-muted)]">{hasAny ? copy.emptyHere : copy.empty}</p>
              )
            }
            errorState={<p className="px-4 py-10 text-sm text-[var(--color-error)]">{copy.loadError}</p>}
            hasNextPage={listQuery.hasNextPage}
            isEmpty={records.length === 0}
            isError={listQuery.isError}
            isFetchingNextPage={listQuery.isFetchingNextPage}
            isInitialLoading={!listConfig.isLoaded || listQuery.isLoading || listQuery.isPlaceholderData}
            loadMore={() => void listQuery.fetchNextPage()}
            loadingLabel={copy.loading}
            loadingMoreLabel={copy.loadingMore}
            openRowId={shown?.id ?? null}
            setColumnOrder={listConfig.setColumnOrder}
            setColumnSorting={listConfig.setColumnSorting}
            setColumnWidth={listConfig.setColumnWidth}
            table={table}
            onRowClick={({ id }) => openDetails(id)}
          />
        </ListSection>

        {shown ? (
          <DetailPanel
            closeLabel={copy.close}
            fileDrop={
              files && canWrite
                ? {
                    tabId: FILES_TAB_ID,
                    label: copy.files.drop.replace("{name}", () => shown.name),
                    onDrop: (data) => addFiles(shown.id, droppedFiles(data))
                  }
                : undefined
            }
            listKey="equipment"
            {...(canWrite ? getPanelActions(shown, setDialog) : {})}
            state={<EquipmentStateBadge state={shown.state} />}
            subtitle={[shown.manufacturerName, shown.model].filter(Boolean).join(" ")}
            tabs={getEquipmentDetailTabs({
              canReadPurchases,
              detail: detailQuery,
              equipment: shown,
              files: files ? (
                <EquipmentFiles
                  key={shown.id}
                  canWrite={canWrite}
                  maxBytes={files.maxBytes}
                  record={{ workspaceSlug, equipmentId: shown.id }}
                  uploads={fileUploads.uploads.filter(({ recordId }) => recordId === shown.id)}
                  onAdd={(chosen) => addFiles(shown.id, chosen)}
                  onDismiss={fileUploads.dismiss}
                  onNotice={addToast}
                />
              ) : undefined,
              primaryCurrency: priceDefaults.currency,
              today
            })}
            title={shown.name}
            workspaceSlug={workspaceSlug}
            onClose={closeDetails}
          />
        ) : null}
      </ListWithDetails>

      {dialog?.kind === "add" || dialog?.kind === "edit" ? (
        <EquipmentDialog
          canReadLocations={canReadLocations}
          canReadPurchases={canReadPurchases}
          categories={names?.categories ?? []}
          equipment={dialog.kind === "edit" ? dialog.equipment : null}
          locationTree={locationTree}
          locations={locations}
          manufacturers={names?.manufacturers ?? []}
          priceDefaults={priceDefaults}
          workspaceSlug={workspaceSlug}
          onClose={() => setDialog(null)}
          onSaved={(id) => {
            finishSave(dialog.kind === "add" ? copy.addedToast : copy.savedToast);
            if (dialog.kind === "add") openDetails(id);
          }}
        />
      ) : null}
      {dialog?.kind === "state" ? (
        <EquipmentStateDialog
          equipment={dialog.equipment}
          start={dialog.start}
          workspaceSlug={workspaceSlug}
          onClose={() => setDialog(null)}
          onSaved={() => finishSave(copy.stateToast)}
        />
      ) : null}
      <DeleteConfirmationDialog
        body={dialog?.kind === "delete" ? describeEquipmentDeletion(dialog.equipment.fileCount) : copy.deleteBody}
        cancelLabel={copy.cancel}
        closeLabel={copy.close}
        confirmLabel={copy.delete}
        deleteLabel={copy.deleteTitle}
        isPending={deleteMutation.isPending}
        itemName={dialog?.kind === "delete" ? dialog.equipment.name : ""}
        open={dialog?.kind === "delete"}
        onCancel={() => setDialog(null)}
        onConfirm={() => {
          if (dialog?.kind === "delete") deleteMutation.mutate(dialog.equipment);
        }}
      />
      <ToastNotice
        messages={toastMessages}
        onDismiss={(id) => setToastMessages((messages) => messages.filter((message) => message.id !== id))}
      />
    </>
  );
}

/** What the panel's header offers. The accent is on what is done next: what is lent comes back. */
export function getPanelActions(equipment: EquipmentRecord, open: (dialog: OpenDialog) => void) {
  const edit = { label: copy.edit, onSelect: () => open({ kind: "edit", equipment }) };
  const change = (label: string, start: SettableState | "") => ({
    label,
    onSelect: () => open({ kind: "state", equipment, start })
  });
  const menuActions = [
    {
      icon: "delete" as const,
      label: copy.delete,
      destructive: true,
      onSelect: () => open({ kind: "delete", equipment })
    }
  ];

  // What went back to the supplier is changed by the order it was returned on.
  if (equipment.state === "RETURNED") return { mainAction: edit, menuActions };
  const changeState = change(copy.changeState, "");
  if (equipment.state === "LENT") {
    return { actions: [changeState, edit], mainAction: change(copy.takeBack, "WORKING"), menuActions };
  }
  return {
    actions: equipment.state === "WORKING" ? [change(copy.lend, "LENT"), changeState] : [changeState],
    mainAction: edit,
    menuActions
  };
}
