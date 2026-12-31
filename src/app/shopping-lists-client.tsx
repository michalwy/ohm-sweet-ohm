"use client";

import { useMemo, useRef, useState } from "react";
import { Tooltip } from "@/app/floating";
import { RowActionsMenu } from "@/app/row-actions-menu";
import { FilterBar } from "@/app/list-filter-bar";
import type { FilterBarHandle } from "@/app/list-filter-bar";
import type { FilterDefinition } from "@/app/list-filter-config";
import { useListFilterConfiguration } from "@/app/list-filter-config";
import { useFilterUrlState } from "@/app/use-filter-url-state";
import { useDebouncedValue } from "@/app/use-debounced-value";
import { useListPages } from "@/app/use-list-pages";
import {
  createColumnHelper,
  getCoreRowModel,
  useReactTable
} from "@tanstack/react-table";
import {
  useMutation,
  useQuery,
  useQueryClient
} from "@tanstack/react-query";

import {
  convertShoppingListToOrderForWorkspace,
  deleteShoppingListForWorkspace,
  getShoppingListDetailForWorkspace,
  getShoppingListsForWorkspace
} from "@/server/shopping-lists/shoppingListActions";
import { getDraftPurchaseOrdersForWorkspace } from "@/server/purchase-orders/purchaseOrderActions";
import type { DraftPurchaseOrderOption } from "@/server/purchase-orders/purchaseOrderMutations";
import type {
  ShoppingListDetail,
  ShoppingListSummary
} from "@/server/shopping-lists/shoppingListMutations";
import type { ShoppingListSortBy } from "@/server/shopping-lists/shoppingListMutations";
import type { ListPage } from "@/server/pagination";
import {
  closeDialog,
  DeleteConfirmationDialog,
  DialogBody,
  DialogFooter,
  DialogPrimaryButton,
  DialogSecondaryButton,
  DialogShell,
  ErrorBubble,
  openDialog
} from "@/app/dialog-shell";
import { getNextToastId, ToastNotice, type ToastMessage } from "@/app/toast-notice";
import {
  useListTableConfiguration,
  type ListColumnDefinition
} from "@/app/list-table-config";
import { ListPageToolbar } from "@/app/list-page-toolbar";
import { ListTable } from "@/app/list-table";
import { EmptyCell, OneLineCell } from "@/app/list-table-cell";
import { DetailPanel, ListSection, ListWithDetails } from "@/app/detail-panel";
import { getShoppingListDetailTabs, type ShoppingListDetailTabsCopy } from "@/app/shopping-list-detail-tabs";
import { ShoppingListDialog, type ShoppingListDialogCopy } from "@/app/shopping-list-dialog";
import { useShoppingListInlineSave } from "@/app/use-shopping-list-inline-save";
import { writeSelectedRecordParam } from "@/app/selected-record-url";
import { CreatePurchaseOrderDialog } from "@/app/create-purchase-order-dialog";
import { PinnedFilterBanner } from "@/app/pinned-filter-banner";
import { DateDisplay } from "@/app/date-display";
import { toShoppingListStatusFilter, type ShoppingListStatus } from "@/lib/shoppingListStatus";


type Copy = ShoppingListDetailTabsCopy & ShoppingListDialogCopy & {
  newList: string;
  edit: string;
  delete: string;
  cancel: string;
  cancelDelete: string;
  confirmDelete: string;
  deleteConfirmationBody: string;
  deleteList: string;
  noLists: string;
  noOpenLists: string;
  noMatchingLists: string;
  pinnedFilterLabel: string;
  clearPinnedFilter: string;
  loadError: string;
  loadingLists: string;
  loadingMoreLists: string;
  items: string;
  itemsPlural: string;
  convertToOrderTitle: string;
  convertToOrderBody: string;
  supplier: string;
  chooseSupplier: string;
  noSuppliers: string;
  loadingSuppliers: string;
  newOrder: string;
  newOrderTitle: string;
  noDraftOrders: string;
  noOrderSelected: string;
  addedToOrderToast: string;
  selectedItems: string;
  noItemsSelected: string;
  addToOrder: string;
  orderNumber: string;
  orderNumberPlaceholder: string;
  notes: string;
  notesPlaceholder: string;
  createOrder: string;
  createdToast: string;
  updatedToast: string;
  deletedToast: string;
  itemUpdatedToast: string;
  /** `{reason}` is filled in. */
  inlineLost: string;
  supplierRequired: string;
  invalidInput: string;
  fractionalQuantityNotAllowed: string;
  orderNumberTaken: string;
  permissionDenied: string;
  configureList: string;
  visibleColumns: string;
  listCountSummary: string;
  searchLists: string;
  filterCreatedAt: string;
  status: string;
  statusOpen: string;
  statusOrdered: string;
  statusAll: string;
};

