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
  addShoppingListItemForWorkspace,
  convertShoppingListToOrderForWorkspace,
  createShoppingListForWorkspace,
  deleteShoppingListForWorkspace,
  getShoppingListDetailForWorkspace,
  getShoppingListsForWorkspace,
  removeShoppingListItemForWorkspace,
  updateShoppingListForWorkspace,
  updateShoppingListItemForWorkspace
} from "@/server/shopping-lists/shoppingListActions";
import { getDraftPurchaseOrdersForWorkspace } from "@/server/purchase-orders/purchaseOrderActions";
import type { DraftPurchaseOrderOption } from "@/server/purchase-orders/purchaseOrderMutations";
import type {
  ShoppingListDetail,
  ShoppingListItem,
  ShoppingListSummary
} from "@/server/shopping-lists/shoppingListMutations";
import type { ShoppingListSortBy } from "@/server/shopping-lists/shoppingListMutations";
import type { ListPage } from "@/server/pagination";
import { PartPickerCombobox } from "@/app/part-picker-combobox";
import type { PartLifecycleCopy } from "@/app/part-lifecycle-badge";
import {
  closeDialog,
  DeleteConfirmationDialog,
  DialogActions,
  DialogBody,
  DialogFooter,
  DialogPrimaryButton,
  DialogSecondaryButton,
  DialogShell,
  ErrorBubble,
  getFieldInputClassName,
  LabelWithError,
  openDialog,
  submitForm
} from "@/app/dialog-shell";
import { getNextToastId, ToastNotice, type ToastMessage } from "@/app/toast-notice";
import {
  useListTableConfiguration,
  type ListColumnDefinition
} from "@/app/list-table-config";
import { ListPageToolbar } from "@/app/list-page-toolbar";
import { ListTable } from "@/app/list-table";
import { EmptyCell } from "@/app/list-table-cell";
import { DetailPanel, ListSection, ListWithDetails } from "@/app/detail-panel";
import { getShoppingListDetailTabs } from "@/app/shopping-list-detail-tabs";
import { writeSelectedRecordParam } from "@/app/selected-record-url";
import { CreatePurchaseOrderDialog } from "@/app/create-purchase-order-dialog";
import { MultiAddToSLDialog, type MultiAddToSLCopy } from "@/app/multi-add-to-sl-dialog";
import { PinnedFilterBanner } from "@/app/pinned-filter-banner";
import { DateDisplay } from "@/app/date-display";


