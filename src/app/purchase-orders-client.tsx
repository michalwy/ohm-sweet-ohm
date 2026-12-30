"use client";

import {
  type KeyboardEvent as ReactKeyboardEvent,
  useMemo,
  useRef,
  useState
} from "react";
import { StockConditionSelect } from "@/app/stock-condition-select";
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
  addAdditionalCostForWorkspace,
  addOrderItemForWorkspace,
  deleteAdditionalCostForWorkspace,
  deletePurchaseOrderForWorkspace,
  getPurchaseOrderDetailForWorkspace,
  getPurchaseOrdersForWorkspace,
  markOrderedForWorkspace,
  receiveItemsForWorkspace,
  removeOrderItemForWorkspace,
  revertOrderToDraftForWorkspace,
  closeOrderForWorkspace,
  cancelOrderForWorkspace,
  getExchangeRateForWorkspace,
  saveManualExchangeRateForWorkspace,
  searchSupplierOrganizationsForWorkspace,
  updateAdditionalCostForWorkspace,
  updateOrderItemForWorkspace,
  updatePurchaseOrderForWorkspace
} from "@/server/purchase-orders/purchaseOrderActions";
import { CreatePurchaseOrderDialog } from "@/app/create-purchase-order-dialog";
import { CURRENCIES } from "@/app/currencies";
import { PurchaseOrderReceipts, type PurchaseOrderReceiptsCopy } from "@/app/purchase-order-receipts";
import { PurchaseOrderReturnDialog, type PurchaseOrderReturnCopy } from "@/app/purchase-order-return-dialog";
import { PurchaseOrderReturns, type PurchaseOrderReturnsCopy } from "@/app/purchase-order-returns";
import { describeRefusal } from "@/app/purchase-order-undo-dialog";
import { SupplierPickerCombobox } from "@/app/supplier-picker-combobox";
import { PurchaseOrderPlatformInput, usePurchaseOrderPlatforms } from "@/app/purchase-order-platform-input";
import { PartPickerCombobox, type PartPickerOption } from "@/app/part-picker-combobox";
import { PartLifecycleBadge, type PartLifecycleCopy } from "@/app/part-lifecycle-badge";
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
import { DetailPanel, useDetailsPanelWidth } from "@/app/detail-panel";
import { EmptyCell } from "@/app/list-table-cell";
import { DateDisplay } from "@/app/date-display";
import { MultiAddToPODialog, type MultiAddToPOCopy } from "@/app/multi-add-to-po-dialog";
import { PartLink } from "@/app/entity-links";
import { PinnedFilterBanner } from "@/app/pinned-filter-banner";
import { RECEIVED_CONDITION, type StockCondition } from "@/lib/stockConditions";
import { returnableQuantity } from "@/lib/purchaseOrderReturns";
import { resolvePreselectedLocationId } from "@/lib/defaultLocation";
import { formatUnitAmount } from "@/lib/unitAmount";
import {
  additionalCostToSave,
  effectiveTaxRate,
  inlineLineTotalChange,
  inlineUnitPriceChange,
  itemPriceFields,
  itemPricesToSave,
  lineTotalFor,
  oppositeAmount,
  outstandingQuantity,
  overDeliveredQuantity,
  shownLineTotal,
  shownUnitPrice,
  unitPriceFor
} from "@/lib/purchaseOrderAmounts";
import { fromOrderDateFieldValue, orderDateFieldDay, toOrderDateFieldValue } from "@/lib/orderDateField";

/** Totals (lines, costs, orders) with 2 decimals; unit prices use formatUnitAmount (2 to 4, #414). */
function roundDisplay(n: number): string {
  return n.toFixed(2);
}

type InlinePriceSaveVars = {
  workspaceSlug: string;
  orderId: string;
  itemId: string;
  quantity: string;
  supplierSku?: string | null;
  unitPrice?: string | null;
  lineNetTotal?: string | null;
  unitGrossPrice?: string | null;
  lineGrossTotal?: string | null;
  currency?: string | null;
  taxRate?: string | null;
  notes?: string | null;
};

function InlinePriceCell({
  item,
  isGrossMode,
  orderId,
  workspaceSlug,
  canWrite,
  isReceived,
  isPending,
  onSave,
  onInvalid,
  noAttributeLabel,
  estimateLabel,
  estimateHelp,
}: {
  item: PurchaseOrderItem;
  isGrossMode: boolean;
  orderId: string;
  workspaceSlug: string;
  canWrite: boolean;
  isReceived: boolean;
  isPending: boolean;
  onSave: (vars: InlinePriceSaveVars) => void;
  onInvalid: () => void;
  noAttributeLabel: string;
  estimateLabel: string;
  estimateHelp: string;
}) {
  const [editing, setEditing] = useState(false);
  const [inputValue, setInputValue] = useState("");
  const inputRef = useRef<HTMLInputElement>(null);
  const cancelledRef = useRef(false);

  const pricing = { grossMode: isGrossMode };
  const displayPrice = shownUnitPrice(item, pricing);

  function startEditing() {
    if (!canWrite || isReceived || isPending) return;
    setInputValue(displayPrice ?? "");
    setEditing(true);
    cancelledRef.current = false;
    requestAnimationFrame(() => {
      inputRef.current?.select();
    });
  }

  function commit() {
    if (cancelledRef.current) {
      cancelledRef.current = false;
      setEditing(false);
      return;
    }
    setEditing(false);
    // Left as it was opened, the cell saves nothing (#595).
    const change = inlineUnitPriceChange(inputValue, item, pricing);
    if (change.kind === "unchanged") return;
    if (change.kind === "invalid") {
      onInvalid();
      return;
    }
    onSave({
      workspaceSlug,
      orderId,
      itemId: item.id,
      quantity: item.quantity,
      supplierSku: item.supplierSku,
      ...change.prices,
      currency: item.currency ?? null,
      taxRate: item.taxRate ?? null,
      notes: item.notes ?? null,
    });
  }

  function handleKeyDown(e: ReactKeyboardEvent<HTMLInputElement>) {
    if (e.key === "Enter") {
      e.preventDefault();
      inputRef.current?.blur();
    } else if (e.key === "Escape") {
      cancelledRef.current = true;
      inputRef.current?.blur();
    }
  }

  const editable = canWrite && !isReceived;
  const displayText = displayPrice != null
    ? `${displayPrice}${item.currency ? ` ${item.currency}` : ""}`
    : noAttributeLabel;

  return (
    <td
      className={`relative px-3 py-2 text-right font-mono text-[var(--color-text-secondary)] whitespace-nowrap${editable && !editing ? " cursor-pointer" : ""}${isPending ? " opacity-60" : ""}`}
      onClick={!editing && editable ? startEditing : undefined}
    >
      {/* Invisible anchor — always reserves the column width */}
      <span
        aria-hidden={editing || undefined}
        className={editing ? "invisible pointer-events-none" : (editable ? "hover:underline decoration-dotted underline-offset-2" : undefined)}
        title={!editing && displayPrice != null ? `${item.unitPrice}${item.currency ? ` ${item.currency}` : ""}` : undefined}
      >
        {displayText}
      </span>
      {item.priceEstimated ? (
        <div className="font-sans text-xs text-amber-700" title={estimateHelp}>
          {estimateLabel}
        </div>
      ) : null}
      {editing && (
        <input
          ref={inputRef}
          autoFocus
          type="text"
          inputMode="decimal"
          value={inputValue}
          onChange={(e) => setInputValue(e.target.value)}
          onKeyDown={handleKeyDown}
          onBlur={commit}
          className="absolute left-3 right-3 top-1/2 -translate-y-1/2 rounded border border-[var(--color-border-hover)] bg-[var(--color-bg-elevated)] px-1.5 py-0.5 text-sm text-right font-mono text-[var(--color-text-primary)] outline-none focus:border-[var(--color-border-hover)] focus:ring-1 focus:ring-[var(--color-ring)]"
        />
      )}
    </td>
  );
}

function InlineLineTotalCell({
  item,
  isGrossMode,
  orderId,
  workspaceSlug,
  canWrite,
  isReceived,
  isPending,
  onSave,
  onInvalid,
  noAttributeLabel,
}: {
  item: PurchaseOrderItem;
  isGrossMode: boolean;
  orderId: string;
  workspaceSlug: string;
  canWrite: boolean;
  isReceived: boolean;
  isPending: boolean;
  onSave: (vars: InlinePriceSaveVars) => void;
  onInvalid: () => void;
  noAttributeLabel: string;
}) {
  const [editing, setEditing] = useState(false);
  const [inputValue, setInputValue] = useState("");
  const inputRef = useRef<HTMLInputElement>(null);
  const cancelledRef = useRef(false);

  const pricing = { grossMode: isGrossMode };
  const displayTotal = shownLineTotal(item, pricing);

  function startEditing() {
    if (!canWrite || isReceived || isPending) return;
    setInputValue(displayTotal ?? "");
    setEditing(true);
    cancelledRef.current = false;
    requestAnimationFrame(() => {
      inputRef.current?.select();
    });
  }

  function commit() {
    if (cancelledRef.current) {
      cancelledRef.current = false;
      setEditing(false);
      return;
    }
    setEditing(false);
    // Left as it was opened, the cell saves nothing (#595).
    const change = inlineLineTotalChange(inputValue, item, pricing);
    if (change.kind === "unchanged") return;
    if (change.kind === "invalid") {
      onInvalid();
      return;
    }
    onSave({
      workspaceSlug,
      orderId,
      itemId: item.id,
      quantity: item.quantity,
      supplierSku: item.supplierSku,
      ...change.prices,
      currency: item.currency ?? null,
      taxRate: item.taxRate ?? null,
      notes: item.notes ?? null,
    });
  }

  function handleKeyDown(e: ReactKeyboardEvent<HTMLInputElement>) {
    if (e.key === "Enter") {
      e.preventDefault();
      inputRef.current?.blur();
    } else if (e.key === "Escape") {
      cancelledRef.current = true;
      inputRef.current?.blur();
    }
  }

  const editable = canWrite && !isReceived;
  const displayText = displayTotal != null
    ? `${displayTotal}${item.currency ? ` ${item.currency}` : ""}`
    : noAttributeLabel;

  return (
    <td
      className={`relative px-3 py-2 text-right font-mono text-[var(--color-text-secondary)] whitespace-nowrap${editable && !editing ? " cursor-pointer" : ""}${isPending ? " opacity-60" : ""}`}
      onClick={!editing && editable ? startEditing : undefined}
    >
      {/* Invisible anchor — always reserves the column width */}
      <span
        aria-hidden={editing || undefined}
        className={editing ? "invisible pointer-events-none" : (editable ? "hover:underline decoration-dotted underline-offset-2" : undefined)}
        title={!editing && item.lineNetValue != null ? `${item.lineNetValue}${item.currency ? ` ${item.currency}` : ""}` : undefined}
      >
        {displayText}
      </span>
      {editing && (
        <input
          ref={inputRef}
          autoFocus
          type="text"
          inputMode="decimal"
          value={inputValue}
          onChange={(e) => setInputValue(e.target.value)}
          onKeyDown={handleKeyDown}
          onBlur={commit}
          className="absolute left-3 right-3 top-1/2 -translate-y-1/2 rounded border border-[var(--color-border-hover)] bg-[var(--color-bg-elevated)] px-1.5 py-0.5 text-sm text-right font-mono text-[var(--color-text-primary)] outline-none focus:border-[var(--color-border-hover)] focus:ring-1 focus:ring-[var(--color-ring)]"
        />
      )}
    </td>
  );
}


