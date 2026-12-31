import { notFound, redirect } from "next/navigation";

import { partLifecycleCopy } from "@/app/part-lifecycle-badge";
import { PartsListClient } from "@/app/parts-list-client";
import { requestFailedText } from "@/app/request-failed-copy";
import { workspacePages } from "@/app/workspace-pages";
import { actorHasPermission } from "@/server/access-control/actor";
import {
  getCurrentSession,
  getCurrentWorkspaceContextBySlug
} from "@/server/auth/currentContext";
import { supplierProviderToKey } from "@/server/integrations/providerSettings";
import { getPartsList } from "@/server/parts/getParts";
import { getPartFormData } from "@/server/parts/partFormData";

export const dynamic = "force-dynamic";

const copy = {
  title: workspacePages.parts.title,
  detailsTab: "Details",
  attributesTab: "Attributes",
  partCategories: "Part categories",
  attributes: "Attributes",
  units: "Units",
  locations: "Locations",
  settingsIntegrations: "Integrations",
  catalogNumber: "Catalog number",
  description: "Description",
  value: "Value",
  attributeValues: "Attribute values",
  primaryAttributes: "Primary attributes",
  secondaryPrimaryAttributes: "Secondary primary attributes",
  primaryCategoryAttributes: "Primary category attributes",
  secondaryCategoryAttributes: "Secondary category attributes",
  categories: "Categories",
  primaryCategory: "Primary category",
  secondaryCategory: "Secondary category",
  noCategory: "No category",
  noSecondaryCategory: "No secondary category",
  manufacturer: "Manufacturer",
  unit: "Unit",
  unitPlaceholder: "Choose a unit",
  missingUnit: "Choose a unit.",
  divisible: "Divisible",
  minimumStock: "Minimum stock",
  minimumStockPlaceholder: "None",
  minimumStockHint:
    "The part shows up in Low stock when in stock plus on order falls below this. Leave empty for no minimum.",
  invalidMinimumStock:
    "Enter a minimum of 0 or more (a whole number unless the part is divisible), or leave it empty.",
  filterBelowMinimum: "Below minimum stock",
  lifecycle: "Lifecycle",
  lifecycleHint: "Whether the manufacturer still makes the part. It marks the part and blocks nothing.",
  lifecycleUnknown: "Unknown",
  lifecycleAny: "Any",
  invalidLifecycleStatus: "Choose a lifecycle status from the list.",
  ...partLifecycleCopy,
  replacedBy: "Replaced by",
  replaces: "Replaces",
  replacedByPlaceholder: "Search a part that replaces this one",
  replacedByHint: "For your information: BOMs, builds and orders never switch to it on their own.",
  clearReplacedBy: "Clear",
  replacementLoading: "Loading parts...",
  replacementNoMatches: "No matching parts",
  replacementNotChosen: "Choose a part from the list, or leave the field empty.",
  invalidReplacementPart: "Choose a part of this workspace as the replacement.",
  partReplacementLoop: "A part cannot replace itself, directly or through other parts.",
  divisibleHint:
    "Takes fractional quantities in stock, BOMs and builds (e.g. 0.5 m of wire). New parts follow the unit's default.",
  partHasFractionalStock:
    "A fraction of this part is still in stock, in a build, on a shopping list or on a purchase order (also one that undoing a delivery would bring back): bring it to whole numbers, or finish or cancel the build or the order, before turning this off.",
  partPinnedByFractionalBomLine:
    "A BOM line pinned to this part takes a fraction of it per designator: change that line to a whole amount before turning this off.",
  noMatchingManufacturers: "No matching manufacturers",
  searchParts: "Search parts",
  searchPartsPlaceholder: "Search catalog, manufacturer, category, value",
  filterByCategory: "Category",
  allCategories: "All categories",
  noCategoryFilter: "No category",
  filterByManufacturer: "Manufacturer",
  allManufacturers: "All manufacturers",
  filterByLocation: "Default location",
  allLocations: "All locations",
  noDefaultLocation: "No default location",
  filterByStock: "Current stock",
  pinnedFilterLabel: "Filtered to 1 part",
  clearPinnedFilter: "Show all parts",
  configureList: "Configure list",
  configureListTitle: "Configure list",
  configureListBody: "Choose visible columns, order, sorting, and widths.",
  visibleColumns: "Columns",
  attributeColumns: "Attributes",
  moveUp: "Up",
  moveDown: "Down",
  columnWidthPx: "Width",
  sortingLabel: "Sort",
  clearSorting: "None",
  resetListConfiguration: "Reset defaults",
  filteredPartsSummary: "{visible} of {total} parts",
  actions: "Actions",
  source: "Source",
  stock: "Stock",
  reserved: "Reserved",
  allocated: "Allocated",
  available: "Available",
  balance: "Balance",
  planned: "Planned",
  onOrder: "On order",
  inProduction: "In production",
  avgNetCost: "Avg. net cost",
  avgGrossCost: "Avg. gross cost",
  createdAt: "Created",
  filterCreatedAt: "Created date",
  newPartTitle: "Add part",
  newPartBody: "Create a new part.",
  editPartTitle: "Edit part",
  editPartBody: "Update this part.",
  catalogNumberPlaceholder: "NE555P",
  descriptionPlaceholder: "Timer IC in DIP-8 package",
  manufacturerPlaceholder: "Texas Instruments",
  supplierNoMatchingParts: "No matching parts found",
  supplierSearchError: "Supplier search is currently unavailable.",
  supplierSuggestionLabel: "Supplier suggestions",
  matchingDialogTitle: "Supplier matching",
  matchingDialogBody: "Review and adjust category and attribute mapping.",
  sourceManufacturerLabel: "Source manufacturer",
  targetManufacturerLabel: "Target manufacturer",
  sourceCategoryLabel: "Source category",
  targetCategoryLabel: "Target category",
  severalCategories: "Parts from this source category are in several of your categories. Pick the right one:",
  sourceAttributeLabel: "Source attribute",
  sourceValueLabel: "Source value",
  targetAttributeLabel: "Target attribute",
  noAttribute: "No attribute",
  ignoreAttribute: "Ignore",
  forgetMatching: "Forget",
  forgetMatchingTitle: "Forget the saved matching, so it is no longer suggested",
  targetValueLabel: "Target value",
  skipMatching: "Skip matching",
  confirmSkipMatchingTitle: "Skip matching?",
  confirmSkipMatchingBody: "Matching changes will be discarded.",
  noLearningSaved: "No learning will be saved.",
  keepMatching: "Keep matching",
  skipAndContinue: "Skip and continue",
  reassignTitle: "Reassign attribute?",
  reassignBody: "This target attribute is already used. Reassigning will clear the previous row.",
  reassignAction: "Reassign",
  cancelAction: "Cancel",
  categoryPlaceholder: "Choose a category",
  searchCategories: "Search categories",
  noMatchingCategories: "No matching categories",
  expandCategory: "Expand",
  collapseCategory: "Collapse",
  defaultLocation: "Default location",
  chooseDefaultLocation: "Choose a default location",
  chooseLocation: "Choose a location",
  searchLocations: "Search locations",
  noMatchingLocations: "No matching locations",
  expandLocation: "Expand",
  collapseLocation: "Collapse",
  addPart: "Add part",
  createPart: "Create part",
  editPart: "Edit",
  deletePart: "Delete",
  archivePart: "Archive",
  unarchivePart: "Unarchive",
  archivedBadge: "Archived",
  filterByArchived: "Archived parts",
  archivedFilterActive: "Hide archived",
  archivedFilterArchived: "Only archived",
  archivedFilterAll: "Show all",
  archivedToast: "Part archived",
  unarchivedToast: "Part unarchived",
  archiveError: "Part could not be archived or unarchived.",
  archiveInsteadTitle: "Archive {part} instead?",
  archiveInsteadBody:
    "This part has stock or stock movement history, so it cannot be deleted without losing that history. Archive it instead: an archived part is hidden from the parts list, search and pickers, keeps its stock and history, and can be unarchived at any time.",
  archiveInsteadReferencedBody:
    "A purchase order, shopping list, design or build refers to this part, so it cannot be deleted. Archive it instead: an archived part is hidden from the parts list, search and pickers, everything that refers to it stays as it is, and it can be unarchived at any time. A BOM line pinned to an archived part matches no part and shows a warning.",
  archiveInsteadConfirm: "Archive",
  unitChangeTitle: "Change the unit of this part?",
  unitChangeBody:
    "This part has {stock} {unit} in stock. The number stays the same and is not converted: {stock} {unit} become {stock} {newUnit}.",
  unitChangeBodyNoStock:
    "This part has no stock, but it is used elsewhere. The numbers there stay the same and are not converted: 100 {unit} become 100 {newUnit}.",
  unitChangeUsedIn: "Where else the numbers stay the same:",
  unitChangeMinimumStock: "Minimum stock",
  unitChangePurchaseOrders: "Purchase orders",
  unitChangeShoppingLists: "Shopping lists",
  unitChangeDesigns: "Designs",
  unitChangeBuilds: "Builds",
  unitChangeSupplierPrices: "Supplier prices",
  unitChangeMore: "and {count} more",
  unitChangeConfirm: "Change unit",
  saveChanges: "Save changes",
  cancel: "Cancel",
  close: "Close",
  quantity: "Quantity",
  location: "Choose location",
  fromLocation: "From location",
  toLocation: "To location",
  note: "Note",
  addMovement: "Add movement",
  stockEntryType: "Entry type",
  receipt: "Receipt",
  issue: "Issue",
  transfer: "Transfer",
  adjustment: "Adjustment",
  changeCondition: "Change condition",
  stockCondition: "Condition",
  stockNewCondition: "New condition",
  chooseStockCondition: "Choose a condition",
  allStockConditions: "All conditions",
  stockByCondition: "Stock by condition",
  salvagedUnitCost: "Cost of one piece ({currency})",
  salvagedUnitCostHint: "Leave empty if the salvaged pieces cost nothing.",
  stockConditionRequired:
    "This location holds the part in several conditions: choose which pieces this is about.",
  stockNewConditionRequired: "Choose a location and a condition other than the pieces have now.",
  stockInvalidUnitCost: "Enter a cost of 0 or more.",
  adjustmentReason: "Reason",
  chooseAdjustmentReason: "Choose a reason",
  adjustmentReasonLabels: {
    LOST: "Lost",
    DAMAGED: "Damaged",
    FOUND: "Found",
    STOCK_TAKE: "Stock-take",
    OTHER: "Other"
  },
  stockAdjustmentReasonRequired: "Choose why the stock is adjusted.",
  stockAdjustmentReasonSign:
    "Lost and Damaged lower the stock: use a negative quantity. Found raises it: use a positive quantity.",
  noLocations: "No assignable locations available.",
  noStock: "This part has no stock at any location.",
  noBalances: "No stock recorded yet.",
  currentStock: "Current stock by location",
  stockSaved: "Stock movement saved",
  occurredAt: "Date (optional)",
  occurredAtHelp:
    "Left empty, it is now. A past date is only for the movement history: stock and average cost change as they would now.",
  occurredAtInFuture: "The date cannot be in the future.",
  stockActionInvalid: "Check stock movement fields and try again.",
  stockInsufficientStock: "Not enough stock at the source location for this quantity.",
  stockReservedByBuild:
    "Only {free} free at {location}; the rest is reserved by {builds}.",
  stockInvalidQuantity: "Enter a quantity greater than zero.",
  stockInvalidAdjustmentQuantity:
    "Enter a non-zero quantity: positive raises the stock at the location, negative lowers it.",
  stockFractionalQuantityNotAllowed: "This part is not divisible: enter a whole quantity.",
  stockLocationArchived: "The selected location is archived.",
  stockLocationNotAssignable: "The selected location cannot hold stock.",
  cancelDelete: "Cancel",
  confirmDelete: "Delete",
  deleteConfirmationBody: "This cannot be undone.",
  createdToast: "Part created",
  updatedToast: "Part updated",
  deletedToast: "Part deleted",
  deleteError: "Part could not be deleted.",
  missingRequiredFields: "Enter catalog number, manufacturer, and unit.",
  missingCatalogNumber: "Enter a catalog number.",
  missingManufacturer: "Enter a manufacturer.",
  invalidCategory: "Choose valid assignable categories.",
  secondaryWithoutPrimary:
    "Choose a primary category before choosing a secondary category.",
  duplicateCategories: "Primary and secondary categories must be different.",
  duplicatePart:
    "A part with this manufacturer and catalog number already exists.",
  invalidAttributeValue: "These attributes cannot take the value entered: {values}.",
  invalidDefaultLocation: "Choose a valid, non-archived location as the default.",
  emptyTitle: "No parts yet",
  emptyBody: "Parts will appear here once they exist.",
  noMatchingPartsTitle: "No matching parts",
  noMatchingPartsBody: "Adjust the search or filters to show more parts.",
  loadingParts: "Loading parts...",
  loadingMoreParts: "Loading more parts...",
  locationsAndStock: "Locations and stock",
  noAttributes: "No attributes for this part.",
  newAttribute: "New attribute",
  movementHistory: "Movement history",
  viewMovementHistory: "View movement history",
  noHistory: "No movements recorded yet.",
  historyColType: "Type",
  historyColQuantity: "Qty",
  historyColFrom: "From",
  historyColTo: "To",
  historyColNote: "Note",
  historyColReason: "Reason",
  historyColCondition: "Condition",
  historyColUnitCost: "Unit cost",
  historyCostFromAverage: "average",
  historyReasonFilter: "Adjustment reason",
  historyAllMovements: "All movements",
  noHistoryForReason: "No adjustments with this reason.",
  historyColDate: "Date",
  historyEntered: "entered {date}",
  historyColAuthor: "Author",
  historyColExchangeRate: "Exchange rate",
  historyRateManual: "manual",
  historyColSource: "Source",
  historyReturnedTo: "Returned:",
  historyReceiptUndone: "Receipt undone:",
  historyReturnUndone: "Return undone:",
  poHistory: "Purchase Orders",
  noPurchaseOrders: "No purchase orders for this part.",
  poHistoryColOrder: "Order",
  poHistoryColSupplier: "Supplier",
  poHistoryColStatus: "Status",
  poHistoryColDate: "Ordered",
  poHistoryColQty: "Qty",
  poHistoryColUnitPriceNet: "Unit Price (net)",
  poHistoryColUnitPriceGross: "Unit Price (gross)",
  shoppingLists: "Shopping Lists",
  noShoppingLists: "Not on any shopping list.",
  slMembershipColList: "List",
  slMembershipColQty: "Qty",
  slMembershipColNotes: "Notes",
  buildsTab: "Builds",
  noBuilds: "No build uses this part or makes it now.",
  loadingDetails: "Loading...",
  buildAllocations: "Allocated or reserved",
  buildAllocationsColBuild: "Build",
  buildAllocationsColState: "State",
  buildAllocationsColAllocated: "Allocated",
  buildAllocationsColReserved: "Reserved",
  productionBuilds: "In Production",
  productionBuildsColBuild: "Build",
  productionBuildsColState: "State",
  productionBuildsColQty: "Qty",
  buildStates: {
    ALLOCATING: "Allocating",
    STARTED: "Started",
    IN_PROGRESS: "In progress",
    COMPLETED: "Completed",
    CANCELLED: "Cancelled"
  },
  addToPurchaseOrder: "Add to PO",
  addToShoppingList: "Add to shopping list",
  quickAddPOTitle: "Add to Purchase Order",
  quickAddSLTitle: "Add to Shopping List",
  choosePO: "Choose a purchase order",
  noPoAvailable: "No draft purchase orders.",
  createNewPO: "Create new purchase order",
  chooseSupplier: "Choose supplier",
  noSuppliers: "No matching suppliers",
  loadingLabel: "Loading...",
  chooseSL: "Choose a shopping list",
  noSLAvailable: "No shopping lists.",
  createNewSL: "Create new shopping list",
  slName: "List name",
  slNamePlaceholder: "Shopping list name",
  notes: "Notes",
  notesPlaceholder: "Optional notes",
  orderNumber: "Order number",
  orderNumberPlaceholder: "Optional order number",
  addedToPoToast: "Part added to purchase order",
  addedToSlToast: "Part added to shopping list",
  quickAddError: "Something went wrong. Please try again.",
  orderNumberTaken: "This order number is already used by another order.",
  missingQuantity: "Enter a quantity.",
  quickAddInvalidQuantity: "Enter a quantity greater than zero.",
  quickAddFractionalQuantity: "This part is not divisible: enter a whole quantity.",
  missingList: "Choose a purchase order or shopping list.",
  missingSLName: "Enter a list name.",
  missingSupplier: "Choose a supplier.",
  requestFailed: requestFailedText
};

