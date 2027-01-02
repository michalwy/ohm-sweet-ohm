"use client";

import { useMemo, useRef, useState } from "react";
import { StockConditionSelect } from "@/app/stock-condition-select";
import { Tooltip } from "@/app/floating";
import { RowActionsMenu, type RowAction } from "@/app/row-actions-menu";
import { FilterBar } from "@/app/list-filter-bar";
import type { FilterBarHandle } from "@/app/list-filter-bar";
import type { FilterDefinition } from "@/app/list-filter-config";
import { useListFilterConfiguration } from "@/app/list-filter-config";
import { useFilterUrlState } from "@/app/use-filter-url-state";
import { isAmongRecords, NO_VALUE_CHOICE } from "@/app/filter-values";
import { NoMatchesState } from "@/app/no-matches-state";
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
  addAdditionalCostForWorkspace,
  deleteAdditionalCostForWorkspace,
  deletePurchaseOrderForWorkspace,
  getPurchaseOrderDetailForWorkspace,
  getPurchaseOrdersForWorkspace,
  markOrderedForWorkspace,
  receiveItemsForWorkspace,
  revertOrderToDraftForWorkspace,
  closeOrderForWorkspace,
  cancelOrderForWorkspace,
  getExchangeRateForWorkspace,
  saveManualExchangeRateForWorkspace,
  searchSupplierOrganizationsForWorkspace,
  savePurchaseOrderForWorkspace,
  updatePurchaseOrderForWorkspace
} from "@/server/purchase-orders/purchaseOrderActions";
import { CURRENCIES } from "@/app/currencies";
import {
  formatOrderAmount,
  getPurchaseOrderDetailTabs,
  type PurchaseOrderDetailTabsCopy
} from "@/app/purchase-order-detail-tabs";
import { InnerList, type InnerListColumn } from "@/app/inner-list";
import { sortableNumber } from "@/app/inner-list-layout";
import { orderEquipmentCopy } from "@/app/order-equipment-copy";
import { ParcelLink } from "@/app/parcel-link";
import type { SaveParcels } from "@/app/purchase-order-parcels";
import { describeOrderProblem } from "@/app/purchase-order-problems";
import { PurchaseOrderDialog, type PurchaseOrderDialogCopy } from "@/app/purchase-order-dialog";
import { ReceiveEquipmentFields } from "@/app/purchase-order-receive-equipment";
import { PurchaseOrderAddEquipmentDialog } from "@/app/purchase-order-add-equipment-dialog";
import { PurchaseOrderReturnDialog, type PurchaseOrderReturnCopy } from "@/app/purchase-order-return-dialog";
import { describeRefusal } from "@/app/purchase-order-undo-dialog";
import { SupplierPickerCombobox } from "@/app/supplier-picker-combobox";
import { usePurchaseOrderPlatforms } from "@/app/purchase-order-platform-input";
import { usePurchaseOrderInlineSave } from "@/app/use-purchase-order-inline-save";
import type {
  PurchaseOrderAdditionalCost,
  PurchaseOrderDetail,
  PurchaseOrderItem,
  PurchaseOrderStatusValue,
  PurchaseOrderSummary
} from "@/server/purchase-orders/purchaseOrderMutations";
import type { PurchaseOrderSortBy } from "@/server/purchase-orders/purchaseOrderMutations";
import type { ListPage } from "@/server/pagination";
import {
  closeDialog,
  DeleteConfirmationDialog,
  DialogActions,
  DialogBody,
  DialogShell,
  getFieldInputClassName,
  LabelWithError,
  openDialog,
  submitForm
} from "@/app/dialog-shell";
import { getNextToastId, ToastNotice, type ToastMessage } from "@/app/toast-notice";
import type { StorageLocationListItem } from "@/server/inventory/locationMutations";
import { buildTree } from "@/app/tree-picker-utils";
import { LocationTreeSelect } from "@/app/location-tree-select";
import {
  useListTableConfiguration,
  type ListColumnDefinition
} from "@/app/list-table-config";
import { ListPageToolbar } from "@/app/list-page-toolbar";
import { ListTable } from "@/app/list-table";
import {
  DetailPanel,
  ListSection,
  ListWithDetails,
  type DetailPanelAction
} from "@/app/detail-panel";
import { writeSelectedRecordParam } from "@/app/selected-record-url";
import { EmptyCell } from "@/app/list-table-cell";
import { DateDisplay } from "@/app/date-display";
import { PinnedFilterBanner } from "@/app/pinned-filter-banner";
import { RECEIVED_CONDITION, type StockCondition } from "@/lib/stockConditions";
import { resolvePreselectedLocationId } from "@/lib/defaultLocation";
import {
  getReplacedRecord,
  getReturnableRecords,
  readReceivedEquipment,
  startReceivedEquipment,
  type ReceivedEquipmentTexts
} from "@/lib/orderEquipment";
import {
  additionalCostToSave,
  effectiveTaxRate,
  oppositeAmount,
  overDeliveredQuantity
} from "@/lib/purchaseOrderAmounts";
import { readFilterChoices } from "@/lib/filterChoices";
import { browserTimeZone, fromOrderDateFieldValue, orderDateFieldDay, toOrderDateFieldValue } from "@/lib/orderDateField";

/** Totals (lines, costs, orders) with 2 decimals; unit prices use formatUnitAmount (2 to 4, #414). */
function roundDisplay(n: number): string {
  return n.toFixed(2);
}

type Copy = PurchaseOrderDetailTabsCopy & PurchaseOrderDialogCopy & {
  /** `{count}` is filled in. */
  parcelCount: string;
  parcelSavedToast: string;
  parcelRemovedToast: string;
  newOrder: string;
  newOrderTitle: string;
  editOrder: string;
  chooseSupplier: string;
  noSuppliers: string;
  loadingSuppliers: string;
  orderNumberPlaceholder: string;
  notesPlaceholder: string;
  createOrder: string;
  edit: string;
  delete: string;
  close: string;
  cancel: string;
  cancelDelete: string;
  confirmDelete: string;
  deleteConfirmationBody: string;
  deleteOrder: string;
  noOrders: string;
  pinnedFilterLabel: string;
  clearPinnedFilter: string;
  loadError: string;
  loadingOrders: string;
  loadingMoreOrders: string;
  status: string;
  statusDraft: string;
  statusOrdered: string;
  statusReceived: string;
  statusClosed: string;
  statusCancelled: string;
  markOrdered: string;
  markOrderedConfirmTitle: string;
  markOrderedConfirmBody: string;
  confirm: string;
  receiveItems: string;
  receiveItemsTitle: string;
  receiveItemsBody: string;
  itemsPlural: string;
  ordered: string;
  remaining: string;
  receivedQty: string;
  condition: string;
  location: string;
  chooseLocation: string;
  noLocations: string;
  searchLocations: string;
  noMatchingLocations: string;
  expandLocation: string;
  collapseLocation: string;
  chooseCurrency: string;
  taxRatePlaceholder: string;
  searchParts: string;
  revertToDraft: string;
  revertToDraftConfirmTitle: string;
  revertToDraftConfirmBody: string;
  revertedToast: string;
  closeOrder: string;
  closeOrderConfirmTitle: string;
  closeOrderConfirmBody: string;
  closedToast: string;
  cancelOrder: string;
  cancelOrderConfirmTitle: string;
  cancelOrderConfirmBody: string;
  cancelledToast: string;
  overDeliveryWarning: string;
  overDeliveryToast: string;
  createdToast: string;
  updatedToast: string;
  deletedToast: string;
  orderedToast: string;
  itemUpdatedToast: string;
  /** `{reason}` is filled in. */
  inlineLost: string;
  receivedToast: string;
  nameRequired: string;
  quantityRequired: string;
  locationRequired: string;
  invalidInput: string;
  fractionalQuantityNotAllowed: string;
  concurrentChangeTryAgain: string;
  orderDateRequired: string;
  orderDateInFuture: string;
  orderNumberTaken: string;
  permissionDenied: string;
  platformPlaceholder: string;
  filterPlatform: string;
  totalNetValuePrimary: string;
  totalGrossValuePrimary: string;
  /** Shown in the receive dialog when the order has additional costs and no priced line (#493). */
  additionalCostsUnallocatedNotice: string;
  addAdditionalCostTitle: string;
  costLabelPlaceholder: string;
  removeAdditionalCostConfirmBody: string;
  /** For a cost added after a receipt (#714). */
  removeLateCostConfirmBody: string;
  /** Why such a cost stays, by error code; filled in like `receipts.refusals`. */
  lateCostRefusals: Record<string, string>;
  /** In the dialog, once something was received. */
  lateCostHelp: string;
  additionalCostAddedToast: string;
  additionalCostRemovedToast: string;
  labelRequired: string;
  unitPriceInvalid: string;
  pricesCheckedToast: string;
  lineTotalInvalid: string;
  taxRateInvalid: string;
  amountRequired: string;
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
  orderCountSummary: string;
  searchOrders: string;
  filterStatus: string;
  filterSupplier: string;
  filterOrderedAt: string;
  filterReceivedAt: string;
  filterTotalValue: string;
  exchangeRateUnavailableTitle: string;
  exchangeRateUnavailableBody: string;
  manualRateLabel: string;
  receiptRateLabel: string;
  receiptRateHelp: string;
  receivedDate: string;
  receivedDateHelp: string;
  goneQty: string;
  goneHelp: string;
  goneInvalid: string;
  inStockNow: string;
  receivedDateRequired: string;
  receivedDateInFuture: string;
  receivedDateBeforeOrder: string;
  receivedDateAfterEntry: string;
  receiptDateChangedToast: string;
  costRateDay: string;
  /** What an empty day means. */
  costRateDayToday: string;
  rateDateInFuture: string;
  receiptRateInvalid: string;
  manualRateSubmit: string;
  noInventoryEffect: string;
  returnedToast: string;
  returnUndoneToast: string;
  returnDialog: PurchaseOrderReturnCopy;
  receiptUndoneToast: string;
};

type PurchaseOrdersClientProps = {
  canWrite: boolean;
  copy: Copy;
  initialPage?: ListPage<PurchaseOrderSummary>;
  initialSelectedOrderId?: string;
  initialPinnedOrderId?: string;
  allLocations: StorageLocationListItem[];
  assignableLocations: StorageLocationListItem[];
  workspaceSlug: string;
  primaryCurrency: string;
  workspaceDefaultPriceEntryMode?: "net" | "gross";
  workspaceDefaultTaxRate?: string | null;
  workspaceDefaultLocationId?: string | null;
};

type ReceiveRowState = {
  quantity: string;
  /** How many of them are no longer there (#789); counts only once the received date is in the past. */
  gone: string;
  locationId: string | null;
  condition: StockCondition;
  /** What becomes of an equipment line (#895). */
  equipment: ReceivedEquipmentTexts | null;
};