type Copy = PartLifecycleCopy & {
  newOrder: string;
  newOrderTitle: string;
  editOrderTitle: string;
  supplier: string;
  chooseSupplier: string;
  noSuppliers: string;
  loadingSuppliers: string;
  orderNumber: string;
  orderNumberPlaceholder: string;
  notes: string;
  notesPlaceholder: string;
  supplierSku: string;
  createOrder: string;
  saveChanges: string;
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
  items: string;
  itemsPlural: string;
  ordered: string;
  received: string;
  remaining: string;
  part: string;
  quantity: string;
  receivedQty: string;
  condition: string;
  location: string;
  chooseLocation: string;
  noLocations: string;
  searchLocations: string;
  noMatchingLocations: string;
  expandLocation: string;
  collapseLocation: string;
  unitPrice: string;
  lineTotal: string;
  currency: string;
  chooseCurrency: string;
  taxRate: string;
  taxRateShort: string;
  taxRatePlaceholder: string;
  taxRateHelp: string;
  grossUnitPrice: string;
  grossLineTotal: string;
  addItem: string;
  editItem: string;
  removeItem: string;
  removeItemConfirmBody: string;
  noItems: string;
  searchParts: string;
  loadingParts: string;
  searchPartsPlaceholder: string;
  noMatchingParts: string;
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
  itemAddedToast: string;
  itemUpdatedToast: string;
  itemRemovedToast: string;
  receivedToast: string;
  nameRequired: string;
  quantityRequired: string;
  partRequired: string;
  locationRequired: string;
  invalidInput: string;
  fractionalQuantityNotAllowed: string;
  concurrentChangeTryAgain: string;
  orderDateRequired: string;
  orderDateInFuture: string;
  orderNumberTaken: string;
  permissionDenied: string;
  requestFailed: string;
  orderedAt: string;
  receivedAt: string;
  created: string;
  createdBy: string;
  supplierOrderNumber: string;
  supplierOrderNumberPlaceholder: string;
  platform: string;
  platformPlaceholder: string;
  filterPlatform: string;
  noAttribute: string;
  totalNetValue: string;
  totalGrossValue: string;
  totalNetValuePrimary: string;
  totalGrossValuePrimary: string;
  orderTotals: string;
  additionalCosts: string;
  additionalCostsEmpty: string;
  additionalCostsLockedNotice: string;
  /** Shown in the receive dialog when the order has additional costs and no priced line (#493). */
  additionalCostsUnallocatedNotice: string;
  orderLockedNotice: string;
  orderLockedFieldsNotice: string;
  addAdditionalCost: string;
  addAdditionalCostTitle: string;
  editAdditionalCost: string;
  editAdditionalCostTitle: string;
  costLabel: string;
  costLabelPlaceholder: string;
  costAmount: string;
  costAmountGross: string;
  removeCost: string;
  removeAdditionalCostConfirmBody: string;
  /** For a cost added after a receipt (#714). */
  removeLateCostConfirmBody: string;
  /** Why such a cost stays, by error code; filled in like `receipts.refusals`. */
  lateCostRefusals: Record<string, string>;
  /** In the dialog, once something was received. */
  lateCostHelp: string;
  /** `{date}` and `{rate}` are filled in: "1 USD = 0.92 EUR". */
  costRate: string;
  /** `{amount}` is filled in, with its currency. */
  lateCostInStock: string;
  lateCostAwaiting: string;
  lateCostOnOrderOnly: string;
  additionalCostAddedToast: string;
  additionalCostUpdatedToast: string;
  additionalCostRemovedToast: string;
  labelRequired: string;
  unitPriceInvalid: string;
  priceEstimated: string;
  priceEstimatedHelp: string;
  pricesEstimatedNotice: string;
  pricesEstimatedLockedNotice: string;
  confirmPrices: string;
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
  priceEntryMode: string;
  priceEntryModeNet: string;
  priceEntryModeGross: string;
  exchangeRateUnavailableTitle: string;
  exchangeRateUnavailableBody: string;
  manualRateLabel: string;
  estimatedRate: string;
  rateSourceProvider: string;
  rateSourceManual: string;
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
  costRateDay: string;
  /** What an empty day means: today's rate, or for a cost that has one, the rate it keeps. */
  costRateDayToday: string;
  costRateDayKept: string;
  rateDateInFuture: string;
  receiptRateInvalid: string;
  manualRateSubmit: string;
  multiAdd: MultiAddToPOCopy;
  nonInventoryItem: string;
  addOtherItem: string;
  otherItemType: string;
  itemDescription: string;
  itemDescriptionPlaceholder: string;
  descriptionRequired: string;
  noInventoryEffect: string;
  /** Under an item's received quantity, once some of it went back (#423); `{quantity}` is filled in. */
  returnedCount: string;
  /** Beside it while replacements are on order; `{quantity}` is filled in. */
  awaitedCount: string;
  returnItem: string;
  returnedToast: string;
  returns: PurchaseOrderReturnsCopy;
  returnUndoneToast: string;
  returnDialog: PurchaseOrderReturnCopy;
  receipts: PurchaseOrderReceiptsCopy;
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
};

const NO_RECEIVE_ROW: ReceiveRowState = { quantity: "", gone: "", locationId: null, condition: RECEIVED_CONDITION };