type PartsPageProps = {
  params: Promise<{
    workspaceSlug: string;
  }>;
  searchParams?: Promise<{
    partDialog?: string;
    partEditDialog?: string;
    selectedPartId?: string;
    pinnedId?: string;
  }>;
};

export default async function PartsPage({
  params,
  searchParams
}: PartsPageProps) {
  const { workspaceSlug } = await params;
  const session = await getCurrentSession();

  if (!session) {
    redirect("/sign-in");
  }

  const context = await getCurrentWorkspaceContextBySlug(workspaceSlug);

  if (!context) {
    notFound();
  }

  // Without the permission nothing is read, and the list is shown empty.
  const [{ page, isDatabaseAvailable }, formData] = await Promise.all([
    getPartsList(context),
    actorHasPermission(context, "parts:read") ? getPartFormData(context).catch(() => null) : null
  ]);
  const { activeSupplierProvider } = context.workspace;
  const resolvedSearchParams = await searchParams;
  const partDialogOpen = resolvedSearchParams?.partDialog === "open";
  const partEditDialog = resolvedSearchParams?.partEditDialog;
  const initialSelectedPartId = resolvedSearchParams?.selectedPartId;
  const initialPinnedId = resolvedSearchParams?.pinnedId;
  const [
    canReadInventory,
    canWriteInventory,
    canReadShoppingLists,
    canReadPurchaseOrders,
    canWriteShoppingLists,
    canWritePurchaseOrders,
    canReadBuilds
  ] = isDatabaseAvailable
    ? await Promise.all([
        actorHasPermission(context, "inventory:read"),
        actorHasPermission(context, "inventory:write"),
        actorHasPermission(context, "shopping-lists:read"),
        actorHasPermission(context, "purchase-orders:read"),
        actorHasPermission(context, "shopping-lists:write"),
        actorHasPermission(context, "purchase-orders:write"),
        actorHasPermission(context, "builds:read")
      ])
    : [false, false, false, false, false, false, false];

  return (
    <>
      {!isDatabaseAvailable ? (
        <p className="rounded-md border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-900">
          {copy.requestFailed}
        </p>
      ) : null}

      <PartsListClient
        copy={copy}
        isDatabaseAvailable={isDatabaseAvailable}
        partDialogOpen={partDialogOpen}
        partEditDialog={partEditDialog}
        partCategories={formData?.partCategories ?? []}
        locations={formData?.locations ?? []}
        categoryAttributesByCategoryId={formData?.categoryAttributesByCategoryId ?? {}}
        manufacturerSuggestions={formData?.manufacturerSuggestions ?? []}
        workspaceAttributes={formData?.workspaceAttributes ?? []}
        units={formData?.units ?? []}
        globalWorkspaceAttributesForMatching={formData?.globalWorkspaceAttributesForMatching ?? []}
        initialPage={page}
        workspaceSlug={workspaceSlug}
        activeSupplierProvider={
          activeSupplierProvider && actorHasPermission(context, "parts:write")
            ? supplierProviderToKey[activeSupplierProvider]
            : null
        }
        canReadInventory={canReadInventory}
        canWriteInventory={canWriteInventory}
        canReadShoppingLists={canReadShoppingLists}
        canReadPurchaseOrders={canReadPurchaseOrders}
        canWriteShoppingLists={canWriteShoppingLists}
        canWritePurchaseOrders={canWritePurchaseOrders}
        canReadBuilds={canReadBuilds}
        primaryCurrency={context.workspace.primaryCurrency}
        initialSelectedPartId={initialSelectedPartId}
        initialPinnedId={initialPinnedId}
      />
    </>
  );
}