const NO_RECEIVE_ROW: ReceiveRowState = {
  quantity: "",
  gone: "",
  locationId: null,
  condition: RECEIVED_CONDITION,
  equipment: null
};

/** Whether every piece of a line is gone, so that none needs a location. */
const isAllGone = (row: ReceiveRowState) => row.gone.trim() !== "" && Number(row.gone) === Number(row.quantity);

/** In the order an order goes through them. */
const ORDER_STATUSES: PurchaseOrderStatusValue[] = ["DRAFT", "ORDERED", "RECEIVED", "CLOSED", "CANCELLED"];

const ORDER_STATUS_LABELS = {
  DRAFT: "statusDraft",
  ORDERED: "statusOrdered",
  RECEIVED: "statusReceived",
  CLOSED: "statusClosed",
  CANCELLED: "statusCancelled"
} as const;

function useAllSuppliers(workspaceSlug: string) {
  return useQuery({
    queryKey: ["supplier-search", workspaceSlug, ""],
    queryFn: async () => {
      const result = await searchSupplierOrganizationsForWorkspace({ workspaceSlug, searchQuery: undefined });
      return result.ok ? result.data : [];
    },
    staleTime: 30_000
  });
}

function SupplierFilterControl({
  value,
  onChange,
  disabled,
  workspaceSlug,
  copy,
}: {
  value: string;
  onChange: (value: string) => void;
  disabled?: boolean;
  workspaceSlug: string;
  copy: Pick<Copy, "filterSupplier" | "chooseSupplier" | "noSuppliers" | "loadingSuppliers">;
}) {
  // Last-selected name stored locally to avoid flicker before allSuppliers resolves
  const [lastSelectedName, setLastSelectedName] = useState<string | null>(null);

  const { data: allSuppliers } = useAllSuppliers(workspaceSlug);

  const resolvedName = value
    ? (allSuppliers?.find((s) => s.id === value)?.name ?? lastSelectedName ?? value)
    : null;

  if (value) {
    return (
      <div className="grid gap-1.5">
        <span className="text-sm font-medium text-[var(--color-text-secondary)]">{copy.filterSupplier}</span>
        <div className="flex min-h-9 items-center gap-2 rounded-md border border-[var(--color-border-strong)] bg-[var(--color-bg-elevated)] px-3 text-sm text-[var(--color-text-primary)]">
          <span className="flex-1 truncate">{resolvedName}</span>
          <button
            type="button"
            aria-label="Clear supplier filter"
            className="flex-shrink-0 text-[var(--color-text-placeholder)] transition hover:text-[var(--color-text-secondary)]"
            disabled={disabled}
            onClick={() => onChange("")}
          >
            ×
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="grid w-52 gap-1.5">
      <span className="text-sm font-medium text-[var(--color-text-secondary)]">{copy.filterSupplier}</span>
      <SupplierPickerCombobox
        workspaceSlug={workspaceSlug}
        inputId="supplier-filter"
        isCompact
        placeholder={copy.chooseSupplier}
        noItemsLabel={copy.noSuppliers}
        loadingLabel={copy.loadingSuppliers}
        initialValue={null}
        disabled={disabled}
        onSupplierSelect={(s) => {
          setLastSelectedName(s.name);
          onChange(s.id);
        }}
      />
    </div>
  );
}

const columnHelper = createColumnHelper<PurchaseOrderSummary>();

/** An order as the list has it, or as the panel does when it is not on the loaded part of the list. */
type ShownOrder = PurchaseOrderSummary | PurchaseOrderDetail;

export function PurchaseOrdersClient({
  canWrite,
  copy,
  initialPage,
  initialSelectedOrderId,
  initialPinnedOrderId,
  allLocations,
  assignableLocations,
  workspaceSlug,
  primaryCurrency,
  workspaceDefaultPriceEntryMode = "net",
  workspaceDefaultTaxRate = null,
  workspaceDefaultLocationId = null
}: PurchaseOrdersClientProps) {
  const queryClient = useQueryClient();

  const [selectedOrderId, setSelectedOrderId] = useState<string | null>(
    initialSelectedOrderId ?? null
  );
  const [pinnedOrderId, setPinnedOrderId] = useState<string | null>(
    initialPinnedOrderId ?? null
  );
  /** The order in the large dialog. */
  const [editingOrder, setEditingOrder] = useState<ShownOrder | "new" | null>(null);
  const [orderPendingDelete, setOrderPendingDelete] = useState<ShownOrder | null>(null);
  // The "Mark as ordered" window while it is open: its order date, and the text it was filled in with.
  const [markOrderedForm, setMarkOrderedForm] = useState<{ prefilled: string; orderedAt: string; error: string } | null>(null);
  const [revertToDraftPending, setRevertToDraftPending] = useState(false);
  const [endOrderMode, setEndOrderMode] = useState<"close" | "cancel" | null>(null);
  const [receiptRate, setReceiptRate] = useState("");
  /** The receive window's date (#788); as it was filled in, it is the moment of the click. */
  const [receivedDate, setReceivedDate] = useState({ value: "", prefilled: "" });
  const [receiveDialogOpen, setReceiveDialogOpen] = useState(false);
  const [itemToReturn, setItemToReturn] = useState<PurchaseOrderItem | null>(null);
  const [itemToAdd, setItemToAdd] = useState<PurchaseOrderItem | null>(null);
  const [receiveRows, setReceiveRows] = useState<Map<string, ReceiveRowState>>(new Map());
  const [receiveFormErrors, setReceiveFormErrors] = useState<Record<string, string>>({});
  const [receiveMissingLocationIds, setReceiveMissingLocationIds] = useState<Set<string>>(new Set());
  const [dialogFormKey, setDialogFormKey] = useState(0);
  const [toastMessages, setToastMessages] = useState<ToastMessage[]>([]);
  const filterBarRef = useRef<FilterBarHandle>(null);
  const nextToastIdRef = useRef(0);
  const receiveDialogRef = useRef<HTMLDialogElement>(null);
  const markOrderedDialogRef = useRef<HTMLDialogElement>(null);
  const revertToDraftDialogRef = useRef<HTMLDialogElement>(null);
  const endOrderDialogRef = useRef<HTMLDialogElement>(null);
  const costDialogRef = useRef<HTMLDialogElement>(null);
  const [costDialogOpen, setCostDialogOpen] = useState(false);
  const [costLabel, setCostLabel] = useState("");
  const [costAmount, setCostAmount] = useState("");
  const [costTaxRate, setCostTaxRate] = useState("");
  const [costCurrency, setCostCurrency] = useState("");
  const [costRateDay, setCostRateDay] = useState("");
  const [costFormErrors, setCostFormErrors] = useState<Record<string, string>>({});
  const [costPendingRemove, setCostPendingRemove] = useState<PurchaseOrderAdditionalCost | null>(null);

  const locationTree = useMemo(() => buildTree(allLocations), [allLocations]);

  // --- Column configuration ---

  const orderColumns = useMemo<ListColumnDefinition[]>(
    () => [
      { id: "supplierName", label: copy.supplier, group: "base", defaultWidth: 200, minWidth: 100, sortable: true },
      { id: "orderNumber", label: copy.orderNumber, group: "base", defaultWidth: 160, minWidth: 80, sortable: true },
      { id: "status", label: copy.status, group: "base", defaultWidth: 120, minWidth: 80, sortable: true },
      { id: "itemCount", label: copy.items, group: "base", defaultWidth: 100, minWidth: 64, sortable: true, align: "right" as const },
      { id: "supplierOrderNumber", label: copy.supplierOrderNumber, group: "base", defaultWidth: 160, minWidth: 80, defaultVisible: false },
      { id: "platform", label: copy.platform, group: "base", defaultWidth: 140, minWidth: 80, defaultVisible: false },
      { id: "parcels", label: copy.parcels.title, group: "base", defaultWidth: 200, minWidth: 100 },
      { id: "createdAt", label: copy.created, group: "base", defaultWidth: 160, minWidth: 100, defaultVisible: false, sortable: true },
      { id: "createdBy", label: copy.createdBy, group: "base", defaultWidth: 160, minWidth: 100, defaultVisible: false },
      { id: "orderedAt", label: copy.orderedAt, group: "base", defaultWidth: 160, minWidth: 100, defaultVisible: false, sortable: true },
      { id: "receivedAt", label: copy.receivedAt, group: "base", defaultWidth: 160, minWidth: 100, defaultVisible: false, sortable: true },
      { id: "currency", label: copy.currency, group: "base", defaultWidth: 90, minWidth: 64, defaultVisible: false },
      { id: "totalNetValue", label: copy.totalNetValue, group: "base", defaultWidth: 150, minWidth: 100, defaultVisible: false, align: "right" as const, sortable: true },
      { id: "totalGrossValue", label: copy.totalGrossValue, group: "base", defaultWidth: 150, minWidth: 100, defaultVisible: false, align: "right" as const, sortable: true },
      { id: "totalNetValuePrimary", label: copy.totalNetValuePrimary.replace("{currency}", primaryCurrency), group: "base", defaultWidth: 170, minWidth: 100, defaultVisible: false, align: "right" as const, sortable: true },
      { id: "totalGrossValuePrimary", label: copy.totalGrossValuePrimary.replace("{currency}", primaryCurrency), group: "base", defaultWidth: 170, minWidth: 100, defaultVisible: false, align: "right" as const, sortable: true }
    ],
    [copy, primaryCurrency]
  );
  const fixedOrderColumnIds = useMemo(() => ["actions"], []);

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
    isLoaded: isOrderConfigLoaded
  } = useListTableConfiguration({
    storageKey: `oso:list-config:purchase-orders:${workspaceSlug}`,
    columns: orderColumns,
    fixedColumnIds: fixedOrderColumnIds
  });

  // --- Filters ---

  const { data: platforms, isFetching: isReadingPlatforms } = usePurchaseOrderPlatforms(workspaceSlug);
  const { data: suppliers, isFetching: isReadingSuppliers } = useAllSuppliers(workspaceSlug);

  const poFilterDefs = useMemo<FilterDefinition[]>(
    () => [
      {
        id: "search",
        label: copy.searchOrders,
        type: "text",
        urlParam: "q",
        debounceMs: 300,
        isRemembered: false,
        alwaysVisible: true
      },
      {
        id: "status",
        label: copy.filterStatus,
        type: "multi-choice",
        urlParam: "status",
        defaultVisible: true,
        choiceOptions: ORDER_STATUSES.map((status) => ({ id: status, label: copy[ORDER_STATUS_LABELS[status]] }))
      },
      {
        id: "supplier",
        label: copy.filterSupplier,
        type: "select",
        urlParam: "supplier",
        defaultVisible: true,
        isKnownValue: (value) => isAmongRecords(suppliers, isReadingSuppliers, (supplier) => supplier.id === value),
        renderControl: ({ value, onChange, disabled: controlDisabled }) => (
          <SupplierFilterControl
            value={value}
            onChange={onChange}
            disabled={controlDisabled}
            workspaceSlug={workspaceSlug}
            copy={copy}
          />
        )
      },
      {
        id: "platform",
        label: copy.filterPlatform,
        type: "choice",
        urlParam: "platform",
        defaultVisible: false,
        choiceOptions: (platforms ?? []).map((platform) => ({ id: platform, label: platform })),
        isKnownValue: (value) =>
          value === NO_VALUE_CHOICE ||
          isAmongRecords(
            platforms,
            isReadingPlatforms,
            (platform) => platform.toLocaleLowerCase("en") === value.toLocaleLowerCase("en")
          )
      },
      {
        id: "orderedAt",
        label: copy.filterOrderedAt,
        type: "date-range",
        urlParam: "orderedAt",
        defaultVisible: false
      },
      {
        id: "receivedAt",
        label: copy.filterReceivedAt,
        type: "date-range",
        urlParam: "receivedAt",
        defaultVisible: false
      },
      {
        id: "totalValue",
        label: copy.filterTotalValue,
        type: "numeric",
        urlParam: "totalValue",
        defaultVisible: false
      }
    ],
    [copy, platforms, isReadingPlatforms, suppliers, isReadingSuppliers, workspaceSlug]
  );

  const { filterValues, settledFilterValues, areFiltersLoaded, setFilterValue, clearFilterValues, hasActiveFilters } =
    useFilterUrlState(poFilterDefs, "purchase-orders");

  const { filterVisibility, filterOrder, configurableFilters, setFilterVisible, setFilterOrder } =
    useListFilterConfiguration({
      storageKey: `oso:filter-config:purchase-orders:${workspaceSlug}`,
      filters: poFilterDefs
    });

  // --- Orders data ---

  const activeSorting = sorting[0] ?? null;

  const orderFilters = settledFilterValues;

  const ordersQuery = useListPages({
    queryKey: ["purchase-orders", workspaceSlug, { sorting, pinnedOrderId, ...orderFilters }],
    enabled: isOrderConfigLoaded && areFiltersLoaded,
    serverPage: initialPage,
    isPlainList: sorting.length === 0 && !pinnedOrderId && !Object.values(orderFilters).some(Boolean),
    readPage: async (cursor) => {
      const result = await getPurchaseOrdersForWorkspace({
        workspaceSlug,
        cursor,
        sortBy: (activeSorting?.id ?? null) as PurchaseOrderSortBy | null,
        sortDirection: activeSorting ? (activeSorting.desc ? "desc" : "asc") : null,
        pinnedId: pinnedOrderId,
        searchQuery: orderFilters.search || null,
        statusFilter: readFilterChoices(orderFilters.status, ORDER_STATUSES),
        supplierIdFilter: orderFilters.supplier || null,
        platformFilter: orderFilters.platform || null,
        orderedAtFilter: orderFilters.orderedAt || null,
        receivedAtFilter: orderFilters.receivedAt || null,
        totalNetValueFilter: orderFilters.totalValue || null
      });
      if (!result.ok) throw new Error(result.error);
      return result.data;
    }
  });

  const orders = useMemo(
    () => ordersQuery.data?.pages.flatMap((p) => p.items) ?? [],
    [ordersQuery.data]
  );

  function reloadOrders() {
    void queryClient.invalidateQueries({ queryKey: ["purchase-orders", workspaceSlug] });
  }

  async function refreshDetail(orderId: string) {
    const result = await getPurchaseOrderDetailForWorkspace({ workspaceSlug, orderId });
    if (result.ok) queryClient.setQueryData(["purchase-order-detail", workspaceSlug, orderId], result.data);
  }

  // --- Detail query ---

  const { data: orderDetail, isError: isDetailError } = useQuery({
    queryKey: ["purchase-order-detail", workspaceSlug, selectedOrderId],
    queryFn: async () => {
      if (!selectedOrderId) return null;
      const result = await getPurchaseOrderDetailForWorkspace({
        workspaceSlug,
        orderId: selectedOrderId
      });
      return result.ok ? result.data : null;
    },
    enabled: Boolean(selectedOrderId)
  });

  const [rateRequiredState, setRateRequiredState] = useState<{
    from: string;
    to: string;
    date: string;
    retryFn: () => void;
  } | null>(null);
  const [rateRequiredValue, setRateRequiredValue] = useState("");
  const [rateRequiredError, setRateRequiredError] = useState("");
  const rateRequiredDialogRef = useRef<HTMLDialogElement>(null);

  // --- Mutations ---

  function openRateDialog(details: { from: string; to: string; date: string }, retryFn: () => void) {
    setRateRequiredState({ ...details, retryFn });
    setRateRequiredValue("");
    setRateRequiredError("");
    window.requestAnimationFrame(() => openDialog(rateRequiredDialogRef.current));
  }

  const saveManualRateMutation = useMutation({
    mutationFn: saveManualExchangeRateForWorkspace,
    onSuccess: (result) => {
      if (!result.ok) { setRateRequiredError(getErrorMsg(copy, result.error)); return; }
      closeDialog(rateRequiredDialogRef.current);
      const retry = rateRequiredState?.retryFn;
      setRateRequiredState(null);
      retry?.();
    }
  });

  const deleteOrderMutation = useMutation({
    mutationFn: deletePurchaseOrderForWorkspace,
    onSuccess: (result) => {
      if (!result.ok) { addToast(getErrorMsg(copy, result.error)); return; }
      if (selectedOrderId === orderPendingDelete?.id) closeOrderDetails();
      setOrderPendingDelete(null);
      addToast(copy.deletedToast);
      reloadOrders();
    }
  });

  const markOrderedMutation = useMutation({
    mutationFn: markOrderedForWorkspace,
    onSuccess: (result, variables) => {
      if (!result.ok) {
        if (result.error === "exchange-rate-unavailable" && result.errorDetails) {
          closeDialog(markOrderedDialogRef.current);
          setMarkOrderedForm(null);
          openRateDialog(result.errorDetails, () => markOrderedMutation.mutate(variables));
          return;
        }
        // Sent again from the rate window, it has no window of its own to show the error in.
        if (markOrderedForm) setMarkOrderedForm({ ...markOrderedForm, error: getErrorMsg(copy, result.error) });
        else addToast(getErrorMsg(copy, result.error));
        return;
      }
      setMarkOrderedForm(null);
      closeDialog(markOrderedDialogRef.current);
      addToast(copy.orderedToast);
      void refreshDetail(variables.orderId);
      reloadOrders();
    }
  });

  const endOrderMutation = useMutation({
    mutationFn: (variables: { workspaceSlug: string; orderId: string; mode: "close" | "cancel" }) =>
      variables.mode === "close" ? closeOrderForWorkspace(variables) : cancelOrderForWorkspace(variables),
    onSuccess: (result, variables) => {
      if (!result.ok) { addToast(getErrorMsg(copy, result.error)); return; }
      closeDialog(endOrderDialogRef.current);
      setEndOrderMode(null);
      addToast(variables.mode === "close" ? copy.closedToast : copy.cancelledToast);
      void refreshDetail(variables.orderId);
      reloadOrders();
    }
  });

  const revertToDraftMutation = useMutation({
    mutationFn: revertOrderToDraftForWorkspace,
    onSuccess: (result, variables) => {
      if (!result.ok) { addToast(getErrorMsg(copy, result.error)); return; }
      setRevertToDraftPending(false);
      closeDialog(revertToDraftDialogRef.current);
      addToast(copy.revertedToast);
      void refreshDetail(variables.orderId);
      reloadOrders();
    }
  });

  const saveInline = usePurchaseOrderInlineSave({
    copy,
    primaryCurrency,
    workspaceSlug,
    getErrorMessage: (error) => getErrorMsg(copy, error),
    readAgain: refreshDetail,
    onRateRequired: openRateDialog,
    onSaved: ({ item }) => {
      addToast(item === null ? copy.updatedToast : copy.itemUpdatedToast);
      reloadOrders();
    }
  });

  const saveParcels: SaveParcels = async (orderId, parcels) => {
    try {
      const result = await savePurchaseOrderForWorkspace({ workspaceSlug, order: { id: orderId }, parcels });
      // Refused, it may be because the order is no longer what the preview shows.
      await refreshDetail(orderId);
      if (result.ok) {
        addToast(parcels.removed ? copy.parcelRemovedToast : copy.parcelSavedToast);
        reloadOrders();
        return null;
      }
      const [refusal] = result.refusals;
      if (!refusal) return { fields: [], reason: getErrorMsg(copy, result.error) };
      const { code, fields } = refusal;
      // The dialog's words say that saving adds it again; here it does not.
      const reason =
        code === "parcel-not-found"
          ? copy.parcels.gone
          : describeOrderProblem(
              { line: null, fields, code },
              { copy, form: null, getErrorMessage: (error) => getErrorMsg(copy, error) }
            );
      return { fields, reason };
    } catch {
      return { fields: [], reason: getErrorMsg(copy, "database-unavailable") };
    }
  };

  const confirmPricesMutation = useMutation({
    mutationFn: updatePurchaseOrderForWorkspace,
    onSuccess: (result, variables) => {
      if (!result.ok) { addToast(getErrorMsg(copy, result.error)); return; }
      addToast(copy.pricesCheckedToast);
      void refreshDetail(variables.orderId);
    }
  });

  const receiveItemsMutation = useMutation({
    mutationFn: receiveItemsForWorkspace,
    onSuccess: (result, variables) => {
      if (!result.ok) {
        if (result.error === "exchange-rate-unavailable" && result.errorDetails) {
          // No rate for that day: type one (saved as the workspace's manual rate), then receive again.
          closeReceiveDialog();
          openRateDialog(result.errorDetails, () => receiveItemsMutation.mutate(variables));
          return;
        }
        setReceiveFormErrors({ submit: getErrorMsg(copy, result.error) });
        return;
      }
      closeReceiveDialog();
      addToast(copy.receivedToast);
      void queryClient.invalidateQueries({ queryKey: ["equipment", workspaceSlug] });
      if (result.data.overDeliveries.length > 0) {
        addToast(copy.overDeliveryToast.replace("{count}", String(result.data.overDeliveries.length)));
      }
      void refreshDetail(variables.orderId);
      reloadOrders();
    }
  });

  const addAdditionalCostMutation = useMutation({
    mutationFn: addAdditionalCostForWorkspace,
    onSuccess: (result, variables) => {
      if (!result.ok) {
        if (result.error === "exchange-rate-unavailable" && result.errorDetails) {
          openRateDialog(result.errorDetails, () => addAdditionalCostMutation.mutate(variables));
          return;
        }
        setCostFormErrors({ submit: getErrorMsg(copy, result.error) });
        return;
      }
      closeCostDialog();
      addToast(copy.additionalCostAddedToast);
      void refreshDetail(variables.orderId);
      reloadOrders();
    }
  });

  const deleteAdditionalCostMutation = useMutation({
    mutationFn: deleteAdditionalCostForWorkspace,
    onSuccess: (result, variables) => {
      if (!result.ok) {
        addToast(describeRefusal(copy.lateCostRefusals, result) ?? getErrorMsg(copy, result.error));
        setCostPendingRemove(null);
        return;
      }
      setCostPendingRemove(null);
      addToast(copy.additionalCostRemovedToast);
      void refreshDetail(variables.orderId);
      reloadOrders();
    }
  });

  // --- URL sync & panel ---

  function openOrderDetails(orderId: string) {
    setSelectedOrderId(orderId);
    writeSelectedRecordParam("selectedOrderId", orderId);
  }

  function showOrderAgain(orderId: string, message: string) {
    addToast(message);
    void refreshDetail(orderId);
    reloadOrders();
  }

  function closeOrderDetails() {
    setSelectedOrderId(null);
    writeSelectedRecordParam("selectedOrderId", null);
  }

  const selectedOrder = selectedOrderId
    ? (orders.find((o) => o.id === selectedOrderId) ?? null)
    : null;

  // --- Dialog helpers ---

  function openReceiveDialog() {
    const detail = orderDetail as PurchaseOrderDetail | null | undefined;
    if (!detail) return;
    const rows = new Map<string, ReceiveRowState>();
    for (const item of detail.items) {
      const remaining = item.outstandingQuantity;
      if (remaining !== "0") {
        // The part's default location, else the workspace's (#39); a free-text item has no
        // inventory effect and gets none.
        rows.set(item.id, {
          quantity: remaining,
          gone: "",
          locationId:
            item.partId === null && !item.isEquipment
              ? ""
              : resolvePreselectedLocationId(
                  item.partDefaultLocationId,
                  workspaceDefaultLocationId,
                  assignableLocations
                ),
          condition: RECEIVED_CONDITION,
          equipment: item.isEquipment ? startReceivedEquipment(detail, item) : null
        });
      }
    }
    setReceiveRows(rows);
    setReceiptRate("");
    const now = toOrderDateFieldValue(new Date());
    setReceivedDate({ value: now, prefilled: now });
    setReceiveFormErrors({});
    setReceiveMissingLocationIds(new Set());
    setDialogFormKey((k) => k + 1);
    setReceiveDialogOpen(true);
    // What is in stock now is shown beside the pieces that are gone (#789).
    void refreshDetail(detail.id);
    window.requestAnimationFrame(() => openDialog(receiveDialogRef.current));
  }

  function closeReceiveDialog() {
    closeDialog(receiveDialogRef.current);
    setReceiveDialogOpen(false);
    setReceiveFormErrors({});
    setReceiveMissingLocationIds(new Set());
  }

  function openCostDialog() {
    setCostDialogOpen(true);
    setCostFormErrors({});
    setCostLabel("");
    setCostAmount("");
    setCostTaxRate("");
    setCostCurrency(detail?.currency ?? primaryCurrency);
    setCostRateDay("");
    setDialogFormKey((k) => k + 1);
    window.requestAnimationFrame(() => openDialog(costDialogRef.current));
  }

  function closeCostDialog() {
    closeDialog(costDialogRef.current);
    setCostDialogOpen(false);
    setCostFormErrors({});
  }

  function handleCostSubmit(formData: FormData) {
    const label = getString(formData, "label");
    if (!label.trim()) { setCostFormErrors({ label: copy.labelRequired }); return; }
    const cost = additionalCostToSave({ amount: costAmount, taxRate: costTaxRate }, orderPricing);
    if (!cost.ok) {
      setCostFormErrors(cost.field === "amount" ? { amount: copy.amountRequired } : { taxRate: copy.taxRateInvalid });
      return;
    }
    const taxRate = getString(formData, "taxRate") || null;

    if (selectedOrderId) {
      addAdditionalCostMutation.mutate({
        workspaceSlug,
        orderId: selectedOrderId,
        label,
        ...cost.cost,
        taxRate,
        currency: costCurrency,
        rateDate: costHasOwnRate ? costRateDay || null : null,
        timeZone: browserTimeZone()
      });
    }
  }

  // --- Form handlers ---

  /** The pieces of a line that are here: without those that are gone. None while the number is not whole. */
  function piecesHere(row: ReceiveRowState) {
    const pieces = Number(row.quantity) - (showGone ? Number(row.gone) : 0);
    return Number.isInteger(pieces) && pieces > 0 ? pieces : 0;
  }

  /** What is sent of an equipment line. A replacement for accessories goes back into their record by itself. */
  function readEquipmentRow(item: PurchaseOrderItem, row: ReceiveRowState) {
    const replaced = detail ? getReplacedRecord(detail, item) : null;
    if (replaced) return { ok: true, equipment: null, takesLocation: replaced.isReturned } as const;
    return readReceivedEquipment(row.equipment ?? startReceivedEquipment({ equipment: [] }, item), piecesHere(row));
  }

  function handleReceiveSubmit() {
    if (!selectedOrderId) return;
    const itemsToReceive: Parameters<typeof receiveItemsForWorkspace>[0]["items"] = [];

    const missingLocations = new Set<string>();
    for (const [itemId, row] of receiveRows) {
      if (!row.quantity.trim() || Number(row.quantity) <= 0) continue;
      const item = unreceived.find((i) => i.id === itemId);
      const isNonInventory = !item || (item.partId === null && !item.isEquipment);
      const gone = !isNonInventory && showGone ? row.gone.trim() : "";
      const equipment = item?.isEquipment ? readEquipmentRow(item, row) : null;
      if (equipment && !equipment.ok) { setReceiveFormErrors({ submit: getErrorMsg(copy, equipment.code) }); return; }
      // Only a part has to go somewhere: equipment can get its place later (#908).
      if (item?.partId && !row.locationId && !(gone && isAllGone(row))) { missingLocations.add(itemId); continue; }
      itemsToReceive.push({
        itemId,
        quantity: row.quantity,
        goneQuantity: gone || null,
        locationId: row.locationId || null,
        condition: item?.partId ? row.condition : null,
        equipment: equipment?.equipment ?? undefined
      });
    }

    if (missingLocations.size > 0) {
      setReceiveMissingLocationIds(missingLocations);
      setReceiveFormErrors({ submit: copy.locationRequired });
      return;
    }

    setReceiveMissingLocationIds(new Set());
    if (itemsToReceive.length === 0) { setReceiveFormErrors({ submit: copy.quantityRequired }); return; }

    const exchangeRate = receiptRate.trim();
    if (exchangeRate && !(Number(exchangeRate) > 0)) { setReceiveFormErrors({ submit: copy.receiptRateInvalid }); return; }

    const dateTouched = receivedDate.value !== receivedDate.prefilled;
    const receivedAt = dateTouched ? fromOrderDateFieldValue(receivedDate.value) : null;
    if (dateTouched && !receivedAt) { setReceiveFormErrors({ submit: copy.receivedDateRequired }); return; }

    receiveItemsMutation.mutate({
      workspaceSlug,
      orderId: selectedOrderId,
      items: itemsToReceive,
      receivedAt,
      // The receipt's day is the user's calendar day; its rate costs the receipt (#411).
      timeZone: browserTimeZone(),
      exchangeRate: exchangeRate || null
    });
  }

  function addToast(message: string) {
    setToastMessages((msgs) => [...msgs, { id: getNextToastId(nextToastIdRef), message }]);
  }

  // --- Derived values ---

  const detail = orderDetail as PurchaseOrderDetail | null | undefined;
  /** The day typed in the receive window that has a rate to show: not today's, and one the server takes. */
  const receiptRateDay = receivedDate.value === receivedDate.prefilled ? null : orderDateFieldDay(receivedDate.value);
  /** Pieces of a past delivery can be gone by now (#789). Field texts compare as the times they stand for. */
  const showGone = receivedDate.value !== "" && receivedDate.value < receivedDate.prefilled;
  const receiptRateQuery = useQuery({
    queryKey: ["purchase-orders", workspaceSlug, "receipt-rate", detail?.currency, primaryCurrency, receiptRateDay],
    enabled:
      receiveDialogOpen &&
      Boolean(detail?.currency && detail.currency !== primaryCurrency) &&
      receiptRateDay !== null &&
      receiptRateDay >= orderDateFieldDay(toOrderDateFieldValue(detail?.orderedAt)) &&
      receiptRateDay <= orderDateFieldDay(receivedDate.prefilled),
    queryFn: async () => {
      const result = await getExchangeRateForWorkspace({
        workspaceSlug,
        from: detail?.currency ?? primaryCurrency,
        to: primaryCurrency,
        date: receiptRateDay ?? ""
      });
      if (!result.ok) throw new Error(result.error);
      return result.data;
    }
  });
  const shownReceiptRate = receiptRateDay === null ? detail?.estimatedExchangeRate?.rate : receiptRateQuery.data?.rate;
  /** A cost converted at a rate of its own: in another currency than the order's, or added after a receipt (#714). */
  const costHasOwnRate =
    costCurrency !== primaryCurrency &&
    (costCurrency !== (detail?.currency ?? primaryCurrency) || (detail?.lockedAfterReceipt ?? false));
  const detailItems = useMemo(() => detail?.items ?? [], [detail]);
  // Once anything is received, items, prices and order details are fixed; only notes change (#407).
  const detailLocked = detail?.lockedAfterReceipt ?? false;
  const unreceived = detailItems.filter((item) => item.outstandingQuantity !== "0");
  // Without a location that takes stock, only what is not a part can be received (#908).
  const lacksLocations = assignableLocations.length === 0 && unreceived.some((item) => item.partId !== null);
  const canReceiveHere = !lacksLocations || unreceived.some((item) => item.partId === null);

  const isGrossMode = (detail?.priceEntryMode ?? selectedOrder?.priceEntryMode ?? "net") === "gross";
  const orderPricing = { grossMode: isGrossMode, orderTaxRate: detail ? detail.taxRate : selectedOrder?.taxRate };
  // Worked out at the rate the cost is saved with (#590).
  const costComputedOpposite = oppositeAmount(costAmount, {
    grossMode: isGrossMode,
    taxRate: effectiveTaxRate(costTaxRate, orderPricing.orderTaxRate),
    format: roundDisplay
  });

  const isMutating =
    receiveItemsMutation.isPending ||
    markOrderedMutation.isPending ||
    revertToDraftMutation.isPending ||
    endOrderMutation.isPending ||
    saveManualRateMutation.isPending ||
    addAdditionalCostMutation.isPending;

  function statusLabel(status: PurchaseOrderStatusValue) {
    return copy[ORDER_STATUS_LABELS[status]];
  }

  function isOrderDeleteDisabled(order: ShownOrder) {
    return (
      !canWrite ||
      order.status === "RECEIVED" ||
      order.status === "CLOSED" ||
      order.lockedAfterReceipt ||
      deleteOrderMutation.isPending
    );
  }

  function statusBadgeClass(status: PurchaseOrderStatusValue) {
    if (status === "DRAFT" || status === "CANCELLED") return "bg-[var(--color-bg-muted)] text-[var(--color-text-secondary)]";
    if (status === "ORDERED") return "bg-amber-100 text-amber-800";
    return "bg-[var(--color-success-soft)] text-[var(--color-success)]";
  }

  /** What the panel's header offers for an order in its state; the next step of the order is the main one. */
  function getOrderActions(order: ShownOrder) {
    const editOrder: DetailPanelAction = {
      label: copy.editOrder,
      disabled: !canWrite,
      onSelect: () => setEditingOrder(order)
    };
    const deleteOrder: RowAction = {
      icon: "delete",
      label: copy.delete,
      destructive: true,
      disabled: isOrderDeleteDisabled(order),
      onSelect: () => setOrderPendingDelete(order)
    };

    if (order.status === "CANCELLED") {
      return { menuActions: [deleteOrder] };
    }

    // The steps need the order's items, which come after its header.
    if (detail?.status === "DRAFT") {
      const markOrdered: DetailPanelAction = {
        label: copy.markOrdered,
        disabled: !canWrite || detailItems.length === 0,
        onSelect: () => {
          const now = toOrderDateFieldValue(new Date());
          setMarkOrderedForm({ prefilled: now, orderedAt: now, error: "" });
          window.requestAnimationFrame(() => openDialog(markOrderedDialogRef.current));
        }
      };
      return { actions: [markOrdered], mainAction: editOrder, menuActions: [deleteOrder] };
    }

    if (detail?.status === "ORDERED") {
      const receiveItems: DetailPanelAction = {
        label: copy.receiveItems,
        disabled: !canWrite || !canReceiveHere,
        onSelect: openReceiveDialog
      };
      const endOrder: RowAction = {
        label: detailLocked ? copy.closeOrder : copy.cancelOrder,
        disabled: !canWrite,
        onSelect: () => {
          // Once anything is received the order can only be closed; before, only cancelled (#408).
          setEndOrderMode(detailLocked ? "close" : "cancel");
          window.requestAnimationFrame(() => openDialog(endOrderDialogRef.current));
        }
      };
      const revertToDraft: RowAction = {
        label: copy.revertToDraft,
        disabled: !canWrite,
        onSelect: () => {
          setRevertToDraftPending(true);
          window.requestAnimationFrame(() => openDialog(revertToDraftDialogRef.current));
        }
      };
      const canReceive = unreceived.length > 0;
      return {
        actions: canReceive ? [editOrder] : [],
        mainAction: canReceive ? receiveItems : editOrder,
        menuActions: [endOrder, ...(detailLocked ? [] : [revertToDraft]), deleteOrder]
      };
    }

    return { mainAction: editOrder, menuActions: [deleteOrder] };
  }

  // --- TanStack Table ---

  const columns = useMemo(
    () => [
      columnHelper.accessor("supplierName", {
        header: copy.supplier,
        size: 200,
        minSize: 100,
        cell: ({ getValue }) => (
          <span className="font-medium text-[var(--color-text-primary)]">{getValue()}</span>
        )
      }),
      columnHelper.accessor("orderNumber", {
        header: copy.orderNumber,
        size: 160,
        minSize: 80,
        cell: ({ getValue }) => {
          const v = getValue();
          return v
            ? <span className="text-[var(--color-text-secondary)]">{v}</span>
            : <EmptyCell />;
        }
      }),
      columnHelper.accessor("status", {
        header: copy.status,
        size: 120,
        minSize: 80,
        cell: ({ getValue }) => {
          const s = getValue();
          return (
            <span className={`rounded-full px-2 py-0.5 text-xs font-medium ${statusBadgeClass(s)}`}>
              {statusLabel(s)}
            </span>
          );
        }
      }),
      columnHelper.accessor("itemCount", {
        header: () => <span className="block text-right">{copy.items}</span>,
        size: 100,
        minSize: 64,
        cell: ({ getValue }) => (
          <span className="block text-right text-[var(--color-text-secondary)]">{getValue()}</span>
        )
      }),
      columnHelper.accessor("platform", {
        id: "platform",
        header: copy.platform,
        size: 140,
        minSize: 80,
        cell: ({ getValue }) => {
          const v = getValue();
          return v
            ? <span className="text-[var(--color-text-secondary)]">{v}</span>
            : <EmptyCell />;
        }
      }),
      columnHelper.accessor("supplierOrderNumber", {
        id: "supplierOrderNumber",
        header: copy.supplierOrderNumber,
        size: 160,
        minSize: 80,
        cell: ({ getValue }) => {
          const v = getValue();
          return v
            ? <span className="text-[var(--color-text-secondary)]">{v}</span>
            : <EmptyCell />;
        }
      }),
      columnHelper.accessor("parcels", {
        id: "parcels",
        header: copy.parcels.title,
        size: 200,
        minSize: 100,
        cell: ({ getValue }) => {
          const parcels = getValue();
          const [parcel] = parcels;
          if (!parcel) return <EmptyCell />;
          return parcels.length === 1 ? (
            <ParcelLink noNumberLabel={copy.parcels.trackingPage} parcel={parcel} />
          ) : (
            <span className="text-[var(--color-text-secondary)]">
              {copy.parcelCount.replace("{count}", String(parcels.length))}
            </span>
          );
        }
      }),
      columnHelper.accessor("createdAt", {
        id: "createdAt",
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
      columnHelper.accessor("orderedAt", {
        id: "orderedAt",
        header: copy.orderedAt,
        size: 160,
        minSize: 100,
        cell: ({ getValue }) => {
          const v = getValue();
          return v
            ? <DateDisplay value={v} className="text-[var(--color-text-secondary)]" />
            : <EmptyCell />;
        }
      }),
      columnHelper.accessor("receivedAt", {
        id: "receivedAt",
        header: copy.receivedAt,
        size: 160,
        minSize: 100,
        cell: ({ getValue }) => {
          const v = getValue();
          return v
            ? <DateDisplay value={v} className="text-[var(--color-text-secondary)]" />
            : <EmptyCell />;
        }
      }),
      columnHelper.accessor("currency", {
        id: "currency",
        header: copy.currency,
        size: 90,
        minSize: 64,
        cell: ({ getValue }) => {
          const v = getValue();
          return v
            ? <span className="text-[var(--color-text-secondary)]">{v}</span>
            : <EmptyCell />;
        }
      }),
      columnHelper.accessor("totalNetValue", {
        id: "totalNetValue",
        header: () => <span className="block text-right">{copy.totalNetValue}</span>,
        size: 150,
        minSize: 100,
        cell: ({ getValue, row }) => {
          const v = getValue();
          const cur = row.original.currency;
          return v
            ? <span className="block text-right font-mono text-[var(--color-text-secondary)]">{v}{cur ? ` ${cur}` : ""}</span>
            : <span className="block text-right"><EmptyCell /></span>;
        }
      }),
      columnHelper.accessor("totalGrossValue", {
        id: "totalGrossValue",
        header: () => <span className="block text-right">{copy.totalGrossValue}</span>,
        size: 150,
        minSize: 100,
        cell: ({ getValue, row }) => {
          const v = getValue();
          const cur = row.original.currency;
          return v
            ? <span className="block text-right font-mono text-[var(--color-text-secondary)]">{v}{cur ? ` ${cur}` : ""}</span>
            : <span className="block text-right"><EmptyCell /></span>;
        }
      }),
      columnHelper.accessor("totalNetValuePrimary", {
        id: "totalNetValuePrimary",
        header: () => <span className="block text-right">{copy.totalNetValuePrimary.replace("{currency}", primaryCurrency)}</span>,
        size: 170,
        minSize: 100,
        cell: ({ getValue }) => {
          const v = getValue();
          return v
            ? <span className="block text-right font-mono text-[var(--color-text-secondary)]">{v} {primaryCurrency}</span>
            : <span className="block text-right"><EmptyCell /></span>;
        }
      }),
      columnHelper.accessor("totalGrossValuePrimary", {
        id: "totalGrossValuePrimary",
        header: () => <span className="block text-right">{copy.totalGrossValuePrimary.replace("{currency}", primaryCurrency)}</span>,
        size: 170,
        minSize: 100,
        cell: ({ getValue }) => {
          const v = getValue();
          return v
            ? <span className="block text-right font-mono text-[var(--color-text-secondary)]">{v} {primaryCurrency}</span>
            : <span className="block text-right"><EmptyCell /></span>;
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
                disabled={!canWrite || row.original.status === "CANCELLED"}
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  setEditingOrder(row.original);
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
                  disabled: isOrderDeleteDisabled(row.original),
                  onSelect: () => setOrderPendingDelete(row.original)
                }
              ]}
            />
          </div>
        )
      })
    ],
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [canWrite, copy, deleteOrderMutation.isPending]
  );

  const tableColumnOrder = useMemo(() => persistedColumnOrder, [persistedColumnOrder]);

  // eslint-disable-next-line react-hooks/incompatible-library
  const ordersTable = useReactTable({
    data: orders,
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

  const receiveColumns: InnerListColumn<PurchaseOrderItem>[] = [
    {
      id: "part",
      label: copy.part,
      isAlwaysShown: true,
      grows: true,
      defaultWidth: 150,
      sortBy: (item) => item.partCatalogNumber ?? item.description,
      cell: (item) => {
        if (item.partId === null) {
          return (
            <>
              <div className="font-medium text-[var(--color-text-primary)]">{item.description ?? "—"}</div>
              <div className="text-xs italic text-[var(--color-text-muted)]">
                {item.isEquipment ? orderEquipmentCopy.equipment : copy.nonInventoryItem}
              </div>
            </>
          );
        }
        return (
          <>
            <div className="font-medium text-[var(--color-text-primary)]">{item.partCatalogNumber}</div>
            <div className="text-xs text-[var(--color-text-muted)]">{item.manufacturerName}</div>
          </>
        );
      }
    },
    {
      id: "remaining",
      label: copy.remaining,
      defaultWidth: 90,
      sortBy: (item) => sortableNumber(item.outstandingQuantity),
      cell: (item) => item.outstandingQuantity
    },
    {
      id: "quantity",
      label: copy.receivedQty,
      isAlwaysShown: true,
      defaultWidth: 116,
      cell: (item) => {
        const row = receiveRows.get(item.id) ?? NO_RECEIVE_ROW;
        const extra = overDeliveredQuantity(row.quantity, item.outstandingQuantity);
        return (
          <>
            <input
              type="text"
              inputMode="decimal"
              aria-describedby={extra !== null ? `receive-over-${item.id}` : undefined}
              value={row.quantity}
              onChange={(e) => setReceiveRows((prev) => {
                const next = new Map(prev);
                next.set(item.id, { ...row, quantity: e.target.value });
                return next;
              })}
              className="w-24 rounded-md border border-[var(--color-border-strong)] bg-[var(--color-bg-elevated)] px-2 py-1 text-sm text-[var(--color-text-primary)] outline-none focus:border-[var(--color-border-hover)] focus:ring-2 focus:ring-[var(--color-ring)]"
            />
            {extra !== null ? (
              // An over-delivery is allowed, with a warning before confirming (#408).
              <p id={`receive-over-${item.id}`} className="mt-1 max-w-56 text-xs text-amber-700">
                {copy.overDeliveryWarning.replace("{extra}", extra)}
              </p>
            ) : null}
          </>
        );
      }
    },
    {
      id: "gone",
      label: copy.goneQty,
      // Only for an order from the past.
      isAbsent: !showGone,
      isAlwaysShown: true,
      defaultWidth: 116,
      cell: (item) => {
        const row = receiveRows.get(item.id) ?? NO_RECEIVE_ROW;
        if (item.partId === null && !item.isEquipment) return null;
        return (
          <>
            <input
              type="text"
              inputMode="decimal"
              aria-label={`${copy.goneQty}: ${item.partCatalogNumber ?? item.description}`}
              aria-describedby={item.partId ? `receive-stock-${item.id}` : undefined}
              value={row.gone}
              onChange={(e) => setReceiveRows((prev) => {
                const next = new Map(prev);
                next.set(item.id, { ...row, gone: e.target.value });
                return next;
              })}
              className="w-24 rounded-md border border-[var(--color-border-strong)] bg-[var(--color-bg-elevated)] px-2 py-1 text-sm text-[var(--color-text-primary)] outline-none focus:border-[var(--color-border-hover)] focus:ring-2 focus:ring-[var(--color-ring)]"
            />
            {item.partId ? (
              <p id={`receive-stock-${item.id}`} className="mt-1 text-xs text-[var(--color-text-muted)]">
                {copy.inStockNow.replace("{quantity}", item.partCurrentStock ?? "0")}
              </p>
            ) : null}
          </>
        );
      }
    },
    {
      id: "condition",
      label: copy.condition,
      defaultWidth: 160,
      cell: (item) => {
        const row = receiveRows.get(item.id) ?? NO_RECEIVE_ROW;
        if (item.partId === null) return null;
        return (
          <StockConditionSelect
            ariaLabel={`${copy.condition}: ${item.partCatalogNumber}`}
            className="w-36 rounded-md border border-[var(--color-border-strong)] bg-[var(--color-bg-elevated)] px-2 py-1 text-sm text-[var(--color-text-primary)] outline-none focus:border-[var(--color-border-hover)] focus:ring-2 focus:ring-[var(--color-ring)]"
            onChange={(condition) => setReceiveRows((prev) => {
              const next = new Map(prev);
              next.set(item.id, { ...row, condition: condition || RECEIVED_CONDITION });
              return next;
            })}
            value={row.condition}
          />
        );
      }
    },
    {
      id: "location",
      label: copy.location,
      isAlwaysShown: true,
      grows: true,
      defaultWidth: 140,
      cell: (item) => {
        const row = receiveRows.get(item.id) ?? NO_RECEIVE_ROW;
        const equipment = item.isEquipment ? readEquipmentRow(item, row) : null;
        if (equipment ? equipment.ok && !equipment.takesLocation : item.partId === null) {
          return (
            <span className="text-sm italic text-[var(--color-text-muted)]">
              {equipment ? orderEquipmentCopy.receive.staysWhereItIs : copy.noInventoryEffect}
            </span>
          );
        }
        return (
          <LocationTreeSelect
            locations={allLocations}
            locationTree={locationTree}
            copy={copy}
            emptyLabel={item.isEquipment ? orderEquipmentCopy.receive.noLocation : undefined}
            name={`location-${item.id}`}
            selectedId={row.locationId ?? ""}
            buttonClassName={receiveMissingLocationIds.has(item.id)
              ? `flex-1 grid min-h-8 w-full grid-cols-[1fr_auto] items-center gap-2 rounded-md border bg-[var(--color-bg-elevated)] px-2 py-1 text-left text-sm text-[var(--color-text-primary)] outline-none transition border-[var(--color-error-border)] ring-1 ring-[var(--color-error-border)]`
              : undefined}
            onSelectedIdChange={(locationId) => {
              setReceiveMissingLocationIds((prev) => {
                const next = new Set(prev);
                next.delete(item.id);
                return next;
              });
              setReceiveRows((prev) => {
                const next = new Map(prev);
                next.set(item.id, { ...row, locationId });
                return next;
              });
            }}
          />
        );
      }
    }
  ];

  /** Under an equipment line of the receive window: what its pieces become (#895). */
  function renderReceivedEquipment(item: PurchaseOrderItem) {
    const row = receiveRows.get(item.id);
    if (!detail || !row?.equipment) return null;
    return {
      id: `receive-equipment-${item.id}`,
      content: (
        <ReceiveEquipmentFields
          goesBackInto={getReplacedRecord(detail, item)?.name ?? null}
          item={item}
          pieces={piecesHere(row)}
          texts={row.equipment}
          workspaceSlug={workspaceSlug}
          onChange={(equipment) => setReceiveRows((prev) => new Map(prev).set(item.id, { ...row, equipment }))}
        />
      )
    };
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
            filteredCount={ordersQuery.data?.pages[0]?.filteredCount}
            formatCount={(visible, total) =>
              copy.orderCountSummary
                .replace("{visible}", String(visible))
                .replace("{total}", String(total))
            }
            hasActiveFilters={hasActiveFilters}
            onClearFilters={clearFilterValues}
            onConfigureFilters={() => filterBarRef.current?.openConfigure()}
            totalCount={ordersQuery.data?.pages[0]?.totalCount}
            visibleColumnsLabel={copy.visibleColumns}
            setColumnVisible={setColumnVisible}
            filterContent={
              <FilterBar
                ref={filterBarRef}
                configurableFilters={configurableFilters}
                disabled={ordersQuery.isLoading}
                filterOrder={filterOrder}
                filterValues={filterValues}
                filterVisibility={filterVisibility}
                filters={poFilterDefs}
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
                onClick={() => setEditingOrder("new")}
              >
                {copy.newOrder}
              </button>
            }
          />
          {pinnedOrderId ? (
            <PinnedFilterBanner
              label={copy.pinnedFilterLabel}
              clearLabel={copy.clearPinnedFilter}
              onClear={() => {
                setPinnedOrderId(null);
                setSelectedOrderId(null);
                const url = new URL(window.location.href);
                url.searchParams.delete("selectedOrderId");
                url.searchParams.delete("pinnedId");
                window.history.replaceState(window.history.state, "", url.toString());
              }}
            />
          ) : null}

          <ListTable
            table={ordersTable}
            columnDefs={orderColumns}
            setColumnSorting={setColumnSorting}
            setColumnWidth={setColumnWidth}
            hasNextPage={ordersQuery.hasNextPage}
            isEmpty={orders.length === 0}
            isError={ordersQuery.isError}
            isFetchingNextPage={ordersQuery.isFetchingNextPage}
            isInitialLoading={!isOrderConfigLoaded || ordersQuery.isLoading || ordersQuery.isPlaceholderData}
            loadMore={() => void ordersQuery.fetchNextPage()}
            loadingLabel={copy.loadingOrders}
            loadingMoreLabel={copy.loadingMoreOrders}
            emptyState={
              hasActiveFilters && ordersQuery.data?.pages[0]?.totalCount ? (
                <NoMatchesState onClearFilters={clearFilterValues} />
              ) : (
                <p className="px-4 py-10 text-sm text-[var(--color-text-muted)]">{copy.noOrders}</p>
              )
            }
            errorState={<p className="px-4 py-10 text-sm text-[var(--color-error)]">{copy.loadError}</p>}
            onRowClick={(order) => openOrderDetails(order.id)}
            openRowId={(detail ?? selectedOrder)?.id ?? null}
            setColumnOrder={setColumnOrder}
          />
        </ListSection>

        {/* Detail panel */}
        {(() => {
          const panelOrder = detail ?? selectedOrder;
          if (!panelOrder) return null;
          return (
          <DetailPanel
            closeLabel={copy.close}
            {...getOrderActions(panelOrder)}
            figure={
              panelOrder.totalGrossValue === null
                ? undefined
                : {
                    label: copy.totalGrossValue,
                    value: formatOrderAmount(panelOrder.totalGrossValue, panelOrder.currency)
                  }
            }
            listKey="purchase-orders"
            state={
              <span className={`rounded-full px-2 py-0.5 text-xs font-medium ${statusBadgeClass(panelOrder.status)}`}>
                {statusLabel(panelOrder.status)}
              </span>
            }
            subtitle={panelOrder.orderNumber ?? undefined}
            tabs={getPurchaseOrderDetailTabs({
              copy,
              order: detail ?? undefined,
              isFailed: isDetailError || detail === null,
              canWrite,
              closeLabel: copy.close,
              primaryCurrency,
              workspaceSlug,
              isConfirmingPrices: confirmPricesMutation.isPending,
              getErrorMessage: (error) => getErrorMsg(copy, error),
              onAddCost: openCostDialog,
              onConfirmPrices: () =>
                confirmPricesMutation.mutate({ workspaceSlug, orderId: panelOrder.id, pricesChecked: true }),
              onInlineLost: (reason) => addToast(copy.inlineLost.replace("{reason}", () => reason)),
              onReceiptDateChanged: () => showOrderAgain(panelOrder.id, copy.receiptDateChangedToast),
              onReceiptUndone: () => showOrderAgain(panelOrder.id, copy.receiptUndoneToast),
              onRemoveCost: setCostPendingRemove,
              onAddToEquipment: setItemToAdd,
              onAddToEquipmentUndone: () => showOrderAgain(panelOrder.id, orderEquipmentCopy.takeBack.undoneToast),
              onReturnItem: setItemToReturn,
              onReturnUndone: () => showOrderAgain(panelOrder.id, copy.returnUndoneToast),
              onSaveInline: saveInline,
              onSaveParcels: saveParcels
            })}
            title={panelOrder.supplierName}
            workspaceSlug={workspaceSlug}
            onClose={closeOrderDetails}
          />
          );
        })()}
      </ListWithDetails>

      {editingOrder ? (
        <PurchaseOrderDialog
          key={editingOrder === "new" ? "new" : editingOrder.id}
          copy={copy}
          defaults={{
            primaryCurrency,
            priceEntryMode: workspaceDefaultPriceEntryMode,
            taxRate: workspaceDefaultTaxRate
          }}
          getErrorMessage={(error) => getErrorMsg(copy, error)}
          order={editingOrder === "new" ? null : editingOrder}
          state={
            editingOrder === "new" ? undefined : (
              <span className={`rounded-full px-2 py-0.5 text-xs font-medium ${statusBadgeClass(editingOrder.status)}`}>
                {statusLabel(editingOrder.status)}
              </span>
            )
          }
          workspaceSlug={workspaceSlug}
          onClose={() => setEditingOrder(null)}
          onRateRequired={openRateDialog}
          onSaved={(orderId) => {
            setEditingOrder(null);
            reloadOrders();
            if (editingOrder === "new") {
              addToast(copy.createdToast);
              openOrderDetails(orderId);
            } else {
              addToast(copy.updatedToast);
              void refreshDetail(orderId);
            }
          }}
        />
      ) : null}

      {/* Receive items dialog */}
      <DialogShell
        ref={receiveDialogRef}
        closeLabel={copy.close}
        title={copy.receiveItemsTitle}
        titleId="receive-dialog-title"
        description={copy.receiveItemsBody}
        widthClassName="w-[min(54rem,calc(100vw-3rem))]"
        onClose={closeReceiveDialog}
      >
        {receiveDialogOpen ? (
          <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
            <DialogBody className="grid gap-4">
              {detail &&
              detail.additionalCosts.length > 0 &&
              !detail.items.some((item) => item.unitPrice !== null) ? (
                <p className="text-sm text-amber-700">{copy.additionalCostsUnallocatedNotice}</p>
              ) : null}
              <div className="grid justify-items-start gap-1">
                <label className="text-sm font-medium text-[var(--color-text-secondary)]" htmlFor="po-received-at">
                  {copy.receivedDate}
                </label>
                <input
                  id="po-received-at"
                  type="datetime-local"
                  aria-describedby="po-received-at-help"
                  value={receivedDate.value}
                  onChange={(e) => {
                    setReceivedDate({ ...receivedDate, value: e.target.value });
                    setReceiveFormErrors({});
                  }}
                  className="rounded-md border border-[var(--color-border-strong)] bg-[var(--color-bg-elevated)] px-2 py-1 text-sm text-[var(--color-text-primary)] outline-none focus:border-[var(--color-border-hover)] focus:ring-2 focus:ring-[var(--color-ring)]"
                />
                <p id="po-received-at-help" className="text-xs text-[var(--color-text-muted)]">{copy.receivedDateHelp}</p>
                {showGone ? <p className="text-xs text-[var(--color-text-muted)]">{copy.goneHelp}</p> : null}
              </div>
              {lacksLocations ? <p className="text-sm text-amber-700">{copy.noLocations}</p> : null}
              {canReceiveHere ? (
                <InnerList
                  alignTop
                  isTypedIn
                  columns={receiveColumns}
                  getRowKey={(item) => item.id}
                  label={copy.receiveItemsTitle}
                  listKey="purchase-order-receive"
                  renderDetails={renderReceivedEquipment}
                  rows={unreceived}
                />
              ) : null}
            </DialogBody>
            {detail?.currency && detail.currency !== primaryCurrency ? (
              <div className="grid gap-1 px-6 pb-2">
                <label className="text-sm font-medium text-[var(--color-text-secondary)]" htmlFor="po-receipt-rate">
                  {copy.receiptRateLabel}
                </label>
                <input
                  id="po-receipt-rate"
                  type="text"
                  inputMode="decimal"
                  value={receiptRate}
                  placeholder={shownReceiptRate ?? ""}
                  onChange={(e) => setReceiptRate(e.target.value)}
                  className="w-40 rounded-md border border-[var(--color-border-strong)] bg-[var(--color-bg-elevated)] px-2 py-1 text-sm text-[var(--color-text-primary)] outline-none focus:border-[var(--color-border-hover)] focus:ring-2 focus:ring-[var(--color-ring)]"
                />
                <p className="text-xs text-[var(--color-text-muted)]">
                  {copy.receiptRateHelp.replace("{from}", detail.currency).replace("{to}", primaryCurrency)}
                </p>
              </div>
            ) : null}
            <DialogActions
              actionLabel={copy.receiveItems}
              disabled={isMutating || !canReceiveHere}
              error={receiveFormErrors.submit}
              onAction={handleReceiveSubmit}
            />
          </div>
        ) : null}
      </DialogShell>

      {itemToReturn && detail ? (
        <PurchaseOrderReturnDialog
          key={itemToReturn.id}
          closeLabel={copy.close}
          copy={copy.returnDialog}
          equipment={getReturnableRecords(detail, itemToReturn.id)}
          getErrorMessage={(error) => getErrorMsg(copy, error)}
          item={itemToReturn}
          locations={allLocations}
          orderId={detail.id}
          workspaceSlug={workspaceSlug}
          onClose={() => setItemToReturn(null)}
          onReturned={() => {
            addToast(copy.returnedToast);
            void refreshDetail(detail.id);
            reloadOrders();
          }}
        />
      ) : null}

      {itemToAdd && detail ? (
        <PurchaseOrderAddEquipmentDialog
          key={itemToAdd.id}
          closeLabel={copy.close}
          getErrorMessage={(error) => getErrorMsg(copy, error)}
          item={itemToAdd}
          locationCopy={copy}
          locations={allLocations}
          order={detail}
          workspaceSlug={workspaceSlug}
          onAdded={() => showOrderAgain(detail.id, orderEquipmentCopy.add.addedToast)}
          onClose={() => setItemToAdd(null)}
          onRateRequired={openRateDialog}
        />
      ) : null}

      {/* A cost that comes after a receipt (#714); the others are in the order's dialog. */}
      <DialogShell
        ref={costDialogRef}
        closeLabel={copy.close}
        title={copy.addAdditionalCostTitle}
        titleId="additional-cost-dialog-title"
        widthClassName="w-[min(28rem,calc(100vw-3rem))]"
        onClose={closeCostDialog}
      >
        {costDialogOpen ? (
          <form key={dialogFormKey} onSubmit={submitForm(handleCostSubmit)} className="flex min-h-0 flex-1 flex-col overflow-hidden">
            <DialogBody className="grid gap-3">
              <div className="grid gap-2">
                <LabelWithError error={costFormErrors.label} htmlFor="po-cost-label">{copy.costLabel}</LabelWithError>
                <input
                  id="po-cost-label"
                  name="label"
                  type="text"
                  defaultValue={costLabel}
                  onChange={(e) => setCostLabel(e.target.value)}
                  placeholder={copy.costLabelPlaceholder}
                  className={getFieldInputClassName("min-h-10 rounded-md border border-[var(--color-border-strong)] bg-[var(--color-bg-elevated)] px-3 py-1.5 text-sm text-[var(--color-text-primary)] outline-none transition hover:border-[var(--color-border-hover)] focus:border-[var(--color-border-hover)] focus:ring-2 focus:ring-[var(--color-ring)]", Boolean(costFormErrors.label))}
                />
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div className="grid gap-2">
                  <LabelWithError error={costFormErrors.amount} htmlFor="po-cost-amount">
                    {isGrossMode ? copy.costAmountGross : copy.costAmount}
                  </LabelWithError>
                  <input
                    id="po-cost-amount"
                    type="text"
                    inputMode="decimal"
                    value={costAmount}
                    onChange={(e) => setCostAmount(e.target.value)}
                    className={getFieldInputClassName("min-h-10 rounded-md border border-[var(--color-border-strong)] bg-[var(--color-bg-elevated)] px-3 py-1.5 text-sm text-[var(--color-text-primary)] outline-none transition hover:border-[var(--color-border-hover)] focus:border-[var(--color-border-hover)] focus:ring-2 focus:ring-[var(--color-ring)]", Boolean(costFormErrors.amount))}
                  />
                </div>
                <div className="grid gap-2">
                  <label className="text-sm font-medium text-[var(--color-text-secondary)]">
                    {isGrossMode ? copy.costAmount : copy.costAmountGross}
                  </label>
                  <div className="min-h-10 rounded-md border border-[var(--color-border)] bg-[var(--color-bg-subtle)] px-3 py-1.5 text-sm text-[var(--color-text-muted)] flex items-center">
                    {costComputedOpposite}
                  </div>
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div className="grid gap-2">
                  <label htmlFor="po-cost-currency" className="text-sm font-medium text-[var(--color-text-secondary)]">{copy.currency}</label>
                  <select
                    id="po-cost-currency"
                    value={costCurrency}
                    onChange={(e) => setCostCurrency(e.target.value)}
                    className="min-h-10 rounded-md border border-[var(--color-border-strong)] bg-[var(--color-bg-elevated)] px-3 py-1.5 text-sm text-[var(--color-text-primary)] outline-none transition hover:border-[var(--color-border-hover)] focus:border-[var(--color-border-hover)] focus:ring-2 focus:ring-[var(--color-ring)]"
                  >
                    {/* The order's and the cost's own may be codes the list does not have. */}
                    {[...new Set([detail?.currency ?? primaryCurrency, costCurrency, ...CURRENCIES.map((c) => c.code)])]
                      .filter(Boolean)
                      .map((code) => <option key={code} value={code}>{code}</option>)}
                  </select>
                </div>
                <div className="grid gap-2">
                  <LabelWithError error={costFormErrors.taxRate} htmlFor="po-cost-tax-rate">{copy.taxRate}</LabelWithError>
                  <input
                    id="po-cost-tax-rate"
                    name="taxRate"
                    type="text"
                    inputMode="decimal"
                    value={costTaxRate}
                    onChange={(e) => setCostTaxRate(e.target.value)}
                    placeholder={detail?.taxRate ?? copy.taxRatePlaceholder}
                    className={getFieldInputClassName("min-h-10 rounded-md border border-[var(--color-border-strong)] bg-[var(--color-bg-elevated)] px-3 py-1.5 text-sm text-[var(--color-text-primary)] outline-none transition hover:border-[var(--color-border-hover)] focus:border-[var(--color-border-hover)] focus:ring-2 focus:ring-[var(--color-ring)]", Boolean(costFormErrors.taxRate))}
                  />
                </div>
              </div>
              {costHasOwnRate ? (
                <div className="grid justify-items-start gap-2">
                  <label htmlFor="po-cost-rate-day" className="text-sm font-medium text-[var(--color-text-secondary)]">{copy.costRateDay}</label>
                  <input
                    id="po-cost-rate-day"
                    type="date"
                    aria-describedby="po-cost-rate-day-help"
                    value={costRateDay}
                    onChange={(e) => setCostRateDay(e.target.value)}
                    className="min-h-10 rounded-md border border-[var(--color-border-strong)] bg-[var(--color-bg-elevated)] px-3 py-1.5 text-sm text-[var(--color-text-primary)] outline-none transition hover:border-[var(--color-border-hover)] focus:border-[var(--color-border-hover)] focus:ring-2 focus:ring-[var(--color-ring)]"
                  />
                  <p id="po-cost-rate-day-help" className="text-xs leading-5 text-[var(--color-text-muted)]">
                    {copy.costRateDayToday}
                  </p>
                </div>
              ) : null}
              {detail?.lockedAfterReceipt ? (
                <p className="text-xs leading-5 text-[var(--color-text-muted)]">{copy.lateCostHelp}</p>
              ) : null}
            </DialogBody>
            <DialogActions
              actionLabel={copy.addAdditionalCost}
              disabled={isMutating}
              error={costFormErrors.submit}
            />
          </form>
        ) : null}
      </DialogShell>

      {/* Remove additional cost confirmation */}
      <DeleteConfirmationDialog
        body={costPendingRemove?.afterReceipt ? copy.removeLateCostConfirmBody : copy.removeAdditionalCostConfirmBody}
        cancelLabel={copy.cancelDelete}
        closeLabel={copy.close}
        confirmLabel={copy.confirmDelete}
        deleteLabel={copy.removeCost}
        isPending={deleteAdditionalCostMutation.isPending}
        itemName={costPendingRemove?.label ?? ""}
        open={Boolean(costPendingRemove)}
        onCancel={() => setCostPendingRemove(null)}
        onConfirm={() => {
          if (costPendingRemove && selectedOrderId) {
            deleteAdditionalCostMutation.mutate({ workspaceSlug, orderId: selectedOrderId, costId: costPendingRemove.id });
          }
        }}
      />

      {/* Mark as ordered confirmation dialog */}
      <DialogShell
        ref={markOrderedDialogRef}
        closeLabel={copy.close}
        title={copy.markOrderedConfirmTitle}
        titleId="mark-ordered-dialog-title"
        widthClassName="w-[min(28rem,calc(100vw-3rem))]"
        onClose={() => setMarkOrderedForm(null)}
      >
        {markOrderedForm ? (
          <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
            <DialogBody className="grid gap-4">
              <p className="text-sm leading-6 text-[var(--color-text-secondary)]">{copy.markOrderedConfirmBody}</p>
              <div className="grid gap-2">
                <label className="text-sm font-medium text-[var(--color-text-secondary)]" htmlFor="mark-ordered-at">
                  {copy.orderedAt}
                </label>
                <input
                  type="datetime-local"
                  id="mark-ordered-at"
                  value={markOrderedForm.orderedAt}
                  onChange={(e) => setMarkOrderedForm({ ...markOrderedForm, orderedAt: e.target.value, error: "" })}
                  className="min-h-10 rounded-md border border-[var(--color-border-strong)] bg-[var(--color-bg-elevated)] px-3 py-1.5 text-sm text-[var(--color-text-primary)] outline-none transition hover:border-[var(--color-border-hover)] focus:border-[var(--color-border-hover)] focus:ring-2 focus:ring-[var(--color-ring)]"
                />
              </div>
            </DialogBody>
            <DialogActions
              actionLabel={copy.confirm}
              disabled={isMutating}
              error={markOrderedForm.error}
              onAction={() => {
                if (!selectedOrderId) return;
                markOrderedMutation.mutate({
                  workspaceSlug,
                  orderId: selectedOrderId,
                  // Left as it was filled in, it is the moment of the click.
                  ...(markOrderedForm.orderedAt !== markOrderedForm.prefilled
                    ? { orderedAt: fromOrderDateFieldValue(markOrderedForm.orderedAt) }
                    : {}),
                  timeZone: browserTimeZone()
                });
              }}
            />
          </div>
        ) : null}
      </DialogShell>

      {/* Close or cancel confirmation (#408) */}
      <DialogShell
        ref={endOrderDialogRef}
        closeLabel={copy.close}
        title={endOrderMode === "close" ? copy.closeOrderConfirmTitle : copy.cancelOrderConfirmTitle}
        titleId="end-order-dialog-title"
        widthClassName="w-[min(28rem,calc(100vw-3rem))]"
        onClose={() => setEndOrderMode(null)}
      >
        {endOrderMode ? (
          <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
            <DialogBody>
              <p className="text-sm leading-6 text-[var(--color-text-secondary)]">
                {endOrderMode === "close" ? copy.closeOrderConfirmBody : copy.cancelOrderConfirmBody}
              </p>
            </DialogBody>
            <DialogActions
              actionLabel={endOrderMode === "close" ? copy.closeOrder : copy.cancelOrder}
              disabled={isMutating}
              onAction={() => {
                if (selectedOrderId) endOrderMutation.mutate({ workspaceSlug, orderId: selectedOrderId, mode: endOrderMode });
              }}
            />
          </div>
        ) : null}
      </DialogShell>

      {/* Revert to draft confirmation */}
      <DialogShell
        ref={revertToDraftDialogRef}
        closeLabel={copy.close}
        title={copy.revertToDraftConfirmTitle}
        titleId="revert-to-draft-dialog-title"
        widthClassName="w-[min(28rem,calc(100vw-3rem))]"
        onClose={() => setRevertToDraftPending(false)}
      >
        {revertToDraftPending ? (
          <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
            <DialogBody>
              <p className="text-sm leading-6 text-[var(--color-text-secondary)]">{copy.revertToDraftConfirmBody}</p>
            </DialogBody>
            <DialogActions
              actionLabel={copy.confirm}
              disabled={isMutating}
              onAction={() => {
                if (selectedOrderId) revertToDraftMutation.mutate({ workspaceSlug, orderId: selectedOrderId });
              }}
            />
          </div>
        ) : null}
      </DialogShell>

      {/* Delete order confirmation */}
      <DeleteConfirmationDialog
        body={copy.deleteConfirmationBody}
        cancelLabel={copy.cancelDelete}
        closeLabel={copy.close}
        confirmLabel={copy.confirmDelete}
        deleteLabel={copy.deleteOrder}
        isPending={deleteOrderMutation.isPending}
        itemName={orderPendingDelete ? `${orderPendingDelete.supplierName}${orderPendingDelete.orderNumber ? ` · ${orderPendingDelete.orderNumber}` : ""}` : ""}
        open={Boolean(orderPendingDelete)}
        onCancel={() => setOrderPendingDelete(null)}
        onConfirm={() => {
          if (orderPendingDelete) deleteOrderMutation.mutate({ workspaceSlug, orderId: orderPendingDelete.id });
        }}
      />

      {/* Manual exchange rate dialog */}
      <DialogShell
        ref={rateRequiredDialogRef}
        closeLabel={copy.close}
        title={copy.exchangeRateUnavailableTitle}
        titleId="rate-required-dialog-title"
        widthClassName="w-[min(28rem,calc(100vw-3rem))]"
        onClose={() => setRateRequiredState(null)}
      >
        {rateRequiredState ? (
          <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
            <DialogBody className="grid gap-4">
              <p className="text-sm leading-6 text-[var(--color-text-secondary)]">
                {copy.exchangeRateUnavailableBody
                  .replace("{from}", rateRequiredState.from)
                  .replace("{to}", rateRequiredState.to)
                  .replace("{date}", rateRequiredState.date)}
              </p>
              <div className="grid gap-2">
                <label className="text-sm font-medium text-[var(--color-text-secondary)]">
                  {copy.manualRateLabel.replace("{from}", rateRequiredState.from)} {rateRequiredState.to}
                </label>
                <input
                  type="text"
                  inputMode="decimal"
                  value={rateRequiredValue}
                  onChange={(e) => setRateRequiredValue(e.target.value)}
                  className="min-h-10 rounded-md border border-[var(--color-border-strong)] bg-[var(--color-bg-elevated)] px-3 py-1.5 text-sm text-[var(--color-text-primary)] outline-none transition hover:border-[var(--color-border-hover)] focus:border-[var(--color-border-hover)] focus:ring-2 focus:ring-[var(--color-ring)]"
                />
              </div>
            </DialogBody>
            <DialogActions
              actionLabel={copy.manualRateSubmit}
              disabled={saveManualRateMutation.isPending || !rateRequiredValue.trim()}
              error={rateRequiredError}
              onAction={() => {
                saveManualRateMutation.mutate({
                  workspaceSlug,
                  from: rateRequiredState.from,
                  to: rateRequiredState.to,
                  date: rateRequiredState.date,
                  rate: rateRequiredValue
                });
              }}
            />
          </div>
        ) : null}
      </DialogShell>

      <ToastNotice messages={toastMessages} onDismiss={(id) => setToastMessages((msgs) => msgs.filter((m) => m.id !== id))} />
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
  if (error === "additional-costs-locked-after-receive") return copy.additionalCostsLockedNotice;
  if (error === "order-locked-after-receipt") return copy.orderLockedNotice;
  if (error === "duplicate-order-number") return copy.orderNumberTaken;
  if (error === "fractional-quantity-not-allowed") return copy.fractionalQuantityNotAllowed;
  if (error === "concurrent-change-try-again") return copy.concurrentChangeTryAgain;
  if (error === "order-date-required") return copy.orderDateRequired;
  if (error === "invalid-order-date-in-future") return copy.orderDateInFuture;
  if (error === "invalid-received-date-in-future") return copy.receivedDateInFuture;
  if (error === "invalid-received-date-after-entry") return copy.receivedDateAfterEntry;
  if (error === "receipt-already-undone" || error === "purchase-order-receipt-not-found") return copy.receipts.refusals[error] ?? copy.invalidInput;
  if (error === "invalid-received-date-before-order") return copy.receivedDateBeforeOrder;
  if (error === "invalid-rate-date-in-future") return copy.rateDateInFuture;
  if (error === "invalid-gone-quantity") return copy.goneInvalid;
  const equipmentError = orderEquipmentCopy.errors[error];
  if (equipmentError) return equipmentError;
  return copy.invalidInput;
}
