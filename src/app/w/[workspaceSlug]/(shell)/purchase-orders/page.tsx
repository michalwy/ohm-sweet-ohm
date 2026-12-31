import { notFound, redirect } from "next/navigation";

import { partLifecycleCopy } from "@/app/part-lifecycle-badge";
import { PurchaseOrdersClient } from "@/app/purchase-orders-client";
import { requestFailedText } from "@/app/request-failed-copy";
import { actorHasPermission } from "@/server/access-control/actor";
import {
  getCurrentSession,
  getCurrentWorkspaceContextBySlug
} from "@/server/auth/currentContext";
import { getPurchaseOrders } from "@/server/purchase-orders/purchaseOrderMutations";
import { getStorageLocations } from "@/server/inventory/locationMutations";

export const dynamic = "force-dynamic";

const copy = {
  ...partLifecycleCopy,
  newOrder: "New order",
  newOrderTitle: "New purchase order",
  editOrder: "Edit order",
  saveOrder: "Save order",
  supplier: "Supplier",
  chooseSupplier: "Choose a supplier",
  noSuppliers: "No matching suppliers",
  loadingSuppliers: "Loading suppliers...",
  orderNumber: "Order number",
  orderNumberPlaceholder: "PO-2026-001",
  notes: "Notes",
  notesPlaceholder: "Optional notes",
  createOrder: "Create order",
  edit: "Edit",
  delete: "Delete",
  close: "Close",
  cancel: "Cancel",
  cancelDelete: "Cancel",
  confirmDelete: "Delete",
  deleteConfirmationBody: "This cannot be undone.",
  deleteOrder: "Delete order",
  revertToDraft: "Revert to draft",
  revertToDraftConfirmTitle: "Revert to draft?",
  revertToDraftConfirmBody: "The order will return to draft status. On-order quantities will return to planned.",
  closeOrder: "Close order",
  closeOrderConfirmTitle: "Close this order?",
  closeOrderConfirmBody:
    "The order ends with what was delivered. Whatever was not delivered leaves On order, and nothing more can be received. Replacements that have not arrived are given up.",
  closedToast: "Order closed",
  cancelOrder: "Cancel order",
  cancelOrderConfirmTitle: "Cancel this order?",
  cancelOrderConfirmBody:
    "Nothing was received. The whole order leaves On order and the order becomes cancelled; it cannot be received or edited afterwards.",
  cancelledToast: "Order cancelled",
  overDeliveryWarning: "{extra} more than outstanding: all go into stock, and the line's cost is spread over every unit received.",
  overDeliveryToast: "Received more than ordered for {count} item(s)",
  revertedToast: "Order reverted to draft",
  noOrders: "No purchase orders yet. Create one to start ordering parts.",
  pinnedFilterLabel: "Filtered to 1 purchase order",
  clearPinnedFilter: "Show all orders",
  loadError: "Failed to load orders.",
  loadingOrders: "Loading orders...",
  loadingMoreOrders: "Loading more...",
  status: "Status",
  statusDraft: "Draft",
  statusOrdered: "Ordered",
  statusReceived: "Received",
  statusClosed: "Closed",
  statusCancelled: "Cancelled",
  markOrdered: "Mark as ordered",
  markOrderedConfirmTitle: "Mark as ordered?",
  markOrderedConfirmBody: "For an order placed earlier, set the date it was placed. Prices in another currency are converted at that day's exchange rate. You can still edit items after marking as ordered.",
  confirm: "Confirm",
  receiveItems: "Receive items",
  receiveItemsTitle: "Receive items",
  receiveItemsBody: "Enter quantities received and the destination location.",
  items: "Items",
  detailsTab: "Details",
  costsTab: "Costs",
  receiptsTab: "Receipts",
  returnsTab: "Returns",
  parcels: {
    title: "Parcels",
    carrier: "Carrier",
    trackingNumber: "Tracking number",
    trackingLink: "Tracking link",
    trackingLinkPlaceholder: "https://… from the seller's email",
    trackingPage: "Tracking page",
    none: "No parcels",
    notOnDraft: "Parcels can be added once the order is placed.",
    add: "Add parcel",
    edit: "Edit",
    remove: "Remove parcel",
    removeBody: "The parcel goes from the order. Its items and stock stay as they are.",
    save: "Save",
    saving: "Saving...",
    cancel: "Cancel",
    confirmRemove: "Remove",
    gone: "Somebody else has removed this parcel."
  },
  parcelCount: "{count} parcels",
  parcelSavedToast: "Parcel saved",
  parcelRemovedToast: "Parcel removed",
  trackingNumberRequired: "Enter the tracking number.",
  trackingNumberTooLong: "This is too long for a tracking number.",
  trackingLinkInvalid: "Paste the address of a tracking page. It starts with https:// or http://.",
  parcelsNotOnDraft: "This order is a draft again, so it takes no parcels until it is placed.",
  loadingDetails: "Loading details...",
  itemsPlural: "items",
  created: "Created",
  createdBy: "Created by",
  supplierOrderNumber: "Supplier order number",
  supplierOrderNumberPlaceholder: "Supplier's reference",
  platform: "Platform",
  platformPlaceholder: "e.g. Allegro, AliExpress; empty when bought directly",
  ordered: "Ordered",
  received: "Received",
  remaining: "Remaining",
  part: "Part",
  manufacturer: "Manufacturer",
  quantity: "Qty ordered",
  receivedQty: "Qty to receive",
  condition: "Condition",
  location: "Location",
  chooseLocation: "Choose a location",
  noLocations: "No assignable locations available.",
  searchLocations: "Search locations",
  noMatchingLocations: "No matching locations",
  expandLocation: "Expand",
  collapseLocation: "Collapse",
  supplierSku: "Supplier SKU",
  unitPrice: "Unit price",
  lineTotal: "Line total",
  currency: "Currency",
  chooseCurrency: "— none —",
  taxRate: "Tax rate (%)",
  taxRateShort: "Tax %",
  taxRatePlaceholder: "0",
  grossUnitPrice: "Gross unit price",
  grossLineTotal: "Gross line total",
  addMultipleItems: "Add multiple items",
  removeItem: "Remove item",
  noItems: "No items yet. Add them with Edit order.",
  noItemsToEdit: "No items yet. Type a part above, or add several at once.",
  addPartPlaceholder: "Add a part: catalog number or description",
  note: "Note",
  searchParts: "Search parts",
  loadingParts: "Loading parts…",
  noMatchingParts: "No matching parts",
  createdToast: "Order created",
  updatedToast: "Order updated",
  deletedToast: "Order deleted",
  orderedToast: "Order marked as ordered",
  itemUpdatedToast: "Item updated",
  inlineLost: "What you typed was not saved. {reason}",
  priceEstimated: "Estimate",
  priceEstimatedHelp: "Taken from the shopping list's estimate. Change it if the supplier's price differs.",
  pricesEstimatedNotice: "Prices to check, taken from the shopping list's estimate: {count}. Change the ones that differ, then confirm the rest.",
  pricesEstimatedLockedNotice: "Prices taken from the shopping list's estimate and never checked: {count}. Part of the order has been received, so they can no longer change.",
  confirmPrices: "Prices checked",
  pricesCheckedToast: "Prices confirmed",
  receivedToast: "Items received",
  nameRequired: "Select a supplier.",
  quantityRequired: "Enter a quantity greater than zero.",
  locationRequired: "Choose a location.",
  invalidInput: "Check the fields and try again.",
  fractionalQuantityNotAllowed: "This part is not divisible: enter a whole quantity.",
  concurrentChangeTryAgain:
    "Someone changed the same records at the same moment. Nothing was saved: try again.",
  orderDateRequired: "An ordered order needs its order date.",
  orderDateInFuture: "The order date cannot be in the future.",
  orderNumberTaken: "This order number is already used by another order.",
  permissionDenied: "You do not have permission to perform this action.",
  requestFailed: requestFailedText,
  orderedAt: "Ordered",
  receivedAt: "Received",
  noAttribute: "—",
  totalNetValue: "Net value",
  totalGrossValue: "Gross value",
  totalNetValuePrimary: "Net value ({currency})",
  totalGrossValuePrimary: "Gross value ({currency})",
  additionalCosts: "Additional costs",
  additionalCostsEmpty: "No additional costs",
  costsLeftOut: "Costs in another currency are added once they are saved and converted: {count}",
  additionalCostsLockedNotice: "Costs entered before the first receipt can no longer change. A cost that came later can still be added.",
  additionalCostsUnallocatedNotice:
    "No item on this order has a price, so its additional costs will not be added to the cost of the received stock.",
  orderLockedNotice:
    "Part of this order has been received, so its items, quantities and prices can no longer change, and it can no longer be reverted to draft or deleted. Only the notes, the supplier order number, the platform and the parcels can still be edited.",
  orderLockedFieldsNotice: "Something on this order has been received: only the supplier order number, the platform, the notes and the parcels can still be edited.",
  addAdditionalCost: "Add cost",
  addAdditionalCostTitle: "Add cost",
  costLabel: "Label",
  costLabelPlaceholder: "e.g. Shipping",
  costAmount: "Amount",
  costAmountGross: "Gross amount",
  removeCost: "Remove",
  removeAdditionalCostConfirmBody: "This cost will be removed from the order.",
  removeLateCostConfirmBody:
    "This cost will be removed from the order, and the average cost of the parts it raised goes back.",
  lateCostRefusals: {
    "cost-followed-by-receipt":
      "More of this order was received after \"{cost}\" was added, and carries its share. Undo that receipt first.",
    "cost-pieces-used":
      "Some of {item} left stock after \"{cost}\" was added, at the cost it raised, so it can no longer be removed.",
    "cost-cannot-be-removed":
      "The stock of {item} no longer matches its movements, so \"{cost}\" cannot be removed."
  },
  lateCostHelp:
    "Part of this order has been received. The cost raises the average cost of its pieces that are still in stock; the share of the ones already used stays only on the order.",
  costRate: "{rate} ({date})",
  lateCostInStock: "{amount} on stock",
  lateCostAwaiting: "{amount} with what is still to come",
  lateCostOnOrderOnly: "{amount} only on the order",
  additionalCostAddedToast: "Cost added",
  additionalCostRemovedToast: "Cost removed",
  labelRequired: "Enter a label.",
  unitPriceInvalid: "Not a valid price.",
  lineTotalInvalid: "Not a valid total.",
  taxRateInvalid: "Not a valid tax rate.",
  pricesDisagree: "The unit price and the line total do not agree for this quantity.",
  partGone: "This part is no longer in the workspace. Remove the item.",
  supplierGone: "This supplier is no longer in the workspace. Choose another one.",
  orderGone: "This order was deleted while you were editing.",
  orderFinished: "This order was finished or cancelled while you were editing, so this can no longer change.",
  itemCurrencyDiffers: "This item is priced in another currency than the order, so it cannot change. Remove it and add it again.",
  amountRequired: "Enter an amount greater than zero.",
  configureList: "Configure list",
  configureListTitle: "Configure list",
  configureListBody: "Choose visible columns, order, sorting, and widths.",
  visibleColumns: "Columns",
  moveUp: "Up",
  moveDown: "Down",
  columnWidthPx: "Width",
  sortingLabel: "Sort",
  clearSorting: "None",
  resetListConfiguration: "Reset defaults",
  orderCountSummary: "{visible} of {total} orders",
  searchOrders: "Search orders",
  filterStatus: "Status",
  filterSupplier: "Supplier",
  filterPlatform: "Platform",
  filterOrderedAt: "Ordered date",
  filterReceivedAt: "Received date",
  filterTotalValue: "Total net value",
  priceEntryMode: "Price entry mode",
  priceEntryModeNet: "Net",
  priceEntryModeGross: "Gross",
  exchangeRateUnavailableTitle: "Exchange rate unavailable",
  exchangeRateUnavailableBody:
    "The exchange rate for {from} → {to} on {date} could not be fetched automatically. Enter it to continue; it is saved as this workspace's manual rate for that day.",
  estimatedRate: "Estimated rate",
  estimatedRateValue: "1 {from} = {rate} {to} ({source})",
  rateSourceProvider: "ECB, {date}",
  rateSourceManual: "manual, {date}",
  receiptRateLabel: "Exchange rate for this receipt (optional)",
  receiptRateHelp: "1 {from} in {to}. Left empty, the rate of the day received is used; a rate typed here is stored with the receipt as manual.",
  receivedDate: "Received date",
  receivedDateHelp:
    "A past date goes into the history and sets the exchange rate. The average cost changes from now on: what was already used keeps its cost, so enter the oldest delivery first.",
  goneQty: "No longer in stock",
  goneHelp:
    "Enter how many of the pieces are no longer there. They count as received and their price stays on the order, but they change neither the stock nor the average cost.",
  goneInvalid: "No longer in stock must be between 0 and the quantity received.",
  inStockNow: "{quantity} in stock now",
  receivedDateRequired: "Enter the date the delivery arrived.",
  receivedDateInFuture: "The received date cannot be in the future.",
  receivedDateBeforeOrder: "The received date cannot be before the day the order was placed.",
  receivedDateAfterEntry: "The received date cannot be after the day this delivery was entered.",
  receiptDateChangedToast: "Received date changed",
  costRateDay: "Exchange rate of (optional)",
  costRateDayToday: "Left empty, the rate of today is used.",
  costRateDayKept: "Left empty, the cost keeps the rate it has.",
  rateDateInFuture: "The day of the exchange rate cannot be in the future.",
  receiptRateInvalid: "Enter a rate above 0, or leave it empty.",
  manualRateLabel: "1 {from} =",
  manualRateSubmit: "Save rate and continue",
  nonInventoryItem: "Other item",
  addOtherItem: "Other item",
  itemDescription: "Description",
  itemDescriptionPlaceholder: "e.g. Oscilloscope, cable reel",
  descriptionRequired: "Enter a description.",
  noInventoryEffect: "No inventory effect",
  returnedCount: "{quantity} returned",
  awaitedCount: "{quantity} still to come",
  returnItem: "Return",
  returnedToast: "Return recorded",
  returnUndoneToast: "Return undone",
  noReturns: "Nothing was returned to the supplier.",
  returns: {
    summary: "{quantity} × {item}",
    source: "from {location}, {condition}",
    states: {
      money: "Money back",
      awaited: "Replacement: {awaited} of {quantity} still to come",
      replaced: "Replacement received",
      "given-up": "Replacement: {replaced} of {quantity} received, the rest given up when the order was closed"
    },
    undone: "Undone",
    undo: "Undo",
    confirmTitle: "Undo this return?",
    confirmBody:
      "These pieces go back into stock where they were taken from, the average cost becomes what it would be without the return, and the order no longer waits for a replacement.",
    confirm: "Undo return",
    refusals: {
      "return-already-undone": "This return has already been undone.",
      "purchase-order-return-not-found": "This return is no longer on the order. Open the order again.",
      "return-followed-by-receipt": "{item} was received again after this return. Undo that receipt first.",
      "return-followed-by-return": "More of {item} was returned after this. Undo the later return first.",
      "return-followed-by-cost": "\"{cost}\" was added to this order after this return. Remove that cost first.",
      "return-pieces-used":
        "Some of {item} left stock after this return (issued, used in a build, returned or adjusted down), so it can no longer be undone. Correct the quantity with an adjustment instead.",
      "return-cannot-be-undone":
        "The stock of {item} no longer matches its movements, so this return cannot be undone. Correct the quantity with an adjustment instead.",
      "location-archived": "The location these pieces were taken from is archived. Unarchive it and try again.",
      "location-not-assignable":
        "The location these pieces were taken from no longer takes stock. Let it take stock again and try again."
    }
  },
  receiptUndoneToast: "Receipt undone",
  noReceipts: "Nothing has been received yet.",
  receiptsNotKept: "Items were received before receipts were kept, so there is no list of them. How much came is shown with the items.",
  receipts: {
    entered: "entered {date}",
    line: "{quantity} × {item}",
    lineTarget: "to {location}, {condition}",
    lineReplacement: "for returned pieces",
    lineGone: "{quantity} no longer in stock",
    date: {
      changeDate: "Change date",
      title: "Change the received date",
      body: "Entered {date}, so it arrived on that day or before. Only the date changes, here, on the order and in the parts' movement history. Stock, costs and the exchange rate stay as they are.",
      label: "Received date",
      required: "Enter the date the delivery arrived.",
      save: "Save date"
    },
    undone: "Undone",
    undo: "Undo",
    confirmTitle: "Undo this receipt?",
    confirmBody:
      "These pieces leave stock, the average cost becomes what it would be without them, and the order waits for them again.",
    confirm: "Undo receipt",
    refusals: {
      "receipt-already-undone": "This receipt has already been undone.",
      "purchase-order-receipt-not-found": "This receipt is no longer on the order. Open the order again.",
      "receipt-followed-by-receipt": "{item} was received again after this. Undo the later receipt first.",
      "receipt-followed-by-cost": "\"{cost}\" was added to this order after this receipt. Remove that cost first.",
      "receipt-pieces-used":
        "Some of {item} left stock after this receipt (issued, used in a build, returned or adjusted down), so it can no longer be undone. Correct the quantity with an adjustment instead.",
      "receipt-pieces-moved":
        "This receipt put {needed} of {item} ({condition}) at {location}, and only {held} are there now. Move them back, in the same condition, and try again.",
      "receipt-cannot-be-undone":
        "The stock of {item} no longer matches its movements, so this receipt cannot be undone. Correct the quantity with an adjustment instead.",
      "stock-reserved-by-build":
        "Some of {item} at {location} is reserved by a started build: {builds}. Cancel the build or give it other pieces first."
    }
  },
  returnDialog: {
    title: "Return to the supplier",
    body: "The pieces leave stock at the price they came in at. The received quantity stays; the return is shown beside it.",
    quantity: "Quantity (up to {quantity})",
    location: "Taken from",
    chooseLocation: "Choose a location",
    locationOption: "{location} ({quantity} available)",
    loadingStock: "Loading stock...",
    noStock: "No free pieces of this part are in stock, so none can be returned.",
    condition: "Condition",
    chooseCondition: "Choose a condition",
    settlement: "In return",
    money: "Money back",
    moneyHint: "The order stays as it is.",
    replacement: "A replacement",
    replacementHint: "The pieces are on order again, at the same price. The order stays open until they are received.",
    reason: "Reason (optional)",
    reasonPlaceholder: "e.g. damaged, wrong part",
    submit: "Return",
    quantityRequired: "Enter a quantity greater than zero.",
    locationRequired: "Choose a location.",
    conditionRequired: "Choose which condition the pieces are in.",
    exceedsReceived: "That is more than was received and not returned yet.",
    insufficientStock: "Not enough pieces in this condition at the location.",
    stockReserved: "Some of the pieces there are reserved by a build.",
    stockLoadError: "The part's stock could not be loaded."
  },
  multiAdd: {
    // picker step
    pickerTitle: "Add multiple items",
    title: "Add multiple items",
    cancel: "Cancel",
    confirmSelection: "Set quantities ({count})",
    partsSelected: "{count} selected",
    alreadyAdded: "Already on order",
    filteredPartsSummary: "{visible} of {total} parts",
    configureList: "Configure list",
    visibleColumns: "Columns",
    attributeColumns: "Attribute columns",
    emptyTitle: "No parts yet",
    emptyBody: "Add parts to your workspace to start building orders.",
    noMatchingPartsTitle: "No matching parts",
    noMatchingPartsBody: "Try a different search or clear the filters.",
    loadingParts: "Loading parts…",
    loadingMoreParts: "Loading more…",
    requestFailed: requestFailedText,
    // filter bar
    searchParts: "Search parts",
    searchPartsPlaceholder: "Search by catalog number or description",
    filterByCategory: "Category",
    allCategories: "All categories",
    filterByManufacturer: "Manufacturer",
    allManufacturers: "All manufacturers",
    noMatchingManufacturers: "No matching manufacturers",
    searchCategories: "Search categories",
    noMatchingCategories: "No matching categories",
    expandCategory: "Expand",
    collapseCategory: "Collapse",
    // column headers
    noCategory: "—",
    categories: "Category",
    manufacturer: "Manufacturer",
    catalogNumber: "Catalog number",
    description: "Description",
    value: "Value",
    stock: "Stock",
    reserved: "Reserved",
    allocated: "Allocated",
    available: "Available",
    balance: "Balance",
    planned: "Planned",
    onOrder: "On order",
    inProduction: "In production",
    avgNetCost: "Avg net cost",
    avgGrossCost: "Avg gross cost",
    source: "Source",
    defaultLocation: "Default location",
    // quantities step
    quantitiesTitle: "Set quantities",
    part: "Part",
    quantity: "Quantity",
    back: "← Back",
    addItems: "Add {count} items",
    addItem: "Add item"
  }
};

