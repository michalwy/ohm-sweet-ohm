import { notFound, redirect } from "next/navigation";

import { partLifecycleCopy } from "@/app/part-lifecycle-badge";
import { requestFailedText } from "@/app/request-failed-copy";
import { ShoppingListsClient } from "@/app/shopping-lists-client";
import { actorHasPermission } from "@/server/access-control/actor";
import {
  getCurrentSession,
  getCurrentWorkspaceContextBySlug
} from "@/server/auth/currentContext";
import { getShoppingLists } from "@/server/shopping-lists/shoppingListMutations";

export const dynamic = "force-dynamic";

const copy = {
  ...partLifecycleCopy,
  newList: "New list",
  newListTitle: "New shopping list",
  editListTitle: "Edit",
  name: "Name",
  description: "Description",
  namePlaceholder: "Weekend order",
  descriptionPlaceholder: "Optional description",
  createList: "Create list",
  saveList: "Save list",
  edit: "Edit",
  delete: "Delete",
  close: "Close",
  cancel: "Cancel",
  cancelDelete: "Cancel",
  confirmDelete: "Delete",
  deleteConfirmationBody: "This cannot be undone.",
  deleteList: "Delete list",
  noLists: "No shopping lists yet. Create one to start collecting parts to buy.",
  noOpenLists: "No open shopping lists. Lists with every item on an order are under Ordered in the Status filter.",
  noMatchingLists: "No shopping lists match the filters.",
  pinnedFilterLabel: "Filtered to 1 shopping list",
  clearPinnedFilter: "Show all lists",
  loadError: "Failed to load lists.",
  loadingLists: "Loading lists...",
  loadingMoreLists: "Loading more...",
  items: "Items",
  itemsPlural: "items",
  listItems: "Items",
  detailsTab: "Details",
  loadingDetails: "Loading...",
  removeItem: "Remove item",
  part: "Part",
  quantity: "Quantity",
  noItems: "No items yet. Edit the list to add parts.",
  noItemsToEdit: "No items yet. Find a part above to add it.",
  addMultipleItems: "Add multiple items",
  addPartPlaceholder: "Add a part: catalog number or description",
  loadingParts: "Loading parts…",
  noMatchingParts: "No matching parts",
  orderedBadge: "On order",
  alreadyOnOrder: "Already on a purchase order",
  estimate: "Estimate",
  estimatedTotal: "Estimated total",
  linesWithoutPrice: "without a price (not in the total)",
  estimatedOnSave: "once saved",
  estimateOnSave: "The estimate follows your changes once they are saved.",
  oldExchangeRate: "Old exchange rate, no newer one available: 1 {from} = {rate} {to} ({date})",
  cheaperAt: "Cheaper at",
  priceFrom: "Price from",
  convertToOrder: "Convert to order",
  convertToOrderTitle: "Convert to purchase order",
  convertToOrderBody: "Select a draft purchase order or create a new one.",
  supplier: "Supplier",
  chooseSupplier: "Choose a supplier",
  noSuppliers: "No matching suppliers",
  loadingSuppliers: "Loading suppliers...",
  newOrder: "New order",
  newOrderTitle: "New purchase order",
  noDraftOrders: "No draft purchase orders available.",
  noOrderSelected: "Select a purchase order.",
  addedToOrderToast: "Items added to purchase order",
  selectedItems: "selected",
  noItemsSelected: "Select at least one item to convert.",
  addToOrder: "Add to order",
  orderNumber: "Order number",
  orderNumberPlaceholder: "PO-2026-001",
  notes: "Notes",
  notesPlaceholder: "Optional notes",
  createOrder: "Create order",
  created: "Created",
  createdBy: "Created by",
  createdToast: "List created",
  updatedToast: "List updated",
  deletedToast: "List deleted",
  itemUpdatedToast: "Item updated",
  inlineLost: "What you typed was not saved. {reason}",
  nameRequired: "Enter a name.",
  quantityRequired: "Enter a quantity greater than zero.",
  partGone: "This part is no longer in the workspace. Remove the item.",
  listGone: "This list was deleted while you were editing.",
  orderedMeanwhile:
    "This item was put on order {order} while you were editing. Saving now changes the list only, not the order.",
  offOrderMeanwhile: "This item was taken off its order while you were editing. Saving now changes what is planned.",
  supplierRequired: "Select a supplier.",
  invalidInput: "Check the fields and try again.",
  fractionalQuantityNotAllowed: "This part is not divisible: enter a whole quantity.",
  orderNumberTaken: "This order number is already used by another order.",
  permissionDenied: "You do not have permission to perform this action.",
  requestFailed: requestFailedText,
  configureList: "Configure list",
  visibleColumns: "Columns",
  listCountSummary: "{visible} of {total} lists",
  searchLists: "Search lists",
  filterCreatedAt: "Created date",
  status: "Status",
  statusOpen: "Open",
  statusOrdered: "Ordered",
  statusAll: "All",
  multiAdd: {
    // picker step
    pickerTitle: "Add multiple items",
    title: "Add multiple items",
    cancel: "Cancel",
    confirmSelection: "Set quantities ({count})",
    partsSelected: "{count} selected",
    alreadyAdded: "Already on list",
    filteredPartsSummary: "{visible} of {total} parts",
    configureList: "Configure list",
    visibleColumns: "Columns",
    attributeColumns: "Attribute columns",
    emptyTitle: "No parts yet",
    emptyBody: "Add parts to your workspace to start building lists.",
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

type ShoppingListsPageProps = {
  params: Promise<{ workspaceSlug: string }>;
  searchParams?: Promise<{ selectedListId?: string; pinnedId?: string }>;
};

export default async function ShoppingListsPage({
  params,
  searchParams
}: ShoppingListsPageProps) {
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

  const [initialPage, canWrite] = await Promise.all([
    // What the page shows until a filter says otherwise.
    getShoppingLists(context.workspace.id, { status: "open" }).catch(() => undefined),
    actorHasPermission(context, "shopping-lists:write")
  ]);
  // Converting items creates or extends a purchase order.
  const canConvert = canWrite && actorHasPermission(context, "purchase-orders:write");

  return (
    <ShoppingListsClient
      canWrite={canWrite}
      canConvert={canConvert}
      copy={copy}
      initialPage={initialPage}
      initialSelectedListId={resolvedSearchParams?.selectedListId}
      initialPinnedListId={resolvedSearchParams?.pinnedId}
      workspaceSlug={workspaceSlug}
      primaryCurrency={context.workspace.primaryCurrency}
      workspaceDefaultPriceEntryMode={
        (context.workspace.defaultPriceEntryMode as "net" | "gross") ?? "net"
      }
      workspaceDefaultTaxRate={context.workspace.defaultTaxRate?.toString() ?? null}
    />
  );
}