type ShoppingListsClientProps = {
  canWrite: boolean;
  /** Converting items needs purchase-orders:write as well (it creates or extends an order). */
  canConvert: boolean;
  copy: Copy;
  initialPage?: ListPage<ShoppingListSummary>;
  initialSelectedListId?: string;
  initialPinnedListId?: string;
  workspaceSlug: string;
  primaryCurrency: string;
  workspaceDefaultPriceEntryMode?: "net" | "gross";
  workspaceDefaultTaxRate?: string | null;
};

const columnHelper = createColumnHelper<ShoppingListSummary>();

/** A list as the page has it, or as the panel does when it is not on the loaded part of the page. */
type ShownList = ShoppingListSummary | ShoppingListDetail;

export function ShoppingListsClient({
  canWrite,
  canConvert,
  copy,
  initialPage,
  initialSelectedListId,
  initialPinnedListId,
  workspaceSlug,
  primaryCurrency,
  workspaceDefaultPriceEntryMode = "net",
  workspaceDefaultTaxRate = null
}: ShoppingListsClientProps) {
  const queryClient = useQueryClient();

  const [selectedListId, setSelectedListId] = useState<string | null>(
    initialSelectedListId ?? null
  );
  const [pinnedListId, setPinnedListId] = useState<string | null>(
    initialPinnedListId ?? null
  );
  /** The list in the large dialog. */
  const [editingList, setEditingList] = useState<ShownList | "new" | null>(null);
  const [listPendingDelete, setListPendingDelete] = useState<ShownList | null>(null);
  const [convertDialogOpen, setConvertDialogOpen] = useState(false);
  const [selectedOrderForConvert, setSelectedOrderForConvert] = useState<string | null>(null);
  const [createPODialogOpen, setCreatePODialogOpen] = useState(false);
  const [tickedItemIds, setTickedItemIds] = useState<Set<string>>(new Set());
  const [convertFormErrors, setConvertFormErrors] = useState<Record<string, string>>({});
  const [toastMessages, setToastMessages] = useState<ToastMessage[]>([]);
  const filterBarRef = useRef<FilterBarHandle>(null);
  const nextToastIdRef = useRef(0);
  const convertDialogRef = useRef<HTMLDialogElement>(null);
  const createPODialogRef = useRef<HTMLDialogElement>(null);

  // --- Column configuration ---

  const listColumns = useMemo<ListColumnDefinition[]>(
    () => [
      { id: "name", label: copy.name, group: "base", defaultWidth: 240, minWidth: 120, sortable: true },
      { id: "description", label: copy.description, group: "base", defaultWidth: 320, minWidth: 96 },
      { id: "itemCount", label: copy.items, group: "base", defaultWidth: 100, minWidth: 64, sortable: true, align: "right" as const },
      { id: "status", label: copy.status, group: "base", defaultWidth: 120, minWidth: 80 },
      { id: "createdAt", label: copy.created, group: "base", defaultWidth: 160, minWidth: 100, defaultVisible: false, sortable: true },
      { id: "createdBy", label: copy.createdBy, group: "base", defaultWidth: 160, minWidth: 100, defaultVisible: false }
    ],
    [copy]
  );
  const fixedListColumnIds = useMemo(() => ["actions"], []);

  const {
    columnSizing,
    columnVisibility,
    configurableColumns,
    setColumnWidth,
    setColumnSorting,
    setColumnVisible,
    setColumnOrder,
    setColumnSizing,
    setColumnVisibility,
    setSorting,
    sorting,
    columnOrder: persistedColumnOrder,
    isLoaded: isListConfigLoaded
  } = useListTableConfiguration({
    storageKey: `oso:list-config:shopping-lists:${workspaceSlug}`,
    columns: listColumns,
    fixedColumnIds: fixedListColumnIds
  });

  // --- Filters ---

  const slFilterDefs = useMemo<FilterDefinition[]>(
    () => [
      {
        id: "search",
        label: copy.searchLists,
        type: "text",
        urlParam: "q",
        debounceMs: 300,
        alwaysVisible: true
      },
      {
        // A list with nothing left to buy is hidden unless this filter asks for it (#868).
        id: "status",
        label: copy.status,
        type: "select",
        urlParam: "status",
        defaultVisible: true,
        renderControl: ({ value, onChange, disabled }) => (
          <label className="grid gap-1.5 text-sm font-medium text-[var(--color-text-secondary)]">
            {copy.status}
            <select
              className="min-h-9 rounded-md border border-[var(--color-border-strong)] bg-[var(--color-bg-elevated)] px-3 py-1.5 text-sm text-[var(--color-text-primary)] outline-none transition hover:border-[var(--color-border-hover)] focus:border-[var(--color-border-hover)] focus:ring-2 focus:ring-[var(--color-ring)]"
              disabled={disabled ?? false}
              value={toShoppingListStatusFilter(value) === "open" ? "" : toShoppingListStatusFilter(value)}
              onChange={(event) => onChange(event.currentTarget.value)}
            >
              <option value="">{copy.statusOpen}</option>
              <option value="ordered">{copy.statusOrdered}</option>
              <option value="all">{copy.statusAll}</option>
            </select>
          </label>
        )
      },
      {
        id: "createdAt",
        label: copy.filterCreatedAt,
        type: "date-range",
        urlParam: "createdAt",
        defaultVisible: true
      }
    ],
    [copy.searchLists, copy.filterCreatedAt, copy.status, copy.statusOpen, copy.statusOrdered, copy.statusAll]
  );

  const { filterValues, setFilterValue, clearFilterValues, hasActiveFilters } =
    useFilterUrlState(slFilterDefs);

  const { filterVisibility, filterOrder, configurableFilters, setFilterVisible, setFilterOrder } =
    useListFilterConfiguration({
      storageKey: `oso:filter-config:shopping-lists:${workspaceSlug}`,
      filters: slFilterDefs
    });

  const debouncedSearch = useDebouncedValue(filterValues.search ?? "", 300);
  const statusFilter = toShoppingListStatusFilter(filterValues.status);

  // --- Lists data ---

  const activeSorting = sorting[0] ?? null;

  const listsQuery = useListPages({
    queryKey: ["shopping-lists", workspaceSlug, { sorting, pinnedListId, search: debouncedSearch, createdAt: filterValues.createdAt, status: statusFilter }],
    enabled: isListConfigLoaded,
    serverPage: initialPage,
    isPlainList:
      sorting.length === 0 && !pinnedListId && !debouncedSearch && !filterValues.createdAt && statusFilter === "open",
    readPage: async (cursor) => {
      const result = await getShoppingListsForWorkspace({
        workspaceSlug,
        cursor,
        sortBy: (activeSorting?.id ?? null) as ShoppingListSortBy | null,
        sortDirection: activeSorting ? (activeSorting.desc ? "desc" : "asc") : null,
        pinnedId: pinnedListId,
        searchQuery: debouncedSearch || null,
        createdAtFilter: filterValues.createdAt || null,
        status: statusFilter === "all" ? null : statusFilter
      });
      if (!result.ok) throw new Error(result.error);
      return result.data;
    }
  });

  const lists = useMemo(
    () => listsQuery.data?.pages.flatMap((p) => p.items) ?? [],
    [listsQuery.data]
  );

  function reloadLists() {
    void queryClient.invalidateQueries({ queryKey: ["shopping-lists", workspaceSlug] });
  }

  // --- Detail query ---

  const detailQuery = useQuery({
    queryKey: ["shopping-list-detail", workspaceSlug, selectedListId],
    queryFn: async () => {
      if (!selectedListId) return null;
      const result = await getShoppingListDetailForWorkspace({
        workspaceSlug,
        listId: selectedListId
      });
      if (!result.ok) throw new Error(result.error);
      return result.data;
    },
    enabled: Boolean(selectedListId)
  });
  const { data: listDetail, refetch: refetchDetail } = detailQuery;
  // An item that was removed or put on an order since it was ticked is not selected any more.
  const selectedItemIds = useMemo(
    () =>
      new Set(
        (listDetail?.items ?? [])
          .filter((item) => !item.orderedInPurchaseOrderId && tickedItemIds.has(item.id))
          .map((item) => item.id)
      ),
    [listDetail, tickedItemIds]
  );

  // --- Mutations ---

  const deleteListMutation = useMutation({
    mutationFn: deleteShoppingListForWorkspace,
    onSuccess: (result) => {
      if (!result.ok) { addToast(getErrorMsg(copy, result.error)); return; }
      if (selectedListId === listPendingDelete?.id) closeListDetails();
      setListPendingDelete(null);
      addToast(copy.deletedToast);
      reloadLists();
    }
  });

  const saveInline = useShoppingListInlineSave({
    copy,
    workspaceSlug,
    getErrorMessage: (error) => getErrorMsg(copy, error),
    readAgain: (listId) =>
      queryClient.invalidateQueries(
        { queryKey: ["shopping-list-detail", workspaceSlug, listId], exact: true },
        { throwOnError: true }
      ),
    onSaved: ({ item }) => {
      addToast(item === null ? copy.updatedToast : copy.itemUpdatedToast);
      if (item === null) reloadLists();
    }
  });

  const convertMutation = useMutation({
    mutationFn: convertShoppingListToOrderForWorkspace,
    onSuccess: (result) => {
      if (!result.ok) { setConvertFormErrors({ submit: getErrorMsg(copy, result.error) }); return; }
      closeConvertDialog();
      setTickedItemIds(new Set());
      addToast(copy.addedToOrderToast);
      void refetchDetail();
      // With its last item on an order the list is ordered, and leaves the open ones; its panel stays.
      reloadLists();
    }
  });

  const draftOrdersQuery = useQuery({
    queryKey: ["draft-purchase-orders", workspaceSlug],
    queryFn: async () => {
      const result = await getDraftPurchaseOrdersForWorkspace({ workspaceSlug });
      return result.ok ? result.data : ([] as DraftPurchaseOrderOption[]);
    },
    enabled: convertDialogOpen
  });

  // --- URL sync & panel ---

  function openListDetails(listId: string) {
    setSelectedListId(listId);
    setTickedItemIds(new Set());
    writeSelectedRecordParam("selectedListId", listId);
  }

  function closeListDetails() {
    setSelectedListId(null);
    setTickedItemIds(new Set());
    writeSelectedRecordParam("selectedListId", null);
  }

  const selectedList = selectedListId
    ? (lists.find((l) => l.id === selectedListId) ?? null)
    : null;
  // Fall back to the independently fetched detail so the panel can render a
  // selected list that is not on the loaded list page (e.g. page refresh).
  const panelList =
    selectedList ?? listDetail ?? null;
  const panelStatus = listDetail?.status ?? panelList?.status;

  // --- Dialog helpers ---

  function openConvertDialog() {
    setConvertFormErrors({});
    setSelectedOrderForConvert(null);
    setConvertDialogOpen(true);
    window.requestAnimationFrame(() => openDialog(convertDialogRef.current));
  }

  function closeConvertDialog() {
    closeDialog(convertDialogRef.current);
    setConvertDialogOpen(false);
    setConvertFormErrors({});
    setSelectedOrderForConvert(null);
  }

  function openCreatePOFromConvert() {
    setCreatePODialogOpen(true);
    window.requestAnimationFrame(() => openDialog(createPODialogRef.current));
  }

  function closeCreatePODialog() {
    closeDialog(createPODialogRef.current);
    setCreatePODialogOpen(false);
  }

  function handleCreatePOSuccessFromConvert(newOrderId: string) {
    closeCreatePODialog();
    if (!selectedListId) return;
    convertMutation.mutate({
      workspaceSlug,
      listId: selectedListId,
      selectedItemIds: [...selectedItemIds],
      existingOrderId: newOrderId,
    });
  }

  // --- Form handlers ---

  function handleConvertSubmit() {
    if (selectedItemIds.size === 0) { setConvertFormErrors({ items: copy.noItemsSelected }); return; }
    if (!selectedListId) return;
    if (!selectedOrderForConvert) { setConvertFormErrors({ order: copy.noOrderSelected }); return; }

    convertMutation.mutate({
      workspaceSlug,
      listId: selectedListId,
      selectedItemIds: [...selectedItemIds],
      existingOrderId: selectedOrderForConvert,
    });
  }

  function toggleItems(itemIds: string[], selected: boolean) {
    setTickedItemIds((prev) => {
      const next = new Set(prev);
      for (const id of itemIds) {
        if (selected) next.add(id);
        else next.delete(id);
      }
      return next;
    });
  }

  function addToast(message: string) {
    setToastMessages((msgs) => [...msgs, { id: getNextToastId(nextToastIdRef), message }]);
  }

  // --- TanStack Table ---

  const columns = useMemo(
    () => [
      columnHelper.accessor("name", {
        header: copy.name,
        size: 240,
        minSize: 120,
        cell: ({ getValue }) => (
          <span className="font-medium text-[var(--color-text-primary)]">{getValue()}</span>
        )
      }),
      columnHelper.accessor("description", {
        header: copy.description,
        size: 320,
        minSize: 96,
        cell: ({ getValue }) => <OneLineCell value={getValue()} />
      }),
      columnHelper.accessor("itemCount", {
        header: copy.items,
        size: 100,
        minSize: 64,
        cell: ({ getValue }) => (
          <span className="block text-right text-[var(--color-text-secondary)]">{getValue()}</span>
        )
      }),
      columnHelper.accessor("status", {
        header: copy.status,
        size: 120,
        minSize: 80,
        cell: ({ getValue }) => <ListStatusBadge copy={copy} status={getValue()} />
      }),
      columnHelper.accessor("createdAt", {
        header: copy.created,
        size: 160,
        minSize: 100,
        cell: ({ getValue }) => (
          <DateDisplay value={getValue()} className="text-[var(--color-text-secondary)]" />
        )
      }),
      columnHelper.accessor("createdByName", {
        id: "createdBy",
        header: copy.createdBy,
        size: 160,
        minSize: 100,
        cell: ({ getValue }) => {
          const v = getValue();
          return v
            ? <span className="text-[var(--color-text-secondary)]">{v}</span>
            : <EmptyCell />;
        }
      }),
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
                className="min-h-8 rounded-md border border-[var(--color-border-strong)] bg-[var(--color-bg-elevated)] px-2.5 py-1 text-sm font-medium text-[var(--color-text-secondary)] transition hover:border-[var(--color-border-hover)] hover:bg-[var(--color-bg-hover)] focus:outline-none focus:ring-2 focus:ring-[var(--color-ring-strong)] focus:ring-offset-2 disabled:cursor-not-allowed disabled:bg-[var(--color-bg-subtle)] disabled:text-[var(--color-text-placeholder)]"
                disabled={!canWrite}
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  setEditingList(row.original);
                }}
              >
                <svg aria-hidden="true" className="h-4 w-4" fill="none" viewBox="0 0 20 20" xmlns="http://www.w3.org/2000/svg">
                  <path d="M13.9 3.3a1.5 1.5 0 0 1 2.1 0l.7.7a1.5 1.5 0 0 1 0 2.1l-8.4 8.4-3.3.8.8-3.3 8.4-8.4Z" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" strokeWidth="1.5" />
                </svg>
              </button>
            </Tooltip>
            <RowActionsMenu
              actions={[
                {
                  icon: "delete",
                  label: copy.delete,
                  destructive: true,
                  disabled: !canWrite || deleteListMutation.isPending,
                  onSelect: () => setListPendingDelete(row.original)
                }
              ]}
            />
          </div>
        )
      })
    ],
    [canWrite, copy, deleteListMutation.isPending]
  );

  const tableColumnOrder = useMemo(() => persistedColumnOrder, [persistedColumnOrder]);

  // eslint-disable-next-line react-hooks/incompatible-library
  const listsTable = useReactTable({
    data: lists,
    columns,
    state: {
      columnVisibility,
      columnOrder: tableColumnOrder,
      sorting,
      columnSizing
    },
    onColumnVisibilityChange: setColumnVisibility,
    onColumnOrderChange: setColumnOrder,
    onSortingChange: setSorting,
    onColumnSizingChange: setColumnSizing,
    columnResizeMode: "onChange",
    enableColumnResizing: true,
    manualSorting: true,
    getCoreRowModel: getCoreRowModel()
  });

  function getEmptyText() {
    if (!listsQuery.data?.pages[0]?.totalCount) return copy.noLists;
    return hasActiveFilters ? copy.noMatchingLists : copy.noOpenLists;
  }

  return (
    <>
      <ListWithDetails>
        {/* Main list */}
        <ListSection>
          {/* Toolbar */}
          <ListPageToolbar
            columnVisibility={columnVisibility}
            configurableColumns={configurableColumns}
            configureListLabel={copy.configureList}
            filteredCount={listsQuery.data?.pages[0]?.filteredCount}
            formatCount={(visible, total) =>
              copy.listCountSummary
                .replace("{visible}", String(visible))
                .replace("{total}", String(total))
            }
            hasActiveFilters={hasActiveFilters}
            onClearFilters={clearFilterValues}
            onConfigureFilters={() => filterBarRef.current?.openConfigure()}
            totalCount={listsQuery.data?.pages[0]?.totalCount}
            visibleColumnsLabel={copy.visibleColumns}
            setColumnVisible={setColumnVisible}
            filterContent={
              <FilterBar
                ref={filterBarRef}
                configurableFilters={configurableFilters}
                disabled={listsQuery.isLoading}
                filterOrder={filterOrder}
                filterValues={filterValues}
                filterVisibility={filterVisibility}
                filters={slFilterDefs}
                onFilterChange={setFilterValue}
                setFilterOrder={setFilterOrder}
                setFilterVisible={setFilterVisible}
              />
            }
            primaryAction={
              <button
                className="inline-flex min-h-9 items-center rounded-md bg-[var(--color-accent)] px-4 text-sm font-semibold text-white transition hover:brightness-95 disabled:cursor-not-allowed disabled:opacity-60"
                disabled={!canWrite}
                type="button"
                onClick={() => setEditingList("new")}
              >
                {copy.newList}
              </button>
            }
          />
          {pinnedListId ? (
            <PinnedFilterBanner
              label={copy.pinnedFilterLabel}
              clearLabel={copy.clearPinnedFilter}
              onClear={() => {
                setPinnedListId(null);
                setSelectedListId(null);
                const url = new URL(window.location.href);
                url.searchParams.delete("selectedListId");
                url.searchParams.delete("pinnedId");
                window.history.replaceState(window.history.state, "", url.toString());
              }}
            />
          ) : null}

          <ListTable
            table={listsTable}
            columnDefs={listColumns}
            setColumnSorting={setColumnSorting}
            setColumnWidth={setColumnWidth}
            hasNextPage={listsQuery.hasNextPage}
            isEmpty={lists.length === 0}
            isError={listsQuery.isError}
            isFetchingNextPage={listsQuery.isFetchingNextPage}
            isInitialLoading={!isListConfigLoaded || listsQuery.isLoading || listsQuery.isPlaceholderData}
            loadMore={() => void listsQuery.fetchNextPage()}
            loadingLabel={copy.loadingLists}
            loadingMoreLabel={copy.loadingMoreLists}
            emptyState={<p className="px-4 py-10 text-sm text-[var(--color-text-muted)]">{getEmptyText()}</p>}
            errorState={<p className="px-4 py-10 text-sm text-[var(--color-error)]">{copy.loadError}</p>}
            onRowClick={(list) => openListDetails(list.id)}
            openRowId={panelList?.id ?? null}
            setColumnOrder={setColumnOrder}
          />
        </ListSection>

        {/* Detail panel */}
        {panelList ? (
          <DetailPanel
            closeLabel={copy.close}
            listKey="shopping-lists"
            mainAction={{
              label: copy.edit,
              disabled: !canWrite,
              onSelect: () => setEditingList(panelList)
            }}
            menuActions={[
              {
                icon: "delete",
                label: copy.delete,
                destructive: true,
                disabled: !canWrite || deleteListMutation.isPending,
                onSelect: () => setListPendingDelete(panelList)
              }
            ]}
            tabs={getShoppingListDetailTabs({
              copy,
              list: panelList,
              detail: detailQuery,
              canWrite,
              canConvert,
              selectedItemIds,
              onToggleItems: toggleItems,
              onConvert: openConvertDialog,
              onSaveInline: saveInline,
              onInlineLost: (reason) => addToast(copy.inlineLost.replace("{reason}", () => reason))
            })}
            state={panelStatus ? <ListStatusBadge copy={copy} status={panelStatus} /> : null}
            title={panelList.name}
            workspaceSlug={workspaceSlug}
            onClose={closeListDetails}
          />
        ) : null}
      </ListWithDetails>

      {editingList ? (
        <ShoppingListDialog
          key={editingList === "new" ? "new" : editingList.id}
          copy={copy}
          getErrorMessage={(error) => getErrorMsg(copy, error)}
          list={editingList === "new" ? null : editingList}
          workspaceSlug={workspaceSlug}
          onClose={() => setEditingList(null)}
          onSaved={(listId) => {
            setEditingList(null);
            addToast(editingList === "new" ? copy.createdToast : copy.updatedToast);
            reloadLists();
            if (editingList === "new") openListDetails(listId);
            void queryClient.invalidateQueries({ queryKey: ["shopping-list-detail", workspaceSlug, listId], exact: true });
          }}
        />
      ) : null}

      {/* Convert to order dialog */}
      <DialogShell
        ref={convertDialogRef}
        closeLabel={copy.close}
        description={copy.convertToOrderBody}
        title={copy.convertToOrderTitle}
        titleId="convert-dialog-title"
        widthClassName="w-[min(36rem,calc(100vw-3rem))]"
        onClose={closeConvertDialog}
      >
        {convertDialogOpen ? (
          <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
            <DialogBody className="grid gap-3">
              {/* Draft orders list */}
              {draftOrdersQuery.isLoading ? (
                <p className="text-sm text-[var(--color-text-muted)]">{copy.loadingParts}</p>
              ) : !draftOrdersQuery.data?.length ? (
                <p className="rounded-md border border-[var(--color-border)] bg-[var(--color-bg-subtle)] px-3 py-3 text-sm text-[var(--color-text-secondary)]">
                  {copy.noDraftOrders}
                </p>
              ) : (
                <div className="overflow-hidden rounded-md border border-[var(--color-border)]">
                  {draftOrdersQuery.data.map((order) => {
                    const isSelected = selectedOrderForConvert === order.id;
                    return (
                      <button
                        key={order.id}
                        className={`flex w-full items-center gap-3 border-b border-[var(--color-border)] px-3 py-2.5 text-left text-sm last:border-b-0 transition hover:bg-[var(--color-bg-hover)] ${isSelected ? "bg-[var(--color-accent-soft)]" : "bg-[var(--color-bg-elevated)]"}`}
                        type="button"
                        onClick={() => setSelectedOrderForConvert(order.id)}
                      >
                        <span className={`flex h-4 w-4 shrink-0 items-center justify-center rounded-full border-2 ${isSelected ? "border-[var(--color-accent)] bg-[var(--color-accent)]" : "border-[var(--color-border-strong)]"}`}>
                          {isSelected ? (
                            <span className="block h-1.5 w-1.5 rounded-full bg-[var(--color-bg-elevated)]" />
                          ) : null}
                        </span>
                        <span className="flex-1 font-medium text-[var(--color-text-primary)]">
                          {order.supplierName}
                          {order.orderNumber ? (
                            <span className="ml-1.5 text-[var(--color-text-muted)]">#{order.orderNumber}</span>
                          ) : null}
                        </span>
                        <span className="text-[var(--color-text-muted)]">
                          {order.itemCount} {order.itemCount === 1 ? copy.items : copy.itemsPlural}
                        </span>
                      </button>
                    );
                  })}
                </div>
              )}

              {convertFormErrors.order ? (
                <p className="text-xs text-[var(--color-error)]">{convertFormErrors.order}</p>
              ) : null}

              <div className="flex items-center gap-1.5 text-sm text-[var(--color-text-muted)]">
                <span>{selectedItemIds.size} {selectedItemIds.size === 1 ? copy.items : copy.itemsPlural} {copy.selectedItems}</span>
                {convertFormErrors.items ? (
                  <span className="text-[var(--color-error)]">— {convertFormErrors.items}</span>
                ) : null}
              </div>
            </DialogBody>
            <DialogFooter className="items-center justify-between gap-3">
              <DialogSecondaryButton onClick={openCreatePOFromConvert}>
                {copy.newOrder}
              </DialogSecondaryButton>
              <div className="flex gap-3">
                <DialogSecondaryButton onClick={closeConvertDialog}>
                  {copy.cancel}
                </DialogSecondaryButton>
                <DialogPrimaryButton
                  disabled={convertMutation.isPending || !selectedOrderForConvert}
                  type="button"
                  onClick={handleConvertSubmit}
                >
                  {copy.addToOrder}
                </DialogPrimaryButton>
              </div>
            </DialogFooter>
            {convertFormErrors.submit ? <ErrorBubble>{convertFormErrors.submit}</ErrorBubble> : null}
          </div>
        ) : null}
      </DialogShell>

      {/* Create PO dialog (opened from convert flow) */}
      <CreatePurchaseOrderDialog
        dialogRef={createPODialogRef}
        isOpen={createPODialogOpen}
        workspaceSlug={workspaceSlug}
        primaryCurrency={primaryCurrency}
        workspaceDefaultPriceEntryMode={workspaceDefaultPriceEntryMode}
        workspaceDefaultTaxRate={workspaceDefaultTaxRate}
        copy={{
          title: copy.newOrderTitle,
          supplier: copy.supplier,
          chooseSupplier: copy.chooseSupplier,
          noSuppliers: copy.noSuppliers,
          loadingSuppliers: copy.loadingSuppliers,
          orderNumber: copy.orderNumber,
          orderNumberPlaceholder: copy.orderNumberPlaceholder,
          platform: "Platform",
          platformPlaceholder: "e.g. Allegro, AliExpress; empty when bought directly",
          notes: copy.notes,
          notesPlaceholder: copy.notesPlaceholder,
          createOrder: copy.createOrder,
          cancel: copy.cancel,
          close: copy.close,
          supplierRequired: copy.supplierRequired,
          permissionDenied: copy.permissionDenied,
          requestFailed: copy.requestFailed,
          invalidInput: copy.invalidInput,
          orderNumberTaken: copy.orderNumberTaken,
          currency: "Currency",
          chooseCurrency: "— none —",
          taxRate: "Tax rate (%)",
          taxRatePlaceholder: "0",
          taxRateHelp: "Applied to all items unless overridden per item",
          priceEntryMode: "Price entry mode",
          priceEntryModeNet: "Net",
          priceEntryModeGross: "Gross",
        }}
        onClose={closeCreatePODialog}
        onSuccess={handleCreatePOSuccessFromConvert}
      />

      {/* Delete list confirmation */}
      <DeleteConfirmationDialog
        body={copy.deleteConfirmationBody}
        cancelLabel={copy.cancelDelete}
        closeLabel={copy.close}
        confirmLabel={copy.confirmDelete}
        deleteLabel={copy.deleteList}
        isPending={deleteListMutation.isPending}
        itemName={listPendingDelete?.name ?? ""}
        open={Boolean(listPendingDelete)}
        onCancel={() => setListPendingDelete(null)}
        onConfirm={() => {
          if (listPendingDelete) {
            deleteListMutation.mutate({ workspaceSlug, listId: listPendingDelete.id });
          }
        }}
      />

      <ToastNotice
        messages={toastMessages}
        onDismiss={(id) => setToastMessages((msgs) => msgs.filter((m) => m.id !== id))}
      />
    </>
  );
}

function ListStatusBadge({ copy, status }: { copy: Copy; status: ShoppingListStatus }) {
  return status === "ordered" ? (
    // The colours of its items' "On order".
    <span className="rounded-full bg-[var(--color-success-soft)] px-2 py-0.5 text-xs font-medium text-[var(--color-success)]">
      {copy.statusOrdered}
    </span>
  ) : (
    <span className="rounded-full bg-[var(--color-bg-muted)] px-2 py-0.5 text-xs font-medium text-[var(--color-text-secondary)]">
      {copy.statusOpen}
    </span>
  );
}

function getErrorMsg(copy: Copy, error: string) {
  if (error === "workspace-permission-denied") return copy.permissionDenied;
  if (error === "database-unavailable") return copy.requestFailed;
  if (error === "fractional-quantity-not-allowed") return copy.fractionalQuantityNotAllowed;
  return copy.invalidInput;
}