/** Whether every piece of a line is gone, so that none needs a location. */
const isAllGone = (row: ReceiveRowState) => row.gone.trim() !== "" && Number(row.gone) === Number(row.quantity);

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

  const { data: allSuppliers } = useQuery({
    queryKey: ["supplier-search", workspaceSlug, ""],
    queryFn: async () => {
      const result = await searchSupplierOrganizationsForWorkspace({ workspaceSlug, searchQuery: undefined });
      return result.ok ? result.data : [];
    },
    staleTime: 30_000,
  });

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
  const [orderDialogMode, setOrderDialogMode] = useState<"edit" | null>(null);
  const [createOrderDialogOpen, setCreateOrderDialogOpen] = useState(false);
  const [editingOrder, setEditingOrder] = useState<PurchaseOrderSummary | null>(null);
  const [orderPendingDelete, setOrderPendingDelete] = useState<PurchaseOrderSummary | null>(null);
  // The "Mark as ordered" window while it is open: its order date, and the text it was filled in with.
  const [markOrderedForm, setMarkOrderedForm] = useState<{ prefilled: string; orderedAt: string; error: string } | null>(null);
  const [revertToDraftPending, setRevertToDraftPending] = useState(false);
  const [endOrderMode, setEndOrderMode] = useState<"close" | "cancel" | null>(null);
  const [receiptRate, setReceiptRate] = useState("");
  /** The receive window's date (#788); as it was filled in, it is the moment of the click. */
  const [receivedDate, setReceivedDate] = useState({ value: "", prefilled: "" });
  const [itemDialogMode, setItemDialogMode] = useState<"create" | "edit" | null>(null);
  const [editingItem, setEditingItem] = useState<PurchaseOrderItem | null>(null);
  const [itemType, setItemType] = useState<"part" | "other">("part");
  const [itemDescription, setItemDescription] = useState("");
  const [itemPendingRemove, setItemPendingRemove] = useState<PurchaseOrderItem | null>(null);
  const [receiveDialogOpen, setReceiveDialogOpen] = useState(false);
  const [itemToReturn, setItemToReturn] = useState<PurchaseOrderItem | null>(null);
  const [receiveRows, setReceiveRows] = useState<Map<string, ReceiveRowState>>(new Map());
  const [partSearchQuery, setPartSearchQuery] = useState("");
  const [selectedPartId, setSelectedPartId] = useState<string | null>(null);
  const [orderFormErrors, setOrderFormErrors] = useState<Record<string, string>>({});
  const [itemFormErrors, setItemFormErrors] = useState<Record<string, string>>({});
  const [receiveFormErrors, setReceiveFormErrors] = useState<Record<string, string>>({});
  const [receiveMissingLocationIds, setReceiveMissingLocationIds] = useState<Set<string>>(new Set());
  const [itemUnitPrice, setItemUnitPrice] = useState("");
  const [itemLineTotal, setItemLineTotal] = useState("");
  const [itemQuantity, setItemQuantity] = useState("1");
  const [itemTaxRate, setItemTaxRate] = useState("");
  const [itemCurrency, setItemCurrency] = useState("");
  const [dialogFormKey, setDialogFormKey] = useState(0);
  const [multiAddPOOpen, setMultiAddPOOpen] = useState(false);
  const [toastMessages, setToastMessages] = useState<ToastMessage[]>([]);
  const filterBarRef = useRef<FilterBarHandle>(null);
  const nextToastIdRef = useRef(0);
  const orderDialogRef = useRef<HTMLDialogElement>(null);
  const createOrderDialogRef = useRef<HTMLDialogElement>(null);
  const itemDialogRef = useRef<HTMLDialogElement>(null);
  const receiveDialogRef = useRef<HTMLDialogElement>(null);
  const markOrderedDialogRef = useRef<HTMLDialogElement>(null);
  const revertToDraftDialogRef = useRef<HTMLDialogElement>(null);
  const endOrderDialogRef = useRef<HTMLDialogElement>(null);
  const costDialogRef = useRef<HTMLDialogElement>(null);
  const [costDialogMode, setCostDialogMode] = useState<"create" | "edit" | null>(null);
  const [editingCost, setEditingCost] = useState<PurchaseOrderAdditionalCost | null>(null);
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
      { id: "orderNumber", label: copy.orderNumber, group: "base", defaultWidth: 160, minWidth: 80 },
      { id: "status", label: copy.status, group: "base", defaultWidth: 120, minWidth: 80, sortable: true },
      { id: "itemCount", label: copy.items, group: "base", defaultWidth: 100, minWidth: 64, sortable: true, align: "right" as const },
      { id: "supplierOrderNumber", label: copy.supplierOrderNumber, group: "base", defaultWidth: 160, minWidth: 80, defaultVisible: false },
      { id: "platform", label: copy.platform, group: "base", defaultWidth: 140, minWidth: 80, defaultVisible: false },
      { id: "createdAt", label: copy.created, group: "base", defaultWidth: 160, minWidth: 100, defaultVisible: false, sortable: true },
      { id: "createdBy", label: copy.createdBy, group: "base", defaultWidth: 160, minWidth: 100, defaultVisible: false },
      { id: "orderedAt", label: copy.orderedAt, group: "base", defaultWidth: 160, minWidth: 100, defaultVisible: false },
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

  const { data: platforms } = usePurchaseOrderPlatforms(workspaceSlug);

  const poFilterDefs = useMemo<FilterDefinition[]>(
    () => [
      {
        id: "search",
        label: copy.searchOrders,
        type: "text",
        urlParam: "q",
        debounceMs: 300,
        alwaysVisible: true
      },
      {
        id: "status",
        label: copy.filterStatus,
        type: "choice",
        urlParam: "status",
        defaultVisible: true,
        choiceOptions: [
          { id: "DRAFT", label: copy.statusDraft },
          { id: "ORDERED", label: copy.statusOrdered },
          { id: "RECEIVED", label: copy.statusReceived },
          { id: "CLOSED", label: copy.statusClosed },
          { id: "CANCELLED", label: copy.statusCancelled }
        ]
      },
      {
        id: "supplier",
        label: copy.filterSupplier,
        type: "select",
        urlParam: "supplier",
        defaultVisible: true,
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
        choiceOptions: (platforms ?? []).map((platform) => ({ id: platform, label: platform }))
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
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [copy.searchOrders, copy.filterStatus, copy.statusDraft, copy.statusOrdered, copy.statusReceived, copy.filterSupplier, copy.filterPlatform, copy.filterOrderedAt, copy.filterReceivedAt, copy.filterTotalValue, platforms, workspaceSlug]
  );

  const { filterValues, setFilterValue, clearFilterValues, hasActiveFilters } =
    useFilterUrlState(poFilterDefs);

  const { filterVisibility, filterOrder, configurableFilters, setFilterVisible, setFilterOrder } =
    useListFilterConfiguration({
      storageKey: `oso:filter-config:purchase-orders:${workspaceSlug}`,
      filters: poFilterDefs
    });

  const debouncedSearch = useDebouncedValue(filterValues.search ?? "", 300);

  // --- Orders data ---

  const activeSorting = sorting[0] ?? null;

  const orderFilters = {
    search: debouncedSearch,
    status: filterValues.status,
    supplier: filterValues.supplier,
    platform: filterValues.platform,
    orderedAt: filterValues.orderedAt,
    receivedAt: filterValues.receivedAt,
    totalValue: filterValues.totalValue
  };

  const ordersQuery = useListPages({
    queryKey: ["purchase-orders", workspaceSlug, { sorting, pinnedOrderId, ...orderFilters }],
    enabled: isOrderConfigLoaded,
    serverPage: initialPage,
    isPlainList: sorting.length === 0 && !pinnedOrderId && !Object.values(orderFilters).some(Boolean),
    readPage: async (cursor) => {
      const result = await getPurchaseOrdersForWorkspace({
        workspaceSlug,
        cursor,
        sortBy: (activeSorting?.id ?? null) as PurchaseOrderSortBy | null,
        sortDirection: activeSorting ? (activeSorting.desc ? "desc" : "asc") : null,
        pinnedId: pinnedOrderId,
        searchQuery: debouncedSearch || null,
        statusFilter: (filterValues.status || null) as PurchaseOrderStatusValue | null,
        supplierIdFilter: filterValues.supplier || null,
        platformFilter: filterValues.platform || null,
        orderedAtFilter: filterValues.orderedAt || null,
        receivedAtFilter: filterValues.receivedAt || null,
        totalNetValueFilter: filterValues.totalValue || null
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

  function refreshDetail(orderId: string) {
    void getPurchaseOrderDetailForWorkspace({ workspaceSlug, orderId }).then((result) => {
      if (result.ok) {
        queryClient.setQueryData(["purchase-order-detail", workspaceSlug, orderId], result.data);
      }
    });
  }

  // --- Detail query ---

  const { data: orderDetail } = useQuery({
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

  const updateOrderMutation = useMutation({
    mutationFn: updatePurchaseOrderForWorkspace,
    onSuccess: (result, variables) => {
      if (!result.ok) {
        if (result.error === "exchange-rate-unavailable" && result.errorDetails) {
          openRateDialog(result.errorDetails, () => updateOrderMutation.mutate(variables));
          return;
        }
        setOrderFormErrors({ submit: getErrorMsg(copy, result.error) });
        return;
      }
      closeOrderDialog();
      addToast(copy.updatedToast);
      // The open detail panel works prices out with the order's tax rate, which may have changed (#590).
      refreshDetail(variables.orderId);
      reloadOrders();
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
      refreshDetail(variables.orderId);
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
      refreshDetail(variables.orderId);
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
      refreshDetail(variables.orderId);
      reloadOrders();
    }
  });

  const addItemMutation = useMutation({
    mutationFn: addOrderItemForWorkspace,
    onSuccess: (result, variables) => {
      if (!result.ok) {
        if (result.error === "exchange-rate-unavailable" && result.errorDetails) {
          openRateDialog(result.errorDetails, () => addItemMutation.mutate(variables));
          return;
        }
        setItemFormErrors({ submit: getErrorMsg(copy, result.error) });
        return;
      }
      closeItemDialog();
      addToast(copy.itemAddedToast);
      refreshDetail(variables.orderId);
      reloadOrders();
    }
  });

  const updateItemMutation = useMutation({
    mutationFn: updateOrderItemForWorkspace,
    onSuccess: (result, variables) => {
      if (!result.ok) {
        if (result.error === "exchange-rate-unavailable" && result.errorDetails) {
          openRateDialog(result.errorDetails, () => updateItemMutation.mutate(variables));
          return;
        }
        setItemFormErrors({ submit: getErrorMsg(copy, result.error) });
        return;
      }
      closeItemDialog();
      addToast(copy.itemUpdatedToast);
      refreshDetail(variables.orderId);
      reloadOrders();
    }
  });

  const updateItemPriceMutation = useMutation({
    mutationFn: updateOrderItemForWorkspace,
    onSuccess: (result, variables) => {
      if (!result.ok) {
        if (result.error === "exchange-rate-unavailable" && result.errorDetails) {
          openRateDialog(result.errorDetails, () => updateItemPriceMutation.mutate(variables));
          return;
        }
        addToast(getErrorMsg(copy, result.error));
        return;
      }
      addToast(copy.itemUpdatedToast);
      refreshDetail(variables.orderId);
      reloadOrders();
    }
  });

  const confirmPricesMutation = useMutation({
    mutationFn: updatePurchaseOrderForWorkspace,
    onSuccess: (result, variables) => {
      if (!result.ok) { addToast(getErrorMsg(copy, result.error)); return; }
      addToast(copy.pricesCheckedToast);
      refreshDetail(variables.orderId);
    }
  });

  const removeItemMutation = useMutation({
    mutationFn: removeOrderItemForWorkspace,
    onSuccess: (result, variables) => {
      if (!result.ok) { addToast(getErrorMsg(copy, result.error)); return; }
      setItemPendingRemove(null);
      addToast(copy.itemRemovedToast);
      refreshDetail(variables.orderId);
      reloadOrders();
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
      if (result.data.overDeliveries.length > 0) {
        addToast(copy.overDeliveryToast.replace("{count}", String(result.data.overDeliveries.length)));
      }
      refreshDetail(variables.orderId);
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
      refreshDetail(variables.orderId);
      reloadOrders();
    }
  });

  const updateAdditionalCostMutation = useMutation({
    mutationFn: updateAdditionalCostForWorkspace,
    onSuccess: (result, variables) => {
      if (!result.ok) {
        if (result.error === "exchange-rate-unavailable" && result.errorDetails) {
          openRateDialog(result.errorDetails, () => updateAdditionalCostMutation.mutate(variables));
          return;
        }
        setCostFormErrors({ submit: getErrorMsg(copy, result.error) });
        return;
      }
      closeCostDialog();
      addToast(copy.additionalCostUpdatedToast);
      refreshDetail(variables.orderId);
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
      refreshDetail(variables.orderId);
      reloadOrders();
    }
  });

  // --- URL sync & panel ---

  function openOrderDetails(orderId: string) {
    setSelectedOrderId(orderId);
    const url = new URL(window.location.href);
    url.searchParams.set("selectedOrderId", orderId);
    window.history.replaceState(window.history.state, "", url.toString());
  }

  function closeOrderDetails() {
    setSelectedOrderId(null);
    const url = new URL(window.location.href);
    url.searchParams.delete("selectedOrderId");
    window.history.replaceState(window.history.state, "", url.toString());
  }

  const {
    width: detailsPanelWidth,
    hasLoaded: hasLoadedDetailsPanelWidth,
    startResizing: startResizingDetailsPanel
  } = useDetailsPanelWidth(`oso:purchase-orders-details-panel-width:${workspaceSlug}`, 400);

  const selectedOrder = selectedOrderId
    ? (orders.find((o) => o.id === selectedOrderId) ?? null)
    : null;

  // --- Dialog helpers ---

  function openCreateOrderDialog() {
    setCreateOrderDialogOpen(true);
    window.requestAnimationFrame(() => openDialog(createOrderDialogRef.current));
  }

  function closeCreateOrderDialog() {
    closeDialog(createOrderDialogRef.current);
    setCreateOrderDialogOpen(false);
  }

  function openEditOrderDialog(order: PurchaseOrderSummary) {
    setEditingOrder(order);
    setOrderDialogMode("edit");
    setOrderFormErrors({});
    setDialogFormKey((k) => k + 1);
    window.requestAnimationFrame(() => openDialog(orderDialogRef.current));
  }

  function closeOrderDialog() {
    closeDialog(orderDialogRef.current);
    setOrderDialogMode(null);
    setEditingOrder(null);
    setOrderFormErrors({});
  }

  function openCreateItemDialog() {
    setEditingItem(null);
    setItemDialogMode("create");
    setItemType("part");
    setItemDescription("");
    setItemFormErrors({});
    setSelectedPartId(null);
    setPartSearchQuery("");
    setItemUnitPrice("");
    setItemLineTotal("");
    setItemQuantity("1");
    setItemTaxRate(orderPricing.orderTaxRate ?? "");
    setItemCurrency(orderDetail?.currency ?? selectedOrder?.currency ?? "");
    setDialogFormKey((k) => k + 1);
    window.requestAnimationFrame(() => openDialog(itemDialogRef.current));
  }

  function openEditItemDialog(item: PurchaseOrderItem) {
    setEditingItem(item);
    setItemDialogMode("edit");
    setItemType(item.partId !== null ? "part" : "other");
    setItemDescription(item.description ?? "");
    setItemFormErrors({});
    setSelectedPartId(item.partId);
    setPartSearchQuery("");
    // The stored line total, not unit price × quantity, which would drift (10 / 3 × 3 = 9.99).
    const fields = itemPriceFields(item, orderPricing);
    setItemQuantity(fields.quantity);
    setItemTaxRate(fields.taxRate);
    setItemCurrency(item.currency ?? "");
    setItemUnitPrice(fields.unitPrice);
    setItemLineTotal(fields.lineTotal);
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
    setItemUnitPrice("");
    setItemLineTotal("");
    setItemQuantity("1");
  }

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
            item.partId === null
              ? ""
              : resolvePreselectedLocationId(
                  item.partDefaultLocationId,
                  workspaceDefaultLocationId,
                  assignableLocations
                ),
          condition: RECEIVED_CONDITION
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
    refreshDetail(detail.id);
    window.requestAnimationFrame(() => openDialog(receiveDialogRef.current));
  }

  function closeReceiveDialog() {
    closeDialog(receiveDialogRef.current);
    setReceiveDialogOpen(false);
    setReceiveFormErrors({});
    setReceiveMissingLocationIds(new Set());
  }

  function openCreateCostDialog() {
    setCostDialogMode("create");
    setEditingCost(null);
    setCostFormErrors({});
    setCostLabel("");
    setCostAmount("");
    setCostTaxRate("");
    setCostCurrency(detail?.currency ?? primaryCurrency);
    setCostRateDay("");
    setDialogFormKey((k) => k + 1);
    window.requestAnimationFrame(() => openDialog(costDialogRef.current));
  }

  function openEditCostDialog(cost: PurchaseOrderAdditionalCost) {
    setCostDialogMode("edit");
    setEditingCost(cost);
    setCostFormErrors({});
    setCostLabel(cost.label);
    setCostTaxRate(cost.taxRate ?? "");
    const mode = detail?.priceEntryMode ?? selectedOrder?.priceEntryMode ?? "net";
    const shown = cost.entered ?? cost;
    setCostAmount(mode === "gross" ? (shown.grossAmount ?? shown.amount) : shown.amount);
    setCostCurrency(cost.entered?.currency ?? detail?.currency ?? primaryCurrency);
    setCostRateDay("");
    setDialogFormKey((k) => k + 1);
    window.requestAnimationFrame(() => openDialog(costDialogRef.current));
  }

  function closeCostDialog() {
    closeDialog(costDialogRef.current);
    setCostDialogMode(null);
    setEditingCost(null);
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

    if (costDialogMode === "create" && selectedOrderId) {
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
    } else if (editingCost && selectedOrderId) {
      updateAdditionalCostMutation.mutate({
        workspaceSlug,
        orderId: selectedOrderId,
        costId: editingCost.id,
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

  function handleOrderSubmit(formData: FormData) {
    const supplierId = getString(formData, "supplierId");
    if (!supplierId && !editingOrder?.lockedAfterReceipt) { setOrderFormErrors({ supplier: copy.nameRequired }); return; }

    if (editingOrder?.lockedAfterReceipt) {
      // Only the notes, the supplier's order number and the platform can change once anything is
      // received (#407, #435); the other fields stay as they are.
      updateOrderMutation.mutate({
        workspaceSlug,
        orderId: editingOrder.id,
        supplierOrderNumber: getString(formData, "supplierOrderNumber") || null,
        platform: getString(formData, "platform") || null,
        notes: getString(formData, "notes") || null
      });
    } else if (editingOrder) {
      updateOrderMutation.mutate({
        workspaceSlug,
        orderId: editingOrder.id,
        supplierId,
        orderNumber: getString(formData, "orderNumber") || null,
        supplierOrderNumber: getString(formData, "supplierOrderNumber") || null,
        platform: getString(formData, "platform") || null,
        currency: getString(formData, "currency") || null,
        taxRate: getString(formData, "taxRate") || null,
        // The order date goes out only when it was changed: a save of anything else leaves the
        // date, and with it the order's rate day and converted figures, alone (#520).
        ...(editingOrder.status === "ORDERED" &&
        getString(formData, "orderedAt") !== toOrderDateFieldValue(editingOrder.orderedAt)
          ? { orderedAt: fromOrderDateFieldValue(getString(formData, "orderedAt")), timeZone: browserTimeZone() }
          : {}),
        notes: getString(formData, "notes") || null
      });
    }
  }

  function handleItemSubmit(formData: FormData) {
    const quantity = getString(formData, "quantity");

    if (itemType === "part") {
      if (!selectedPartId) { setItemFormErrors({ part: copy.partRequired }); return; }
    } else if (!itemDescription.trim()) {
      setItemFormErrors({ part: copy.descriptionRequired });
      return;
    }
    if (!quantity) { setItemFormErrors({ quantity: copy.quantityRequired }); return; }

    // The line total goes along, so that it is kept as typed instead of being worked out from the
    // rounded unit price.
    const read = itemPricesToSave(
      { quantity: itemQuantity, unitPrice: itemUnitPrice, lineTotal: itemLineTotal, taxRate: itemTaxRate },
      orderPricing,
      itemDialogMode === "edit" ? editingItem : null
    );
    if (!read.ok) {
      const messages = { unitPrice: copy.unitPriceInvalid, lineTotal: copy.lineTotalInvalid, taxRate: copy.taxRateInvalid };
      setItemFormErrors({ [read.field]: messages[read.field] });
      return;
    }
    const { prices } = read;

    if (itemDialogMode === "create" && selectedOrderId) {
      if (itemType === "part" && selectedPartId) {
        addItemMutation.mutate({
          workspaceSlug,
          orderId: selectedOrderId,
          partId: selectedPartId,
          quantity,
          ...prices,
          currency: getString(formData, "currency") || null,
          taxRate: getString(formData, "taxRate") || null,
          supplierSku: getString(formData, "supplierSku") || null,
          notes: getString(formData, "notes") || null
        });
      } else if (itemType === "other") {
        addItemMutation.mutate({
          workspaceSlug,
          orderId: selectedOrderId,
          description: itemDescription.trim(),
          quantity,
          ...prices,
          currency: getString(formData, "currency") || null,
          taxRate: getString(formData, "taxRate") || null,
          supplierSku: getString(formData, "supplierSku") || null,
          notes: getString(formData, "notes") || null
        });
      }
    } else if (editingItem && selectedOrderId) {
      updateItemMutation.mutate({
        workspaceSlug,
        orderId: selectedOrderId,
        itemId: editingItem.id,
        quantity,
        description: editingItem.partId === null ? itemDescription : undefined,
        ...prices,
        currency: getString(formData, "currency") || null,
        taxRate: getString(formData, "taxRate") || null,
        supplierSku: getString(formData, "supplierSku") || null,
        notes: getString(formData, "notes") || null
      });
    }
  }

  function handleReceiveSubmit() {
    if (!selectedOrderId) return;
    const itemsToReceive: Array<{
      itemId: string;
      quantity: string;
      goneQuantity: string | null;
      locationId: string | null;
      condition: StockCondition | null;
    }> = [];

    const missingLocations = new Set<string>();
    for (const [itemId, row] of receiveRows) {
      if (!row.quantity.trim() || Number(row.quantity) <= 0) continue;
      const item = unreceived.find((i) => i.id === itemId);
      const isNonInventory = item?.partId === null || item?.partId === undefined;
      const gone = !isNonInventory && showGone ? row.gone.trim() : "";
      if (!isNonInventory && !row.locationId && !(gone && isAllGone(row))) { missingLocations.add(itemId); continue; }
      itemsToReceive.push({
        itemId,
        quantity: row.quantity,
        goneQuantity: gone || null,
        locationId: row.locationId || null,
        condition: isNonInventory ? null : row.condition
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
    (costCurrency !== (detail?.currency ?? primaryCurrency) || (costDialogMode === "create" && (detail?.lockedAfterReceipt ?? false)));
  const detailItems = useMemo(() => detail?.items ?? [], [detail]);
  // Once anything is received, items, prices and order details are fixed; only notes change (#407).
  const detailLocked = detail?.lockedAfterReceipt ?? false;
  /** Prices carried over from a shopping list and not checked yet (#712). */
  const estimatedPriceCount = detailItems.filter((item) => item.priceEstimated).length;
  const editingLocked = editingOrder?.lockedAfterReceipt ?? false;
  const existingParts = useMemo(
    () => new Map(
      detailItems
        .filter((item): item is typeof item & { partId: string } => item.partId !== null)
        .map((item) => [item.partId, item.quantity])
    ),
    [detailItems]
  );
  // Received items can go back to the supplier in any state of the order (#423).
  const showReturns = canWrite && detailItems.some((item) => returnableQuantity(item) !== "0");
  const unreceived = detailItems.filter((item) => item.outstandingQuantity !== "0");

  const isGrossMode = (detail?.priceEntryMode ?? selectedOrder?.priceEntryMode ?? "net") === "gross";
  const orderPricing = { grossMode: isGrossMode, orderTaxRate: detail ? detail.taxRate : selectedOrder?.taxRate };
  // Every figure worked out here uses the rate the line or cost is saved with (#590).
  const itemRate = { grossMode: isGrossMode, taxRate: effectiveTaxRate(itemTaxRate, orderPricing.orderTaxRate) };
  const itemComputedOppositeUnit = oppositeAmount(itemUnitPrice, { ...itemRate, format: formatUnitAmount });
  const itemComputedOppositeLine = oppositeAmount(itemLineTotal, { ...itemRate, format: roundDisplay });
  const costComputedOpposite = oppositeAmount(costAmount, {
    grossMode: isGrossMode,
    taxRate: effectiveTaxRate(costTaxRate, orderPricing.orderTaxRate),
    format: roundDisplay
  });

  const isMutating =
    updateOrderMutation.isPending ||
    addItemMutation.isPending ||
    updateItemMutation.isPending ||
    receiveItemsMutation.isPending ||
    markOrderedMutation.isPending ||
    revertToDraftMutation.isPending ||
    endOrderMutation.isPending ||
    saveManualRateMutation.isPending ||
    addAdditionalCostMutation.isPending ||
    updateAdditionalCostMutation.isPending;

  function statusLabel(status: PurchaseOrderStatusValue) {
    if (status === "DRAFT") return copy.statusDraft;
    if (status === "ORDERED") return copy.statusOrdered;
    if (status === "CLOSED") return copy.statusClosed;
    if (status === "CANCELLED") return copy.statusCancelled;
    return copy.statusReceived;
  }

  function statusBadgeClass(status: PurchaseOrderStatusValue) {
    if (status === "DRAFT" || status === "CANCELLED") return "bg-[var(--color-bg-muted)] text-[var(--color-text-secondary)]";
    if (status === "ORDERED") return "bg-amber-100 text-amber-800";
    return "bg-[var(--color-success-soft)] text-[var(--color-success)]";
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
                className="min-h-8 rounded-md border border-[var(--color-border-strong)] bg-[var(--color-bg-elevated)] px-2.5 py-1 text-sm font-medium text-[var(--color-text-secondary)] transition hover:border-[var(--color-border-hover)] hover:bg-[var(--color-bg-subtle)] focus:outline-none focus:ring-2 focus:ring-[var(--color-ring-strong)] focus:ring-offset-2 disabled:cursor-not-allowed disabled:bg-[var(--color-bg-subtle)] disabled:text-[var(--color-text-placeholder)]"
                disabled={!canWrite || row.original.status === "CANCELLED"}
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  openEditOrderDialog(row.original);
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
                  disabled:
                    !canWrite ||
                    row.original.status === "RECEIVED" ||
                    row.original.status === "CLOSED" ||
                    row.original.lockedAfterReceipt ||
                    deleteOrderMutation.isPending,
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

  return (
    <>
      <div className="flex min-h-0 flex-1 gap-4">
        {/* Main list */}
        <section className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-lg border border-[var(--color-border)] bg-[var(--color-bg-elevated)] shadow-sm">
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
                onClick={openCreateOrderDialog}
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
            emptyState={<p className="px-4 py-10 text-sm text-[var(--color-text-muted)]">{copy.noOrders}</p>}
            errorState={<p className="px-4 py-10 text-sm text-[var(--color-error)]">{copy.loadError}</p>}
            onRowClick={(order) => openOrderDetails(order.id)}
            getRowHighlightClass={(order) => order.id === selectedOrderId ? "bg-[var(--color-bg-muted)]" : ""}
            setColumnOrder={setColumnOrder}
          />
        </section>

        {/* Detail panel */}
        {(() => {
          const panelOrder = detail ?? selectedOrder;
          if (!panelOrder || !hasLoadedDetailsPanelWidth) return null;
          return (
        <DetailPanel
            closeLabel={copy.close}
            subtitle={panelOrder.orderNumber ?? undefined}
            title={panelOrder.supplierName}
            width={detailsPanelWidth}
            onClose={closeOrderDetails}
            onStartResize={startResizingDetailsPanel}
          >
            {/* Status + actions */}
            <div className="flex flex-wrap items-center gap-2">
              <span className={`rounded-full px-2 py-0.5 text-xs font-medium ${statusBadgeClass(panelOrder.status)}`}>
                {statusLabel(panelOrder.status)}
              </span>
              {detail?.status === "DRAFT" ? (
                <button
                  className="min-h-8 rounded-md border border-[var(--color-border-strong)] bg-[var(--color-bg-elevated)] px-3 text-sm font-medium text-[var(--color-text-secondary)] transition hover:border-[var(--color-border-hover)] hover:bg-[var(--color-bg-subtle)] disabled:cursor-not-allowed disabled:opacity-60"
                  type="button"
                  disabled={!canWrite || detailItems.length === 0}
                  onClick={() => {
                    const now = toOrderDateFieldValue(new Date());
                    setMarkOrderedForm({ prefilled: now, orderedAt: now, error: "" });
                    window.requestAnimationFrame(() => openDialog(markOrderedDialogRef.current));
                  }}
                >
                  {copy.markOrdered}
                </button>
              ) : null}
              {detail?.status === "ORDERED" && unreceived.length > 0 ? (
                <button
                  className="min-h-8 rounded-md border border-[var(--color-border-strong)] bg-[var(--color-bg-elevated)] px-3 text-sm font-medium text-[var(--color-text-secondary)] transition hover:border-[var(--color-border-hover)] hover:bg-[var(--color-bg-subtle)] disabled:cursor-not-allowed disabled:opacity-60"
                  type="button"
                  disabled={!canWrite || assignableLocations.length === 0}
                  onClick={openReceiveDialog}
                >
                  {copy.receiveItems}
                </button>
              ) : null}
              {detail?.status === "ORDERED" ? (
                <button
                  className="min-h-8 rounded-md border border-[var(--color-border-strong)] bg-[var(--color-bg-elevated)] px-3 text-sm font-medium text-[var(--color-text-secondary)] transition hover:border-[var(--color-border-hover)] hover:bg-[var(--color-bg-subtle)] disabled:cursor-not-allowed disabled:opacity-60"
                  type="button"
                  disabled={!canWrite}
                  onClick={() => {
                    // Once anything is received the order can only be closed; before, only cancelled (#408).
                    setEndOrderMode(detailLocked ? "close" : "cancel");
                    window.requestAnimationFrame(() => openDialog(endOrderDialogRef.current));
                  }}
                >
                  {detailLocked ? copy.closeOrder : copy.cancelOrder}
                </button>
              ) : null}
              {detail?.status === "ORDERED" && !detailLocked ? (
                <button
                  className="min-h-8 rounded-md border border-[var(--color-border-strong)] bg-[var(--color-bg-elevated)] px-3 text-sm font-medium text-[var(--color-text-secondary)] transition hover:border-[var(--color-border-hover)] hover:bg-[var(--color-bg-subtle)] disabled:cursor-not-allowed disabled:opacity-60"
                  type="button"
                  disabled={!canWrite}
                  onClick={() => {
                    setRevertToDraftPending(true);
                    window.requestAnimationFrame(() => openDialog(revertToDraftDialogRef.current));
                  }}
                >
                  {copy.revertToDraft}
                </button>
              ) : null}
            </div>

            {/* Items section */}
            <section className="grid gap-2">
              <div className="flex items-center justify-between">
                <h3 className="text-sm font-semibold text-[var(--color-text-primary)]">{copy.items}</h3>
                {!isFinalStatus(detail?.status) && !detailLocked ? (
                  <div className="flex items-center gap-2">
                    <button
                      className="inline-flex min-h-8 items-center rounded-md border border-[var(--color-border-strong)] bg-[var(--color-bg-elevated)] px-3 text-sm font-medium text-[var(--color-text-secondary)] transition hover:border-[var(--color-border-hover)] hover:bg-[var(--color-bg-subtle)] disabled:cursor-not-allowed disabled:opacity-60"
                      type="button"
                      disabled={!canWrite}
                      onClick={() => setMultiAddPOOpen(true)}
                    >
                      {copy.multiAdd.pickerTitle}
                    </button>
                    <button
                      className="inline-flex min-h-8 items-center rounded-md bg-[var(--color-accent)] px-3 text-sm font-semibold text-white transition hover:brightness-95 disabled:cursor-not-allowed disabled:opacity-60"
                      type="button"
                      disabled={!canWrite}
                      onClick={openCreateItemDialog}
                    >
                      {copy.addItem}
                    </button>
                  </div>
                ) : null}
              </div>

              {detail && estimatedPriceCount > 0 && !isFinalStatus(detail.status) ? (
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-900">
                  <p className="min-w-0 flex-1">
                    {(detailLocked ? copy.pricesEstimatedLockedNotice : copy.pricesEstimatedNotice).replace(
                      "{count}",
                      String(estimatedPriceCount)
                    )}
                  </p>
                  <button
                    className="min-h-8 rounded-md border border-amber-300 bg-[var(--color-bg-elevated)] px-3 text-sm font-medium text-[var(--color-text-secondary)] transition hover:bg-[var(--color-bg-subtle)] disabled:cursor-not-allowed disabled:opacity-60"
                    type="button"
                    disabled={!canWrite || confirmPricesMutation.isPending}
                    onClick={() => confirmPricesMutation.mutate({ workspaceSlug, orderId: detail.id, pricesChecked: true })}
                  >
                    {copy.confirmPrices}
                  </button>
                </div>
              ) : null}

              {detailItems.length === 0 ? (
                <p className="rounded-md border border-[var(--color-border)] bg-[var(--color-bg-subtle)] px-3 py-2 text-sm text-[var(--color-text-secondary)]">
                  {copy.noItems}
                </p>
              ) : (
                <div className="overflow-x-auto rounded-md border border-[var(--color-border)]">
                  <table className="w-full min-w-max border-collapse text-left text-sm">
                    <thead>
                      <tr className="border-b border-[var(--color-border)] bg-[var(--color-bg-subtle)]">
                        <th className="px-3 py-2 font-semibold text-[var(--color-text-secondary)]">{copy.part}</th>
                        <th className="px-3 py-2 text-right font-semibold text-[var(--color-text-secondary)] whitespace-nowrap">
                          {isGrossMode ? copy.grossUnitPrice : copy.unitPrice}
                        </th>
                        <th className="px-3 py-2 text-right font-semibold text-[var(--color-text-secondary)] whitespace-nowrap">{copy.taxRateShort}</th>
                        <th className="px-3 py-2 text-right font-semibold text-[var(--color-text-secondary)] whitespace-nowrap">
                          {isGrossMode ? copy.grossLineTotal : copy.lineTotal}
                        </th>
                        <th className="px-3 py-2 text-right font-semibold text-[var(--color-text-secondary)] whitespace-nowrap">{copy.quantity}</th>
                        <th className="px-3 py-2 text-right font-semibold text-[var(--color-text-secondary)] whitespace-nowrap">{copy.received}</th>
                        {showReturns ? <th className="px-3 py-2" /> : null}
                        {!isFinalStatus(detail?.status) && !detailLocked ? (
                          <th className="px-3 py-2" />
                        ) : null}
                      </tr>
                    </thead>
                    <tbody>
                      {detailItems.map((item) => {
                        // All that was ordered came, and no replacement is awaited (#423).
                        const isFullyReceived = outstandingQuantity(item) === "0" && item.outstandingQuantity === "0";
                        return (
                          <tr key={item.id} className={`group border-b border-[var(--color-border)] last:border-b-0 ${
                              // The Return button at the end stays as clear as it is usable.
                              !isFullyReceived ? "" : showReturns ? "[&>td:not(:last-child)]:opacity-60" : "opacity-60"
                            }`}>
                            <td className="px-3 py-2">
                              {item.partId ? (
                                <>
                                  <div className="flex flex-wrap items-center gap-1.5 font-medium text-[var(--color-text-primary)]">
                                    <PartLink partId={item.partId} name={item.partCatalogNumber ?? item.partId} />
                                    <PartLifecycleBadge
                                      badgeLabels={copy.lifecycleBadgeLabels}
                                      labels={copy.lifecycleStatusLabels}
                                      status={item.partLifecycleStatus}
                                    />
                                  </div>
                                  <div className="text-xs text-[var(--color-text-muted)]">{item.manufacturerName}</div>
                                </>
                              ) : (
                                <>
                                  <div className="font-medium text-[var(--color-text-primary)]">{item.description ?? "—"}</div>
                                  <div className="text-xs italic text-[var(--color-text-muted)]">{copy.nonInventoryItem}</div>
                                </>
                              )}
                            </td>
                            <InlinePriceCell
                              item={item}
                              isGrossMode={isGrossMode}
                              orderId={detail?.id ?? ""}
                              workspaceSlug={workspaceSlug}
                              canWrite={canWrite}
                              isReceived={isFinalStatus(detail?.status) || detailLocked}
                              isPending={updateItemPriceMutation.isPending}
                              onSave={updateItemPriceMutation.mutate}
                              onInvalid={() => addToast(copy.unitPriceInvalid)}
                              noAttributeLabel={copy.noAttribute}
                              estimateLabel={copy.priceEstimated}
                              estimateHelp={copy.priceEstimatedHelp}
                            />
                            <td className="px-3 py-2 text-right text-[var(--color-text-muted)] whitespace-nowrap">
                              {`${effectiveTaxRate(item.taxRate, detail?.taxRate) ?? 0}%`}
                            </td>
                            <InlineLineTotalCell
                              item={item}
                              isGrossMode={isGrossMode}
                              orderId={detail?.id ?? ""}
                              workspaceSlug={workspaceSlug}
                              canWrite={canWrite}
                              isReceived={isFinalStatus(detail?.status) || detailLocked}
                              isPending={updateItemPriceMutation.isPending}
                              onSave={updateItemPriceMutation.mutate}
                              onInvalid={() => addToast(copy.lineTotalInvalid)}
                              noAttributeLabel={copy.noAttribute}
                            />
                            <td className="px-3 py-2 text-right text-[var(--color-text-secondary)] whitespace-nowrap">{item.quantity}</td>
                            <td className="px-3 py-2 text-right text-[var(--color-text-secondary)] whitespace-nowrap">
                              {item.receivedQuantity}
                              {isFullyReceived ? (
                                <span className="ml-1 text-xs text-[var(--color-success)]">✓</span>
                              ) : null}
                              {item.returnedQuantity !== "0" ? (
                                <div className="text-xs text-[var(--color-text-muted)]">
                                  {copy.returnedCount.replace("{quantity}", item.returnedQuantity)}
                                </div>
                              ) : null}
                              {item.returnedQuantity !== "0" && item.outstandingQuantity !== "0" ? (
                                <div className="text-xs text-amber-700">
                                  {copy.awaitedCount.replace("{quantity}", item.outstandingQuantity)}
                                </div>
                              ) : null}
                            </td>
                            {showReturns ? (
                              <td className="px-3 py-2 text-right">
                                {returnableQuantity(item) !== "0" ? (
                                  <button
                                    aria-label={`${copy.returnItem}: ${item.partCatalogNumber ?? item.description ?? ""}`}
                                    className="min-h-7 whitespace-nowrap rounded border border-[var(--color-border-strong)] bg-[var(--color-bg-elevated)] px-2 py-0.5 text-xs font-medium text-[var(--color-text-secondary)] transition hover:border-[var(--color-border-hover)] hover:bg-[var(--color-bg-subtle)]"
                                    type="button"
                                    onClick={() => setItemToReturn(item)}
                                  >
                                    {copy.returnItem}
                                  </button>
                                ) : null}
                              </td>
                            ) : null}
                            {!isFinalStatus(detail?.status) && !detailLocked ? (
                              <td className="px-3 py-2">
                                <div className="flex justify-end gap-1">
                                  <Tooltip label={copy.editItem}>
                                    <button
                                      aria-label={copy.editItem}
                                      className="min-h-7 rounded border border-[var(--color-border-strong)] bg-[var(--color-bg-elevated)] px-2 py-0.5 text-xs font-medium text-[var(--color-text-secondary)] transition hover:border-[var(--color-border-hover)] hover:bg-[var(--color-bg-subtle)] disabled:cursor-not-allowed disabled:opacity-60"
                                      disabled={!canWrite}
                                      type="button"
                                      onClick={() => openEditItemDialog(item)}
                                    >
                                      <svg aria-hidden="true" className="h-3.5 w-3.5" fill="none" viewBox="0 0 20 20" xmlns="http://www.w3.org/2000/svg">
                                        <path d="M13.9 3.3a1.5 1.5 0 0 1 2.1 0l.7.7a1.5 1.5 0 0 1 0 2.1l-8.4 8.4-3.3.8.8-3.3 8.4-8.4Z" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" strokeWidth="1.5" />
                                      </svg>
                                    </button>
                                  </Tooltip>
                                  <Tooltip label={copy.removeItem}>
                                    <button
                                      aria-label={copy.removeItem}
                                      className="min-h-7 rounded border border-[var(--color-error-border)] bg-[var(--color-bg-elevated)] px-2 py-0.5 text-xs font-medium text-[var(--color-error)] transition hover:bg-[var(--color-error-soft)] disabled:cursor-not-allowed disabled:opacity-60"
                                      disabled={!canWrite || removeItemMutation.isPending}
                                      type="button"
                                      onClick={() => setItemPendingRemove(item)}
                                    >
                                      <svg aria-hidden="true" className="h-3.5 w-3.5" fill="none" viewBox="0 0 20 20" xmlns="http://www.w3.org/2000/svg">
                                        <path d="M5.5 6h9m-7.5 0V4.75A1.75 1.75 0 0 1 8.75 3h2.5A1.75 1.75 0 0 1 13 4.75V6m-6.5 0 .6 9.1A1.75 1.75 0 0 0 8.84 16.75h2.32a1.75 1.75 0 0 0 1.74-1.65L13.5 6M8.75 8.5v5m2.5-5v5" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" strokeWidth="1.5" />
                                      </svg>
                                    </button>
                                  </Tooltip>
                                </div>
                              </td>
                            ) : null}
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}

              {detail && detail.receipts.length > 0 ? (
                <PurchaseOrderReceipts
                  canWrite={canWrite}
                  closeLabel={copy.close}
                  copy={copy.receipts}
                  getErrorMessage={(error) => getErrorMsg(copy, error)}
                  items={detailItems}
                  orderId={detail.id}
                  receipts={detail.receipts}
                  workspaceSlug={workspaceSlug}
                  onUndone={() => {
                    addToast(copy.receiptUndoneToast);
                    refreshDetail(detail.id);
                    reloadOrders();
                  }}
                />
              ) : null}

              {detail && detail.returns.length > 0 ? (
                <PurchaseOrderReturns
                  canWrite={canWrite}
                  closeLabel={copy.close}
                  copy={copy.returns}
                  getErrorMessage={(error) => getErrorMsg(copy, error)}
                  items={detailItems}
                  orderId={detail.id}
                  returns={detail.returns}
                  workspaceSlug={workspaceSlug}
                  onUndone={() => {
                    addToast(copy.returnUndoneToast);
                    refreshDetail(detail.id);
                    reloadOrders();
                  }}
                />
              ) : null}

              {detail?.status === "ORDERED" && detailLocked ? (
                <p className="text-xs text-[var(--color-text-placeholder)]">{copy.orderLockedNotice}</p>
              ) : null}

              {detail ? (
                <div className="mt-3 rounded-md border border-[var(--color-border)] bg-[var(--color-bg-subtle)] px-3 py-2.5 grid gap-1.5 text-sm">
                  <div className="flex items-center justify-between">
                    <p className="text-xs font-semibold uppercase tracking-wide text-[var(--color-text-muted)]">{copy.additionalCosts}</p>
                    {canWrite && detail.status !== "CANCELLED" ? (
                      <button
                        type="button"
                        className="text-xs font-medium text-[var(--color-accent)] hover:underline"
                        onClick={openCreateCostDialog}
                      >
                        {copy.addAdditionalCost}
                      </button>
                    ) : null}
                  </div>
                  {detail.additionalCosts.length === 0 ? (
                    <p className="text-[var(--color-text-placeholder)]">{copy.additionalCostsEmpty}</p>
                  ) : (
                    detail.additionalCosts.map((cost) => (
                      <div key={cost.id}>
                        <div className="flex items-center justify-between gap-4">
                          <span className="text-[var(--color-text-secondary)]">{cost.label}</span>
                          <div className="flex items-center gap-2">
                            <span className="font-mono text-[var(--color-text-primary)]">
                              {isGrossMode ? (cost.grossAmount ?? cost.amount) : cost.amount}{detail.currency ? ` ${detail.currency}` : ""}
                            </span>
                            {canWrite && (cost.afterReceipt || !detail.additionalCostsLocked) ? (
                              <div className="flex items-center gap-1">
                                {cost.afterReceipt ? null : (
                                  <Tooltip label={copy.editAdditionalCost}>
                                    <button
                                      aria-label={copy.editAdditionalCost}
                                      className="min-h-6 rounded border border-[var(--color-border-strong)] bg-[var(--color-bg-elevated)] px-1.5 py-0.5 text-xs font-medium text-[var(--color-text-secondary)] transition hover:border-[var(--color-border-hover)] hover:bg-[var(--color-bg-subtle)]"
                                      type="button"
                                      onClick={() => openEditCostDialog(cost)}
                                    >
                                      <svg aria-hidden="true" className="h-3 w-3" fill="none" viewBox="0 0 20 20" xmlns="http://www.w3.org/2000/svg">
                                        <path d="M13.9 3.3a1.5 1.5 0 0 1 2.1 0l.7.7a1.5 1.5 0 0 1 0 2.1l-8.4 8.4-3.3.8.8-3.3 8.4-8.4Z" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" strokeWidth="1.5" />
                                      </svg>
                                    </button>
                                  </Tooltip>
                                )}
                                <Tooltip label={copy.removeCost}>
                                  <button
                                    aria-label={copy.removeCost}
                                    className="min-h-6 rounded border border-[var(--color-error-border)] bg-[var(--color-bg-elevated)] px-1.5 py-0.5 text-xs font-medium text-[var(--color-error)] transition hover:bg-[var(--color-error-soft)]"
                                    type="button"
                                    onClick={() => setCostPendingRemove(cost)}
                                  >
                                    <svg aria-hidden="true" className="h-3 w-3" fill="none" viewBox="0 0 20 20" xmlns="http://www.w3.org/2000/svg">
                                      <path d="M5.5 6h9m-7.5 0V4.75A1.75 1.75 0 0 1 8.75 3h2.5A1.75 1.75 0 0 1 13 4.75V6m-6.5 0 .6 9.1A1.75 1.75 0 0 0 8.84 16.75h2.32a1.75 1.75 0 0 0 1.74-1.65L13.5 6M8.75 8.5v5m2.5-5v5" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" strokeWidth="1.5" />
                                    </svg>
                                  </button>
                                </Tooltip>
                              </div>
                            ) : null}
                          </div>
                        </div>
                        <CostDetails
                          copy={copy}
                          cost={cost}
                          grossMode={isGrossMode}
                          orderCurrency={detail.currency}
                          primaryCurrency={primaryCurrency}
                        />
                      </div>
                    ))
                  )}
                  {detail.additionalCostsLocked ? (
                    <p className="text-xs text-[var(--color-text-placeholder)]">{copy.additionalCostsLockedNotice}</p>
                  ) : null}
                </div>
              ) : null}

              {(() => {
                if (!detail) return null;
                const { totalNetValue, totalGrossValue, totalNetValuePrimary, totalGrossValuePrimary } = detail;
                if (!totalNetValue && !totalGrossValue) return null;
                const showPrimary =
                  totalNetValuePrimary != null &&
                  detail.currency != null &&
                  detail.currency !== primaryCurrency;
                return (
                  <div className="mt-3 rounded-md border border-[var(--color-border)] bg-[var(--color-bg-subtle)] px-3 py-2.5 grid gap-1.5 text-sm">
                    <p className="text-xs font-semibold uppercase tracking-wide text-[var(--color-text-muted)]">{copy.orderTotals}</p>
                    <div className="flex justify-between gap-4">
                      <span className="text-[var(--color-text-secondary)]">{copy.totalNetValue}</span>
                      <div className="text-right">
                        <span className="font-mono text-[var(--color-text-primary)]">{totalNetValue}{detail.currency ? ` ${detail.currency}` : ""}</span>
                        {showPrimary ? <div className="font-mono text-xs text-[var(--color-text-placeholder)]">≈{totalNetValuePrimary} {primaryCurrency}</div> : null}
                      </div>
                    </div>
                    <div className="flex justify-between gap-4">
                      <span className="text-[var(--color-text-secondary)]">{copy.totalGrossValue}</span>
                      <div className="text-right">
                        <span className="font-mono text-[var(--color-text-primary)]">{totalGrossValue}{detail.currency ? ` ${detail.currency}` : ""}</span>
                        {showPrimary ? <div className="font-mono text-xs text-[var(--color-text-placeholder)]">≈{totalGrossValuePrimary} {primaryCurrency}</div> : null}
                      </div>
                    </div>
                    {detail.estimatedExchangeRate && detail.currency ? (
                      // An estimate: receipts are costed at their own day's rate (#411).
                      <p className="text-xs text-[var(--color-text-muted)]">
                        {copy.estimatedRate
                          .replace("{from}", detail.currency)
                          .replace("{rate}", detail.estimatedExchangeRate.rate)
                          .replace("{to}", primaryCurrency)}{" "}
                        ({(detail.estimatedExchangeRate.source === "MANUAL" ? copy.rateSourceManual : copy.rateSourceProvider).replace(
                          "{date}",
                          detail.estimatedExchangeRate.date
                        )})
                      </p>
                    ) : null}
                  </div>
                );
              })()}
            </section>
          </DetailPanel>
          );
        })()}
      </div>

      {/* Edit order dialog */}
      <DialogShell
        ref={orderDialogRef}
        closeLabel={copy.close}
        title={copy.editOrderTitle}
        titleId="order-dialog-title"
        widthClassName="w-[min(32rem,calc(100vw-3rem))]"
        onClose={closeOrderDialog}
      >
        {orderDialogMode ? (
          <form
            key={dialogFormKey}
            className="flex min-h-0 flex-1 flex-col overflow-hidden"
            onSubmit={submitForm(handleOrderSubmit)}
          >
            <DialogBody className="grid gap-4">
              {editingLocked ? (
                <p className="text-sm text-[var(--color-text-secondary)]">{copy.orderLockedFieldsNotice}</p>
              ) : null}
              <div className="grid gap-2">
                <LabelWithError error={orderFormErrors.supplier} htmlFor="order-supplier">
                  {copy.supplier}
                </LabelWithError>
                <SupplierPickerCombobox
                  workspaceSlug={workspaceSlug}
                  inputId="order-supplier"
                  placeholder={copy.chooseSupplier}
                  noItemsLabel={copy.noSuppliers}
                  loadingLabel={copy.loadingSuppliers}
                  initialValue={editingOrder ? { id: editingOrder.supplierId, name: editingOrder.supplierName } : null}
                  disabled={editingLocked}
                  offersNew
                />
              </div>
              <div className="grid gap-2">
                <label className="text-sm font-medium text-[var(--color-text-secondary)]" htmlFor="order-number">
                  {copy.orderNumber}
                </label>
                <input
                  id="order-number"
                  name="orderNumber"
                  placeholder={copy.orderNumberPlaceholder}
                  defaultValue={editingOrder?.orderNumber ?? ""}
                  disabled={editingLocked}
                  className="min-h-10 rounded-md border border-[var(--color-border-strong)] bg-[var(--color-bg-elevated)] px-3 py-1.5 text-sm text-[var(--color-text-primary)] outline-none transition hover:border-[var(--color-border-hover)] focus:border-[var(--color-border-hover)] focus:ring-2 focus:ring-[var(--color-ring)]"
                />
              </div>
              <div className="grid gap-2">
                <label className="text-sm font-medium text-[var(--color-text-secondary)]" htmlFor="order-supplier-order-number">
                  {copy.supplierOrderNumber}
                </label>
                <input
                  id="order-supplier-order-number"
                  name="supplierOrderNumber"
                  placeholder={copy.supplierOrderNumberPlaceholder}
                  defaultValue={editingOrder?.supplierOrderNumber ?? ""}
                  className="min-h-10 rounded-md border border-[var(--color-border-strong)] bg-[var(--color-bg-elevated)] px-3 py-1.5 text-sm text-[var(--color-text-primary)] outline-none transition hover:border-[var(--color-border-hover)] focus:border-[var(--color-border-hover)] focus:ring-2 focus:ring-[var(--color-ring)]"
                />
              </div>
              <PurchaseOrderPlatformInput
                workspaceSlug={workspaceSlug}
                id="order-platform"
                label={copy.platform}
                placeholder={copy.platformPlaceholder}
                defaultValue={editingOrder?.platform}
              />
              <div className="grid grid-cols-2 gap-3">
                <div className="grid gap-2">
                  <label className="text-sm font-medium text-[var(--color-text-secondary)]">
                    {copy.currency}
                  </label>
                  <input type="hidden" name="currency" value={editingOrder?.currency ?? ""} />
                  <div className="min-h-10 rounded-md border border-[var(--color-border)] bg-[var(--color-bg-subtle)] px-3 py-1.5 text-sm text-[var(--color-text-muted)] flex items-center">
                    {editingOrder?.currency || "—"}
                  </div>
                </div>
                <div className="grid gap-2">
                  <label className="text-sm font-medium text-[var(--color-text-secondary)]" htmlFor="order-tax-rate">
                    {copy.taxRate}
                  </label>
                  <input
                    id="order-tax-rate"
                    name="taxRate"
                    type="text"
                    inputMode="decimal"
                    placeholder={copy.taxRatePlaceholder}
                    defaultValue={editingOrder?.taxRate ?? ""}
                    disabled={editingLocked}
                    className="min-h-10 rounded-md border border-[var(--color-border-strong)] bg-[var(--color-bg-elevated)] px-3 py-1.5 text-sm text-[var(--color-text-primary)] outline-none transition hover:border-[var(--color-border-hover)] focus:border-[var(--color-border-hover)] focus:ring-2 focus:ring-[var(--color-ring)]"
                  />
                </div>
              </div>
              <div className="grid gap-2">
                <label className="text-sm font-medium text-[var(--color-text-secondary)]">
                  {copy.priceEntryMode}
                </label>
                <div className="min-h-10 rounded-md border border-[var(--color-border)] bg-[var(--color-bg-subtle)] px-3 py-1.5 text-sm text-[var(--color-text-muted)] flex items-center capitalize">
                  {editingOrder?.priceEntryMode === "gross" ? copy.priceEntryModeGross : copy.priceEntryModeNet}
                </div>
              </div>
              {editingOrder?.status === "ORDERED" ? (
                <div className="grid gap-2">
                  <label className="text-sm font-medium text-[var(--color-text-secondary)]" htmlFor="order-ordered-at">
                    {copy.orderedAt}
                  </label>
                  <input
                    type="datetime-local"
                    id="order-ordered-at"
                    name="orderedAt"
                    defaultValue={toOrderDateFieldValue(editingOrder.orderedAt)}
                    disabled={editingLocked}
                    className="min-h-10 rounded-md border border-[var(--color-border-strong)] bg-[var(--color-bg-elevated)] px-3 py-1.5 text-sm text-[var(--color-text-primary)] outline-none transition hover:border-[var(--color-border-hover)] focus:border-[var(--color-border-hover)] focus:ring-2 focus:ring-[var(--color-ring)]"
                  />
                </div>
              ) : null}
              <div className="grid gap-2">
                <label className="text-sm font-medium text-[var(--color-text-secondary)]" htmlFor="order-notes">
                  {copy.notes}
                </label>
                <textarea
                  id="order-notes"
                  name="notes"
                  rows={3}
                  placeholder={copy.notesPlaceholder}
                  defaultValue={editingOrder?.notes ?? ""}
                  className="rounded-md border border-[var(--color-border-strong)] bg-[var(--color-bg-elevated)] px-3 py-1.5 text-sm text-[var(--color-text-primary)] outline-none transition hover:border-[var(--color-border-hover)] focus:border-[var(--color-border-hover)] focus:ring-2 focus:ring-[var(--color-ring)] resize-none"
                />
              </div>
            </DialogBody>
            <DialogActions
              actionLabel={copy.saveChanges}
              disabled={isMutating}
              error={orderFormErrors.submit}
            />
          </form>
        ) : null}
      </DialogShell>

      {/* Create order dialog (shared component) */}
      <CreatePurchaseOrderDialog
        dialogRef={createOrderDialogRef}
        isOpen={createOrderDialogOpen}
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
          currency: copy.currency,
          chooseCurrency: copy.chooseCurrency,
          taxRate: copy.taxRate,
          taxRatePlaceholder: copy.taxRatePlaceholder,
          taxRateHelp: copy.taxRateHelp,
          priceEntryMode: copy.priceEntryMode,
          priceEntryModeNet: copy.priceEntryModeNet,
          priceEntryModeGross: copy.priceEntryModeGross,
          platform: copy.platform,
          platformPlaceholder: copy.platformPlaceholder,
          notes: copy.notes,
          notesPlaceholder: copy.notesPlaceholder,
          createOrder: copy.createOrder,
          cancel: copy.cancel,
          close: copy.close,
          supplierRequired: copy.nameRequired,
          permissionDenied: copy.permissionDenied,
          requestFailed: copy.requestFailed,
          invalidInput: copy.invalidInput,
          orderNumberTaken: copy.orderNumberTaken,
        }}
        onClose={closeCreateOrderDialog}
        onSuccess={(orderId) => {
          closeCreateOrderDialog();
          reloadOrders();
          openOrderDetails(orderId);
          addToast(copy.createdToast);
        }}
      />

      {/* Add/edit item dialog */}
      <DialogShell
        ref={itemDialogRef}
        closeLabel={copy.close}
        title={itemDialogMode === "create" ? copy.addItem : copy.editItem}
        titleId="po-item-dialog-title"
        widthClassName="w-[min(40rem,calc(100vw-3rem))]"
        onClose={closeItemDialog}
      >
        {itemDialogMode ? (
          <form key={dialogFormKey} onSubmit={submitForm(handleItemSubmit)} className="flex min-h-0 flex-1 flex-col overflow-hidden">
            <DialogBody className="grid gap-4">
              {itemDialogMode === "create" ? (
                <div className="grid gap-3">
                  <div className="flex gap-2 rounded-md border border-[var(--color-border)] p-1">
                    <button
                      type="button"
                      onClick={() => { setItemType("part"); setItemFormErrors({}); setItemDescription(""); }}
                      className={`flex-1 rounded px-3 py-1.5 text-sm font-medium transition ${itemType === "part" ? "bg-[var(--color-accent)] text-white" : "text-[var(--color-text-secondary)] hover:bg-[var(--color-bg-subtle)]"}`}
                    >
                      {copy.part}
                    </button>
                    <button
                      type="button"
                      onClick={() => { setItemType("other"); setItemFormErrors({}); setSelectedPartId(null); setPartSearchQuery(""); }}
                      className={`flex-1 rounded px-3 py-1.5 text-sm font-medium transition ${itemType === "other" ? "bg-[var(--color-accent)] text-white" : "text-[var(--color-text-secondary)] hover:bg-[var(--color-bg-subtle)]"}`}
                    >
                      {copy.addOtherItem}
                    </button>
                  </div>
                  {itemType === "part" ? (
                    <div className="grid gap-2">
                      <LabelWithError error={itemFormErrors.part}>{copy.part}</LabelWithError>
                      <PartPickerCombobox
                        workspaceSlug={workspaceSlug}
                        inputValue={partSearchQuery}
                        selectedPartId={selectedPartId}
                        placeholder={copy.searchPartsPlaceholder}
                        loadingLabel={copy.loadingParts}
                        noMatchesLabel={copy.noMatchingParts}
                        onInputChange={(value) => { setPartSearchQuery(value); setSelectedPartId(null); }}
                        onSelect={(part: PartPickerOption) => { setSelectedPartId(part.id); setPartSearchQuery(`${part.catalogNumber} — ${part.manufacturerName}`); }}
                      />
                    </div>
                  ) : (
                    <div className="grid gap-2">
                      <LabelWithError error={itemFormErrors.part} htmlFor="po-item-description">{copy.itemDescription}</LabelWithError>
                      <input
                        id="po-item-description"
                        type="text"
                        value={itemDescription}
                        onChange={(e) => setItemDescription(e.target.value)}
                        placeholder={copy.itemDescriptionPlaceholder}
                        className="rounded-md border border-[var(--color-border-strong)] bg-[var(--color-bg-elevated)] px-3 py-2 text-sm text-[var(--color-text-primary)] outline-none focus:border-[var(--color-border-hover)] focus:ring-2 focus:ring-[var(--color-ring)]"
                      />
                    </div>
                  )}
                </div>
              ) : editingItem?.partId !== null ? (
                <div className="grid gap-1">
                  <p className="text-sm font-medium text-[var(--color-text-secondary)]">{copy.part}</p>
                  <p className="text-sm text-[var(--color-text-primary)]">{editingItem?.partCatalogNumber} — {editingItem?.manufacturerName}</p>
                </div>
              ) : (
                <div className="grid gap-2">
                  <LabelWithError error={itemFormErrors.part} htmlFor="po-item-description-edit">{copy.itemDescription}</LabelWithError>
                  <input
                    id="po-item-description-edit"
                    type="text"
                    value={itemDescription}
                    onChange={(e) => setItemDescription(e.target.value)}
                    placeholder={copy.itemDescriptionPlaceholder}
                    className="rounded-md border border-[var(--color-border-strong)] bg-[var(--color-bg-elevated)] px-3 py-2 text-sm text-[var(--color-text-primary)] outline-none focus:border-[var(--color-border-hover)] focus:ring-2 focus:ring-[var(--color-ring)]"
                  />
                </div>
              )}

              <div className="grid gap-2">
                <LabelWithError error={itemFormErrors.quantity} htmlFor="po-item-quantity">{copy.quantity}</LabelWithError>
                <input
                  id="po-item-quantity"
                  name="quantity"
                  type="text"
                  inputMode="decimal"
                  value={itemQuantity}
                  onChange={(e) => {
                    const qty = e.target.value;
                    setItemQuantity(qty);
                    setItemLineTotal(lineTotalFor(qty, itemUnitPrice));
                  }}
                  placeholder="1"
                  className={getFieldInputClassName(
                    "min-h-10 rounded-md border border-[var(--color-border-strong)] bg-[var(--color-bg-elevated)] px-3 py-1.5 text-sm text-[var(--color-text-primary)] outline-none transition hover:border-[var(--color-border-hover)] focus:border-[var(--color-border-hover)] focus:ring-2 focus:ring-[var(--color-ring)]",
                    Boolean(itemFormErrors.quantity)
                  )}
                />
              </div>

              {/* Net price row */}
              <div className="grid grid-cols-2 gap-3">
                <div className="grid gap-2">
                  <LabelWithError error={!isGrossMode ? itemFormErrors.unitPrice : undefined} htmlFor="po-item-net-price">{copy.unitPrice}</LabelWithError>
                  {isGrossMode ? (
                    <div className="min-h-10 rounded-md border border-[var(--color-border)] bg-[var(--color-bg-subtle)] px-3 py-1.5 text-sm text-[var(--color-text-muted)] flex items-center">
                      {itemComputedOppositeUnit}
                    </div>
                  ) : (
                    <input
                      id="po-item-net-price"
                      type="text"
                      inputMode="decimal"
                      value={itemUnitPrice}
                      onChange={(e) => {
                        const price = e.target.value;
                        setItemUnitPrice(price);
                        setItemLineTotal(lineTotalFor(itemQuantity, price));
                      }}
                      className={getFieldInputClassName("min-h-10 rounded-md border border-[var(--color-border-strong)] bg-[var(--color-bg-elevated)] px-3 py-1.5 text-sm text-[var(--color-text-primary)] outline-none transition hover:border-[var(--color-border-hover)] focus:border-[var(--color-border-hover)] focus:ring-2 focus:ring-[var(--color-ring)]", Boolean(itemFormErrors.unitPrice))}
                    />
                  )}
                </div>
                <div className="grid gap-2">
                  <LabelWithError error={!isGrossMode ? itemFormErrors.lineTotal : undefined} htmlFor="po-item-net-line-total">{copy.lineTotal}</LabelWithError>
                  {isGrossMode ? (
                    <div className="min-h-10 rounded-md border border-[var(--color-border)] bg-[var(--color-bg-subtle)] px-3 py-1.5 text-sm text-[var(--color-text-muted)] flex items-center">
                      {itemComputedOppositeLine}
                    </div>
                  ) : (
                    <input
                      id="po-item-net-line-total"
                      type="text"
                      inputMode="decimal"
                      value={itemLineTotal}
                      onChange={(e) => {
                        const total = e.target.value;
                        setItemLineTotal(total);
                        setItemUnitPrice(unitPriceFor(itemQuantity, total));
                      }}
                      className={getFieldInputClassName("min-h-10 rounded-md border border-[var(--color-border-strong)] bg-[var(--color-bg-elevated)] px-3 py-1.5 text-sm text-[var(--color-text-primary)] outline-none transition hover:border-[var(--color-border-hover)] focus:border-[var(--color-border-hover)] focus:ring-2 focus:ring-[var(--color-ring)]", Boolean(itemFormErrors.lineTotal))}
                    />
                  )}
                </div>
              </div>

              {/* Gross price row */}
              <div className="grid grid-cols-2 gap-3">
                <div className="grid gap-2">
                  <LabelWithError error={isGrossMode ? itemFormErrors.unitPrice : undefined} htmlFor="po-item-gross-price">{copy.grossUnitPrice}</LabelWithError>
                  {isGrossMode ? (
                    <input
                      id="po-item-gross-price"
                      type="text"
                      inputMode="decimal"
                      value={itemUnitPrice}
                      onChange={(e) => {
                        const price = e.target.value;
                        setItemUnitPrice(price);
                        setItemLineTotal(lineTotalFor(itemQuantity, price));
                      }}
                      className={getFieldInputClassName("min-h-10 rounded-md border border-[var(--color-border-strong)] bg-[var(--color-bg-elevated)] px-3 py-1.5 text-sm text-[var(--color-text-primary)] outline-none transition hover:border-[var(--color-border-hover)] focus:border-[var(--color-border-hover)] focus:ring-2 focus:ring-[var(--color-ring)]", Boolean(itemFormErrors.unitPrice))}
                    />
                  ) : (
                    <div className="min-h-10 rounded-md border border-[var(--color-border)] bg-[var(--color-bg-subtle)] px-3 py-1.5 text-sm text-[var(--color-text-muted)] flex items-center">
                      {itemComputedOppositeUnit}
                    </div>
                  )}
                </div>
                <div className="grid gap-2">
                  <LabelWithError error={isGrossMode ? itemFormErrors.lineTotal : undefined} htmlFor="po-item-gross-line-total">{copy.grossLineTotal}</LabelWithError>
                  {isGrossMode ? (
                    <input
                      id="po-item-gross-line-total"
                      type="text"
                      inputMode="decimal"
                      value={itemLineTotal}
                      onChange={(e) => {
                        const total = e.target.value;
                        setItemLineTotal(total);
                        setItemUnitPrice(unitPriceFor(itemQuantity, total));
                      }}
                      className={getFieldInputClassName("min-h-10 rounded-md border border-[var(--color-border-strong)] bg-[var(--color-bg-elevated)] px-3 py-1.5 text-sm text-[var(--color-text-primary)] outline-none transition hover:border-[var(--color-border-hover)] focus:border-[var(--color-border-hover)] focus:ring-2 focus:ring-[var(--color-ring)]", Boolean(itemFormErrors.lineTotal))}
                    />
                  ) : (
                    <div className="min-h-10 rounded-md border border-[var(--color-border)] bg-[var(--color-bg-subtle)] px-3 py-1.5 text-sm text-[var(--color-text-muted)] flex items-center">
                      {itemComputedOppositeLine}
                    </div>
                  )}
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div className="grid gap-2">
                  <LabelWithError error={itemFormErrors.taxRate} htmlFor="po-item-tax-rate">{copy.taxRate}</LabelWithError>
                  <input
                    id="po-item-tax-rate"
                    name="taxRate"
                    type="text"
                    inputMode="decimal"
                    value={itemTaxRate}
                    onChange={(e) => setItemTaxRate(e.target.value)}
                    placeholder={detail?.taxRate ?? copy.taxRatePlaceholder}
                    className={getFieldInputClassName("min-h-10 rounded-md border border-[var(--color-border-strong)] bg-[var(--color-bg-elevated)] px-3 py-1.5 text-sm text-[var(--color-text-primary)] outline-none transition hover:border-[var(--color-border-hover)] focus:border-[var(--color-border-hover)] focus:ring-2 focus:ring-[var(--color-ring)]", Boolean(itemFormErrors.taxRate))}
                  />
                </div>
                <div className="grid gap-2">
                  <label className="text-sm font-medium text-[var(--color-text-secondary)]">{copy.currency}</label>
                  <input type="hidden" name="currency" value={itemCurrency} />
                  <div className="min-h-10 rounded-md border border-[var(--color-border)] bg-[var(--color-bg-subtle)] px-3 py-1.5 text-sm text-[var(--color-text-muted)] flex items-center">
                    {itemCurrency || detail?.currency || "—"}
                  </div>
                </div>
              </div>

              <div className="grid gap-2">
                <label className="text-sm font-medium text-[var(--color-text-secondary)]" htmlFor="po-item-supplier-sku">{copy.supplierSku}</label>
                <input
                  id="po-item-supplier-sku"
                  name="supplierSku"
                  type="text"
                  defaultValue={editingItem?.supplierSku ?? ""}
                  className="min-h-10 rounded-md border border-[var(--color-border-strong)] bg-[var(--color-bg-elevated)] px-3 py-1.5 text-sm text-[var(--color-text-primary)] outline-none transition hover:border-[var(--color-border-hover)] focus:border-[var(--color-border-hover)] focus:ring-2 focus:ring-[var(--color-ring)]"
                />
              </div>

              <div className="grid gap-2">
                <label className="text-sm font-medium text-[var(--color-text-secondary)]" htmlFor="po-item-notes">{copy.notes}</label>
                <input
                  id="po-item-notes"
                  name="notes"
                  defaultValue={editingItem?.notes ?? ""}
                  className="min-h-10 rounded-md border border-[var(--color-border-strong)] bg-[var(--color-bg-elevated)] px-3 py-1.5 text-sm text-[var(--color-text-primary)] outline-none transition hover:border-[var(--color-border-hover)] focus:border-[var(--color-border-hover)] focus:ring-2 focus:ring-[var(--color-ring)]"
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
              {assignableLocations.length === 0 ? (
                <p className="text-sm text-amber-700">{copy.noLocations}</p>
              ) : (
                <div className="overflow-auto rounded-md border border-[var(--color-border)]">
                  <table className="w-full border-collapse text-sm">
                    <thead>
                      <tr className="border-b border-[var(--color-border)] bg-[var(--color-bg-subtle)]">
                        <th className="px-3 py-2 text-left font-semibold text-[var(--color-text-secondary)]">{copy.part}</th>
                        <th className="px-3 py-2 text-left font-semibold text-[var(--color-text-secondary)]">{copy.remaining}</th>
                        <th className="px-3 py-2 text-left font-semibold text-[var(--color-text-secondary)]">{copy.receivedQty}</th>
                        {showGone ? (
                          <th className="px-3 py-2 text-left font-semibold text-[var(--color-text-secondary)]">{copy.goneQty}</th>
                        ) : null}
                        <th className="px-3 py-2 text-left font-semibold text-[var(--color-text-secondary)]">{copy.condition}</th>
                        <th className="px-3 py-2 text-left font-semibold text-[var(--color-text-secondary)]">{copy.location}</th>
                      </tr>
                    </thead>
                    <tbody>
                      {unreceived.map((item) => {
                        const row = receiveRows.get(item.id) ?? NO_RECEIVE_ROW;
                        const remaining = item.outstandingQuantity;
                        const extra = overDeliveredQuantity(row.quantity, remaining);
                        const isNonInventory = item.partId === null;
                        return (
                          <tr key={item.id} className="border-b border-[var(--color-border)] last:border-b-0">
                            <td className="px-3 py-2">
                              {isNonInventory ? (
                                <>
                                  <div className="font-medium text-[var(--color-text-primary)]">{item.description ?? "—"}</div>
                                  <div className="text-xs italic text-[var(--color-text-muted)]">{copy.nonInventoryItem}</div>
                                </>
                              ) : (
                                <>
                                  <div className="font-medium text-[var(--color-text-primary)]">{item.partCatalogNumber}</div>
                                  <div className="text-xs text-[var(--color-text-muted)]">{item.manufacturerName}</div>
                                </>
                              )}
                            </td>
                            <td className="px-3 py-2 text-[var(--color-text-secondary)]">{remaining}</td>
                            <td className="px-3 py-2">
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
                            </td>
                            {showGone ? (
                              <td className="px-3 py-2">
                                {isNonInventory ? null : (
                                  <>
                                    <input
                                      type="text"
                                      inputMode="decimal"
                                      aria-label={`${copy.goneQty}: ${item.partCatalogNumber}`}
                                      aria-describedby={`receive-stock-${item.id}`}
                                      value={row.gone}
                                      onChange={(e) => setReceiveRows((prev) => {
                                        const next = new Map(prev);
                                        next.set(item.id, { ...row, gone: e.target.value });
                                        return next;
                                      })}
                                      className="w-24 rounded-md border border-[var(--color-border-strong)] bg-[var(--color-bg-elevated)] px-2 py-1 text-sm text-[var(--color-text-primary)] outline-none focus:border-[var(--color-border-hover)] focus:ring-2 focus:ring-[var(--color-ring)]"
                                    />
                                    <p id={`receive-stock-${item.id}`} className="mt-1 text-xs text-[var(--color-text-muted)]">
                                      {copy.inStockNow.replace("{quantity}", item.partCurrentStock ?? "0")}
                                    </p>
                                  </>
                                )}
                              </td>
                            ) : null}
                            <td className="px-3 py-2">
                              {isNonInventory ? null : (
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
                              )}
                            </td>
                            <td className="px-3 py-2">
                              {isNonInventory ? (
                                <span className="text-sm italic text-[var(--color-text-muted)]">{copy.noInventoryEffect}</span>
                              ) : (
                                <LocationTreeSelect
                                  locations={allLocations}
                                  locationTree={locationTree}
                                  copy={copy}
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
                              )}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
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
              disabled={isMutating || assignableLocations.length === 0}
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
          getErrorMessage={(error) => getErrorMsg(copy, error)}
          item={itemToReturn}
          locations={allLocations}
          orderId={detail.id}
          workspaceSlug={workspaceSlug}
          onClose={() => setItemToReturn(null)}
          onReturned={() => {
            addToast(copy.returnedToast);
            refreshDetail(detail.id);
            reloadOrders();
          }}
        />
      ) : null}

      {/* Add / edit additional cost dialog */}
      <DialogShell
        ref={costDialogRef}
        closeLabel={copy.close}
        title={costDialogMode === "create" ? copy.addAdditionalCostTitle : copy.editAdditionalCostTitle}
        titleId="additional-cost-dialog-title"
        widthClassName="w-[min(28rem,calc(100vw-3rem))]"
        onClose={closeCostDialog}
      >
        {costDialogMode ? (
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
                    {editingCost?.exchangeRate && editingCost.entered?.currency === costCurrency
                      ? copy.costRateDayKept
                      : copy.costRateDayToday}
                  </p>
                </div>
              ) : null}
              {costDialogMode === "create" && detail?.lockedAfterReceipt ? (
                <p className="text-xs leading-5 text-[var(--color-text-muted)]">{copy.lateCostHelp}</p>
              ) : null}
            </DialogBody>
            <DialogActions
              actionLabel={costDialogMode === "create" ? copy.addAdditionalCost : copy.saveChanges}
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
          if (itemPendingRemove && selectedOrderId) {
            removeItemMutation.mutate({ workspaceSlug, orderId: selectedOrderId, itemId: itemPendingRemove.id });
          }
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

      {selectedOrderId ? (
        <MultiAddToPODialog
          workspaceSlug={workspaceSlug}
          orderId={selectedOrderId}
          existingParts={existingParts}
          open={multiAddPOOpen}
          copy={copy.multiAdd}
          onClose={() => setMultiAddPOOpen(false)}
          onSuccess={() => {
            refreshDetail(selectedOrderId);
            reloadOrders();
            addToast(copy.itemAddedToast);
          }}
        />
      ) : null}

      <ToastNotice messages={toastMessages} onDismiss={(id) => setToastMessages((msgs) => msgs.filter((m) => m.id !== id))} />
    </>
  );
}

/** The browser's IANA time zone, whose calendar day picks the exchange rate (#411). */
function browserTimeZone() {
  return Intl.DateTimeFormat().resolvedOptions().timeZone;
}

/**
 * Received, closed and cancelled orders are final: nothing on them changes (#408), except that a
 * return for a replacement (#423) and undoing a receipt (#713) open the first two again, and undoing
 * such a return (#748) finishes the order again.
 */
function isFinalStatus(status: PurchaseOrderStatusValue | undefined) {
  return status === "RECEIVED" || status === "CLOSED" || status === "CANCELLED";
}

/** Under a cost: what it was entered in and at which rate, and where one added after a receipt went (#714). */
function CostDetails({
  copy,
  cost,
  grossMode,
  orderCurrency,
  primaryCurrency
}: {
  copy: Copy;
  cost: PurchaseOrderAdditionalCost;
  grossMode: boolean;
  orderCurrency: string | null;
  primaryCurrency: string;
}) {
  const { afterReceipt, entered, exchangeRate } = cost;
  const parts = [
    entered ? `${grossMode ? entered.grossAmount : entered.amount} ${entered.currency}` : null,
    exchangeRate
      ? copy.costRate
          .replace("{rate}", `1 ${entered?.currency ?? orderCurrency ?? ""} = ${exchangeRate.rate} ${primaryCurrency}`)
          .replace("{date}", exchangeRate.date)
      : null,
    ...(afterReceipt
      ? [
          { text: copy.lateCostInStock, amount: afterReceipt.inStock },
          { text: copy.lateCostAwaiting, amount: afterReceipt.awaitingReceipt },
          { text: copy.lateCostOnOrderOnly, amount: afterReceipt.onOrderOnly }
        ].map(({ text, amount }) =>
          Number(amount) > 0 ? text.replace("{amount}", `${amount} ${primaryCurrency}`) : null
        )
      : [])
  ].filter(Boolean);
  return parts.length > 0 ? <p className="text-xs text-[var(--color-text-muted)]">{parts.join(" · ")}</p> : null;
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
  if (error === "invalid-received-date-before-order") return copy.receivedDateBeforeOrder;
  if (error === "invalid-rate-date-in-future") return copy.rateDateInFuture;
  if (error === "invalid-gone-quantity") return copy.goneInvalid;
  return copy.invalidInput;
}