type PurchaseOrdersPageProps = {
  params: Promise<{ workspaceSlug: string }>;
  searchParams?: Promise<{ selectedOrderId?: string; pinnedId?: string }>;
};

export default async function PurchaseOrdersPage({ params, searchParams }: PurchaseOrdersPageProps) {
  const { workspaceSlug } = await params;
  const resolvedSearchParams = await searchParams;
  const session = await getCurrentSession();

  if (!session) {
    redirect("/sign-in");
  }

  const context = await getCurrentWorkspaceContextBySlug(workspaceSlug);

  if (!context) {
    notFound();
  }

  const [initialPage, locations, canWrite] = await Promise.all([
    getPurchaseOrders(context.workspace.id).catch(() => undefined),
    getStorageLocations(context.workspace.id).catch(() => []),
    actorHasPermission(context, "purchase-orders:write")
  ]);

  const allLocations = locations.filter((l) => !l.isArchived);
  const assignableLocations = locations.filter((l) => l.isAssignable && !l.isArchived);

  return (
    <PurchaseOrdersClient
      copy={copy}
      canWrite={canWrite}
      initialPage={initialPage}
      initialSelectedOrderId={resolvedSearchParams?.selectedOrderId}
      initialPinnedOrderId={resolvedSearchParams?.pinnedId}
      allLocations={allLocations}
      assignableLocations={assignableLocations}
      workspaceSlug={workspaceSlug}
      primaryCurrency={context.workspace.primaryCurrency}
      workspaceDefaultPriceEntryMode={
        (context.workspace.defaultPriceEntryMode as "net" | "gross") ?? "net"
      }
      workspaceDefaultTaxRate={context.workspace.defaultTaxRate?.toString() ?? null}
      workspaceDefaultLocationId={context.workspace.defaultLocationId}
    />
  );
}