type Copy = PartLifecycleCopy & {
  newList: string;
  newListTitle: string;
  editListTitle: string;
  name: string;
  description: string;
  namePlaceholder: string;
  descriptionPlaceholder: string;
  createList: string;
  saveChanges: string;
  edit: string;
  delete: string;
  close: string;
  cancel: string;
  cancelDelete: string;
  confirmDelete: string;
  deleteConfirmationBody: string;
  deleteList: string;
  noLists: string;
  pinnedFilterLabel: string;
  clearPinnedFilter: string;
  loadError: string;
  loadingLists: string;
  loadingMoreLists: string;
  items: string;
  itemsPlural: string;
  listItems: string;
  detailsTab: string;
  loadingDetails: string;
  addItem: string;
  editItem: string;
  removeItem: string;
  removeItemConfirmBody: string;
  part: string;
  quantity: string;
  noItems: string;
  searchParts: string;
  searchPartsPlaceholder: string;
  loadingParts: string;
  noMatchingParts: string;
  orderedBadge: string;
  alreadyOnOrder: string;
  estimate: string;
  estimatedTotal: string;
  linesWithoutPrice: string;
  oldExchangeRate: string;
  cheaperAt: string;
  priceFrom: string;
  convertToOrder: string;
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
  created: string;
  createdBy: string;
  createdToast: string;
  updatedToast: string;
  deletedToast: string;
  itemAddedToast: string;
  itemUpdatedToast: string;
  itemRemovedToast: string;
  convertedToast: string;
  nameRequired: string;
  quantityRequired: string;
  partRequired: string;
  supplierRequired: string;
  invalidInput: string;
  fractionalQuantityNotAllowed: string;
  orderNumberTaken: string;
  permissionDenied: string;
  requestFailed: string;
  configureList: string;
  configureListTitle: string;
  configureListBody: string;
  visibleColumns: string;
  moveUp: string;
  moveDown: string;
  columnWidthPx: string;
  sortingLabel: string;
  clearSorting: string;
  resetListConfiguration: string;
  listCountSummary: string;
  searchLists: string;
  filterCreatedAt: string;
  multiAdd: MultiAddToSLCopy;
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
  const [listDialogMode, setListDialogMode] = useState<"create" | "edit" | null>(null);
  const [editingList, setEditingList] = useState<ShownList | null>(null);
  const [listPendingDelete, setListPendingDelete] = useState<ShownList | null>(null);
  const [itemDialogMode, setItemDialogMode] = useState<"create" | "edit" | null>(null);
  const [editingItem, setEditingItem] = useState<ShoppingListItem | null>(null);
  const [itemPendingRemove, setItemPendingRemove] = useState<ShoppingListItem | null>(null);
  const [convertDialogOpen, setConvertDialogOpen] = useState(false);
  const [selectedOrderForConvert, setSelectedOrderForConvert] = useState<string | null>(null);
  const [createPODialogOpen, setCreatePODialogOpen] = useState(false);
  const [selectedItemIds, setSelectedItemIds] = useState<Set<string>>(new Set());
  const [partSearchQuery, setPartSearchQuery] = useState("");
  const [selectedPartId, setSelectedPartId] = useState<string | null>(null);
  const [listFormErrors, setListFormErrors] = useState<Record<string, string>>({});
  const [itemFormErrors, setItemFormErrors] = useState<Record<string, string>>({});
  const [convertFormErrors, setConvertFormErrors] = useState<Record<string, string>>({});
  const [dialogFormKey, setDialogFormKey] = useState(0);
  const [multiAddSLOpen, setMultiAddSLOpen] = useState(false);
  const [toastMessages, setToastMessages] = useState<ToastMessage[]>([]);
  const filterBarRef = useRef<FilterBarHandle>(null);
  const nextToastIdRef = useRef(0);
  const listDialogRef = useRef<HTMLDialogElement>(null);
  const itemDialogRef = useRef<HTMLDialogElement>(null);
  const convertDialogRef = useRef<HTMLDialogElement>(null);
  const createPODialogRef = useRef<HTMLDialogElement>(null);

  // --- Column configuration ---

  const listColumns = useMemo<ListColumnDefinition[]>(
    () => [
      { id: "name", label: copy.name, group: "base", defaultWidth: 240, minWidth: 120, sortable: true },
      { id: "description", label: copy.description, group: "base", defaultWidth: 320, minWidth: 96 },
      { id: "itemCount", label: copy.items, group: "base", defaultWidth: 100, minWidth: 64, sortable: true, align: "right" as const },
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
        id: "createdAt",
        label: copy.filterCreatedAt,
        type: "date-range",
        urlParam: "createdAt",
        defaultVisible: true
      }
    ],
    [copy.searchLists, copy.filterCreatedAt]
  );

  const { filterValues, setFilterValue, clearFilterValues, hasActiveFilters } =
    useFilterUrlState(slFilterDefs);

  const { filterVisibility, filterOrder, configurableFilters, setFilterVisible, setFilterOrder } =
    useListFilterConfiguration({
      storageKey: `oso:filter-config:shopping-lists:${workspaceSlug}`,
      filters: slFilterDefs
    });

  const debouncedSearch = useDebouncedValue(filterValues.search ?? "", 300);

  // --- Lists data ---

  const activeSorting = sorting[0] ?? null;

  const listsQuery = useListPages({
    queryKey: ["shopping-lists", workspaceSlug, { sorting, pinnedListId, search: debouncedSearch, createdAt: filterValues.createdAt }],
    enabled: isListConfigLoaded,
    serverPage: initialPage,
    isPlainList: sorting.length === 0 && !pinnedListId && !debouncedSearch && !filterValues.createdAt,
    readPage: async (cursor) => {
      const result = await getShoppingListsForWorkspace({
        workspaceSlug,
        cursor,
        sortBy: (activeSorting?.id ?? null) as ShoppingListSortBy | null,
        sortDirection: activeSorting ? (activeSorting.desc ? "desc" : "asc") : null,
        pinnedId: pinnedListId,
        searchQuery: debouncedSearch || null,
        createdAtFilter: filterValues.createdAt || null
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

  // --- Mutations ---

  const createListMutation = useMutation({
    mutationFn: createShoppingListForWorkspace,
    onSuccess: (result) => {
      if (!result.ok) { setListFormErrors({ submit: getErrorMsg(copy, result.error) }); return; }
      closeListDialog();
      addToast(copy.createdToast);
      reloadLists();
    }
  });

  const updateListMutation = useMutation({
    mutationFn: updateShoppingListForWorkspace,
    onSuccess: (result) => {
      if (!result.ok) { setListFormErrors({ submit: getErrorMsg(copy, result.error) }); return; }
      closeListDialog();
      addToast(copy.updatedToast);
      reloadLists();
      // The panel names the list from its details when it is not on the loaded part of the page.
      void refetchDetail();
    }
  });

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

  const addItemMutation = useMutation({
    mutationFn: addShoppingListItemForWorkspace,
    onSuccess: (result) => {
      if (!result.ok) { setItemFormErrors({ submit: getErrorMsg(copy, result.error) }); return; }
      closeItemDialog();
      addToast(copy.itemAddedToast);
      void refetchDetail();
      reloadLists();
    }
  });

  const updateItemMutation = useMutation({
    mutationFn: updateShoppingListItemForWorkspace,
    onSuccess: (result) => {
      if (!result.ok) { setItemFormErrors({ submit: getErrorMsg(copy, result.error) }); return; }
      closeItemDialog();
      addToast(copy.itemUpdatedToast);
      void refetchDetail();
    }
  });

  const removeItemMutation = useMutation({
    mutationFn: removeShoppingListItemForWorkspace,
    onSuccess: (result) => {
      if (!result.ok) { addToast(getErrorMsg(copy, result.error)); return; }
      setItemPendingRemove(null);
      addToast(copy.itemRemovedToast);
      void refetchDetail();
      reloadLists();
    }
  });

  const convertMutation = useMutation({
    mutationFn: convertShoppingListToOrderForWorkspace,
    onSuccess: (result) => {
      if (!result.ok) { setConvertFormErrors({ submit: getErrorMsg(copy, result.error) }); return; }
      closeConvertDialog();
      setSelectedItemIds(new Set());
      addToast(copy.addedToOrderToast);
      void refetchDetail();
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

  function openListDetails(list: ShoppingListSummary) {
    setSelectedListId(list.id);
    setSelectedItemIds(new Set());
    writeSelectedRecordParam("selectedListId", list.id);
  }

  function closeListDetails() {
    setSelectedListId(null);
    setSelectedItemIds(new Set());
    writeSelectedRecordParam("selectedListId", null);
  }

  const selectedList = selectedListId
    ? (lists.find((l) => l.id === selectedListId) ?? null)
    : null;
  // Fall back to the independently fetched detail so the panel can render a
  // selected list that is not on the loaded list page (e.g. page refresh).
  const panelList =
    selectedList ?? listDetail ?? null;

  // --- Dialog helpers ---

  function openCreateListDialog() {
    setEditingList(null);
    setListDialogMode("create");
    setListFormErrors({});
    setDialogFormKey((k) => k + 1);
    window.requestAnimationFrame(() => openDialog(listDialogRef.current));
  }

  function openEditListDialog(list: ShownList) {
    setEditingList(list);
    setListDialogMode("edit");
    setListFormErrors({});
    setDialogFormKey((k) => k + 1);
    window.requestAnimationFrame(() => openDialog(listDialogRef.current));
  }

  function closeListDialog() {
    closeDialog(listDialogRef.current);
    setListDialogMode(null);
    setEditingList(null);
    setListFormErrors({});
  }

  function openCreateItemDialog() {
    setEditingItem(null);
    setItemDialogMode("create");
    setItemFormErrors({});
    setSelectedPartId(null);
    setPartSearchQuery("");
    setDialogFormKey((k) => k + 1);
    window.requestAnimationFrame(() => openDialog(itemDialogRef.current));
  }

  function openEditItemDialog(item: ShoppingListItem) {
    setEditingItem(item);
    setItemDialogMode("edit");
    setItemFormErrors({});
    setSelectedPartId(item.partId);
    setPartSearchQuery("");
    setDialogFormKey((k) => k + 1);
    window.requestAnimationFrame(() => openDialog(itemDialogRef.current));
  }

  function closeItemDialog() {
    closeDialog(itemDialogRef.current);
    setItemDialogMode(null);
    setEditingItem(null);
    setItemFormErrors({});
    setSelectedPartId(null);
    setPartSearchQuery("");
  }

  function openConvertDialog() {
    setConvertFormErrors({});
    setSelectedOrderForConvert(null);
    setConvertDialogOpen(true);
    setDialogFormKey((k) => k + 1);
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

  function handleListSubmit(formData: FormData) {
    const name = getString(formData, "name");
    if (!name) { setListFormErrors({ name: copy.nameRequired }); return; }

    if (listDialogMode === "create") {
      createListMutation.mutate({ workspaceSlug, name, description: getString(formData, "description") || null });
    } else if (editingList) {
      updateListMutation.mutate({ workspaceSlug, listId: editingList.id, name, description: getString(formData, "description") || null });
    }
  }

  function handleItemSubmit(formData: FormData) {
    const quantity = getString(formData, "quantity");
    const partId = selectedPartId ?? (editingItem?.partId ?? null);

    if (!partId && itemDialogMode === "create") {
      setItemFormErrors({ part: copy.partRequired });
      return;
    }
    if (!quantity) {
      setItemFormErrors({ quantity: copy.quantityRequired });
      return;
    }

    if (itemDialogMode === "create" && selectedListId && partId) {
      addItemMutation.mutate({
        workspaceSlug,
        listId: selectedListId,
        partId,
        quantity,
        description: getString(formData, "description") || null
      });
    } else if (editingItem && selectedListId) {
      updateItemMutation.mutate({
        workspaceSlug,
        listId: selectedListId,
        itemId: editingItem.id,
        quantity,
        description: getString(formData, "description") || null
      });
    }
  }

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
    setSelectedItemIds((prev) => {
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
        cell: ({ getValue }) => {
          const v = getValue();
          return v
            ? <span className="text-[var(--color-text-secondary)]">{v}</span>
            : <EmptyCell />;
        }
      }),
      columnHelper.accessor("itemCount", {
        header: copy.items,
        size: 100,
        minSize: 64,
        cell: ({ getValue }) => (
          <span className="block text-right text-[var(--color-text-secondary)]">{getValue()}</span>
        )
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
                className="min-h-8 rounded-md border border-[var(--color-border-strong)] bg-[var(--color-bg-elevated)] px-2.5 py-1 text-sm font-medium text-[var(--color-text-secondary)] transition hover:border-[var(--color-border-hover)] hover:bg-[var(--color-bg-subtle)] focus:outline-none focus:ring-2 focus:ring-[var(--color-ring-strong)] focus:ring-offset-2 disabled:cursor-not-allowed disabled:bg-[var(--color-bg-subtle)] disabled:text-[var(--color-text-placeholder)]"
                disabled={!canWrite}
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  openEditListDialog(row.original);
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

  const isMutating =
    createListMutation.isPending ||
    updateListMutation.isPending ||
    addItemMutation.isPending ||
    updateItemMutation.isPending ||
    convertMutation.isPending;

  const items = useMemo(
    () => listDetail?.items ?? [],
    [listDetail]
  );
  const existingParts = useMemo(
    () => new Map(items.map((item) => [item.partId, item.quantity])),
    [items]
  );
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
                onClick={openCreateListDialog}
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
            emptyState={<p className="px-4 py-10 text-sm text-[var(--color-text-muted)]">{copy.noLists}</p>}
            errorState={<p className="px-4 py-10 text-sm text-[var(--color-error)]">{copy.loadError}</p>}
            onRowClick={openListDetails}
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
              onSelect: () => openEditListDialog(panelList)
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
            subtitle={panelList.description ?? undefined}
            tabs={getShoppingListDetailTabs({
              copy,
              list: panelList,
              detail: detailQuery,
              canWrite,
              canConvert,
              isRemovingItem: removeItemMutation.isPending,
              selectedItemIds,
              onToggleItems: toggleItems,
              onConvert: openConvertDialog,
              onAddItem: openCreateItemDialog,
              onAddMultiple: () => setMultiAddSLOpen(true),
              onEditItem: openEditItemDialog,
              onRemoveItem: setItemPendingRemove
            })}
            title={panelList.name}
            workspaceSlug={workspaceSlug}
            onClose={closeListDetails}
          />
        ) : null}
      </ListWithDetails>

      {/* Add/edit list dialog */}
      <DialogShell
        ref={listDialogRef}
        closeLabel={copy.close}
        title={listDialogMode === "create" ? copy.newListTitle : copy.editListTitle}
        titleId="list-dialog-title"
        widthClassName="w-[min(32rem,calc(100vw-3rem))]"
        onClose={closeListDialog}
      >
        {listDialogMode ? (
          <form key={dialogFormKey} onSubmit={submitForm(handleListSubmit)} className="flex min-h-0 flex-1 flex-col overflow-hidden">
            <DialogBody className="grid gap-4">
              <div className="grid gap-2">
                <LabelWithError error={listFormErrors.name} htmlFor="list-name">
                  {copy.name}
                </LabelWithError>
                <input
                  className={getFieldInputClassName(
                    "min-h-10 rounded-md border border-[var(--color-border-strong)] bg-[var(--color-bg-elevated)] px-3 py-1.5 text-sm text-[var(--color-text-primary)] outline-none transition hover:border-[var(--color-border-hover)] focus:border-[var(--color-border-hover)] focus:ring-2 focus:ring-[var(--color-ring)]",
                    Boolean(listFormErrors.name)
                  )}
                  defaultValue={editingList?.name ?? ""}
                  id="list-name"
                  name="name"
                  placeholder={copy.namePlaceholder}
                />
              </div>
              <div className="grid gap-2">
                <label className="text-sm font-medium text-[var(--color-text-secondary)]" htmlFor="list-description">
                  {copy.description}
                </label>
                <textarea
                  className="rounded-md border border-[var(--color-border-strong)] bg-[var(--color-bg-elevated)] px-3 py-1.5 text-sm text-[var(--color-text-primary)] outline-none transition hover:border-[var(--color-border-hover)] focus:border-[var(--color-border-hover)] focus:ring-2 focus:ring-[var(--color-ring)] resize-none"
                  defaultValue={editingList?.description ?? ""}
                  id="list-description"
                  name="description"
                  placeholder={copy.descriptionPlaceholder}
                  rows={3}
                />
              </div>
            </DialogBody>
            <DialogActions
              actionLabel={listDialogMode === "create" ? copy.createList : copy.saveChanges}
              disabled={isMutating}
              error={listFormErrors.submit}
            />
          </form>
        ) : null}
      </DialogShell>

      {/* Add/edit item dialog */}
      <DialogShell
        ref={itemDialogRef}
        closeLabel={copy.close}
        title={itemDialogMode === "create" ? copy.addItem : copy.editItem}
        titleId="item-dialog-title"
        widthClassName="w-[min(36rem,calc(100vw-3rem))]"
        onClose={closeItemDialog}
      >
        {itemDialogMode ? (
          <form key={dialogFormKey} onSubmit={submitForm(handleItemSubmit)} className="flex min-h-0 flex-1 flex-col overflow-hidden">
            <DialogBody className="grid gap-4">
              {itemDialogMode === "create" ? (
                <div className="grid gap-2">
                  <LabelWithError error={itemFormErrors.part}>
                    {copy.part}
                  </LabelWithError>
                  <PartPickerCombobox
                    workspaceSlug={workspaceSlug}
                    inputValue={partSearchQuery}
                    selectedPartId={selectedPartId}
                    placeholder={copy.searchPartsPlaceholder}
                    loadingLabel={copy.loadingParts}
                    noMatchesLabel={copy.noMatchingParts}
                    onInputChange={(q) => {
                      setPartSearchQuery(q);
                      setSelectedPartId(null);
                    }}
                    onSelect={(part) => {
                      setSelectedPartId(part.id);
                      setPartSearchQuery(`${part.catalogNumber} — ${part.manufacturerName}`);
                    }}
                  />
                </div>
              ) : (
                <div className="grid gap-1">
                  <p className="text-sm font-medium text-[var(--color-text-secondary)]">{copy.part}</p>
                  <p className="text-sm text-[var(--color-text-primary)]">
                    {editingItem?.partCatalogNumber} — {editingItem?.manufacturerName}
                  </p>
                </div>
              )}
              <div className="grid gap-2">
                <LabelWithError error={itemFormErrors.quantity} htmlFor="item-quantity">
                  {copy.quantity}
                </LabelWithError>
                <input
                  className={getFieldInputClassName(
                    "min-h-10 rounded-md border border-[var(--color-border-strong)] bg-[var(--color-bg-elevated)] px-3 py-1.5 text-sm text-[var(--color-text-primary)] outline-none transition hover:border-[var(--color-border-hover)] focus:border-[var(--color-border-hover)] focus:ring-2 focus:ring-[var(--color-ring)]",
                    Boolean(itemFormErrors.quantity)
                  )}
                  defaultValue={editingItem?.quantity ?? ""}
                  id="item-quantity"
                  inputMode="decimal"
                  name="quantity"
                  placeholder="1"
                  type="text"
                />
              </div>
              <div className="grid gap-2">
                <label className="text-sm font-medium text-[var(--color-text-secondary)]" htmlFor="item-description">
                  {copy.description}
                </label>
                <textarea
                  className="rounded-md border border-[var(--color-border-strong)] bg-[var(--color-bg-elevated)] px-3 py-1.5 text-sm text-[var(--color-text-primary)] outline-none transition hover:border-[var(--color-border-hover)] focus:border-[var(--color-border-hover)] focus:ring-2 focus:ring-[var(--color-ring)] resize-none"
                  defaultValue={editingItem?.description ?? ""}
                  id="item-description"
                  name="description"
                  rows={3}
                />
              </div>
            </DialogBody>
            <DialogActions
              actionLabel={itemDialogMode === "create" ? copy.addItem : copy.saveChanges}
              disabled={isMutating}
              error={itemFormErrors.submit}
            />
          </form>
        ) : null}
      </DialogShell>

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
                        className={`flex w-full items-center gap-3 border-b border-[var(--color-border)] px-3 py-2.5 text-left text-sm last:border-b-0 transition hover:bg-[var(--color-bg-subtle)] ${isSelected ? "bg-[var(--color-accent-soft)]" : "bg-[var(--color-bg-elevated)]"}`}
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
                  disabled={isMutating || !selectedOrderForConvert}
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

      {/* Remove item confirmation */}
      <DeleteConfirmationDialog
        body={copy.removeItemConfirmBody}
        cancelLabel={copy.cancelDelete}
        closeLabel={copy.close}
        confirmLabel={copy.confirmDelete}
        deleteLabel={copy.removeItem}
        isPending={removeItemMutation.isPending}
        itemName={itemPendingRemove?.partCatalogNumber ?? ""}
        open={Boolean(itemPendingRemove)}
        onCancel={() => setItemPendingRemove(null)}
        onConfirm={() => {
          if (itemPendingRemove && selectedListId) {
            removeItemMutation.mutate({
              workspaceSlug,
              listId: selectedListId,
              itemId: itemPendingRemove.id
            });
          }
        }}
      />

      {selectedListId ? (
        <MultiAddToSLDialog
          workspaceSlug={workspaceSlug}
          listId={selectedListId}
          existingParts={existingParts}
          open={multiAddSLOpen}
          copy={copy.multiAdd}
          onClose={() => setMultiAddSLOpen(false)}
          onSuccess={() => {
            void queryClient.invalidateQueries({ queryKey: ["shopping-list-detail", workspaceSlug, selectedListId] });
            void queryClient.invalidateQueries({ queryKey: ["shopping-lists", workspaceSlug] });
            addToast(copy.itemAddedToast);
          }}
        />
      ) : null}

      <ToastNotice
        messages={toastMessages}
        onDismiss={(id) => setToastMessages((msgs) => msgs.filter((m) => m.id !== id))}
      />
    </>
  );
}

function getString(formData: FormData, name: string) {
  const v = formData.get(name);
  return typeof v === "string" ? v.trim() : "";
}

function getErrorMsg(copy: Copy, error: string) {
  if (error === "workspace-permission-denied") return copy.permissionDenied;
  if (error === "database-unavailable") return copy.requestFailed;
  if (error === "fractional-quantity-not-allowed") return copy.fractionalQuantityNotAllowed;
  return copy.invalidInput;
}
