"use client";

import type {
  CSSProperties,
  FormEvent,
  KeyboardEvent as ReactKeyboardEvent,
  SetStateAction
} from "react";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  useInfiniteQuery,
  useMutation,
  useQuery,
  useQueryClient
} from "@tanstack/react-query";
import {
  getCoreRowModel,
  useReactTable
} from "@tanstack/react-table";
import { createPortal } from "react-dom";

import { createPart, deletePart, setPartArchived, updatePart } from "@/server/parts/createPart";
import type { RefusedAttributeValue } from "@/server/parts/partMutations";
import type { UnitChange, UnitChangeUse } from "@/server/parts/unitChange";
import { toPartArchivedFilter } from "@/server/parts/partArchivedFilters";
import {
  PART_LIFECYCLE_STATUSES,
  PART_LIFECYCLE_UNKNOWN,
  toPartLifecycleFilter,
  type PartLifecycleStatus
} from "@/lib/partLifecycle";
import { PartLifecycleBadge, type PartLifecycleBadgeLabels } from "@/app/part-lifecycle-badge";
import {
  getSupplierPartAttributesForWorkspace,
  searchSupplierPartsForWorkspace
} from "@/server/integrations/supplierActions";
import {
  forgetSupplierMatchingForWorkspace,
  getSupplierMatchingSuggestionsForWorkspace
} from "@/server/integrations/matching";
import { ManufacturerAutocomplete, type ManufacturerSuggestion } from "@/app/manufacturer-autocomplete";
import type { PartCategoryListItem } from "@/server/parts/categories";
import type { PartReference, PartsListItem } from "@/server/parts/getParts";
import { getPartsListPageForWorkspace } from "@/server/parts/listActions";
import type { EffectiveCategoryAttribute } from "@/server/parts/attributes";
import type { AttributeListItem } from "@/server/parts/attributeMutations";
import type { SupplierProviderKey } from "@/server/integrations/types";
import type { UnitListItem } from "@/server/units/getUnits";
import { DetailPanel, useDetailsPanelWidth } from "@/app/detail-panel";
import { MEASURED_QUANTITY_CELL_CLASS } from "@/app/list-column-align";
import {
  useListTableConfiguration
} from "@/app/list-table-config";
import { ListPageToolbar } from "@/app/list-page-toolbar";
import {
  getNextToastId,
  ToastNotice,
  type ToastMessage
} from "@/app/toast-notice";
import {
  DeleteConfirmationDialog,
  DialogActions,
  DialogBody,
  DialogFooter,
  DialogPrimaryButton,
  DialogSecondaryButton,
  DialogShell,
  LabelWithError,
  closeDialog,
  getFieldInputClassName,
  getDialogBodyHeightStyle,
  observeDialogContentHeight,
  openDialog
} from "@/app/dialog-shell";
import { PartMovementHistoryDialog } from "@/app/part-movement-history-dialog";
import { PartStockDialog } from "@/app/part-stock-dialog";
import { PartSupplierPrices } from "@/app/part-supplier-prices";
import { QuickAddToPODialog } from "@/app/part-quick-add-po-dialog";
import { QuickAddToSLDialog } from "@/app/part-quick-add-sl-dialog";
import { useDebouncedValue } from "@/app/use-debounced-value";
import { usePartsListQuery } from "@/app/use-parts-list-query";
import { getNewAttributeIds } from "@/app/new-attributes";
import { usePageRenewal } from "@/app/page-renewal-provider";
import { useListFilterConfiguration } from "@/app/list-filter-config";
import type { FilterDefinition } from "@/app/list-filter-config";
import { useFilterUrlState } from "@/app/use-filter-url-state";
import { FilterBar } from "@/app/list-filter-bar";
import type { FilterBarHandle } from "@/app/list-filter-bar";
import { buildPartsListColumnDefs, buildPartsListColumns } from "@/app/parts-list-columns";
import { PartsListTable } from "@/app/parts-list-table";
import { formatFilteredPartsSummary } from "@/app/parts-list-sort-utils";
import {
  CategoryTreeSelect,
  buildCategoryTree,
  compactCategorySelectButtonClassName,
  getCreatePrimaryCategoryFromFilter,
  getFloatingPanelStyle,
  type CategoryTreeItem
} from "@/app/parts-category-tree-select";
import { readSupplierChoice, type SupplierValuePart } from "@/server/integrations/supplierChoiceValues";
import { getPartBalancesForWorkspace } from "@/server/inventory/entryActions";
import { formatConditionSplit, STOCK_CONDITION_LABELS } from "@/app/stock-condition-copy";
import { StockConditionSelect } from "@/app/stock-condition-select";
import type { StockCondition } from "@/lib/stockConditions";
import { getLocationsForWorkspace } from "@/server/inventory/locationActions";
import type { StorageLocationListItem } from "@/server/inventory/locationMutations";
import { buildTree } from "@/app/tree-picker-utils";
import {
  LocationTreeSelect,
  compactLocationSelectButtonClassName,
  formLocationSelectButtonClassName,
  type LocationTreeItem,
  type LocationTreeSelectCopy
} from "@/app/location-tree-select";
import { getPartPurchaseOrderHistoryForWorkspace } from "@/server/purchase-orders/purchaseOrderActions";
import type { PartPurchaseOrderHistoryItem } from "@/server/purchase-orders/purchaseOrderMutations";
import { getPartShoppingListMembershipForWorkspace } from "@/server/shopping-lists/shoppingListActions";
import type { PartShoppingListMembershipItem } from "@/server/shopping-lists/shoppingListMutations";
import {
  getPartBuildAllocationsForWorkspace,
  getPartProductionBuildsForWorkspace
} from "@/server/builds/buildActions";
import type { PartBuildAllocationItem, PartProductionBuildItem } from "@/server/builds/builds";
import { BUILD_STATE_BADGE_CLASS } from "@/app/builds-client";
import { BuildLink, PartLink, PoLink, SlLink } from "@/app/entity-links";
import { PartPickerCombobox } from "@/app/part-picker-combobox";
import { SUPPLIER_ANSWER } from "@/app/list-copies";
import { PinnedFilterBanner } from "@/app/pinned-filter-banner";
import { DateDisplay } from "@/app/date-display";
import { BooleanIndicator } from "@/app/boolean-indicator";
import type { InventoryAdjustmentReason } from "@/lib/adjustmentReasons";

type Copy = {
  title: string;
  detailsTab: string;
  attributesTab: string;
  catalogNumber: string;
  description: string;
  value: string;
  attributeValues: string;
  attributes: string;
  primaryAttributes: string;
  secondaryPrimaryAttributes: string;
  primaryCategoryAttributes: string;
  secondaryCategoryAttributes: string;
  categories: string;
  primaryCategory: string;
  secondaryCategory: string;
  noCategory: string;
  noSecondaryCategory: string;
  manufacturer: string;
  unit: string;
  unitPlaceholder: string;
  noMatchingManufacturers: string;
  supplierNoMatchingParts: string;
  supplierSearchError: string;
  supplierSuggestionLabel: string;
  matchingDialogTitle: string;
  matchingDialogBody: string;
  sourceCategoryLabel: string;
  severalCategories: string;
  sourceManufacturerLabel: string;
  targetManufacturerLabel: string;
  targetCategoryLabel: string;
  sourceAttributeLabel: string;
  sourceValueLabel: string;
  targetAttributeLabel: string;
  noAttribute: string;
  ignoreAttribute: string;
  forgetMatching: string;
  forgetMatchingTitle: string;
  targetValueLabel: string;
  skipMatching: string;
  confirmSkipMatchingTitle: string;
  confirmSkipMatchingBody: string;
  noLearningSaved: string;
  keepMatching: string;
  skipAndContinue: string;
  reassignTitle: string;
  reassignBody: string;
  reassignAction: string;
  cancelAction: string;
  searchParts: string;
  searchPartsPlaceholder: string;
  filterByCategory: string;
  allCategories: string;
  noCategoryFilter: string;
  filterByManufacturer: string;
  allManufacturers: string;
  filterByLocation: string;
  allLocations: string;
  noDefaultLocation: string;
  filterByStock: string;
  pinnedFilterLabel: string;
  clearPinnedFilter: string;
  configureList: string;
  configureListTitle: string;
  configureListBody: string;
  visibleColumns: string;
  attributeColumns: string;
  moveUp: string;
  moveDown: string;
  columnWidthPx: string;
  sortingLabel: string;
  clearSorting: string;
  resetListConfiguration: string;
  filteredPartsSummary: string;
  actions: string;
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
  newPartTitle: string;
  newPartBody: string;
  editPartTitle: string;
  editPartBody: string;
  catalogNumberPlaceholder: string;
  descriptionPlaceholder: string;
  manufacturerPlaceholder: string;
  categoryPlaceholder: string;
  searchCategories: string;
  noMatchingCategories: string;
  expandCategory: string;
  collapseCategory: string;
  defaultLocation: string;
  chooseDefaultLocation: string;
  chooseLocation: string;
  searchLocations: string;
  noMatchingLocations: string;
  expandLocation: string;
  collapseLocation: string;
  createPart: string;
  editPart: string;
  deletePart: string;
  archivePart: string;
  unarchivePart: string;
  archivedBadge: string;
  filterByArchived: string;
  archivedFilterActive: string;
  archivedFilterArchived: string;
  archivedFilterAll: string;
  archivedToast: string;
  unarchivedToast: string;
  archiveError: string;
  archiveInsteadTitle: string;
  archiveInsteadBody: string;
  archiveInsteadReferencedBody: string;
  archiveInsteadConfirm: string;
  unitChangeTitle: string;
  unitChangeBody: string;
  unitChangeBodyNoStock: string;
  unitChangeUsedIn: string;
  unitChangeMinimumStock: string;
  unitChangePurchaseOrders: string;
  unitChangeShoppingLists: string;
  unitChangeDesigns: string;
  unitChangeBuilds: string;
  unitChangeSupplierPrices: string;
  unitChangeMore: string;
  unitChangeConfirm: string;
  saveChanges: string;
  close: string;
  quantity: string;
  location: string;
  fromLocation: string;
  toLocation: string;
  note: string;
  addMovement: string;
  stockEntryType: string;
  receipt: string;
  issue: string;
  transfer: string;
  adjustment: string;
  adjustmentReason: string;
  chooseAdjustmentReason: string;
  changeCondition: string;
  stockCondition: string;
  stockNewCondition: string;
  chooseStockCondition: string;
  allStockConditions: string;
  stockByCondition: string;
  salvagedUnitCost: string;
  salvagedUnitCostHint: string;
  stockConditionRequired: string;
  stockNewConditionRequired: string;
  stockInvalidUnitCost: string;
  historyColCondition: string;
  adjustmentReasonLabels: Record<InventoryAdjustmentReason, string>;
  stockAdjustmentReasonRequired: string;
  stockAdjustmentReasonSign: string;
  noLocations: string;
  noStock: string;
  noBalances: string;
  currentStock: string;
  stockSaved: string;
  occurredAt: string;
  occurredAtHelp: string;
  occurredAtInFuture: string;
  stockActionInvalid: string;
  stockInsufficientStock: string;
  stockReservedByBuild: string;
  stockInvalidQuantity: string;
  stockInvalidAdjustmentQuantity: string;
  stockFractionalQuantityNotAllowed: string;
  stockLocationArchived: string;
  stockLocationNotAssignable: string;
  cancel: string;
  cancelDelete: string;
  confirmDelete: string;
  deleteConfirmationBody: string;
  addPart: string;
  createdToast: string;
  updatedToast: string;
  deletedToast: string;
  missingRequiredFields: string;
  missingCatalogNumber: string;
  missingManufacturer: string;
  missingUnit: string;
  divisible: string;
  divisibleHint: string;
  minimumStock: string;
  minimumStockPlaceholder: string;
  minimumStockHint: string;
  invalidMinimumStock: string;
  lifecycle: string;
  lifecycleHint: string;
  lifecycleUnknown: string;
  lifecycleAny: string;
  invalidLifecycleStatus: string;
  lifecycleStatusLabels: Record<PartLifecycleStatus, string>;
  lifecycleBadgeLabels: PartLifecycleBadgeLabels;
  replacedBy: string;
  replaces: string;
  replacedByPlaceholder: string;
  replacedByHint: string;
  clearReplacedBy: string;
  replacementLoading: string;
  replacementNoMatches: string;
  replacementNotChosen: string;
  invalidReplacementPart: string;
  partReplacementLoop: string;
  filterBelowMinimum: string;
  partHasFractionalStock: string;
  partPinnedByFractionalBomLine: string;
  invalidCategory: string;
  secondaryWithoutPrimary: string;
  duplicateCategories: string;
  duplicatePart: string;
  invalidAttributeValue: string;
  invalidDefaultLocation: string;
  emptyTitle: string;
  emptyBody: string;
  noMatchingPartsTitle: string;
  noMatchingPartsBody: string;
  loadingParts: string;
  loadingMoreParts: string;
  requestFailed: string;
  deleteError: string;
  locationsAndStock: string;
  noAttributes: string;
  /** In place of the name of an attribute created after the page was opened, until the page knows it. */
  newAttribute: string;
  movementHistory: string;
  viewMovementHistory: string;
  noHistory: string;
  historyColType: string;
  historyColQuantity: string;
  historyColFrom: string;
  historyColTo: string;
  historyColNote: string;
  historyColReason: string;
  historyColUnitCost: string;
  historyCostFromAverage: string;
  historyReasonFilter: string;
  historyAllMovements: string;
  noHistoryForReason: string;
  historyColDate: string;
  historyEntered: string;
  historyColAuthor: string;
  historyColExchangeRate: string;
  historyRateManual: string;
  historyColSource: string;
  historyReturnedTo: string;
  historyReceiptUndone: string;
  historyReturnUndone: string;
  poHistory: string;
  noPurchaseOrders: string;
  poHistoryColOrder: string;
  poHistoryColSupplier: string;
  poHistoryColStatus: string;
  poHistoryColDate: string;
  poHistoryColQty: string;
  poHistoryColUnitPriceNet: string;
  poHistoryColUnitPriceGross: string;
  shoppingLists: string;
  noShoppingLists: string;
  slMembershipColList: string;
  slMembershipColQty: string;
  slMembershipColNotes: string;
  buildAllocations: string;
  buildAllocationsColBuild: string;
  buildAllocationsColState: string;
  buildAllocationsColAllocated: string;
  buildAllocationsColReserved: string;
  productionBuilds: string;
  productionBuildsColBuild: string;
  productionBuildsColState: string;
  productionBuildsColQty: string;
  buildStates: Record<string, string>;
  addToPurchaseOrder: string;
  addToShoppingList: string;
  quickAddPOTitle: string;
  quickAddSLTitle: string;
  quickAddInvalidQuantity: string;
  quickAddFractionalQuantity: string;
  choosePO: string;
  noPoAvailable: string;
  createNewPO: string;
  chooseSupplier: string;
  noSuppliers: string;
  loadingLabel: string;
  chooseSL: string;
  noSLAvailable: string;
  createNewSL: string;
  slName: string;
  slNamePlaceholder: string;
  notes: string;
  notesPlaceholder: string;
  orderNumber: string;
  orderNumberPlaceholder: string;
  addedToPoToast: string;
  addedToSlToast: string;
  quickAddError: string;
  orderNumberTaken: string;
  missingQuantity: string;
  missingList: string;
  missingSLName: string;
  missingSupplier: string;
};

type ListPage<TItem> = {
  items: TItem[];
  nextCursor: string | null;
  totalCount: number;
  filteredCount: number;
};

type PartDialogTab = "details" | "attributes";
type PartFormField = "catalogNumber" | "manufacturerName" | "unitId" | "divisible" | "minimumStock" | "lifecycleStatus" | "replacedById" | "primaryCategoryId" | "secondaryCategoryId" | "submit" | "delete";
type PartFormErrors = Partial<Record<PartFormField, string>>;
type MatchingDialogState = {
  provider: SupplierProviderKey;
  sourceManufacturerName: string;
  targetManufacturerName: string;
  sourceCategory: string | null;
  sourceCategoryKey: string;
  targetCategoryId: string;
  /** The workspace categories stored for the supplier category (#509), the last used first (#765). */
  savedCategories: Array<{ id: string; path: string }>;
  /** What the supplier gave; which of it the rows show can depend on the target category (#761). */
  sourceAttributes: Array<{
    sourceAttribute: string;
    sourceValue: string;
    sourceUnit: string | null;
    sourceFurtherValues?: string[];
  }>;
  rows: MatchingRow[];
};
/**
 * One supplier attribute in the matching dialog. `targetAttributeId` is a workspace attribute's
 * id, `MATCHING_IGNORE` or "" for none; `savedTarget` is what the stored matching suggested (#509),
 * which "Forget" deletes. `rememberedOptions` are the choice options remembered for the value (#695),
 * `valueParts` the separate values it lists. For a choice attribute that allows several options,
 * `pickedOptions` holds the option's label for each of them, "" for none, in place of `targetValue` (#763).
 */
type MatchingRow = {
  sourceAttribute: string;
  sourceAttributeKey: string;
  sourceValue: string;
  targetAttributeId: string;
  targetValue: string;
  pickedOptions: string[];
  savedTarget: string;
  rememberedOptions: Array<{ attributeId: string; optionId: string; label: string }>;
  valueParts?: SupplierValuePart[];
};

/** The target of a supplier attribute marked "ignore" (#509), as the server reads it. */
const MATCHING_IGNORE = "ignore";

type PartsListClientProps = {
  copy: Copy;
  isDatabaseAvailable: boolean;
  partDialogOpen: boolean;
  partEditDialog?: string;
  partCategories: PartCategoryListItem[];
  locations: StorageLocationListItem[];
  units: UnitListItem[];
  categoryAttributesByCategoryId: Record<string, EffectiveCategoryAttribute[]>;
  manufacturerSuggestions: ManufacturerSuggestion[];
  workspaceAttributes: AttributeListItem[];
  globalWorkspaceAttributesForMatching: AttributeListItem[];
  initialPage: ListPage<PartsListItem>;
  workspaceSlug: string;
  activeSupplierProvider: SupplierProviderKey | null;
  canReadInventory: boolean;
  canWriteInventory: boolean;
  canReadShoppingLists: boolean;
  canReadPurchaseOrders: boolean;
  canWriteShoppingLists: boolean;
  canWritePurchaseOrders: boolean;
  canReadBuilds: boolean;
  primaryCurrency: string;
  initialSelectedPartId?: string;
  initialPinnedId?: string;
};

export function PartsListClient({
  copy,
  isDatabaseAvailable,
  partDialogOpen,
  partEditDialog,
  partCategories,
  locations,
  units,
  categoryAttributesByCategoryId,
  manufacturerSuggestions,
  workspaceAttributes,
  globalWorkspaceAttributesForMatching,
  initialPage,
  workspaceSlug,
  activeSupplierProvider,
  canReadInventory,
  canWriteInventory,
  canReadShoppingLists,
  canReadPurchaseOrders,
  canWriteShoppingLists,
  canWritePurchaseOrders,
  canReadBuilds,
  primaryCurrency,
  initialSelectedPartId,
  initialPinnedId
}: PartsListClientProps) {
  const queryClient = useQueryClient();
  const pageRenewal = usePageRenewal();
  const filterBarRef = useRef<FilterBarHandle>(null);
  const partDialogRef = useRef<HTMLDialogElement>(null);
  const matchingDialogRef = useRef<HTMLDialogElement>(null);
  const dialogDetailsContentRef = useRef<HTMLDivElement>(null);
  const nextToastIdRef = useRef(0);
  const categoryTree = buildCategoryTree(partCategories);
  const locationTree = useMemo(() => buildTree(locations), [locations]);
  const [currentManufacturerSuggestions, setCurrentManufacturerSuggestions] =
    useState(manufacturerSuggestions);
  const [toastMessages, setToastMessages] = useState<ToastMessage[]>([]);

  // Unified dialog form state
  const [dialogCatalogNumber, setDialogCatalogNumber] = useState("");
  const [dialogDescription, setDialogDescription] = useState("");
  const [dialogManufacturerName, setDialogManufacturerName] = useState("");
  const [dialogUnitId, setDialogUnitId] = useState("");
  // Whether the part takes fractional quantities (#418). On create it follows the unit's default
  // until the user sets it; on edit it keeps the part's own setting.
  const [dialogDivisible, setDialogDivisible] = useState(false);
  const [dialogDivisibleTouched, setDialogDivisibleTouched] = useState(false);
  const [dialogMinimumStock, setDialogMinimumStock] = useState("");
  const [dialogLifecycleStatus, setDialogLifecycleStatus] = useState("");
  const [dialogLifecycleTouched, setDialogLifecycleTouched] = useState(false);
  // The part that replaces this one (#629): the text in the picker, and the part chosen in it.
  const [dialogReplacement, setDialogReplacement] = useState<PartReplacementChoice>(NO_REPLACEMENT);
  const [dialogPrimaryCategoryId, setDialogPrimaryCategoryId] = useState("");
  const [dialogSecondaryCategoryId, setDialogSecondaryCategoryId] = useState("");
  const [dialogDefaultLocationId, setDialogDefaultLocationId] = useState("");
  const [dialogActiveTab, setDialogActiveTab] = useState<PartDialogTab>("details");
  const [dialogDetailsContentHeight, setDialogDetailsContentHeight] =
    useState<number | null>(null);
  const [dialogAttributeValues, setDialogAttributeValues] = useState<PartFormAttributeValues>({});
  const [dialogFieldErrors, setDialogFieldErrors] = useState<PartFormErrors>({});
  const [dialogFormResetKey, setDialogFormResetKey] = useState(0);

  const [createSupplierMatchingPayload, setCreateSupplierMatchingPayload] =
    useState("");
  const [matchingState, setMatchingState] = useState<MatchingDialogState | null>(
    null
  );
  const [matchingRowPendingReassign, setMatchingRowPendingReassign] = useState<{
    nextRowIndex: number;
    nextTargetAttributeId: string;
    previousRowIndex: number;
  } | null>(null);
  const [skipMatchingPendingConfirmation, setSkipMatchingPendingConfirmation] =
    useState(false);
  const [editingPart, setEditingPart] = useState<PartsListItem | null>(null);
  const [partPendingDelete, setPartPendingDelete] =
    useState<PartsListItem | null>(null);
  // A part whose deletion was refused for its stock or history (#410), or because something refers
  // to it (#696): the dialog offers archiving.
  const [partToArchiveInstead, setPartToArchiveInstead] =
    useState<PartsListItem | null>(null);
  const [archiveInsteadIsReferenced, setArchiveInsteadIsReferenced] = useState(false);
  // The part dialog's submit that changes the unit of a part with stock or used elsewhere, until
  // confirmed (#709, #747).
  const [unitChangeToConfirm, setUnitChangeToConfirm] = useState<{
    change: UnitChange;
    formData: FormData;
  } | null>(null);
  const [partForStockDialog, setPartForStockDialog] = useState<PartsListItem | null>(
    null
  );
  const [partForPODialog, setPartForPODialog] = useState<PartsListItem | null>(null);
  const [partForSLDialog, setPartForSLDialog] = useState<PartsListItem | null>(null);
  const [showHistoryDialog, setShowHistoryDialog] = useState(false);
  const [selectedPartId, setSelectedPartId] = useState<string | null>(
    initialSelectedPartId ?? null
  );
  const {
    width: detailsPanelWidth,
    hasLoaded: hasLoadedDetailsPanelWidth,
    startResizing: startResizingDetailsPanel
  } = useDetailsPanelWidth(`oso:parts-details-panel-width:${workspaceSlug}`, 384);
  const listColumns = useMemo(
    () =>
      buildPartsListColumnDefs({
        copy: {
          categories: copy.categories,
          manufacturer: copy.manufacturer,
          catalogNumber: copy.catalogNumber,
          description: copy.description,
          value: copy.value,
          source: copy.source,
          stock: copy.stock,
          reserved: copy.reserved,
          allocated: copy.allocated,
          available: copy.available,
          balance: copy.balance,
          planned: copy.planned,
          onOrder: copy.onOrder,
          inProduction: copy.inProduction,
          avgNetCost: copy.avgNetCost,
          avgGrossCost: copy.avgGrossCost,
          defaultLocation: copy.defaultLocation
        },
        workspaceAttributes
      }),
    [copy, workspaceAttributes]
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
    isLoaded: isListConfigurationLoaded
  } = useListTableConfiguration({
    storageKey: `oso:list-config:parts:${workspaceSlug}`,
    columns: listColumns,
    fixedColumnIds: fixedListColumnIds
  });
  // Build filter definitions for the parts list.
  // renderControl for category, manufacturer, and location close over props data via useMemo.
  const partsFilterDefs = useMemo<FilterDefinition[]>(
    () => [
      {
        id: "search",
        label: copy.searchParts,
        type: "text",
        urlParam: "q",
        debounceMs: 300,
        alwaysVisible: true
      },
      {
        id: "category",
        label: copy.filterByCategory,
        type: "tree",
        urlParam: "categoryId",
        defaultVisible: true,
        renderControl: ({ value, onChange, disabled: controlDisabled }) =>
          partCategories.length > 0 ? (
            <div className="min-w-56">
              <CategoryTreeSelect
                allowOrganizationalCategories
                buttonClassName={compactCategorySelectButtonClassName}
                categories={partCategories}
                categoryTree={categoryTree}
                copy={copy}
                disabled={controlDisabled ?? false}
                label={copy.filterByCategory}
                name="categoryFilterId"
                noSelectionLabel={copy.allCategories}
                noneOptionLabel={copy.noCategoryFilter}
                selectedId={value}
                onSelectedIdChange={onChange}
              />
            </div>
          ) : null
      },
      {
        id: "manufacturer",
        label: copy.filterByManufacturer,
        type: "select",
        urlParam: "manufacturer",
        debounceMs: 300,
        defaultVisible: true,
        renderControl: ({ value, onChange, disabled: controlDisabled }) => (
          <ManufacturerAutocomplete
            compact
            disabled={controlDisabled ?? false}
            inputId="manufacturer-filter"
            label={copy.filterByManufacturer}
            noMatchingLabel={copy.noMatchingManufacturers}
            name="manufacturerFilter"
            placeholder={copy.allManufacturers}
            suggestions={currentManufacturerSuggestions}
            value={value}
            onValueChange={onChange}
          />
        )
      },
      {
        id: "location",
        label: copy.filterByLocation,
        type: "tree",
        urlParam: "locationId",
        defaultVisible: false,
        renderControl: ({ value, onChange, disabled: controlDisabled }) =>
          locations.length > 0 ? (
            <div className="grid w-56 gap-1.5">
              <span className="text-sm font-medium text-[var(--color-text-secondary)]">
                {copy.filterByLocation}
              </span>
              <LocationTreeSelect
                buttonClassName={compactLocationSelectButtonClassName}
                className="w-full"
                copy={copy}
                disabled={controlDisabled ?? false}
                emptyLabel={copy.allLocations}
                locations={locations}
                locationTree={locationTree}
                name="locationFilter"
                noneOptionLabel={copy.noDefaultLocation}
                disableItem={(loc) => loc.isArchived}
                selectedId={value}
                onSelectedIdChange={onChange}
              />
            </div>
          ) : null
      },
      {
        id: "stockQty",
        label: copy.filterByStock,
        type: "numeric",
        urlParam: "stock",
        defaultVisible: false
      },
      {
        // Parts below their minimum stock, counting what is on order (#415).
        id: "lowStock",
        label: copy.filterBelowMinimum,
        type: "boolean",
        urlParam: "lowStock",
        defaultVisible: false
      },
      {
        // Whether the manufacturer still makes the part, or that it is not known (#628).
        id: "lifecycle",
        label: copy.lifecycle,
        type: "select",
        urlParam: "lifecycle",
        defaultVisible: false,
        renderControl: ({ value, onChange, disabled: controlDisabled }) => (
          <label className="grid gap-1.5 text-sm font-medium text-[var(--color-text-secondary)]">
            {copy.lifecycle}
            <select
              className="min-h-9 rounded-md border border-[var(--color-border-strong)] bg-[var(--color-bg-elevated)] px-3 py-1.5 text-sm text-[var(--color-text-primary)] outline-none transition hover:border-[var(--color-border-hover)] focus:border-[var(--color-border-hover)] focus:ring-2 focus:ring-[var(--color-ring)]"
              disabled={controlDisabled ?? false}
              value={toPartLifecycleFilter(value) ?? ""}
              onChange={(event) => onChange(event.currentTarget.value)}
            >
              <option value="">{copy.lifecycleAny}</option>
              {PART_LIFECYCLE_STATUSES.map((status) => (
                <option key={status} value={status}>
                  {copy.lifecycleStatusLabels[status]}
                </option>
              ))}
              <option value={PART_LIFECYCLE_UNKNOWN}>{copy.lifecycleUnknown}</option>
            </select>
          </label>
        )
      },
      {
        // Archived parts are hidden unless this filter asks for them (#410).
        id: "archived",
        label: copy.filterByArchived,
        type: "select",
        urlParam: "archived",
        defaultVisible: true,
        renderControl: ({ value, onChange, disabled: controlDisabled }) => (
          <label className="grid gap-1.5 text-sm font-medium text-[var(--color-text-secondary)]">
            {copy.filterByArchived}
            <select
              className="min-h-9 rounded-md border border-[var(--color-border-strong)] bg-[var(--color-bg-elevated)] px-3 py-1.5 text-sm text-[var(--color-text-primary)] outline-none transition hover:border-[var(--color-border-hover)] focus:border-[var(--color-border-hover)] focus:ring-2 focus:ring-[var(--color-ring)]"
              disabled={controlDisabled ?? false}
              value={toPartArchivedFilter(value) === "active" ? "" : toPartArchivedFilter(value)}
              onChange={(event) => onChange(event.currentTarget.value)}
            >
              <option value="">{copy.archivedFilterActive}</option>
              <option value="archived">{copy.archivedFilterArchived}</option>
              <option value="all">{copy.archivedFilterAll}</option>
            </select>
          </label>
        )
      },
      ...workspaceAttributes.map((attr): FilterDefinition => {
        const base = {
          id: `attr:${attr.id}`,
          label: attr.name,
          urlParam: `attr_${attr.id}`,
          defaultVisible: false
        };
        if (attr.type === "TEXT") return { ...base, type: "text" };
        if (attr.type === "NUMBER") return { ...base, type: "numeric" };
        if (attr.type === "QUANTITY") {
          return { ...base, type: "numeric", baseUnitSymbol: attr.baseUnitSymbol ?? undefined };
        }
        if (attr.type === "BOOLEAN") return { ...base, type: "boolean" };
        // CHOICE
        return {
          ...base,
          type: "choice",
          choiceOptions: attr.choiceOptions.map((o) => ({ id: o.id, label: o.label }))
        };
      })
    ],
    // copy, partCategories, categoryTree, currentManufacturerSuggestions, locations, locationTree,
    // workspaceAttributes are the actual data deps; including all filter def inline functions would
    // cause re-renders on every render — useMemo stabilizes the array.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [copy.searchParts, copy.filterByCategory, copy.allCategories, copy.noCategoryFilter, copy.filterByManufacturer, copy.allManufacturers, copy.noMatchingManufacturers, copy.filterByLocation, copy.allLocations, copy.noDefaultLocation, copy.filterByStock, copy.filterBelowMinimum, copy.lifecycle, copy.lifecycleAny, copy.lifecycleUnknown, copy.lifecycleStatusLabels, copy.filterByArchived, copy.archivedFilterActive, copy.archivedFilterArchived, copy.archivedFilterAll, partCategories, categoryTree, currentManufacturerSuggestions, locations, locationTree, workspaceAttributes]
  );

  const {
    filterValues,
    setFilterValue,
    clearFilterValues,
    hasActiveFilters: filterHasActiveFilters
  } = useFilterUrlState(partsFilterDefs);

  const {
    filterVisibility,
    filterOrder,
    configurableFilters,
    setFilterVisible,
    setFilterOrder
  } = useListFilterConfiguration({
    storageKey: `oso:filter-config:parts:${workspaceSlug}`,
    filters: partsFilterDefs
  });

  const {
    currentParts,
    partsCounts,
    hasActiveFilters,
    isLoading: partsQueryIsLoading,
    isPlaceholderData: partsQueryIsPlaceholderData,
    isError: partsQueryIsError,
    isFetchingNextPage: partsQueryIsFetchingNextPage,
    hasNextPage: partsQueryHasNextPage,
    fetchNextPage: partsQueryFetchNextPage,
    pinnedId,
    clearPinnedId
  } = usePartsListQuery({
    workspaceSlug,
    sorting,
    filterValues,
    initialPage: isDatabaseAvailable ? initialPage : undefined,
    enabled: isDatabaseAvailable && isListConfigurationLoaded,
    initialPinnedId: initialPinnedId
  });

  const dialogHasAttributesTab =
    getPartAttributeGroups({
      categoryAttributesByCategoryId,
      copy,
      partCategories,
      selectedPrimaryCategoryId: dialogPrimaryCategoryId,
      selectedSecondaryCategoryId: dialogSecondaryCategoryId
    }).attributes.length > 0;
  const currentPartsById = useMemo(
    () => new Map(currentParts.map((part) => [part.id, part])),
    [currentParts]
  );
  // When a part is selected via URL (e.g. page refresh or entity link) but is not
  // present on the loaded list page, fetch it independently so the detail pane can
  // still render it without filtering the list down to that single part.
  const isSelectedPartInList = selectedPartId
    ? currentPartsById.has(selectedPartId)
    : false;
  const selectedPartFallbackQuery = useQuery({
    queryKey: ["part-detail", workspaceSlug, selectedPartId],
    enabled:
      Boolean(selectedPartId) &&
      isListConfigurationLoaded &&
      !isSelectedPartInList,
    queryFn: async () => {
      const result = await getPartsListPageForWorkspace({
        workspaceSlug,
        pinnedId: selectedPartId
      });
      if (!result.ok) {
        throw new Error(result.error);
      }
      return result.page.items[0] ?? null;
    }
  });
  const selectedPart = selectedPartId
    ? currentPartsById.get(selectedPartId) ??
      selectedPartFallbackQuery.data ??
      null
    : null;
  // The parts are read again as the page is used, its list of attributes only with the page itself. A
  // value of an attribute the page does not know has the page read again, once for the same such attributes.
  const newAttributeIds = getNewAttributeIds(
    selectedPart ? [...currentParts, selectedPart] : currentParts,
    workspaceAttributes
  ).join(" ");
  const askedForNewAttributeIdsRef = useRef("");
  useEffect(() => {
    if (newAttributeIds && newAttributeIds !== askedForNewAttributeIdsRef.current) {
      askedForNewAttributeIdsRef.current = newAttributeIds;
      void pageRenewal.foundNewerData();
    }
  }, [newAttributeIds, pageRenewal]);
  async function refreshPartsLists() {
    await queryClient.invalidateQueries({
      queryKey: ["parts-list", workspaceSlug]
    });
  }

  async function getSuggestionSourceAttributesForMatching(input: {
    catalogNumber: string;
    sourceAttributes: Array<{ name: string; value: string; unit: string | null }>;
  }) {
    const result = await getSupplierPartAttributesForWorkspace({
      workspaceSlug,
      catalogNumber: input.catalogNumber
    });

    if (!result.ok) {
      return input.sourceAttributes;
    }

    return result.sourceAttributes;
  }
  const createPartMutation = useMutation({
    mutationFn: createPart,
    onError: () => {
      setDialogFieldErrors({
        submit: getPartFormErrorMessage(copy, "database-unavailable")
      });
    },
    onSuccess: async (result) => {
      if (!result.ok) {
        const nextErrors = getPartFormErrors(copy, result.error, result.refusedValues);
        setDialogFieldErrors(nextErrors);
        const firstErrorTab = getFirstTabWithErrors(nextErrors);

        if (firstErrorTab) {
          setDialogActiveTab(firstErrorTab);
        }

        return;
      }

      await refreshPartsLists();
      addManufacturerSuggestion(result.part.manufacturerName);
      setDialogCatalogNumber("");
      setDialogDescription("");
      setDialogManufacturerName("");
      setDialogPrimaryCategoryId("");
      setDialogSecondaryCategoryId("");
      setDialogActiveTab("details");
      setDialogAttributeValues({});
      setCreateSupplierMatchingPayload("");
      setDialogFieldErrors({});
      setDialogFormResetKey((currentKey) => currentKey + 1);
      addToastMessage({
        id: getNextToastId(nextToastIdRef),
        message: getPartSuccessMessage(copy.createdToast, result.part)
      });
      closeDialog(partDialogRef.current);
    }
  });
  const updatePartMutation = useMutation({
    mutationFn: updatePart,
    onError: () => {
      setDialogFieldErrors({
        submit: getPartFormErrorMessage(copy, "database-unavailable")
      });
    },
    onSuccess: async (result, formData) => {
      if (!result.ok) {
        if (result.unitChange) {
          setUnitChangeToConfirm({ change: result.unitChange, formData });
          return;
        }

        const nextErrors = getPartFormErrors(copy, result.error, result.refusedValues);
        setDialogFieldErrors(nextErrors);
        const firstErrorTab = getFirstTabWithErrors(nextErrors);

        if (firstErrorTab) {
          setDialogActiveTab(firstErrorTab);
        }

        setPartPendingDelete(null);
        return;
      }

      await refreshPartsLists();
      addManufacturerSuggestion(result.part.manufacturerName);
      setEditingPart(result.part);
      setDialogDescription(result.part.description ?? "");
      setDialogMinimumStock(result.part.minimumStock ?? "");
      setDialogLifecycleStatus(result.part.lifecycleStatus ?? "");
      setDialogReplacement(getPartReplacementChoice(result.part));
      setDialogManufacturerName(result.part.manufacturerName);
      setDialogActiveTab("details");
      setDialogAttributeValues(getPartAttributeValueState(result.part));
      setDialogFieldErrors({});
      addToastMessage({
        id: getNextToastId(nextToastIdRef),
        message: getPartSuccessMessage(copy.updatedToast, result.part)
      });
      closeDialog(partDialogRef.current);
    }
  });
  const deletePartMutation = useMutation({
    mutationFn: deletePart,
    onError: () => {
      setPartPendingDelete(null);
      addToastMessage({
        id: getNextToastId(nextToastIdRef),
        message: copy.deleteError,
        variant: "error"
      });
    },
    onSuccess: async (result) => {
      if (!result.ok) {
        const refusedPart =
          currentPartsById.get(partPendingDelete?.id ?? "") ?? partPendingDelete ?? editingPart;
        setPartPendingDelete(null);

        if (
          (result.error === "part-has-stock-or-history" || result.error === "part-in-use") &&
          refusedPart
        ) {
          setArchiveInsteadIsReferenced(result.error === "part-in-use");
          setPartToArchiveInstead(refusedPart);
          return;
        }

        addToastMessage({
          id: getNextToastId(nextToastIdRef),
          message: copy.deleteError,
          variant: "error"
        });
        return;
      }

      const deletedPart =
        currentPartsById.get(result.id) ?? partPendingDelete ?? editingPart;
      await refreshPartsLists();
      setEditingPart(null);
      setPartPendingDelete(null);
      setDialogFieldErrors({});

      if (deletedPart) {
        addToastMessage({
          id: getNextToastId(nextToastIdRef),
          message: getPartSuccessMessage(copy.deletedToast, deletedPart)
        });
      }

      closeDialog(partDialogRef.current);
    }
  });
  const archivePartMutation = useMutation({
    mutationFn: setPartArchived,
    onError: () => {
      setPartToArchiveInstead(null);
      addToastMessage({
        id: getNextToastId(nextToastIdRef),
        message: copy.archiveError,
        variant: "error"
      });
    },
    onSuccess: async (result) => {
      setPartToArchiveInstead(null);

      if (!result.ok) {
        addToastMessage({
          id: getNextToastId(nextToastIdRef),
          message: copy.archiveError,
          variant: "error"
        });
        return;
      }

      await refreshPartsLists();
      addToastMessage({
        id: getNextToastId(nextToastIdRef),
        message: getPartSuccessMessage(
          result.part.isArchived ? copy.archivedToast : copy.unarchivedToast,
          result.part
        )
      });
    }
  });
  const handleSetPartArchived = useCallback(
    function handleSetPartArchived(part: PartsListItem, isArchived: boolean) {
      const formData = new FormData();
      formData.set("workspaceSlug", workspaceSlug);
      formData.set("id", part.id);
      formData.set("isArchived", isArchived ? "true" : "false");
      archivePartMutation.mutate(formData);
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [workspaceSlug]
  );
  const openPartDialog = useCallback(function openPartDialog(part?: PartsListItem) {
    if (part) {
      setEditingPart(part);
      setDialogCatalogNumber(part.catalogNumber);
      setDialogDescription(part.description ?? "");
      setDialogManufacturerName(part.manufacturerName);
      setDialogUnitId(part.unitId);
      setDialogDivisible(part.divisible);
      setDialogDivisibleTouched(true);
      setDialogMinimumStock(part.minimumStock ?? "");
      setDialogLifecycleStatus(part.lifecycleStatus ?? "");
      setDialogReplacement(getPartReplacementChoice(part));
      setDialogPrimaryCategoryId(part.primaryCategoryId ?? "");
      setDialogSecondaryCategoryId(part.secondaryCategoryId ?? "");
      setDialogDefaultLocationId(part.defaultLocationId ?? "");
      setDialogAttributeValues(getPartAttributeValueState(part));
      setDialogActiveTab("details");
      setDialogFieldErrors({});
      window.requestAnimationFrame(() => openDialog(partDialogRef.current));
    } else {
      const defaultPrimaryCategoryId = getCreatePrimaryCategoryFromFilter({
        categories: partCategories,
        categoryFilterId: filterValues["category"] ?? ""
      });

      setEditingPart(null);
      setDialogCatalogNumber("");
      setDialogDescription("");
      setDialogManufacturerName("");
      setDialogUnitId("");
      setDialogDivisible(false);
      setDialogDivisibleTouched(false);
      setDialogMinimumStock("");
      setDialogLifecycleStatus("");
      setDialogLifecycleTouched(false);
      setDialogReplacement(NO_REPLACEMENT);
      setDialogPrimaryCategoryId(defaultPrimaryCategoryId);
      setDialogSecondaryCategoryId("");
      setDialogDefaultLocationId("");
      setDialogActiveTab("details");
      setDialogAttributeValues({});
      setCreateSupplierMatchingPayload("");
      setDialogFieldErrors({});
      setDialogFormResetKey((currentKey) => currentKey + 1);
      openDialog(partDialogRef.current);
    }
  }, [filterValues, partCategories]);

  const columns = useMemo(() => buildPartsListColumns({
    mode: "full",
    copy: {
      noCategory: copy.noCategory,
      categories: copy.categories,
      manufacturer: copy.manufacturer,
      catalogNumber: copy.catalogNumber,
      description: copy.description,
      value: copy.value,
      source: copy.source,
      stock: copy.stock,
      reserved: copy.reserved,
      allocated: copy.allocated,
      available: copy.available,
      balance: copy.balance,
      planned: copy.planned,
      onOrder: copy.onOrder,
      inProduction: copy.inProduction,
      avgNetCost: copy.avgNetCost,
      avgGrossCost: copy.avgGrossCost,
      defaultLocation: copy.defaultLocation,
      editPart: copy.editPart,
      deletePart: copy.deletePart,
      archivePart: copy.archivePart,
      unarchivePart: copy.unarchivePart,
      archivedBadge: copy.archivedBadge,
      lifecycleStatusLabels: copy.lifecycleStatusLabels,
      lifecycleBadgeLabels: copy.lifecycleBadgeLabels,
      addToPurchaseOrder: copy.addToPurchaseOrder,
      addToShoppingList: copy.addToShoppingList
    },
    workspaceAttributes,
    isDatabaseAvailable,
    isDeletePending: deletePartMutation.isPending,
    isArchivePending: archivePartMutation.isPending,
    canWriteShoppingLists,
    canWritePurchaseOrders,
    onEditPart: openPartDialog,
    onDeletePart: handleDeletePart,
    onSetPartArchived: handleSetPartArchived,
    onAddToPO: canWritePurchaseOrders ? (part) => setPartForPODialog(part) : undefined,
    onAddToSL: canWriteShoppingLists ? (part) => setPartForSLDialog(part) : undefined
  }), [
    canWriteShoppingLists,
    canWritePurchaseOrders,
    copy,
    deletePartMutation.isPending,
    archivePartMutation.isPending,
    handleSetPartArchived,
    isDatabaseAvailable,
    openPartDialog,
    workspaceAttributes
  ]);
  const tableColumnOrder = useMemo(
    () => persistedColumnOrder,
    [persistedColumnOrder]
  );
  // TanStack Table intentionally returns dynamic helpers that React Compiler cannot memoize.
  // eslint-disable-next-line react-hooks/incompatible-library
  const partsTable = useReactTable({
    data: currentParts,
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
    getCoreRowModel: getCoreRowModel(),
    getSortedRowModel: undefined
  });

  useEffect(() => {
    if (!dialogHasAttributesTab && dialogActiveTab === "attributes") {
      setDialogActiveTab("details");
    }
  }, [dialogActiveTab, dialogHasAttributesTab]);

  useLayoutEffect(() => {
    if (dialogActiveTab !== "details") {
      return undefined;
    }

    return observeDialogContentHeight(
      dialogDetailsContentRef.current,
      setDialogDetailsContentHeight
    );
  }, [dialogActiveTab, editingPart]);

  useEffect(() => {
    // Only drop the selection once we are certain the part does not exist:
    // the list config is loaded and the independent fallback fetch has settled
    // without finding it. Clearing earlier would wipe a valid selection while
    // the list/fallback are still loading.
    if (!selectedPartId || isSelectedPartInList || !isListConfigurationLoaded) {
      return;
    }
    if (
      selectedPartFallbackQuery.isLoading ||
      selectedPartFallbackQuery.isFetching ||
      selectedPartFallbackQuery.data
    ) {
      return;
    }

    setSelectedPartId(null);
    syncSelectedPartInUrl(null);
  }, [
    selectedPartId,
    isSelectedPartInList,
    isListConfigurationLoaded,
    selectedPartFallbackQuery.isLoading,
    selectedPartFallbackQuery.isFetching,
    selectedPartFallbackQuery.data
  ]);

  useEffect(() => {
    if (partDialogOpen) {
      openDialog(partDialogRef.current);
    }
  }, [partDialogOpen]);

  useEffect(() => {
    if (!partEditDialog) {
      return;
    }

    const part = currentParts.find(
      (currentPart) => currentPart.id === partEditDialog
    );

    if (!part) {
      return;
    }

    window.requestAnimationFrame(() => {
      setEditingPart(part);
      setDialogCatalogNumber(part.catalogNumber);
      setDialogDescription(part.description ?? "");
      setDialogManufacturerName(part.manufacturerName);
      setDialogUnitId(part.unitId);
      setDialogDivisible(part.divisible);
      setDialogDivisibleTouched(true);
      setDialogMinimumStock(part.minimumStock ?? "");
      setDialogLifecycleStatus(part.lifecycleStatus ?? "");
      setDialogReplacement(getPartReplacementChoice(part));
      setDialogPrimaryCategoryId(part.primaryCategoryId ?? "");
      setDialogSecondaryCategoryId(part.secondaryCategoryId ?? "");
      setDialogDefaultLocationId(part.defaultLocationId ?? "");
      setDialogAttributeValues(getPartAttributeValueState(part));
      setDialogActiveTab("details");
      openDialog(partDialogRef.current);
    });
  }, [partEditDialog, currentParts]);

  function closePartDialog() {
    closeDialog(partDialogRef.current);
    setEditingPart(null);
    setDialogFieldErrors({});
  }

  function syncSelectedPartInUrl(nextPartId: string | null) {
    const url = new URL(window.location.href);
    if (nextPartId) {
      url.searchParams.set("selectedPartId", nextPartId);
    } else {
      url.searchParams.delete("selectedPartId");
    }
    window.history.replaceState(window.history.state, "", url.toString());
  }

  function openPartDetails(part: PartsListItem) {
    setSelectedPartId(part.id);
    syncSelectedPartInUrl(part.id);
  }

  function closePartDetails() {
    setSelectedPartId(null);
    syncSelectedPartInUrl(null);
  }

  const [chosenStockCondition, setChosenStockCondition] = useState<StockCondition | "">("");
  const selectedPartBalancesQuery = useQuery({
    queryKey: ["part-balances", workspaceSlug, selectedPartId, "details-panel"],
    enabled: Boolean(selectedPartId) && canReadInventory,
    queryFn: async () => {
      const result = await getPartBalancesForWorkspace({
        workspaceSlug,
        partId: selectedPartId as string
      });

      if (!result.ok) {
        throw new Error(result.error);
      }

      return result.data;
    }
  });

  const partPurchaseOrderHistoryQuery = useQuery({
    queryKey: ["part-po-history", workspaceSlug, selectedPartId],
    enabled: Boolean(selectedPartId) && canReadPurchaseOrders,
    queryFn: async () => {
      const result = await getPartPurchaseOrderHistoryForWorkspace({
        workspaceSlug,
        partId: selectedPartId as string
      });
      if (!result.ok) throw new Error(result.error);
      return result.data;
    }
  });

  const partShoppingListMembershipQuery = useQuery({
    queryKey: ["part-sl-membership", workspaceSlug, selectedPartId],
    enabled: Boolean(selectedPartId) && canReadShoppingLists,
    queryFn: async () => {
      const result = await getPartShoppingListMembershipForWorkspace({
        workspaceSlug,
        partId: selectedPartId as string
      });
      if (!result.ok) throw new Error(result.error);
      return result.data;
    }
  });

  const partBuildAllocationsQuery = useQuery({
    queryKey: ["part-build-allocations", workspaceSlug, selectedPartId],
    enabled: Boolean(selectedPartId) && canReadBuilds,
    queryFn: async () => {
      const result = await getPartBuildAllocationsForWorkspace({
        workspaceSlug,
        partId: selectedPartId as string
      });
      if (!result.ok) throw new Error(result.error);
      return result.data;
    }
  });

  const partProductionBuildsQuery = useQuery({
    queryKey: ["part-production-builds", workspaceSlug, selectedPartId],
    enabled: Boolean(selectedPartId) && canReadBuilds,
    queryFn: async () => {
      const result = await getPartProductionBuildsForWorkspace({
        workspaceSlug,
        partId: selectedPartId as string
      });
      if (!result.ok) throw new Error(result.error);
      return result.data;
    }
  });

  const dialogLocationsQuery = useQuery({
    queryKey: ["locations-all", workspaceSlug, "part-dialog"],
    queryFn: async () => {
      const result = await getLocationsForWorkspace({ workspaceSlug });
      if (!result.ok) throw new Error(result.error);
      return result.data;
    }
  });
  const dialogLocations = useMemo(
    () => (dialogLocationsQuery.data ?? []).filter((l) => !l.isArchived),
    [dialogLocationsQuery.data]
  );
  const dialogLocationTree = useMemo(() => buildTree(dialogLocations), [dialogLocations]);

  const detailsPanelLocationsQuery = useQuery({
    queryKey: ["locations-all", workspaceSlug, "details-panel"],
    enabled: Boolean(selectedPartId) && canReadInventory,
    queryFn: async () => {
      const result = await getLocationsForWorkspace({ workspaceSlug });

      if (!result.ok) {
        throw new Error(result.error);
      }

      return result.data;
    }
  });

  // The part's stock by condition (#627), and the one its locations are narrowed to; a choice made
  // for another part that this one does not hold is no choice.
  const selectedPartConditions = selectedPartBalancesQuery.data?.conditions ?? [];
  const stockConditionFilter = selectedPartConditions.some((held) => held.condition === chosenStockCondition)
    ? chosenStockCondition
    : "";

  const selectedPartLocationRows = useMemo(() => {
    const locationNameById = new Map(
      (detailsPanelLocationsQuery.data ?? []).map((location) => [
        location.id,
        location.name
      ])
    );

    return (selectedPartBalancesQuery.data?.balances ?? [])
      .map((row) => ({
        locationId: row.locationId,
        locationName: locationNameById.get(row.locationId) ?? row.locationId,
        quantity: stockConditionFilter
          ? (row.conditions.find((held) => held.condition === stockConditionFilter)?.quantity ?? "0")
          : row.quantity,
        split: stockConditionFilter ? null : formatConditionSplit(row.conditions),
        availableQuantity: row.availableQuantity
      }))
      .filter((row) => Number(row.quantity) !== 0)
      .sort((left, right) =>
        left.locationName.localeCompare(right.locationName, "en")
      );
  }, [detailsPanelLocationsQuery.data, selectedPartBalancesQuery.data, stockConditionFilter]);

  async function openMatchingDialogFromSupplierResult(input: {
    provider: SupplierProviderKey;
    sourceManufacturerName: string;
    sourceCategory: string | null;
    sourceAttributes: Array<{ name: string; value: string; unit: string | null; furtherValues?: string[] }>;
  }) {
    const hasDataToMap =
      Boolean(input.sourceCategory?.trim()) ||
      input.sourceAttributes.some((attribute) => attribute.value.trim().length > 0);

    if (!hasDataToMap) {
      return;
    }

    const sourceAttributes = input.sourceAttributes.map((attribute) => ({
      sourceAttribute: attribute.name,
      sourceValue: attribute.value,
      sourceUnit: attribute.unit,
      sourceFurtherValues: attribute.furtherValues
    }));

    try {
      const initialResult = await getSupplierMatchingSuggestionsForWorkspace({
        workspaceSlug,
        provider: input.provider,
        sourceManufacturerName: input.sourceManufacturerName,
        sourceCategory: input.sourceCategory,
        sourceAttributes,
        targetCategoryId: null
      });

      if (!initialResult.ok) {
        return;
      }

      const targetCategoryId = initialResult.payload.suggestedTargetCategoryId ?? "";
      let attributeRows = initialResult.payload.attributeRows;

      if (targetCategoryId) {
        const scopedResult = await getSupplierMatchingSuggestionsForWorkspace({
          workspaceSlug,
          provider: input.provider,
          sourceManufacturerName: input.sourceManufacturerName,
          sourceCategory: input.sourceCategory,
          sourceAttributes,
          targetCategoryId
        });

        if (scopedResult.ok) {
          attributeRows = scopedResult.payload.attributeRows;
        }
      }

      const rows = attributeRows.map(getMatchingRow);
      const filteredRows = markSavedTargets(
        applySuggestedTargetAttributes({
          categoryAttributesByCategoryId,
          globalWorkspaceAttributesForMatching,
          targetCategoryId,
          rows
        })
      );

      setMatchingState({
        provider: input.provider,
        sourceManufacturerName: input.sourceManufacturerName,
        targetManufacturerName:
          initialResult.payload.suggestedTargetManufacturerName ??
          input.sourceManufacturerName,
        sourceCategory: input.sourceCategory,
        sourceCategoryKey: initialResult.payload.sourceCategoryKey,
        targetCategoryId,
        savedCategories: initialResult.payload.categoryCandidates,
        sourceAttributes,
        rows: filteredRows
      });
      setSkipMatchingPendingConfirmation(false);
      window.requestAnimationFrame(() => openDialog(matchingDialogRef.current));
    } catch {
      // Keep supplier autofill behavior even when suggestions fail.
    }
  }

  async function handleMatchingTargetCategoryChange(targetCategoryId: string) {
    if (!matchingState) {
      return;
    }

    try {
      const suggestionResult = await getSupplierMatchingSuggestionsForWorkspace({
        workspaceSlug,
        provider: matchingState.provider,
        sourceManufacturerName: matchingState.sourceManufacturerName,
        sourceCategory: matchingState.sourceCategory,
        sourceAttributes: matchingState.sourceAttributes,
        targetCategoryId: targetCategoryId || null
      });

      if (!suggestionResult.ok) {
        return;
      }

      const suggestedRows = suggestionResult.payload.attributeRows.map(getMatchingRow);

      setMatchingState((current) => {
        if (!current) {
          return current;
        }

        const nextRows = markSavedTargets(
          applySuggestedTargetAttributes({
            categoryAttributesByCategoryId,
            globalWorkspaceAttributesForMatching,
            targetCategoryId,
            // A row with no suggestion here keeps what was chosen for it.
            rows: suggestedRows.map((row) => ({
              ...row,
              targetAttributeId:
                row.targetAttributeId ||
                (current.rows.find((item) => item.sourceAttributeKey === row.sourceAttributeKey)
                  ?.targetAttributeId ??
                  "")
            }))
          })
        );

        return {
          ...current,
          targetCategoryId,
          targetManufacturerName: current.targetManufacturerName,
          rows: nextRows
        };
      });
    } catch {
      // no-op
    }
  }

  function handlePartDialogSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const formData = new FormData(event.currentTarget);
    const fieldErrors = validatePartForm(copy, {
      catalogNumber: dialogCatalogNumber,
      manufacturerName: dialogManufacturerName,
      unitId: dialogUnitId
    });

    if (!dialogReplacement.partId && dialogReplacement.input.trim()) {
      fieldErrors.replacedById = copy.replacementNotChosen;
    }

    setDialogFieldErrors(fieldErrors);
    const firstErrorTab = getFirstTabWithErrors(fieldErrors);

    if (firstErrorTab) {
      setDialogActiveTab(firstErrorTab);
    }

    if (hasFieldErrors(fieldErrors)) {
      return;
    }

    formData.set("catalogNumber", dialogCatalogNumber);
    formData.set("manufacturerName", dialogManufacturerName);
    formData.set("unitId", dialogUnitId);
    formData.set("divisible", dialogDivisible ? "true" : "false");
    formData.set("minimumStock", dialogMinimumStock.trim());
    formData.set("lifecycleStatus", dialogLifecycleStatus);
    formData.set("replacedById", dialogReplacement.partId ?? "");
    formData.set("description", dialogDescription);
    formData.set("primaryCategoryId", dialogPrimaryCategoryId);
    formData.set("secondaryCategoryId", dialogSecondaryCategoryId);
    formData.set("defaultLocationId", dialogDefaultLocationId);

    if (editingPart) {
      updatePartMutation.mutate(formData);
    } else {
      createPartMutation.mutate(formData);
    }
  }

  function handleDeletePart(part: PartsListItem) {
    setDialogFieldErrors((currentErrors) => {
      const nextErrors = { ...currentErrors };
      delete nextErrors.delete;
      return nextErrors;
    });
    setPartPendingDelete(part);
  }

  function confirmDeletePart() {
    if (!partPendingDelete) {
      return;
    }

    const formData = new FormData();
    formData.set("workspaceSlug", workspaceSlug);
    formData.set("id", partPendingDelete.id);
    setDialogFieldErrors({});
    deletePartMutation.mutate(formData);
  }

  function addManufacturerSuggestion(manufacturerName: string) {
    setCurrentManufacturerSuggestions((currentSuggestions) => {
      if (
        currentSuggestions.some(
          (suggestion) => suggestion.name === manufacturerName
        )
      ) {
        return currentSuggestions;
      }

      return [
        ...currentSuggestions,
        { id: manufacturerName, name: manufacturerName }
      ].sort((left, right) =>
          left.name.localeCompare(right.name, "en", { sensitivity: "base" })
        );
    });
  }

  function addToastMessage(toast: ToastMessage) {
    setToastMessages((currentMessages) => [...currentMessages, toast]);
  }

  function dismissToastMessage(toastId: number) {
    setToastMessages((currentMessages) =>
      currentMessages.filter((toast) => toast.id !== toastId)
    );
  }

  function handleMatchingTargetAttributeChange(
    rowIndex: number,
    nextTargetAttributeId: string
  ) {
    setMatchingState((current) => {
      if (!current) {
        return current;
      }

      const previousRowIndex = current.rows.findIndex(
        (row, index) =>
          index !== rowIndex && row.targetAttributeId === nextTargetAttributeId
      );

      // Any number of rows may be ignored; only an attribute can be taken by one row at a time.
      if (
        nextTargetAttributeId &&
        nextTargetAttributeId !== MATCHING_IGNORE &&
        previousRowIndex >= 0
      ) {
        setMatchingRowPendingReassign({
          nextRowIndex: rowIndex,
          nextTargetAttributeId,
          previousRowIndex
        });
        return current;
      }

      const nextRows = [...current.rows];
      nextRows[rowIndex] = {
        ...nextRows[rowIndex],
        targetAttributeId: nextTargetAttributeId,
        ...getMatchingTarget(
          nextRows[rowIndex],
          getMatchingAttributes(current).find((attribute) => attribute.id === nextTargetAttributeId)
        )
      };

      return { ...current, rows: nextRows };
    });
  }

  function handleMatchingTargetValueChange(rowIndex: number, targetValue: string) {
    setMatchingState((current) => {
      if (!current) {
        return current;
      }

      const nextRows = [...current.rows];
      nextRows[rowIndex] = {
        ...nextRows[rowIndex],
        targetValue
      };

      return { ...current, rows: nextRows };
    });
  }

  /** The option picked for one of the values a supplier lists in one field (#763). */
  function handleMatchingPickedOptionChange(rowIndex: number, valueIndex: number, label: string) {
    setMatchingState((current) =>
      current
        ? {
            ...current,
            rows: current.rows.map((row, index) =>
              index === rowIndex
                ? { ...row, pickedOptions: row.pickedOptions.map((picked, at) => (at === valueIndex ? label : picked)) }
                : row
            )
          }
        : current
    );
  }

  function confirmMatchingReassignment() {
    if (!matchingRowPendingReassign) {
      return;
    }

    setMatchingState((current) => {
      if (!current) {
        return current;
      }

      const nextRows = [...current.rows];
      const { nextRowIndex, nextTargetAttributeId, previousRowIndex } =
        matchingRowPendingReassign;
      nextRows[previousRowIndex] = {
        ...nextRows[previousRowIndex],
        targetAttributeId: "",
        ...NO_MATCHING_TARGET
      };
      nextRows[nextRowIndex] = {
        ...nextRows[nextRowIndex],
        targetAttributeId: nextTargetAttributeId,
        ...getMatchingTarget(
          nextRows[nextRowIndex],
          getMatchingAttributes(current).find((attribute) => attribute.id === nextTargetAttributeId)
        )
      };

      return { ...current, rows: nextRows };
    });

    setMatchingRowPendingReassign(null);
  }

  /** "Forget" on a row (#509): deletes the supplier attribute's stored mapping in this scope. */
  async function forgetMatchingRow(rowIndex: number) {
    if (!matchingState) {
      return;
    }

    const row = matchingState.rows[rowIndex];

    try {
      const result = await forgetSupplierMatchingForWorkspace({
        workspaceSlug,
        provider: matchingState.provider,
        sourceCategoryKey: matchingState.sourceCategoryKey,
        sourceAttributeKey: row.sourceAttributeKey,
        scopeCategoryId: matchingState.targetCategoryId || null
      });

      if (!result.ok) {
        return;
      }
    } catch {
      return;
    }

    setMatchingState((current) => {
      if (!current) {
        return current;
      }

      const nextRows = current.rows.map((currentRow, index) =>
        index === rowIndex
          ? {
              ...currentRow,
              savedTarget: "",
              ...(currentRow.targetAttributeId === currentRow.savedTarget
                ? { targetAttributeId: "", ...NO_MATCHING_TARGET }
                : {})
            }
          : currentRow
      );

      return { ...current, rows: nextRows };
    });
  }

  /**
   * "Forget" beside a value (#695), or beside one of the values a field lists (#763): deletes the
   * option remembered for it in this attribute.
   */
  async function forgetMatchingValue(rowIndex: number, sourceValue: string) {
    if (!matchingState) {
      return;
    }

    const row = matchingState.rows[rowIndex];
    const { targetAttributeId } = row;

    try {
      const result = await forgetSupplierMatchingForWorkspace({
        workspaceSlug,
        provider: matchingState.provider,
        sourceCategoryKey: matchingState.sourceCategoryKey,
        sourceAttributeKey: row.sourceAttributeKey,
        sourceValue,
        targetAttributeId
      });

      if (!result.ok) {
        return;
      }
    } catch {
      return;
    }

    setMatchingState((current) => {
      if (!current) {
        return current;
      }

      const attribute = getMatchingAttributes(current).find((candidate) => candidate.id === targetAttributeId);
      const nextRows = current.rows.map((currentRow, index) =>
        index === rowIndex ? forgetRememberedOption(currentRow, sourceValue, attribute) : currentRow
      );

      return { ...current, rows: nextRows };
    });
  }

  /**
   * "Forget" on a category (#509): deletes that stored workspace category. When it was the chosen
   * one, the last used of those left takes its place (#765), or none.
   */
  async function forgetMatchingCategory(categoryId: string) {
    if (!matchingState) {
      return;
    }

    try {
      const result = await forgetSupplierMatchingForWorkspace({
        workspaceSlug,
        provider: matchingState.provider,
        sourceCategoryKey: matchingState.sourceCategoryKey,
        scopeCategoryId: categoryId
      });

      if (!result.ok) {
        return;
      }
    } catch {
      return;
    }

    const isLeft = (category: { id: string }) => category.id !== categoryId;

    setMatchingState((current) =>
      current ? { ...current, savedCategories: current.savedCategories.filter(isLeft) } : current
    );

    if (matchingState.targetCategoryId === categoryId) {
      await handleMatchingTargetCategoryChange(matchingState.savedCategories.find(isLeft)?.id ?? "");
    }
  }

  /** The attributes the matching dialog offers as targets in its chosen category. */
  function getMatchingAttributes(state: MatchingDialogState) {
    return getMatchingTargetAttributes({
      categoryAttributesByCategoryId,
      globalWorkspaceAttributesForMatching,
      targetCategoryId: state.targetCategoryId
    });
  }

  function applyMatchingToPartForm() {
    if (!matchingState) {
      closeDialog(matchingDialogRef.current);
      return;
    }

    const nextAttributeValues: PartFormAttributeValues = {};
    const attributes = getMatchingAttributes(matchingState);

    for (const row of matchingState.rows) {
      if (!row.targetAttributeId || row.targetAttributeId === MATCHING_IGNORE) {
        continue;
      }

      nextAttributeValues[row.targetAttributeId] = allowsSeveralOptions(
        attributes.find((attribute) => attribute.id === row.targetAttributeId)
      )
        ? [...new Set(row.pickedOptions.filter(Boolean))]
        : row.targetValue;
    }

    setCreateSupplierMatchingPayload(
      getSupplierMatchingPayloadValue(matchingState, attributes)
    );

    setDialogAttributeValues((current) => ({
      ...current,
      ...nextAttributeValues
    }));
    setDialogManufacturerName(matchingState.targetManufacturerName);
    clearPartFieldError(setDialogFieldErrors, "manufacturerName");
    setDialogPrimaryCategoryId(matchingState.targetCategoryId);
    setDialogSecondaryCategoryId("");
    closeDialog(matchingDialogRef.current);
  }

  return (
    <>
      <div className="flex min-h-0 flex-1 gap-4">
        <section
          aria-labelledby="parts-heading"
          className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-lg border border-[var(--color-border)] bg-[var(--color-bg-elevated)] shadow-sm"
        >
        <h2 id="parts-heading" className="sr-only">
          {copy.title}
        </h2>
        <ListPageToolbar
          columnGroups={[{ groupId: "attribute", label: copy.attributeColumns }]}
          columnVisibility={columnVisibility}
          configurableColumns={configurableColumns}
          configureListLabel={copy.configureList}
          onConfigureFilters={() => filterBarRef.current?.openConfigure()}
          filteredCount={partsCounts.filteredCount}
          formatCount={(visible, total) =>
            formatFilteredPartsSummary(copy, { visible, total })
          }
          hasActiveFilters={hasActiveFilters || filterHasActiveFilters}
          totalCount={partsCounts.totalCount}
          visibleColumnsLabel={copy.visibleColumns}
          setColumnVisible={setColumnVisible}
          onClearFilters={clearFilterValues}
          filterContent={
            <FilterBar
              ref={filterBarRef}
              filters={partsFilterDefs}
              filterVisibility={filterVisibility}
              filterOrder={filterOrder}
              configurableFilters={configurableFilters}
              setFilterVisible={setFilterVisible}
              setFilterOrder={setFilterOrder}
              filterValues={filterValues}
              onFilterChange={setFilterValue}
              disabled={!isDatabaseAvailable}
            />
          }
          primaryAction={
            <button
              className={primaryButtonClassName}
              disabled={!isDatabaseAvailable}
              type="button"
              onClick={() => openPartDialog()}
            >
              {copy.addPart}
            </button>
          }
        />
        {pinnedId ? (
          <PinnedFilterBanner
            label={copy.pinnedFilterLabel}
            clearLabel={copy.clearPinnedFilter}
            onClear={() => {
              clearPinnedId();
              setSelectedPartId(null);
              const url = new URL(window.location.href);
              url.searchParams.delete("selectedPartId");
              url.searchParams.delete("pinnedId");
              window.history.replaceState(window.history.state, "", url.toString());
            }}
          />
        ) : null}
        <PartsListTable
          table={partsTable}
          columnDefs={listColumns}
          setColumnSorting={setColumnSorting}
          setColumnWidth={setColumnWidth}
          hasNextPage={partsQueryHasNextPage}
          isFetchingNextPage={partsQueryIsFetchingNextPage}
          isInitialLoading={partsQueryIsLoading || !isListConfigurationLoaded || partsQueryIsPlaceholderData}
          isError={partsQueryIsError}
          isEmpty={currentParts.length === 0}
          loadMore={partsQueryFetchNextPage}
          loadingLabel={copy.loadingParts}
          loadingMoreLabel={copy.loadingMoreParts}
          emptyState={
            <div className="px-4 py-10">
              <p className="text-base font-medium text-[var(--color-text-primary)]">
                {hasActiveFilters ? copy.noMatchingPartsTitle : copy.emptyTitle}
              </p>
              <p className="mt-2 max-w-xl text-sm leading-6 text-[var(--color-text-muted)]">
                {hasActiveFilters ? copy.noMatchingPartsBody : copy.emptyBody}
              </p>
            </div>
          }
          errorState={
            <p className="p-6 text-sm text-[var(--color-text-muted)]">
              {copy.requestFailed}
            </p>
          }
          testId="parts-list-viewport"
          onRowClick={openPartDetails}
          getRowHighlightClass={(part) =>
            part.id === selectedPartId ? "bg-[var(--color-bg-muted)]" : ""
          }
          setColumnOrder={setColumnOrder}
        />
        </section>
        {selectedPart && hasLoadedDetailsPanelWidth ? (
          <DetailPanel
            closeLabel={copy.close}
            subtitle={
              <>
                <span>{selectedPart.manufacturerName}</span>
                {selectedPart.description ? (
                  <span className="mt-1 block">{selectedPart.description}</span>
                ) : null}
              </>
            }
            title={
              <span className="inline-flex flex-wrap items-center gap-2">
                <span className="font-mono">{selectedPart.catalogNumber}</span>
                <PartLifecycleBadge
                  badgeLabels={copy.lifecycleBadgeLabels}
                  labels={copy.lifecycleStatusLabels}
                  status={selectedPart.lifecycleStatus}
                />
              </span>
            }
            width={detailsPanelWidth}
            onClose={closePartDetails}
            onStartResize={startResizingDetailsPanel}
          >
              {(canWriteInventory || canWritePurchaseOrders || canWriteShoppingLists || canReadInventory) ? (
                <div className="flex flex-wrap gap-2">
                  {canWriteInventory ? (
                    <button
                      className="min-h-8 rounded-md border border-[var(--color-border-strong)] bg-[var(--color-bg-elevated)] px-2.5 py-1 text-sm font-medium text-[var(--color-text-secondary)] transition hover:border-[var(--color-border-hover)] hover:bg-[var(--color-bg-subtle)] focus:outline-none focus:ring-2 focus:ring-[var(--color-ring-strong)] focus:ring-offset-2 disabled:cursor-not-allowed disabled:bg-[var(--color-bg-subtle)] disabled:text-[var(--color-text-placeholder)]"
                      disabled={!isDatabaseAvailable}
                      type="button"
                      onClick={() => setPartForStockDialog(selectedPart)}
                    >
                      {copy.addMovement}
                    </button>
                  ) : null}
                  {canWritePurchaseOrders ? (
                    <button
                      className="min-h-8 rounded-md border border-[var(--color-border-strong)] bg-[var(--color-bg-elevated)] px-2.5 py-1 text-sm font-medium text-[var(--color-text-secondary)] transition hover:border-[var(--color-border-hover)] hover:bg-[var(--color-bg-subtle)] focus:outline-none focus:ring-2 focus:ring-[var(--color-ring-strong)] focus:ring-offset-2 disabled:cursor-not-allowed disabled:bg-[var(--color-bg-subtle)] disabled:text-[var(--color-text-placeholder)]"
                      disabled={!isDatabaseAvailable}
                      type="button"
                      onClick={() => setPartForPODialog(selectedPart)}
                    >
                      {copy.addToPurchaseOrder}
                    </button>
                  ) : null}
                  {canWriteShoppingLists ? (
                    <button
                      className="min-h-8 rounded-md border border-[var(--color-border-strong)] bg-[var(--color-bg-elevated)] px-2.5 py-1 text-sm font-medium text-[var(--color-text-secondary)] transition hover:border-[var(--color-border-hover)] hover:bg-[var(--color-bg-subtle)] focus:outline-none focus:ring-2 focus:ring-[var(--color-ring-strong)] focus:ring-offset-2 disabled:cursor-not-allowed disabled:bg-[var(--color-bg-subtle)] disabled:text-[var(--color-text-placeholder)]"
                      disabled={!isDatabaseAvailable}
                      type="button"
                      onClick={() => setPartForSLDialog(selectedPart)}
                    >
                      {copy.addToShoppingList}
                    </button>
                  ) : null}
                  {canReadInventory ? (
                    <button
                      className="min-h-8 rounded-md border border-[var(--color-border-strong)] bg-[var(--color-bg-elevated)] px-2.5 py-1 text-sm font-medium text-[var(--color-text-secondary)] transition hover:border-[var(--color-border-hover)] hover:bg-[var(--color-bg-subtle)] focus:outline-none focus:ring-2 focus:ring-[var(--color-ring-strong)] focus:ring-offset-2 disabled:cursor-not-allowed disabled:bg-[var(--color-bg-subtle)] disabled:text-[var(--color-text-placeholder)]"
                      disabled={!isDatabaseAvailable}
                      type="button"
                      onClick={() => setShowHistoryDialog(true)}
                    >
                      {copy.viewMovementHistory}
                    </button>
                  ) : null}
                </div>
              ) : null}
              {canReadInventory && canReadPurchaseOrders && canReadBuilds &&
              selectedPart.balanceQuantity !== null ? (
                <p className="text-sm text-[var(--color-text-secondary)]">
                  <span className="font-semibold text-[var(--color-text-primary)]">
                    {copy.balance}:
                  </span>{" "}
                  {selectedPart.balanceQuantity}
                </p>
              ) : null}
              {selectedPart.minimumStock !== null ? (
                <p className="text-sm text-[var(--color-text-secondary)]">
                  <span className="font-semibold text-[var(--color-text-primary)]">
                    {copy.minimumStock}:
                  </span>{" "}
                  {selectedPart.minimumStock}
                </p>
              ) : null}
              {selectedPart.lifecycleStatus !== null ? (
                <p className="text-sm text-[var(--color-text-secondary)]">
                  <span className="font-semibold text-[var(--color-text-primary)]">
                    {copy.lifecycle}:
                  </span>{" "}
                  {copy.lifecycleStatusLabels[selectedPart.lifecycleStatus]}
                </p>
              ) : null}
              <PartReferenceLinks
                label={copy.replacedBy}
                parts={selectedPart.replacedBy ? [selectedPart.replacedBy] : []}
              />
              <PartReferenceLinks label={copy.replaces} parts={selectedPart.replaces} />
              <section className="grid gap-2">
                <h3 className="text-sm font-semibold text-[var(--color-text-primary)]">
                  {copy.attributes}
                </h3>
                {selectedPart.attributeValues.length === 0 ? (
                  <p className="rounded-md border border-[var(--color-border)] bg-[var(--color-bg-subtle)] px-3 py-2 text-sm text-[var(--color-text-secondary)]">
                    {copy.noAttributes}
                  </p>
                ) : (
                  <div className="overflow-hidden rounded-md border border-[var(--color-border)]">
                    <table className="w-full table-fixed text-left text-sm">
                      <thead className="bg-[var(--color-bg-subtle)] text-[var(--color-text-secondary)]">
                        <tr>
                          <th className="px-3 py-2 font-semibold">Attribute</th>
                          <th className={`px-3 py-2 font-semibold ${MEASURED_QUANTITY_CELL_CLASS}`}>Value</th>
                        </tr>
                      </thead>
                      <tbody>
                        {selectedPart.attributeValues.map((attributeValue) => {
                          const workspaceAttribute = workspaceAttributes.find(
                            (attribute) =>
                              attribute.id === attributeValue.attributeId
                          );
                          const attributeName =
                            workspaceAttribute?.name ?? copy.newAttribute;

                          return (
                            <tr
                              key={attributeValue.attributeId}
                              className="border-t border-[var(--color-border)]"
                            >
                              <td className="px-3 py-2 text-[var(--color-text-secondary)]">
                                {attributeName}
                              </td>
                              <td className={`px-3 py-2 text-[var(--color-text-primary)] ${MEASURED_QUANTITY_CELL_CLASS}`}>
                                {workspaceAttribute?.type === "BOOLEAN" ? (
                                  <BooleanIndicator
                                    value={attributeValue.displayValue === "Yes"}
                                    label={attributeValue.displayValue}
                                  />
                                ) : (
                                  attributeValue.displayValue
                                )}
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                )}
              </section>
              {canReadInventory ? (
                <section className="grid gap-2">
                  <h3 className="text-sm font-semibold text-[var(--color-text-primary)]">
                    {copy.locationsAndStock}
                  </h3>
                  {selectedPartConditions.length > 1 ? (
                    <StockConditionSelect
                      ariaLabel={copy.stockCondition}
                      className="w-fit rounded-md border border-[var(--color-border-strong)] bg-[var(--color-bg-elevated)] px-2 py-1 text-sm text-[var(--color-text-primary)] outline-none focus:border-[var(--color-border-hover)] focus:ring-2 focus:ring-[var(--color-ring)]"
                      conditions={selectedPartConditions.map((held) => held.condition)}
                      onChange={setChosenStockCondition}
                      placeholder={copy.allStockConditions}
                      value={stockConditionFilter}
                    />
                  ) : null}
                  {selectedPartBalancesQuery.isLoading ||
                  detailsPanelLocationsQuery.isLoading ? (
                    <p className="rounded-md border border-[var(--color-border)] bg-[var(--color-bg-subtle)] px-3 py-2 text-sm text-[var(--color-text-secondary)]">
                      {copy.loadingParts}
                    </p>
                  ) : selectedPartBalancesQuery.isError ||
                    detailsPanelLocationsQuery.isError ? (
                    <p className="rounded-md border border-[var(--color-border)] bg-[var(--color-bg-subtle)] px-3 py-2 text-sm text-[var(--color-text-secondary)]">
                      {copy.requestFailed}
                    </p>
                  ) : selectedPartLocationRows.length === 0 ? (
                    <p className="rounded-md border border-[var(--color-border)] bg-[var(--color-bg-subtle)] px-3 py-2 text-sm text-[var(--color-text-secondary)]">
                      {copy.noStock}
                    </p>
                  ) : (
                    <div className="overflow-hidden rounded-md border border-[var(--color-border)]">
                      <table className="w-full table-fixed text-left text-sm">
                        <thead className="bg-[var(--color-bg-subtle)] text-[var(--color-text-secondary)]">
                          <tr>
                            <th className="px-3 py-2 font-semibold">Location</th>
                            <th className="px-3 py-2 font-semibold">Stock</th>
                            {stockConditionFilter ? null : (
                              <th className="px-3 py-2 font-semibold">{copy.available}</th>
                            )}
                          </tr>
                        </thead>
                        <tbody>
                          {selectedPartLocationRows.map((row) => (
                            <tr
                              key={row.locationId}
                              className="border-t border-[var(--color-border)]"
                            >
                              <td className="px-3 py-2 text-[var(--color-text-secondary)]">
                                {row.locationName}
                              </td>
                              <td className="px-3 py-2 font-semibold text-[var(--color-text-primary)]">
                                {row.quantity}
                                {row.split ? (
                                  <div className="text-xs font-normal text-[var(--color-text-secondary)]">
                                    {row.split}
                                  </div>
                                ) : null}
                              </td>
                              {stockConditionFilter ? null : (
                                <td className="px-3 py-2 font-semibold text-[var(--color-text-primary)]">
                                  {row.availableQuantity}
                                </td>
                              )}
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                  {selectedPartConditions.some((held) => held.condition !== "NOT_STATED") ? (
                    <div className="overflow-hidden rounded-md border border-[var(--color-border)]">
                      <table className="w-full table-fixed text-left text-sm">
                        <caption className="sr-only">{copy.stockByCondition}</caption>
                        <thead className="bg-[var(--color-bg-subtle)] text-[var(--color-text-secondary)]">
                          <tr>
                            <th className="px-3 py-2 font-semibold">{copy.stockCondition}</th>
                            <th className="px-3 py-2 font-semibold">{copy.stock}</th>
                            <th className="px-3 py-2 font-semibold">{copy.avgNetCost}</th>
                          </tr>
                        </thead>
                        <tbody>
                          {selectedPartConditions.map((held) => (
                            <tr key={held.condition} className="border-t border-[var(--color-border)]">
                              <td className="px-3 py-2 text-[var(--color-text-secondary)]">
                                {STOCK_CONDITION_LABELS[held.condition]}
                              </td>
                              <td className="px-3 py-2 font-semibold text-[var(--color-text-primary)]">
                                {held.quantity}
                              </td>
                              <td className="px-3 py-2 tabular-nums text-[var(--color-text-secondary)]">
                                {held.avgNetCost === null ? "—" : `${held.avgNetCost} ${primaryCurrency}`}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  ) : null}
                </section>
              ) : null}
              <PartSupplierPrices
                key={selectedPart.id}
                canWrite
                partId={selectedPart.id}
                workspaceSlug={workspaceSlug}
              />
              {canReadPurchaseOrders &&
               !partPurchaseOrderHistoryQuery.isLoading &&
               !partPurchaseOrderHistoryQuery.isError &&
               (partPurchaseOrderHistoryQuery.data ?? []).length > 0 ? (
                <section className="grid gap-2">
                  <h3 className="text-sm font-semibold text-[var(--color-text-primary)]">
                    {copy.poHistory}
                  </h3>
                  <div className="max-h-64 overflow-y-auto rounded-md border border-[var(--color-border)]">
                    <table className="w-full text-left text-sm">
                      <thead className="sticky top-0 bg-[var(--color-bg-subtle)] text-[var(--color-text-secondary)]">
                        <tr>
                          <th className="px-3 py-2 font-semibold">{copy.poHistoryColOrder}</th>
                          <th className="px-3 py-2 font-semibold">{copy.poHistoryColSupplier}</th>
                          <th className="px-3 py-2 font-semibold">{copy.poHistoryColStatus}</th>
                          <th className="px-3 py-2 font-semibold">{copy.poHistoryColDate}</th>
                          <th className="px-3 py-2 text-right font-semibold">{copy.poHistoryColQty}</th>
                          <th className="px-3 py-2 text-right font-semibold">{copy.poHistoryColUnitPriceNet}</th>
                          <th className="px-3 py-2 text-right font-semibold">{copy.poHistoryColUnitPriceGross}</th>
                        </tr>
                      </thead>
                      <tbody>
                        {(partPurchaseOrderHistoryQuery.data ?? []).map((entry: PartPurchaseOrderHistoryItem) => (
                          <tr key={`${entry.orderId}`} className="group border-t border-[var(--color-border)] first:border-t-0">
                            <td className="px-3 py-2 align-middle font-mono text-xs text-[var(--color-text-secondary)]">
                              <PoLink poId={entry.orderId} reference={entry.orderNumber ?? entry.orderId.slice(0, 8)} />
                            </td>
                            <td className="px-3 py-2 align-middle text-[var(--color-text-secondary)]">
                              {entry.supplierName}
                            </td>
                            <td className="px-3 py-2 align-middle">
                              <span className={[
                                "inline-block rounded px-1.5 py-0.5 font-mono text-xs font-medium",
                                entry.status === "RECEIVED" || entry.status === "CLOSED"
                                  ? "bg-green-100 text-green-800"
                                  : entry.status === "ORDERED"
                                    ? "bg-amber-100 text-amber-800"
                                    : "bg-[var(--color-bg-muted)] text-[var(--color-text-secondary)]"
                              ].join(" ")}>
                                {entry.status}
                              </span>
                            </td>
                            <td className="whitespace-nowrap px-3 py-2 align-middle text-xs text-[var(--color-text-placeholder)]">
                              {entry.orderedAt
                                ? <DateDisplay value={entry.orderedAt} />
                                : "—"}
                            </td>
                            <td className="px-3 py-2 align-middle text-right tabular-nums text-[var(--color-text-primary)]">
                              {entry.quantity}
                            </td>
                            <td className="px-3 py-2 align-middle text-right tabular-nums text-[var(--color-text-secondary)]">
                              {entry.unitPriceNetPrimary != null ? (
                                <>
                                  <span>{entry.unitPriceNetPrimary} {primaryCurrency}</span>
                                  {entry.currency && entry.currency !== primaryCurrency && entry.unitPriceNet != null ? (
                                    <p className="text-xs text-[var(--color-text-placeholder)]">{entry.unitPriceNet} {entry.currency}</p>
                                  ) : null}
                                </>
                              ) : entry.unitPriceNet != null ? (
                                <span>{entry.unitPriceNet}{entry.currency ? ` ${entry.currency}` : ""}</span>
                              ) : "—"}
                            </td>
                            <td className="px-3 py-2 align-middle text-right tabular-nums text-[var(--color-text-secondary)]">
                              {entry.unitPriceGrossPrimary != null ? (
                                <>
                                  <span>{entry.unitPriceGrossPrimary} {primaryCurrency}</span>
                                  {entry.currency && entry.currency !== primaryCurrency && entry.unitPriceGross != null ? (
                                    <p className="text-xs text-[var(--color-text-placeholder)]">{entry.unitPriceGross} {entry.currency}</p>
                                  ) : null}
                                </>
                              ) : entry.unitPriceGross != null ? (
                                <span>{entry.unitPriceGross}{entry.currency ? ` ${entry.currency}` : ""}</span>
                              ) : "—"}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </section>
              ) : null}
              {canReadShoppingLists &&
               !partShoppingListMembershipQuery.isLoading &&
               !partShoppingListMembershipQuery.isError &&
               (partShoppingListMembershipQuery.data ?? []).length > 0 ? (
                <section className="grid gap-2">
                  <h3 className="text-sm font-semibold text-[var(--color-text-primary)]">
                    {copy.shoppingLists}
                  </h3>
                  <div className="max-h-64 overflow-y-auto rounded-md border border-[var(--color-border)]">
                    <table className="w-full text-left text-sm">
                      <thead className="sticky top-0 bg-[var(--color-bg-subtle)] text-[var(--color-text-secondary)]">
                        <tr>
                          <th className="px-3 py-2 font-semibold">{copy.slMembershipColList}</th>
                          <th className="px-3 py-2 text-right font-semibold">{copy.slMembershipColQty}</th>
                          <th className="px-3 py-2 font-semibold">{copy.slMembershipColNotes}</th>
                        </tr>
                      </thead>
                      <tbody>
                        {(partShoppingListMembershipQuery.data ?? []).map((entry: PartShoppingListMembershipItem) => (
                          <tr key={entry.shoppingListId} className="group border-t border-[var(--color-border)] first:border-t-0">
                            <td className="px-3 py-2 align-middle">
                              <SlLink slId={entry.shoppingListId} name={entry.shoppingListName} />
                            </td>
                            <td className="px-3 py-2 align-middle text-right tabular-nums text-[var(--color-text-primary)]">
                              {entry.quantity}
                            </td>
                            <td className="px-3 py-2 align-middle text-[var(--color-text-muted)]">
                              {entry.notes ?? "—"}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </section>
              ) : null}
              {canReadBuilds &&
               !partBuildAllocationsQuery.isLoading &&
               !partBuildAllocationsQuery.isError &&
               (partBuildAllocationsQuery.data ?? []).length > 0 ? (
                <section className="grid gap-2">
                  <h3 className="text-sm font-semibold text-[var(--color-text-primary)]">
                    {copy.buildAllocations}
                  </h3>
                  <div className="max-h-64 overflow-y-auto rounded-md border border-[var(--color-border)]">
                    <table className="w-full text-left text-sm">
                      <thead className="sticky top-0 bg-[var(--color-bg-subtle)] text-[var(--color-text-secondary)]">
                        <tr>
                          <th className="px-3 py-2 font-semibold">{copy.buildAllocationsColBuild}</th>
                          <th className="px-3 py-2 font-semibold">{copy.buildAllocationsColState}</th>
                          <th className="px-3 py-2 text-right font-semibold">{copy.buildAllocationsColAllocated}</th>
                          <th className="px-3 py-2 text-right font-semibold">{copy.buildAllocationsColReserved}</th>
                        </tr>
                      </thead>
                      <tbody>
                        {(partBuildAllocationsQuery.data ?? []).map((entry: PartBuildAllocationItem) => (
                          <tr key={entry.buildId} className="group border-t border-[var(--color-border)] first:border-t-0">
                            <td className="px-3 py-2 align-middle">
                              <BuildLink
                                buildId={entry.buildId}
                                label={`${entry.designName} r${entry.revisionNumber} ×${entry.targetQuantity}`}
                              />
                            </td>
                            <td className="px-3 py-2 align-middle">
                              <span
                                className={`inline-flex rounded-full px-2 py-0.5 text-xs font-medium ${BUILD_STATE_BADGE_CLASS[entry.state] ?? ""}`}
                              >
                                {copy.buildStates[entry.state] ?? entry.state}
                              </span>
                            </td>
                            <td className="px-3 py-2 align-middle text-right tabular-nums text-[var(--color-text-primary)]">
                              {entry.allocatedQty > 0 ? entry.allocatedQty : "—"}
                            </td>
                            <td className="px-3 py-2 align-middle text-right tabular-nums text-[var(--color-text-primary)]">
                              {entry.reservedQty > 0 ? entry.reservedQty : "—"}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </section>
              ) : null}
              {canReadBuilds &&
               !partProductionBuildsQuery.isLoading &&
               !partProductionBuildsQuery.isError &&
               (partProductionBuildsQuery.data ?? []).length > 0 ? (
                <section className="grid gap-2">
                  <h3 className="text-sm font-semibold text-[var(--color-text-primary)]">
                    {copy.productionBuilds}
                  </h3>
                  <div className="max-h-64 overflow-y-auto rounded-md border border-[var(--color-border)]">
                    <table className="w-full text-left text-sm">
                      <thead className="sticky top-0 bg-[var(--color-bg-subtle)] text-[var(--color-text-secondary)]">
                        <tr>
                          <th className="px-3 py-2 font-semibold">{copy.productionBuildsColBuild}</th>
                          <th className="px-3 py-2 font-semibold">{copy.productionBuildsColState}</th>
                          <th className="px-3 py-2 text-right font-semibold">{copy.productionBuildsColQty}</th>
                        </tr>
                      </thead>
                      <tbody>
                        {(partProductionBuildsQuery.data ?? []).map((entry: PartProductionBuildItem) => (
                          <tr key={entry.buildId} className="group border-t border-[var(--color-border)] first:border-t-0">
                            <td className="px-3 py-2 align-middle">
                              <BuildLink
                                buildId={entry.buildId}
                                label={`${entry.designName} r${entry.revisionNumber} ×${entry.targetQuantity}`}
                              />
                            </td>
                            <td className="px-3 py-2 align-middle">
                              <span
                                className={`inline-flex rounded-full px-2 py-0.5 text-xs font-medium ${BUILD_STATE_BADGE_CLASS[entry.state] ?? ""}`}
                              >
                                {copy.buildStates[entry.state] ?? entry.state}
                              </span>
                            </td>
                            <td className="px-3 py-2 align-middle text-right tabular-nums text-[var(--color-text-primary)]">
                              {entry.inProductionQty}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </section>
              ) : null}
          </DetailPanel>
        ) : null}
      </div>

      <ToastNotice messages={toastMessages} onDismiss={dismissToastMessage} />

      {/* Add / edit part dialog */}
      <DialogShell
        ref={partDialogRef}
        closeLabel={copy.close}
        description={editingPart ? copy.editPartBody : copy.newPartBody}
        title={editingPart ? copy.editPartTitle : copy.newPartTitle}
        titleId="part-dialog-title"
        widthClassName="w-[min(58rem,calc(100vw-3rem))]"
        onClose={closePartDialog}
      >
          <form
            className="flex min-h-0 flex-1 flex-col overflow-hidden"
            onSubmit={handlePartDialogSubmit}
          >
            <input name="workspaceSlug" type="hidden" value={workspaceSlug} />
            {editingPart && <input name="id" type="hidden" value={editingPart.id} />}
            {!editingPart && (
              <input
                name="supplierMatchingPayload"
                type="hidden"
                value={
                  createSupplierMatchingPayload ||
                  getSupplierMatchingPayloadValue(
                    matchingState,
                    matchingState ? getMatchingAttributes(matchingState) : []
                  )
                }
              />
            )}
            <PartAttributeHiddenInputs
              attributeValues={dialogAttributeValues}
              categoryAttributesByCategoryId={categoryAttributesByCategoryId}
              part={editingPart ?? null}
              partCategories={partCategories}
              selectedPrimaryCategoryId={dialogPrimaryCategoryId}
              selectedSecondaryCategoryId={dialogSecondaryCategoryId}
            />
            <div className="shrink-0 border-b border-[var(--color-border)] px-5 pt-4">
              <PartDialogTabs
                activeTab={dialogActiveTab}
                copy={copy}
                showAttributesTab={dialogHasAttributesTab}
                onTabChange={setDialogActiveTab}
              />
            </div>
            <DialogBody
              className="flex-[0_1_auto]"
              style={getDialogBodyHeightStyle(dialogDetailsContentHeight)}
            >
              {dialogActiveTab === "details" ? (
                <div
                  ref={dialogDetailsContentRef}
                  className="grid gap-3 pr-1"
                >
                  <PartDetailsFields
                    catalogNumber={dialogCatalogNumber}
                    catalogNumberInputId="part-dialog-catalog-number"
                    categoryTree={categoryTree}
                    copy={copy}
                    disabled={!isDatabaseAvailable}
                    description={dialogDescription}
                    descriptionInputId="part-dialog-description"
                    errors={dialogFieldErrors}
                    formResetKey={editingPart ? `${editingPart.id}-${editingPart.manufacturerName}` : dialogFormResetKey}
                    manufacturerInputId="part-dialog-manufacturer-name"
                    manufacturerName={dialogManufacturerName}
                    unitId={dialogUnitId}
                    units={units}
                    divisible={dialogDivisible}
                    onDivisibleChange={(value) => {
                      setDialogDivisible(value);
                      setDialogDivisibleTouched(true);
                      clearPartFieldError(setDialogFieldErrors, "divisible");
                    }}
                    minimumStock={dialogMinimumStock}
                    onMinimumStockChange={(value) => {
                      setDialogMinimumStock(value);
                      clearPartFieldError(setDialogFieldErrors, "minimumStock");
                    }}
                    lifecycleStatus={dialogLifecycleStatus}
                    onLifecycleStatusChange={(value) => {
                      setDialogLifecycleStatus(value);
                      setDialogLifecycleTouched(true);
                      clearPartFieldError(setDialogFieldErrors, "lifecycleStatus");
                    }}
                    editedPartId={editingPart?.id}
                    replacement={dialogReplacement}
                    onReplacementChange={(value) => {
                      setDialogReplacement(value);
                      clearPartFieldError(setDialogFieldErrors, "replacedById");
                    }}
                    manufacturerSuggestions={currentManufacturerSuggestions}
                    partCategories={partCategories}
                    primaryCategoryId={dialogPrimaryCategoryId}
                    secondaryCategoryId={dialogSecondaryCategoryId}
                    defaultLocationId={dialogDefaultLocationId}
                    dialogLocations={dialogLocations}
                    dialogLocationTree={dialogLocationTree}
                    onDefaultLocationChange={setDialogDefaultLocationId}
                    onCatalogNumberChange={(value) => {
                      setDialogCatalogNumber(value);
                      clearPartFieldError(setDialogFieldErrors, "catalogNumber");
                    }}
                    onDescriptionChange={setDialogDescription}
                    onManufacturerNameChange={(value) => {
                      setDialogManufacturerName(value);
                      clearPartFieldError(setDialogFieldErrors, "manufacturerName");
                    }}
                    onUnitIdChange={(value) => {
                      setDialogUnitId(value);
                      if (!dialogDivisibleTouched) {
                        setDialogDivisible(units.find((unit) => unit.id === value)?.allowsFraction ?? false);
                      }
                      clearPartFieldError(setDialogFieldErrors, "unitId");
                    }}
                    onSupplierSuggestionSelect={editingPart ? () => {} : (suggestion) => {
                      // The manufacturer's part number is the part's number (#534); the supplier's
                      // number still names the part in the parameter lookup below.
                      setDialogCatalogNumber(getPartNumberFromSupplierResult(suggestion));
                      setDialogManufacturerName(suggestion.manufacturerName);
                      setDialogDescription(suggestion.description);
                      // DigiKey's status fills in the field unless the user has chosen one (#630).
                      if (!dialogLifecycleTouched) {
                        setDialogLifecycleStatus(suggestion.lifecycleStatus ?? "");
                      }
                      void (async () => {
                        const sourceAttributes =
                          await getSuggestionSourceAttributesForMatching({
                            catalogNumber: suggestion.catalogNumber,
                            sourceAttributes: suggestion.sourceAttributes
                          });

                        await openMatchingDialogFromSupplierResult({
                          provider: activeSupplierProvider ?? "digikey",
                          sourceManufacturerName: suggestion.manufacturerName,
                          sourceCategory: suggestion.sourceCategory,
                          sourceAttributes
                        });
                      })();
                    }}
                    workspaceSlug={workspaceSlug}
                    activeSupplierProvider={editingPart ? null : activeSupplierProvider}
                    onPrimaryCategoryChange={(categoryId) => {
                      setDialogPrimaryCategoryId(categoryId);
                      clearPartFieldError(setDialogFieldErrors, "primaryCategoryId");
                      if (!categoryId || dialogSecondaryCategoryId === categoryId) {
                        setDialogSecondaryCategoryId("");
                        clearPartFieldError(setDialogFieldErrors, "secondaryCategoryId");
                      }
                    }}
                    onSecondaryCategoryChange={(categoryId) => {
                      setDialogSecondaryCategoryId(categoryId);
                      clearPartFieldError(setDialogFieldErrors, "secondaryCategoryId");
                    }}
                  />
                  <PartAttributeSections
                    categoryAttributesByCategoryId={categoryAttributesByCategoryId}
                    partCategories={partCategories}
                    copy={copy}
                    disabled={!isDatabaseAvailable}
                    part={editingPart ?? null}
                    selectedPrimaryCategoryId={dialogPrimaryCategoryId}
                    selectedSecondaryCategoryId={dialogSecondaryCategoryId}
                    tab="details"
                    values={dialogAttributeValues}
                    onValueChange={(attributeId, value) =>
                      setDialogAttributeValues((currentValues) => ({
                        ...currentValues,
                        [attributeId]: value
                      }))
                    }
                  />
                </div>
              ) : null}
              {dialogActiveTab === "attributes" ? (
                <div className="grid gap-3 pr-1">
                  <PartAttributeSections
                    categoryAttributesByCategoryId={categoryAttributesByCategoryId}
                    partCategories={partCategories}
                    copy={copy}
                    disabled={!isDatabaseAvailable}
                    part={editingPart ?? null}
                    selectedPrimaryCategoryId={dialogPrimaryCategoryId}
                    selectedSecondaryCategoryId={dialogSecondaryCategoryId}
                    tab="attributes"
                    values={dialogAttributeValues}
                    onValueChange={(attributeId, value) =>
                      setDialogAttributeValues((currentValues) => ({
                        ...currentValues,
                        [attributeId]: value
                      }))
                    }
                  />
                </div>
              ) : null}
            </DialogBody>
            {editingPart ? (
              <DialogActions
                cancelLabel={copy.cancelDelete}
                actionLabel={copy.saveChanges}
                disabled={!isDatabaseAvailable || updatePartMutation.isPending || deletePartMutation.isPending}
                error={dialogFieldErrors.submit}
              />
            ) : (
              <DialogActions
                cancelLabel={copy.cancelDelete}
                actionLabel={copy.createPart}
                disabled={!isDatabaseAvailable || createPartMutation.isPending}
                error={dialogFieldErrors.submit}
              />
            )}
          </form>
      </DialogShell>

      <DialogShell
        ref={matchingDialogRef}
        closeLabel={copy.close}
        description={copy.matchingDialogBody}
        onCancel={(event) => {
          event.preventDefault();
          setSkipMatchingPendingConfirmation(true);
        }}
        onCloseClick={(event) => {
          event.preventDefault();
          setSkipMatchingPendingConfirmation(true);
        }}
        title={copy.matchingDialogTitle}
        titleId="supplier-matching-dialog-title"
        widthClassName="w-[min(68rem,calc(100vw-3rem))]"
      >
        {matchingState ? (
          <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
            <DialogBody>
              <div className="grid gap-4">
                <div className="grid grid-cols-2 gap-3">
                  <label className="grid gap-2 text-sm font-medium text-[var(--color-text-secondary)]">
                    {copy.sourceManufacturerLabel}
                    <div className="min-h-10 rounded-md border border-[var(--color-border)] bg-[var(--color-bg-subtle)] px-3 py-2 text-sm text-[var(--color-text-secondary)]">
                      {matchingState.sourceManufacturerName}
                    </div>
                  </label>
                  <ManufacturerAutocomplete
                    compact
                    disabled={!isDatabaseAvailable}
                    inputId="matching-target-manufacturer"
                    label={copy.targetManufacturerLabel}
                    noMatchingLabel={copy.noMatchingManufacturers}
                    name="matchingTargetManufacturerName"
                    placeholder={copy.manufacturerPlaceholder}
                    suggestions={currentManufacturerSuggestions}
                    value={matchingState.targetManufacturerName}
                    onValueChange={(value) =>
                      setMatchingState((current) =>
                        current
                          ? {
                              ...current,
                              targetManufacturerName: value
                            }
                          : current
                      )
                    }
                  />
                </div>
                <div className="grid grid-cols-2 gap-3">
                  <label className="grid gap-2 text-sm font-medium text-[var(--color-text-secondary)]">
                    {copy.sourceCategoryLabel}
                    <div className="min-h-10 rounded-md border border-[var(--color-border)] bg-[var(--color-bg-subtle)] px-3 py-2 text-sm text-[var(--color-text-secondary)]">
                      {matchingState.sourceCategory?.trim() || copy.noCategory}
                    </div>
                  </label>
                  <CategoryTreeSelect
                    categories={partCategories}
                    categoryTree={categoryTree}
                    copy={copy}
                    disabled={!isDatabaseAvailable}
                    label={copy.targetCategoryLabel}
                    name="matchingTargetCategoryId"
                    noSelectionLabel={copy.noCategory}
                    selectedId={matchingState.targetCategoryId}
                    onSelectedIdChange={(nextCategoryId) => {
                      void handleMatchingTargetCategoryChange(nextCategoryId);
                    }}
                  />
                  {matchingState.savedCategories.length > 1 ? (
                    <div className="col-start-2 -mt-1 grid gap-1 text-sm">
                      <p className="text-[var(--color-text-secondary)]" id="matching-several-categories">
                        {copy.severalCategories}
                      </p>
                      <ul aria-labelledby="matching-several-categories" className="grid max-h-40 gap-1 overflow-y-auto">
                        {matchingState.savedCategories.map((category) => {
                          const isChosen = category.id === matchingState.targetCategoryId;

                          return (
                            <li key={category.id} className="flex items-center gap-2">
                              <button
                                aria-pressed={isChosen}
                                className={`min-w-0 flex-1 break-words rounded-md border px-3 py-1.5 text-left ${
                                  isChosen
                                    ? "border-[var(--color-accent)] bg-[var(--color-accent-soft)] font-semibold text-[var(--color-text-primary)]"
                                    : "border-[var(--color-border)] text-[var(--color-text-primary)] hover:bg-[var(--color-bg-subtle)]"
                                }`}
                                type="button"
                                onClick={() => {
                                  if (!isChosen) {
                                    void handleMatchingTargetCategoryChange(category.id);
                                  }
                                }}
                              >
                                {category.path}
                              </button>
                              <ForgetMatchingButton
                                copy={copy}
                                onClick={() => void forgetMatchingCategory(category.id)}
                              />
                            </li>
                          );
                        })}
                      </ul>
                    </div>
                  ) : matchingState.savedCategories.length === 1 ? (
                    <div className="col-start-2 -mt-1 flex justify-end">
                      <ForgetMatchingButton
                        copy={copy}
                        onClick={() => void forgetMatchingCategory(matchingState.savedCategories[0].id)}
                      />
                    </div>
                  ) : null}
                </div>
                <div className="overflow-hidden rounded-md border border-[var(--color-border)]">
                  <table className="w-full table-fixed text-left text-sm">
                    <thead className="bg-[var(--color-bg-subtle)] text-[var(--color-text-secondary)]">
                      <tr>
                        <th className="px-3 py-2 font-semibold">{copy.sourceAttributeLabel}</th>
                        <th className="px-3 py-2 font-semibold">{copy.sourceValueLabel}</th>
                        <th className="px-3 py-2 font-semibold">{copy.targetAttributeLabel}</th>
                        <th className="px-3 py-2 font-semibold">{copy.targetValueLabel}</th>
                      </tr>
                    </thead>
                    <tbody>
                      {matchingState.rows.map((row, rowIndex) => {
                        const availableAttributes = getMatchingAttributes(matchingState);
                        const selectedAttribute = availableAttributes.find(
                          (attribute) => attribute.id === row.targetAttributeId
                        );
                        const canEditTargetValue = Boolean(selectedAttribute);

                        return (
                          <tr key={`${row.sourceAttributeKey}-${rowIndex}`} className="border-t border-[var(--color-border)]">
                            <td className="px-3 py-2 text-[var(--color-text-secondary)]">
                              <div className="flex items-center justify-between gap-2">
                                <span className="min-w-0 break-words">{row.sourceAttribute}</span>
                                {row.savedTarget ? (
                                  <ForgetMatchingButton
                                    copy={copy}
                                    onClick={() => void forgetMatchingRow(rowIndex)}
                                  />
                                ) : null}
                              </div>
                            </td>
                            <td className="px-3 py-2 font-mono text-[var(--color-text-primary)]">{row.sourceValue}</td>
                            <td className="px-3 py-2">
                              <select
                                className="min-h-9 w-full rounded-md border border-[var(--color-border-strong)] bg-[var(--color-bg-elevated)] px-2 py-1 text-sm text-[var(--color-text-primary)]"
                                value={row.targetAttributeId}
                                onChange={(event) =>
                                  handleMatchingTargetAttributeChange(
                                    rowIndex,
                                    event.currentTarget.value
                                  )
                                }
                              >
                                <option value="">{copy.noAttribute}</option>
                                <option value={MATCHING_IGNORE}>{copy.ignoreAttribute}</option>
                                {availableAttributes.map((attribute) => (
                                  <option key={attribute.id} value={attribute.id}>
                                    {attribute.name}
                                  </option>
                                ))}
                              </select>
                            </td>
                            <td className="px-3 py-2">
                              {canEditTargetValue && selectedAttribute ? (
                                allowsSeveralOptions(selectedAttribute) ? (
                                  <MatchingOptionPicks
                                    attribute={selectedAttribute}
                                    copy={copy}
                                    row={row}
                                    onForget={(sourceValue) => void forgetMatchingValue(rowIndex, sourceValue)}
                                    onPick={(valueIndex, label) =>
                                      handleMatchingPickedOptionChange(rowIndex, valueIndex, label)
                                    }
                                  />
                                ) : selectedAttribute.type === "BOOLEAN" ? (
                                  <select
                                    className="min-h-9 w-full rounded-md border border-[var(--color-border-strong)] bg-[var(--color-bg-elevated)] px-2 py-1 text-sm text-[var(--color-text-primary)]"
                                    value={row.targetValue}
                                    onChange={(event) =>
                                      handleMatchingTargetValueChange(
                                        rowIndex,
                                        event.currentTarget.value
                                      )
                                    }
                                  >
                                    <option value="">-</option>
                                    <option value="Yes">Yes</option>
                                    <option value="No">No</option>
                                  </select>
                                ) : selectedAttribute.type === "CHOICE" ? (
                                  <select
                                    className="min-h-9 w-full rounded-md border border-[var(--color-border-strong)] bg-[var(--color-bg-elevated)] px-2 py-1 text-sm text-[var(--color-text-primary)]"
                                    value={row.targetValue}
                                    onChange={(event) =>
                                      handleMatchingTargetValueChange(
                                        rowIndex,
                                        event.currentTarget.value
                                      )
                                    }
                                  >
                                    <option value="">-</option>
                                    {selectedAttribute.choiceOptions.map((choiceOption) => (
                                      <option key={choiceOption.id} value={choiceOption.label}>
                                        {choiceOption.label}
                                      </option>
                                    ))}
                                  </select>
                                ) : (
                                  <input
                                    className="min-h-9 w-full rounded-md border border-[var(--color-border-strong)] bg-[var(--color-bg-elevated)] px-2 py-1 text-sm text-[var(--color-text-primary)]"
                                    type={selectedAttribute.type === "NUMBER" ? "number" : "text"}
                                    value={row.targetValue}
                                    onChange={(event) =>
                                      handleMatchingTargetValueChange(
                                        rowIndex,
                                        event.currentTarget.value
                                      )
                                    }
                                  />
                                )
                              ) : null}
                              {selectedAttribute && !allowsSeveralOptions(selectedAttribute) && getRememberedOption(row) ? (
                                <div className="mt-1 flex justify-end">
                                  <ForgetMatchingButton
                                    copy={copy}
                                    onClick={() => void forgetMatchingValue(rowIndex, row.sourceValue)}
                                  />
                                </div>
                              ) : null}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </div>
            </DialogBody>
            <DialogFooter className="items-center justify-between gap-3">
              <DialogSecondaryButton onClick={() => setSkipMatchingPendingConfirmation(true)}>
                {copy.skipMatching}
              </DialogSecondaryButton>
              <DialogPrimaryButton type="button" onClick={applyMatchingToPartForm}>
                {copy.saveChanges}
              </DialogPrimaryButton>
            </DialogFooter>
          </div>
        ) : null}
      </DialogShell>

      <DeleteConfirmationDialog
        body={copy.deleteConfirmationBody}
        cancelLabel={copy.cancelDelete}
        closeLabel={copy.close}
        confirmLabel={copy.confirmDelete}
        deleteLabel={copy.deletePart}
        isPending={deletePartMutation.isPending}
        itemName={
          partPendingDelete
            ? `${partPendingDelete.manufacturerName} ${partPendingDelete.catalogNumber}`
            : ""
        }
        open={Boolean(partPendingDelete)}
        onCancel={() => setPartPendingDelete(null)}
        onConfirm={confirmDeletePart}
      />

      <ConfirmationDialog
        body={archiveInsteadIsReferenced ? copy.archiveInsteadReferencedBody : copy.archiveInsteadBody}
        cancelLabel={copy.cancel}
        closeLabel={copy.close}
        confirmLabel={copy.archiveInsteadConfirm}
        isPending={archivePartMutation.isPending}
        title={
          partToArchiveInstead
            ? copy.archiveInsteadTitle.replace(
                "{part}",
                `${partToArchiveInstead.manufacturerName} ${partToArchiveInstead.catalogNumber}`
              )
            : ""
        }
        titleId="archive-instead-dialog-title"
        open={Boolean(partToArchiveInstead)}
        onCancel={() => setPartToArchiveInstead(null)}
        onConfirm={() => {
          if (!partToArchiveInstead) {
            return;
          }

          setEditingPart(null);
          closeDialog(partDialogRef.current);
          handleSetPartArchived(partToArchiveInstead, true);
        }}
      />

      <ConfirmationDialog
        body={
          unitChangeToConfirm
            ? (unitChangeToConfirm.change.stock === "0"
                ? copy.unitChangeBodyNoStock
                : copy.unitChangeBody
              ).replace(
                /\{(stock|unit|newUnit)\}/g,
                (_, name: "stock" | "unit" | "newUnit") => unitChangeToConfirm.change[name]
              )
            : ""
        }
        cancelLabel={copy.cancel}
        closeLabel={copy.close}
        confirmLabel={copy.unitChangeConfirm}
        isPending={updatePartMutation.isPending}
        title={copy.unitChangeTitle}
        titleId="unit-change-dialog-title"
        open={Boolean(unitChangeToConfirm)}
        onCancel={() => setUnitChangeToConfirm(null)}
        onConfirm={() => {
          if (!unitChangeToConfirm) {
            return;
          }

          const { formData } = unitChangeToConfirm;
          formData.set("confirmUnitChange", "true");
          setUnitChangeToConfirm(null);
          updatePartMutation.mutate(formData);
        }}
      >
        {unitChangeToConfirm ? <UnitChangeUses change={unitChangeToConfirm.change} copy={copy} /> : null}
      </ConfirmationDialog>

      <PartMovementHistoryDialog
        copy={copy}
        open={showHistoryDialog}
        partId={selectedPartId}
        partTitle={
          selectedPart
            ? `${selectedPart.manufacturerName} ${selectedPart.catalogNumber}`
            : ""
        }
        workspaceSlug={workspaceSlug}
        onClose={() => setShowHistoryDialog(false)}
      />
      <PartStockDialog
        canReadInventory={canReadInventory}
        canWriteInventory={canWriteInventory}
        copy={copy}
        open={Boolean(partForStockDialog)}
        part={partForStockDialog}
        primaryCurrency={primaryCurrency}
        workspaceSlug={workspaceSlug}
        onClose={() => setPartForStockDialog(null)}
        onSuccess={(msg) => {
          addToastMessage({ id: getNextToastId(nextToastIdRef), message: msg });
          setPartForStockDialog(null);
        }}
      />
      <QuickAddToPODialog
        copy={copy}
        open={Boolean(partForPODialog)}
        part={partForPODialog}
        workspaceSlug={workspaceSlug}
        onClose={() => setPartForPODialog(null)}
        onSuccess={(msg) => {
          addToastMessage({ id: getNextToastId(nextToastIdRef), message: msg });
          setPartForPODialog(null);
          // The order counts in the part's planned quantity.
          queryClient.invalidateQueries({ queryKey: ["parts-list", workspaceSlug] });
          queryClient.invalidateQueries({ queryKey: ["part-detail", workspaceSlug] });
          queryClient.invalidateQueries({ queryKey: ["part-po-history", workspaceSlug] });
          queryClient.invalidateQueries({ queryKey: ["draft-pos", workspaceSlug] });
        }}
      />
      <QuickAddToSLDialog
        copy={copy}
        open={Boolean(partForSLDialog)}
        part={partForSLDialog}
        workspaceSlug={workspaceSlug}
        onClose={() => setPartForSLDialog(null)}
        onSuccess={(msg) => {
          addToastMessage({ id: getNextToastId(nextToastIdRef), message: msg });
          setPartForSLDialog(null);
          queryClient.invalidateQueries({ queryKey: ["part-sl-membership", workspaceSlug] });
          queryClient.invalidateQueries({ queryKey: ["all-sls", workspaceSlug] });
        }}
      />
      <DeleteConfirmationDialog
        body={`${copy.confirmSkipMatchingBody} ${copy.noLearningSaved}`}
        cancelLabel={copy.keepMatching}
        closeLabel={copy.close}
        confirmLabel={copy.skipAndContinue}
        deleteLabel={copy.skipMatching}
        isPending={false}
        itemName=""
        open={skipMatchingPendingConfirmation}
        onCancel={() => setSkipMatchingPendingConfirmation(false)}
        onConfirm={() => {
          setSkipMatchingPendingConfirmation(false);
          setMatchingState(null);
          closeDialog(matchingDialogRef.current);
        }}
      />
      <DeleteConfirmationDialog
        body={copy.reassignBody}
        cancelLabel={copy.cancelAction}
        closeLabel={copy.close}
        confirmLabel={copy.reassignAction}
        deleteLabel={copy.reassignTitle}
        isPending={false}
        itemName=""
        open={Boolean(matchingRowPendingReassign)}
        onCancel={() => setMatchingRowPendingReassign(null)}
        onConfirm={confirmMatchingReassignment}
      />
    </>
  );
}

/**
 * Offers archiving a part whose deletion was refused because it has stock or stock movement
 * history (#410): such a part can only be archived, which hides it and keeps its history.
 */
/** Where else the part's numbers stand that a change of its unit leaves as they are (#747). */
function UnitChangeUses({ change, copy }: { change: UnitChange; copy: Copy }) {
  const labels: Record<UnitChangeUse["kind"], string> = {
    purchaseOrders: copy.unitChangePurchaseOrders,
    shoppingLists: copy.unitChangeShoppingLists,
    designs: copy.unitChangeDesigns,
    builds: copy.unitChangeBuilds,
    supplierPrices: copy.unitChangeSupplierPrices
  };
  const rows = [
    ...(change.minimumStock
      ? [{ key: "minimumStock", label: copy.unitChangeMinimumStock, value: change.minimumStock }]
      : []),
    ...change.uses.map(({ kind, names, more }) => ({
      key: kind,
      label: labels[kind],
      value: `${names.join(", ")}${more > 0 ? ` ${copy.unitChangeMore.replace("{count}", String(more))}` : ""}`
    }))
  ];

  if (rows.length === 0) {
    return null;
  }

  return (
    <div className="mt-3 text-sm leading-6 text-[var(--color-text-secondary)]">
      <p>{copy.unitChangeUsedIn}</p>
      <ul className="mt-1 list-disc pl-5">
        {rows.map(({ key, label, value }) => (
          <li key={key} className="break-words">
            {value ? `${label}: ${value}` : label}
          </li>
        ))}
      </ul>
    </div>
  );
}

function ConfirmationDialog({
  body,
  children,
  cancelLabel,
  closeLabel,
  confirmLabel,
  isPending,
  title,
  titleId,
  open,
  onCancel,
  onConfirm
}: {
  body: string;
  /** Shown under the body. */
  children?: React.ReactNode;
  cancelLabel: string;
  closeLabel: string;
  confirmLabel: string;
  isPending: boolean;
  title: string;
  titleId: string;
  open: boolean;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  const dialogRef = useRef<HTMLDialogElement>(null);

  function closeConfirmationDialog() {
    closeDialog(dialogRef.current);
    onCancel();
  }

  useEffect(() => {
    const dialog = dialogRef.current;

    if (!dialog) {
      return;
    }

    if (open && !dialog.open) {
      openDialog(dialog);
      return;
    }

    if (!open && dialog.open) {
      dialog.close();
    }
  }, [open]);

  return (
    <DialogShell
      ref={dialogRef}
      closeLabel={closeLabel}
      title={title}
      titleId={titleId}
      widthClassName="w-[min(32rem,calc(100vw-3rem))]"
      onClose={onCancel}
      onCloseClick={closeConfirmationDialog}
    >
      <DialogBody>
        <p className="text-sm leading-6 text-[var(--color-text-secondary)]">{body}</p>
        {children}
      </DialogBody>
      <DialogFooter>
        <DialogSecondaryButton
          data-dialog-initial-focus
          disabled={isPending}
          type="button"
          onClick={closeConfirmationDialog}
        >
          {cancelLabel}
        </DialogSecondaryButton>
        <DialogPrimaryButton
          disabled={isPending}
          type="button"
          onClick={() => {
            closeDialog(dialogRef.current);
            onConfirm();
          }}
        >
          {confirmLabel}
        </DialogPrimaryButton>
      </DialogFooter>
    </DialogShell>
  );
}

function getPartSuccessMessage(actionLabel: string, part: PartsListItem) {
  return `${actionLabel}: ${part.manufacturerName} ${part.catalogNumber}.`;
}

function getMatchingTargetAttributes({
  categoryAttributesByCategoryId,
  globalWorkspaceAttributesForMatching,
  targetCategoryId
}: {
  categoryAttributesByCategoryId: Record<string, EffectiveCategoryAttribute[]>;
  globalWorkspaceAttributesForMatching: AttributeListItem[];
  targetCategoryId: string;
}) {
  const globalById = new Map(
    globalWorkspaceAttributesForMatching.map((attribute) => [
      attribute.id,
      attribute
    ])
  );
  const categoryById = new Map(
    (targetCategoryId
      ? (categoryAttributesByCategoryId[targetCategoryId] ?? []).map(
          (entry) => entry.attribute
        )
      : []
    ).map((attribute) => [attribute.id, attribute])
  );
  const merged = new Map([...globalById, ...categoryById]);

  return [...merged.values()].sort((left, right) =>
    left.name.localeCompare(right.name, "en", { sensitivity: "base" })
  );
}

function applySuggestedTargetAttributes({
  categoryAttributesByCategoryId,
  globalWorkspaceAttributesForMatching,
  targetCategoryId,
  rows
}: {
  categoryAttributesByCategoryId: Record<string, EffectiveCategoryAttribute[]>;
  globalWorkspaceAttributesForMatching: AttributeListItem[];
  targetCategoryId: string;
  rows: MatchingRow[];
}) {
  const availableAttributes = new Map(
    getMatchingTargetAttributes({
      categoryAttributesByCategoryId,
      globalWorkspaceAttributesForMatching,
      targetCategoryId
    }).map((attribute) => [attribute.id, attribute])
  );
  const used = new Set<string>();

  return rows.map((row) => {
    if (row.targetAttributeId === MATCHING_IGNORE) {
      return { ...row, ...NO_MATCHING_TARGET };
    }

    const targetAttributeId =
      row.targetAttributeId && availableAttributes.has(row.targetAttributeId)
        ? row.targetAttributeId
        : "";

    if (!targetAttributeId || used.has(targetAttributeId)) {
      return {
        ...row,
        targetAttributeId: "",
        ...NO_MATCHING_TARGET
      };
    }

    used.add(targetAttributeId);

    return {
      ...row,
      targetAttributeId,
      ...getMatchingTarget(row, availableAttributes.get(targetAttributeId))
    };
  });
}

type MatchingTarget = Pick<MatchingRow, "targetValue" | "pickedOptions">;

const NO_MATCHING_TARGET: MatchingTarget = { targetValue: "", pickedOptions: [] };

/**
 * The value a row proposes for its attribute: the supplier's, except for a choice attribute (#695),
 * which takes one of its options: the one with the same text, else the one remembered for the
 * value, else none, for the user to pick. One that allows several options takes one for each value
 * the supplier lists (#763).
 */
function getMatchingTarget(row: MatchingRow, attribute: MatchingAttribute | undefined): MatchingTarget {
  if (!attribute) {
    return NO_MATCHING_TARGET;
  }

  if (attribute.type !== "CHOICE") {
    return { targetValue: row.sourceValue, pickedOptions: [] };
  }

  const labels = readSupplierChoice(attribute, row).map(({ option }) => option?.label ?? "");

  return allowsSeveralOptions(attribute)
    ? { targetValue: "", pickedOptions: labels }
    : { targetValue: labels[0], pickedOptions: [] };
}

type MatchingAttribute = ReturnType<typeof getMatchingTargetAttributes>[number];

function allowsSeveralOptions(attribute: MatchingAttribute | undefined) {
  return attribute?.type === "CHOICE" && attribute.allowsSeveralOptions;
}

/** The row without the option remembered for one of its values: what else was picked stays. */
function forgetRememberedOption(
  row: MatchingRow,
  sourceValue: string,
  attribute: MatchingAttribute | undefined
): MatchingRow {
  if (!attribute) {
    return row;
  }

  const others = (options: MatchingRow["rememberedOptions"]) =>
    options.filter((option) => option.attributeId !== attribute.id);
  const isWhole = sourceValue === row.sourceValue;
  const next = {
    ...row,
    rememberedOptions: isWhole ? others(row.rememberedOptions) : row.rememberedOptions,
    valueParts: row.valueParts?.map((part) =>
      part.sourceValue === sourceValue ? { ...part, rememberedOptions: others(part.rememberedOptions) } : part
    )
  };

  if (row.targetAttributeId !== attribute.id) {
    return next;
  }

  const before = readSupplierChoice(attribute, row);
  const forgotten = before.find((choice) => choice.sourceValue === sourceValue)?.option?.label;

  if (!allowsSeveralOptions(attribute)) {
    return row.targetValue === forgotten ? { ...next, targetValue: "" } : next;
  }

  // Without the option of the whole text, the values it lists are looked up one by one.
  if (isWhole && readSupplierChoice(attribute, next).length !== row.pickedOptions.length) {
    return { ...next, ...getMatchingTarget(next, attribute) };
  }

  return {
    ...next,
    pickedOptions: row.pickedOptions.map((picked, index) =>
      before[index]?.sourceValue === sourceValue && picked === forgotten ? "" : picked
    )
  };
}

/** The option remembered for a row's value in the attribute it is matched to, if any (#695). */
function getRememberedOption(row: MatchingRow) {
  return row.rememberedOptions.find((option) => option.attributeId === row.targetAttributeId);
}

/**
 * The part number a supplier result fills in: the manufacturer's part number when the supplier
 * gives it, else the supplier's number (the owner, 2026-12-17, #534). The field stays editable.
 */
function getPartNumberFromSupplierResult(result: {
  catalogNumber: string;
  manufacturerPartNumber: string | null;
}) {
  return result.manufacturerPartNumber ?? result.catalogNumber;
}

function getMatchingRow(
  row: Omit<MatchingRow, "targetAttributeId" | "targetValue" | "pickedOptions" | "savedTarget"> &
    Parameters<typeof getSuggestedTarget>[0]
): MatchingRow {
  return {
    sourceAttribute: row.sourceAttribute,
    sourceAttributeKey: row.sourceAttributeKey,
    sourceValue: row.sourceValue,
    targetAttributeId: getSuggestedTarget(row),
    targetValue: row.sourceValue,
    pickedOptions: [],
    savedTarget: getSuggestedTarget(row),
    rememberedOptions: row.rememberedOptions,
    valueParts: row.valueParts
  };
}

/** What a suggestion row proposes (#509): its attribute, `MATCHING_IGNORE`, or "" for nothing. */
function getSuggestedTarget(row: { suggestedTargetAttributeId: string | null; ignored: boolean }) {
  return row.ignored ? MATCHING_IGNORE : (row.suggestedTargetAttributeId ?? "");
}

/** A row's stored suggestion counts as saved only while the dialog could still offer it. */
function markSavedTargets(rows: MatchingRow[]) {
  return rows.map((row) =>
    row.savedTarget && row.targetAttributeId !== row.savedTarget ? { ...row, savedTarget: "" } : row
  );
}

/**
 * The options picked for a field of the supplier in an attribute that allows several (#763): a choice
 * for each value it lists, empty for one that no option is known for.
 */
function MatchingOptionPicks({
  attribute,
  copy,
  row,
  onForget,
  onPick
}: {
  attribute: MatchingAttribute;
  copy: Copy;
  row: MatchingRow;
  onForget: (sourceValue: string) => void;
  onPick: (valueIndex: number, label: string) => void;
}) {
  const choices = readSupplierChoice(attribute, row);

  return (
    <div className="grid gap-2">
      {choices.map(({ sourceValue, isRemembered }, index) => (
        <div key={sourceValue} className="grid gap-1">
          {choices.length > 1 ? (
            <span className="break-words font-mono text-xs text-[var(--color-text-secondary)]">{sourceValue}</span>
          ) : null}
          <select
            aria-label={`${attribute.name}: ${sourceValue}`}
            className="min-h-9 w-full rounded-md border border-[var(--color-border-strong)] bg-[var(--color-bg-elevated)] px-2 py-1 text-sm text-[var(--color-text-primary)]"
            value={row.pickedOptions[index] ?? ""}
            onChange={(event) => onPick(index, event.currentTarget.value)}
          >
            <option value="">-</option>
            {attribute.choiceOptions.map((choiceOption) => (
              <option key={choiceOption.id} value={choiceOption.label}>
                {choiceOption.label}
              </option>
            ))}
          </select>
          {isRemembered ? (
            <div className="flex justify-end">
              <ForgetMatchingButton copy={copy} onClick={() => onForget(sourceValue)} />
            </div>
          ) : null}
        </div>
      ))}
    </div>
  );
}

function ForgetMatchingButton({ copy, onClick }: { copy: Copy; onClick: () => void }) {
  return (
    <button
      className="shrink-0 rounded px-1.5 py-0.5 text-xs font-medium text-[var(--color-text-secondary)] underline-offset-2 hover:text-[var(--color-text-primary)] hover:underline"
      title={copy.forgetMatchingTitle}
      type="button"
      onClick={onClick}
    >
      {copy.forgetMatching}
    </button>
  );
}

function getSupplierMatchingPayloadValue(
  state: MatchingDialogState | null,
  attributes: MatchingAttribute[]
) {
  if (!state) {
    return "";
  }

  return JSON.stringify({
    mode: "create-from-suggestion",
    provider: state.provider,
    sourceCategoryKey: state.sourceCategoryKey,
    sourceManufacturerKey: normalizeSupplierMatchingKey(
      state.sourceManufacturerName
    ),
    targetCategoryId: state.targetCategoryId || null,
    attributeMappings: state.rows
      .filter((row) => row.targetAttributeId)
      .map((row) => ({
        sourceAttributeKey: row.sourceAttributeKey,
        targetAttributeId: row.targetAttributeId
      })),
    // The options picked for values that match none (#695), of several in one field each alone (#763).
    valueMappings: state.rows.flatMap((row) => {
      const attribute = attributes.find((candidate) => candidate.id === row.targetAttributeId);

      if (attribute?.type !== "CHOICE") {
        return [];
      }

      const labels = allowsSeveralOptions(attribute) ? row.pickedOptions : [row.targetValue];

      return readSupplierChoice(attribute, row).flatMap(({ sourceValue, option, isRemembered }, index) => {
        const picked = attribute.choiceOptions.find((candidate) => candidate.label === labels[index]);

        return picked && (!option || isRemembered)
          ? [{ sourceAttributeKey: row.sourceAttributeKey, sourceValue, targetOptionId: picked.id }]
          : [];
      });
    })
  });
}

function normalizeSupplierMatchingKey(value: string | null | undefined) {
  const normalized = (value ?? "")
    .trim()
    .toLocaleLowerCase("en")
    .replace(/\s+/g, " ");

  return normalized || "uncategorized";
}

function validatePartForm(
  copy: Copy,
  values: { catalogNumber: string; manufacturerName: string; unitId: string }
): PartFormErrors {
  const errors: PartFormErrors = {};

  if (!values.catalogNumber.trim()) {
    errors.catalogNumber = copy.missingCatalogNumber;
  }

  if (!values.manufacturerName.trim()) {
    errors.manufacturerName = copy.missingManufacturer;
  }

  if (!values.unitId.trim()) {
    errors.unitId = copy.missingUnit;
  }

  return errors;
}

function getPartFormErrors(
  copy: Copy,
  error: string,
  refusedValues: RefusedAttributeValue[] = []
): PartFormErrors {
  if (error === "missing-required-fields") {
    return {
      catalogNumber: copy.missingRequiredFields,
      manufacturerName: copy.missingRequiredFields,
      unitId: copy.missingRequiredFields
    };
  }

  if (error === "duplicate-part") {
    return {
      catalogNumber: copy.duplicatePart,
      manufacturerName: copy.duplicatePart
    };
  }

  if (error === "invalid-category") {
    return { primaryCategoryId: copy.invalidCategory };
  }

  if (error === "invalid-unit") {
    return { unitId: copy.missingUnit };
  }

  if (error === "part-has-fractional-stock") {
    return { divisible: copy.partHasFractionalStock };
  }

  if (error === "part-pinned-by-fractional-bom-line") {
    return { divisible: copy.partPinnedByFractionalBomLine };
  }

  if (error === "invalid-minimum-stock") {
    return { minimumStock: copy.invalidMinimumStock };
  }

  if (error === "invalid-lifecycle-status") {
    return { lifecycleStatus: copy.invalidLifecycleStatus };
  }

  if (error === "invalid-replacement-part") {
    return { replacedById: copy.invalidReplacementPart };
  }

  if (error === "part-replacement-loop") {
    return { replacedById: copy.partReplacementLoop };
  }

  if (error === "secondary-without-primary") {
    return { secondaryCategoryId: copy.secondaryWithoutPrimary };
  }

  if (error === "duplicate-categories") {
    return {
      primaryCategoryId: copy.duplicateCategories,
      secondaryCategoryId: copy.duplicateCategories
    };
  }

  if (error === "invalid-attribute-value") {
    const values = refusedValues.map(({ attributeName, value }) => `${attributeName} (“${value}”)`);

    return { submit: copy.invalidAttributeValue.replace("{values}", () => values.join(", ")) };
  }

  return { submit: getPartFormErrorMessage(copy, error) };
}

function hasFieldErrors(errors: Record<string, string | undefined>) {
  return Object.values(errors).some(Boolean);
}

function clearPartFieldError(
  setErrors: (update: SetStateAction<PartFormErrors>) => void,
  field: PartFormField
) {
  setErrors((currentErrors) => {
    if (!currentErrors[field]) {
      return currentErrors;
    }

    const nextErrors = { ...currentErrors };
    delete nextErrors[field];
    delete nextErrors.submit;
    return nextErrors;
  });
}

function getFirstTabWithErrors(errors: PartFormErrors): PartDialogTab | null {
  if (
    errors.catalogNumber ||
    errors.manufacturerName ||
    errors.unitId ||
    errors.minimumStock ||
    errors.lifecycleStatus ||
    errors.replacedById ||
    errors.primaryCategoryId ||
    errors.secondaryCategoryId
  ) {
    return "details";
  }

  return null;
}

/** The replacement picker's state (#629): what is typed, and the part once one is chosen. */
type PartReplacementChoice = { partId: string | null; input: string };

const NO_REPLACEMENT: PartReplacementChoice = { partId: null, input: "" };

function getPartReplacementChoice(part: PartsListItem): PartReplacementChoice {
  return part.replacedBy
    ? { partId: part.replacedBy.id, input: part.replacedBy.catalogNumber }
    : NO_REPLACEMENT;
}

/** One side of a recorded replacement on the details panel, as links; nothing when there is none. */
function PartReferenceLinks({ label, parts }: { label: string; parts: PartReference[] }) {
  if (parts.length === 0) {
    return null;
  }

  return (
    <div className="flex flex-wrap gap-x-3 gap-y-1 text-sm text-[var(--color-text-secondary)]">
      <span className="font-semibold text-[var(--color-text-primary)]">{label}:</span>
      {parts.map((part) => (
        <span key={part.id} className="group">
          <PartLink name={`${part.manufacturerName} ${part.catalogNumber}`} partId={part.id} />
        </span>
      ))}
    </div>
  );
}

/** What the part form holds for an attribute: a list for one that allows several options (#762). */
type PartFormAttributeValue = string | string[];
type PartFormAttributeValues = Record<string, PartFormAttributeValue>;

function getPartAttributeValueState(part: PartsListItem): PartFormAttributeValues {
  return Object.fromEntries(
    part.attributeValues.map((attributeValue) => [
      attributeValue.attributeId,
      attributeValue.options ?? attributeValue.displayValue
    ])
  );
}

function getPartFormErrorMessage(copy: Copy, error: string) {
  if (error === "missing-required-fields") {
    return copy.missingRequiredFields;
  }

  if (error === "duplicate-part") {
    return copy.duplicatePart;
  }

  if (error === "part-has-fractional-stock") {
    return copy.partHasFractionalStock;
  }

  if (error === "part-pinned-by-fractional-bom-line") {
    return copy.partPinnedByFractionalBomLine;
  }

  if (error === "invalid-category") {
    return copy.invalidCategory;
  }

  if (error === "secondary-without-primary") {
    return copy.secondaryWithoutPrimary;
  }

  if (error === "duplicate-categories") {
    return copy.duplicateCategories;
  }

  if (error === "invalid-default-location") {
    return copy.invalidDefaultLocation;
  }

  return copy.requestFailed;
}
function PartDialogTabs({
  activeTab,
  copy,
  showAttributesTab,
  onTabChange
}: {
  activeTab: PartDialogTab;
  copy: Copy;
  showAttributesTab: boolean;
  onTabChange: (tab: PartDialogTab) => void;
}) {
  return (
    <div className="flex gap-2 border-b border-[var(--color-border)]">
      <button
        className={`min-h-10 border-b-2 px-3 text-sm font-medium ${
          activeTab === "details"
            ? "border-[var(--color-accent)] text-[var(--color-text-primary)]"
            : "border-transparent text-[var(--color-text-muted)] hover:text-[var(--color-text-secondary)]"
        }`}
        type="button"
        onClick={() => onTabChange("details")}
      >
        {copy.detailsTab}
      </button>
      {showAttributesTab ? (
        <button
          className={`min-h-10 border-b-2 px-3 text-sm font-medium ${
            activeTab === "attributes"
              ? "border-[var(--color-accent)] text-[var(--color-text-primary)]"
              : "border-transparent text-[var(--color-text-muted)] hover:text-[var(--color-text-secondary)]"
          }`}
          type="button"
          onClick={() => onTabChange("attributes")}
        >
          {copy.attributesTab}
        </button>
      ) : null}
    </div>
  );
}

function PartDetailsFields({
  catalogNumber,
  catalogNumberInputId,
  categoryTree,
  copy,
  disabled,
  description,
  descriptionInputId,
  errors,
  formResetKey,
  manufacturerInputId,
  manufacturerName,
  unitId,
  units,
  divisible,
  onDivisibleChange,
  minimumStock,
  onMinimumStockChange,
  lifecycleStatus,
  onLifecycleStatusChange,
  editedPartId,
  replacement,
  onReplacementChange,
  manufacturerSuggestions,
  partCategories,
  primaryCategoryId,
  secondaryCategoryId,
  defaultLocationId,
  dialogLocations,
  dialogLocationTree,
  workspaceSlug,
  activeSupplierProvider,
  onCatalogNumberChange,
  onDescriptionChange,
  onManufacturerNameChange,
  onUnitIdChange,
  onSupplierSuggestionSelect,
  onPrimaryCategoryChange,
  onSecondaryCategoryChange,
  onDefaultLocationChange
}: {
  catalogNumber: string;
  catalogNumberInputId: string;
  categoryTree: CategoryTreeItem[];
  copy: Copy;
  disabled: boolean;
  description: string;
  descriptionInputId: string;
  errors: PartFormErrors;
  formResetKey: number | string;
  manufacturerInputId: string;
  manufacturerName: string;
  unitId: string;
  units: UnitListItem[];
  divisible: boolean;
  onDivisibleChange: (divisible: boolean) => void;
  minimumStock: string;
  onMinimumStockChange: (minimumStock: string) => void;
  lifecycleStatus: string;
  onLifecycleStatusChange: (lifecycleStatus: string) => void;
  editedPartId: string | undefined;
  replacement: PartReplacementChoice;
  onReplacementChange: (replacement: PartReplacementChoice) => void;
  manufacturerSuggestions: ManufacturerSuggestion[];
  partCategories: PartCategoryListItem[];
  primaryCategoryId: string;
  secondaryCategoryId: string;
  defaultLocationId: string;
  dialogLocations: StorageLocationListItem[];
  dialogLocationTree: LocationTreeItem[];
  workspaceSlug: string;
  activeSupplierProvider: SupplierProviderKey | null;
  onCatalogNumberChange: (catalogNumber: string) => void;
  onDescriptionChange: (description: string) => void;
  onManufacturerNameChange: (manufacturerName: string) => void;
  onUnitIdChange: (unitId: string) => void;
  onSupplierSuggestionSelect: (suggestion: {
    manufacturerName: string;
    catalogNumber: string;
    manufacturerPartNumber: string | null;
    description: string;
    sourceCategory: string | null;
    sourceAttributes: Array<{ name: string; value: string; unit: string | null }>;
    lifecycleStatus?: PartLifecycleStatus | null;
  }) => void;
  onPrimaryCategoryChange: (categoryId: string) => void;
  onSecondaryCategoryChange: (categoryId: string) => void;
  onDefaultLocationChange: (locationId: string) => void;
}) {
  const digiKeyAnchorRef = useRef<HTMLDivElement>(null);
  const digiKeyPanelRef = useRef<HTMLDivElement>(null);
  const [isDigiKeyOpen, setIsDigiKeyOpen] = useState(false);
  const [suppressDigiKeyOpenOnFocus, setSuppressDigiKeyOpenOnFocus] =
    useState(false);
  const [activeDigiKeyIndex, setActiveDigiKeyIndex] = useState(0);
  const [digiKeyPanelStyle, setDigiKeyPanelStyle] = useState<CSSProperties>({});
  const [digiKeyPortalTarget, setDigiKeyPortalTarget] =
    useState<HTMLElement | null>(null);
  const debouncedCatalogNumber = useDebouncedValue(catalogNumber, 500);
  const normalizedCatalogQuery = debouncedCatalogNumber.trim();
  const hasActiveSupplierSearch = activeSupplierProvider !== null;
  const minSupplierQueryLength = activeSupplierProvider === "tme" ? 2 : 3;
  const shouldSearchDigiKey =
    hasActiveSupplierSearch &&
    !disabled &&
    normalizedCatalogQuery.length >= minSupplierQueryLength;
  const digiKeyResultsQuery = useInfiniteQuery({
    queryKey: ["digikey-search", workspaceSlug, normalizedCatalogQuery],
    meta: SUPPLIER_ANSWER,
    enabled: shouldSearchDigiKey,
    initialPageParam: 0,
    queryFn: ({ pageParam }) =>
      searchSupplierPartsForWorkspace({
        workspaceSlug,
        query: normalizedCatalogQuery,
        limit: 10,
        offset: pageParam
      }),
    getNextPageParam: (lastPage) => {
      if (!lastPage.ok) {
        return undefined;
      }

      return lastPage.page.nextOffset ?? undefined;
    }
  });
  const digiKeyResult = digiKeyResultsQuery.data;
  const digiKeyResults =
    digiKeyResult?.pages.flatMap((page) => (page.ok ? page.page.items : [])) ?? [];
  const hasDigiKeyError = digiKeyResult?.pages.some((page) => !page.ok) ?? false;
  const activeDigiKeyResult = digiKeyResults[activeDigiKeyIndex];
  const digiKeyListboxId = `${catalogNumberInputId}-digikey-suggestions`;

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setActiveDigiKeyIndex(0);
  }, [normalizedCatalogQuery]);

  useEffect(() => {
    if (!isDigiKeyOpen || digiKeyResults.length === 0) {
      return;
    }

    const activeOption = digiKeyPanelRef.current?.querySelector<HTMLElement>(
      `#${catalogNumberInputId}-digikey-option-${activeDigiKeyIndex}`
    );

    activeOption?.scrollIntoView({
      block: "nearest"
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- digiKeyResults.length intentionally omitted: effect scrolls active item into view on index change; length is only a guard
  }, [
    activeDigiKeyIndex,
    catalogNumberInputId,
    isDigiKeyOpen
  ]);

  useEffect(() => {
    if (!isDigiKeyOpen) {
      return;
    }

    function onPointerDown(event: PointerEvent) {
      if (
        event.target instanceof Node &&
        !digiKeyAnchorRef.current?.contains(event.target) &&
        !digiKeyPanelRef.current?.contains(event.target)
      ) {
        setIsDigiKeyOpen(false);
      }
    }

    function onKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") {
        setIsDigiKeyOpen(false);
      }
    }

    function onReposition() {
      const nextStyle = getFloatingPanelStyle(digiKeyAnchorRef.current);
      if (nextStyle) {
        setDigiKeyPanelStyle(nextStyle);
      }
    }

    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    window.addEventListener("resize", onReposition);
    window.addEventListener("scroll", onReposition, true);

    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("resize", onReposition);
      window.removeEventListener("scroll", onReposition, true);
    };
  }, [isDigiKeyOpen]);

  function handleDigiKeyListScroll(event: React.UIEvent<HTMLOListElement>) {
    const target = event.currentTarget;
    const distanceToBottom =
      target.scrollHeight - target.scrollTop - target.clientHeight;

    if (
      distanceToBottom <= 24 &&
      digiKeyResultsQuery.hasNextPage &&
      !digiKeyResultsQuery.isFetchingNextPage
    ) {
      void digiKeyResultsQuery.fetchNextPage();
    }
  }

  function updateDigiKeyOpen(nextValue: string) {
    const normalizedNextValue = nextValue.trim();
    const shouldOpen =
      hasActiveSupplierSearch &&
      !disabled &&
      normalizedNextValue.length >= minSupplierQueryLength;
    if (!shouldOpen) {
      setIsDigiKeyOpen(false);
      return;
    }

    setDigiKeyPanelStyle(getFloatingPanelStyle(digiKeyAnchorRef.current) ?? {});
    setDigiKeyPortalTarget(
      digiKeyAnchorRef.current?.closest("dialog") ?? document.body
    );
    setIsDigiKeyOpen(true);
  }

  function selectDigiKeyResult(result: {
    manufacturerName: string;
    catalogNumber: string;
    manufacturerPartNumber: string | null;
    description: string;
    sourceCategory: string | null;
    sourceAttributes: Array<{ name: string; value: string; unit: string | null }>;
    lifecycleStatus?: PartLifecycleStatus | null;
  }) {
    onCatalogNumberChange(getPartNumberFromSupplierResult(result));
    onManufacturerNameChange(result.manufacturerName);
    onDescriptionChange(result.description);
    onSupplierSuggestionSelect(result);
    setIsDigiKeyOpen(false);
    setActiveDigiKeyIndex(0);
    setSuppressDigiKeyOpenOnFocus(true);
  }

  function moveActiveDigiKeyResult(direction: 1 | -1) {
    if (!digiKeyResults.length) {
      return;
    }

    setActiveDigiKeyIndex(
      (activeDigiKeyIndex + direction + digiKeyResults.length) %
        digiKeyResults.length
    );
  }

  function handleCatalogNumberKeyDown(event: ReactKeyboardEvent<HTMLInputElement>) {
    if (!shouldSearchDigiKey) {
      return;
    }

    if (event.key === "ArrowDown") {
      event.preventDefault();
      if (!isDigiKeyOpen) {
        setIsDigiKeyOpen(true);
      } else {
        moveActiveDigiKeyResult(1);
      }
    }

    if (event.key === "ArrowUp") {
      event.preventDefault();
      if (!isDigiKeyOpen) {
        setIsDigiKeyOpen(true);
      } else {
        moveActiveDigiKeyResult(-1);
      }
    }

    if (event.key === "Enter" && isDigiKeyOpen && activeDigiKeyResult) {
      event.preventDefault();
      selectDigiKeyResult(activeDigiKeyResult);
    }

    if (event.key === "Escape" && isDigiKeyOpen) {
      event.preventDefault();
      setIsDigiKeyOpen(false);
    }
  }

  return (
    <div className="grid gap-3">
      <div className="grid grid-cols-2 gap-3">
        <div
          ref={digiKeyAnchorRef}
          className="relative grid gap-2 text-sm font-medium text-[var(--color-text-secondary)]"
        >
          <LabelWithError htmlFor={catalogNumberInputId} error={errors.catalogNumber}>
            {copy.catalogNumber}
          </LabelWithError>
          <input
            id={catalogNumberInputId}
            name="catalogNumber"
            aria-invalid={errors.catalogNumber ? true : undefined}
            aria-activedescendant={
              isDigiKeyOpen && activeDigiKeyResult
                ? `${catalogNumberInputId}-digikey-option-${activeDigiKeyIndex}`
                : undefined
            }
            aria-autocomplete={hasActiveSupplierSearch ? "list" : undefined}
            aria-controls={isDigiKeyOpen ? digiKeyListboxId : undefined}
            aria-expanded={isDigiKeyOpen}
            autoComplete="off"
            className={getFieldInputClassName(
              "min-h-10 rounded-md border border-[var(--color-border-strong)] bg-[var(--color-bg-elevated)] px-3 py-1.5 font-mono text-sm text-[var(--color-text-primary)] outline-none transition placeholder:text-[var(--color-text-placeholder)] hover:border-[var(--color-border-hover)] focus:border-[var(--color-border-hover)] focus:ring-2 focus:ring-[var(--color-ring)] disabled:cursor-not-allowed disabled:bg-[var(--color-bg-subtle)] disabled:text-[var(--color-text-placeholder)]",
              Boolean(errors.catalogNumber)
            )}
            placeholder={copy.catalogNumberPlaceholder}
            role={hasActiveSupplierSearch ? "combobox" : undefined}
            type="text"
            value={catalogNumber}
            disabled={disabled}
            onBlur={() => {
              setIsDigiKeyOpen(false);
            }}
            onChange={(event) => {
              const nextValue = event.target.value;
              onCatalogNumberChange(nextValue);
              setSuppressDigiKeyOpenOnFocus(false);
              updateDigiKeyOpen(nextValue);
            }}
            onFocus={(event) => {
              if (suppressDigiKeyOpenOnFocus) {
                return;
              }
              updateDigiKeyOpen(event.currentTarget.value);
            }}
            onKeyDown={handleCatalogNumberKeyDown}
          />
          {isDigiKeyOpen && shouldSearchDigiKey
            ? createPortal(
                <div
                  ref={digiKeyPanelRef}
                  id={digiKeyListboxId}
                  aria-label={copy.supplierSuggestionLabel}
                  className="fixed z-50 overflow-hidden rounded-md border border-[var(--color-border)] bg-[var(--color-bg-elevated)] shadow-lg"
                  style={digiKeyPanelStyle}
                  role="listbox"
                >
                  {digiKeyResultsQuery.isLoading ? (
                    <p className="px-3 py-3 text-sm font-normal text-[var(--color-text-muted)]">
                      {copy.loadingParts}
                    </p>
                  ) : digiKeyResultsQuery.isError || hasDigiKeyError ? (
                    <p className="px-3 py-3 text-sm font-normal text-[var(--color-text-muted)]">
                      {copy.supplierSearchError}
                    </p>
                  ) : digiKeyResults.length > 0 ? (
                    <ol
                      className="max-h-56 overflow-auto p-1"
                      onScroll={handleDigiKeyListScroll}
                    >
                      {digiKeyResults.map((result, index) => (
                        <li key={`${result.manufacturerName}-${result.catalogNumber}`}>
                          <button
                            id={`${catalogNumberInputId}-digikey-option-${index}`}
                            aria-selected={index === activeDigiKeyIndex}
                            className={`w-full rounded-md px-3 py-2 text-left text-sm transition focus:outline-none focus:ring-2 focus:ring-[var(--color-ring-strong)] ${
                              index === activeDigiKeyIndex
                                ? "bg-[var(--color-accent-soft)] font-semibold text-[var(--color-text-primary)]"
                                : "text-[var(--color-text-secondary)] hover:bg-[var(--color-bg-subtle)]"
                            }`}
                            role="option"
                            type="button"
                            onMouseDown={(event) => event.preventDefault()}
                            onClick={() => selectDigiKeyResult(result)}
                          >
                            <span className="flex items-center justify-between gap-3">
                              <span className="font-mono text-[var(--color-text-primary)]">
                                {getPartNumberFromSupplierResult(result)}
                                {getPartNumberFromSupplierResult(result) !== result.catalogNumber ? (
                                  <span className="ml-2 text-xs text-[var(--color-text-muted)]">
                                    {result.catalogNumber}
                                  </span>
                                ) : null}
                              </span>
                              <span className="truncate text-xs font-medium uppercase tracking-wide text-[var(--color-text-muted)]">
                                {result.manufacturerName}
                              </span>
                            </span>
                            <span className="mt-1 block overflow-hidden text-ellipsis whitespace-nowrap text-xs font-normal leading-5 text-[var(--color-text-secondary)]">
                              {result.description}
                            </span>
                          </button>
                        </li>
                      ))}
                      {digiKeyResultsQuery.isFetchingNextPage ? (
                        <li className="px-3 py-2 text-xs text-[var(--color-text-muted)]">
                          {copy.loadingMoreParts}
                        </li>
                      ) : null}
                    </ol>
                  ) : (
                    <p className="px-3 py-3 text-sm font-normal text-[var(--color-text-muted)]">
                      {copy.supplierNoMatchingParts}
                    </p>
                  )}
                </div>,
                digiKeyPortalTarget ?? document.body
              )
            : null}
        </div>
        <ManufacturerAutocomplete
          key={`manufacturer-${formResetKey}`}
          disabled={disabled}
          inputId={manufacturerInputId}
          label={copy.manufacturer}
          noMatchingLabel={copy.noMatchingManufacturers}
          value={manufacturerName}
          name="manufacturerName"
          placeholder={copy.manufacturerPlaceholder}
          error={errors.manufacturerName}
          suggestions={manufacturerSuggestions}
          onValueChange={onManufacturerNameChange}
        />
      </div>
      <label
        className="grid gap-2 text-sm font-medium text-[var(--color-text-secondary)]"
        htmlFor={descriptionInputId}
      >
        {copy.description}
        <textarea
          className="min-h-20 resize-y rounded-md border border-[var(--color-border-strong)] bg-[var(--color-bg-elevated)] px-3 py-2 text-sm text-[var(--color-text-primary)] outline-none transition placeholder:text-[var(--color-text-placeholder)] hover:border-[var(--color-border-hover)] focus:border-[var(--color-border-hover)] focus:ring-2 focus:ring-[var(--color-ring)] disabled:cursor-not-allowed disabled:bg-[var(--color-bg-subtle)] disabled:text-[var(--color-text-placeholder)]"
          id={descriptionInputId}
          name="description"
          placeholder={copy.descriptionPlaceholder}
          value={description}
          disabled={disabled}
          onChange={(event) => onDescriptionChange(event.target.value)}
        />
      </label>
      <div className="grid grid-cols-2 gap-3">
        <label className="grid gap-2 text-sm font-medium text-[var(--color-text-secondary)]">
          <LabelWithError
            error={errors.unitId}
            htmlFor={`${catalogNumberInputId}-unit`}
          >
            {copy.unit}
          </LabelWithError>
          <select
            id={`${catalogNumberInputId}-unit`}
            name="unitId"
            value={unitId}
            disabled={disabled}
            className={getFieldInputClassName(
              "min-h-10 rounded-md border border-[var(--color-border-strong)] bg-[var(--color-bg-elevated)] px-3 py-1.5 text-sm text-[var(--color-text-primary)] outline-none transition hover:border-[var(--color-border-hover)] focus:border-[var(--color-border-hover)] focus:ring-2 focus:ring-[var(--color-ring)] disabled:cursor-not-allowed disabled:bg-[var(--color-bg-subtle)] disabled:text-[var(--color-text-placeholder)]",
              Boolean(errors.unitId)
            )}
            onChange={(event) => onUnitIdChange(event.target.value)}
          >
            <option value="">{copy.unitPlaceholder}</option>
            {units.map((unit) => (
              <option key={unit.id} value={unit.id}>
                {unit.name} ({unit.symbol})
              </option>
            ))}
          </select>
        </label>
        <div className="grid gap-2 text-sm font-medium text-[var(--color-text-secondary)]">
          <LabelWithError>{copy.defaultLocation}</LabelWithError>
          <LocationTreeSelect
            locations={dialogLocations}
            locationTree={dialogLocationTree}
            copy={{
              chooseLocation: copy.chooseDefaultLocation,
              searchLocations: copy.searchLocations,
              noMatchingLocations: copy.noMatchingLocations,
              expandLocation: copy.expandLocation,
              collapseLocation: copy.collapseLocation
            } satisfies LocationTreeSelectCopy}
            name="defaultLocationId-picker"
            selectedId={defaultLocationId}
            onSelectedIdChange={onDefaultLocationChange}
            clearable={true}
            buttonClassName={formLocationSelectButtonClassName}
            className="w-full"
          />
        </div>
      </div>
      <div className="grid gap-1">
        <label className="flex items-center gap-2 text-sm font-medium text-[var(--color-text-secondary)]">
          <input
            type="checkbox"
            checked={divisible}
            disabled={disabled}
            onChange={(event) => onDivisibleChange(event.target.checked)}
          />
          {copy.divisible}
        </label>
        <p className={`text-xs ${errors.divisible ? "text-[var(--color-error)]" : "text-[var(--color-text-muted)]"}`}>
          {errors.divisible ?? copy.divisibleHint}
        </p>
      </div>
      <div className="grid gap-1">
        <label
          className="grid gap-1.5 text-sm font-medium text-[var(--color-text-secondary)]"
          htmlFor="part-dialog-minimum-stock"
        >
          {copy.minimumStock}
          <input
            className="min-h-9 w-40 rounded-md border border-[var(--color-border-strong)] bg-[var(--color-bg-elevated)] px-3 py-1.5 text-sm text-[var(--color-text-primary)] outline-none transition placeholder:text-[var(--color-text-placeholder)] hover:border-[var(--color-border-hover)] focus:border-[var(--color-border-hover)] focus:ring-2 focus:ring-[var(--color-ring)]"
            disabled={disabled}
            id="part-dialog-minimum-stock"
            inputMode="decimal"
            placeholder={copy.minimumStockPlaceholder}
            type="text"
            value={minimumStock}
            onChange={(event) => onMinimumStockChange(event.currentTarget.value)}
          />
        </label>
        <p className={`text-xs ${errors.minimumStock ? "text-[var(--color-error)]" : "text-[var(--color-text-muted)]"}`}>
          {errors.minimumStock ?? copy.minimumStockHint}
        </p>
      </div>
      <div className="grid gap-1">
        <label
          className="grid gap-1.5 text-sm font-medium text-[var(--color-text-secondary)]"
          htmlFor="part-dialog-lifecycle-status"
        >
          {copy.lifecycle}
          <select
            className="min-h-9 rounded-md border border-[var(--color-border-strong)] bg-[var(--color-bg-elevated)] px-3 py-1.5 text-sm text-[var(--color-text-primary)] outline-none transition hover:border-[var(--color-border-hover)] focus:border-[var(--color-border-hover)] focus:ring-2 focus:ring-[var(--color-ring)] w-72"
            disabled={disabled}
            id="part-dialog-lifecycle-status"
            value={lifecycleStatus}
            onChange={(event) => onLifecycleStatusChange(event.currentTarget.value)}
          >
            <option value="">{copy.lifecycleUnknown}</option>
            {PART_LIFECYCLE_STATUSES.map((status) => (
              <option key={status} value={status}>
                {copy.lifecycleStatusLabels[status]}
              </option>
            ))}
          </select>
        </label>
        <p className={`text-xs ${errors.lifecycleStatus ? "text-[var(--color-error)]" : "text-[var(--color-text-muted)]"}`}>
          {errors.lifecycleStatus ?? copy.lifecycleHint}
        </p>
      </div>
      <div className="grid gap-1">
        <span className="text-sm font-medium text-[var(--color-text-secondary)]">{copy.replacedBy}</span>
        <div className="flex items-center gap-2">
          <div className="flex-1">
            <PartPickerCombobox
              excludedPartId={editedPartId}
              inputValue={replacement.input}
              loadingLabel={copy.replacementLoading}
              noMatchesLabel={copy.replacementNoMatches}
              placeholder={copy.replacedByPlaceholder}
              selectedPartId={replacement.partId}
              workspaceSlug={workspaceSlug}
              onInputChange={(input) => onReplacementChange({ partId: null, input })}
              onSelect={(part) => onReplacementChange({ partId: part.id, input: part.catalogNumber })}
            />
          </div>
          {replacement.partId ? (
            <button
              className="rounded-md border border-[var(--color-border-strong)] px-2.5 py-2 text-xs font-medium text-[var(--color-text-secondary)] hover:bg-[var(--color-bg-subtle)]"
              type="button"
              onClick={() => onReplacementChange(NO_REPLACEMENT)}
            >
              {copy.clearReplacedBy}
            </button>
          ) : null}
        </div>
        <p className={`text-xs ${errors.replacedById ? "text-[var(--color-error)]" : "text-[var(--color-text-muted)]"}`}>
          {errors.replacedById ?? copy.replacedByHint}
        </p>
      </div>
      <div className="grid grid-cols-2 gap-3">
        <CategoryTreeSelect
          categories={partCategories}
          categoryTree={categoryTree}
          copy={copy}
          disabled={disabled}
          label={copy.primaryCategory}
          name="primaryCategoryId"
          noSelectionLabel={copy.noCategory}
          selectedId={primaryCategoryId}
          error={errors.primaryCategoryId}
          onSelectedIdChange={onPrimaryCategoryChange}
        />
        <CategoryTreeSelect
          key={`secondary-${formResetKey}-${primaryCategoryId}`}
          categories={partCategories}
          categoryTree={categoryTree}
          copy={copy}
          disabled={disabled || !primaryCategoryId}
          excludedCategoryId={primaryCategoryId}
          label={copy.secondaryCategory}
          name="secondaryCategoryId"
          noSelectionLabel={copy.noSecondaryCategory}
          selectedId={secondaryCategoryId}
          error={errors.secondaryCategoryId}
          onSelectedIdChange={onSecondaryCategoryChange}
        />
      </div>
    </div>
  );
}

function PartAttributeSections({
  categoryAttributesByCategoryId,
  copy,
  disabled,
  values,
  part,
  partCategories,
  selectedPrimaryCategoryId,
  selectedSecondaryCategoryId,
  tab,
  onValueChange
}: {
  categoryAttributesByCategoryId: Record<string, EffectiveCategoryAttribute[]>;
  copy: Copy;
  disabled: boolean;
  values: PartFormAttributeValues;
  part: PartsListItem | null;
  partCategories: PartCategoryListItem[];
  selectedPrimaryCategoryId: string;
  selectedSecondaryCategoryId: string;
  tab: PartDialogTab;
  onValueChange: (attributeId: string, value: PartFormAttributeValue) => void;
}) {
  const groups = getPartAttributeGroups({
    categoryAttributesByCategoryId,
    copy,
    partCategories,
    selectedPrimaryCategoryId,
    selectedSecondaryCategoryId
  });
  const sections = tab === "details" ? groups.details : groups.attributes;
  const existingValues = part ? getPartAttributeValueState(part) : {};

  if (sections.length === 0) {
    return null;
  }

  return (
    <div className="grid gap-3">
      {sections.map((section) => (
        <section key={section.id}>
          <h3 className="mb-2 text-sm font-semibold text-[var(--color-text-secondary)]">
            {section.title}
          </h3>
          <div className="divide-y divide-[var(--color-border)] rounded-md border border-[var(--color-border)]">
            {section.attributes.map((effectiveAttribute) => (
              <PartAttributeField
                key={effectiveAttribute.attribute.id}
                compact
                disabled={disabled}
                effectiveAttribute={effectiveAttribute}
                value={getAttributeInputValue({
                  effectiveAttribute,
                  existingValues,
                  values
                })}
                onValueChange={onValueChange}
              />
            ))}
          </div>
        </section>
      ))}
    </div>
  );
}

function PartAttributeHiddenInputs({
  attributeValues,
  categoryAttributesByCategoryId,
  part,
  partCategories,
  selectedPrimaryCategoryId,
  selectedSecondaryCategoryId
}: {
  attributeValues: PartFormAttributeValues;
  categoryAttributesByCategoryId: Record<string, EffectiveCategoryAttribute[]>;
  part: PartsListItem | null;
  partCategories: PartCategoryListItem[];
  selectedPrimaryCategoryId: string;
  selectedSecondaryCategoryId: string;
}) {
  const groups = getPartAttributeGroups({
    categoryAttributesByCategoryId,
    copy: null,
    partCategories,
    selectedPrimaryCategoryId,
    selectedSecondaryCategoryId
  });
  const existingValues = part ? getPartAttributeValueState(part) : {};
  const effectiveAttributesById = new Map<string, EffectiveCategoryAttribute>();

  for (const section of [...groups.details, ...groups.attributes]) {
    for (const effectiveAttribute of section.attributes) {
      effectiveAttributesById.set(
        effectiveAttribute.attribute.id,
        effectiveAttribute
      );
    }
  }

  return (
    <>
      {[...effectiveAttributesById.values()].flatMap((effectiveAttribute) => {
        const value = getAttributeInputValue({
          effectiveAttribute,
          existingValues,
          values: attributeValues
        });
        // One field for each option; none picked is one empty field, which clears the value.
        const entries = Array.isArray(value) && value.length > 0 ? value : [String(value)];

        return entries.map((entry, index) => (
          <input
            key={`${effectiveAttribute.attribute.id}:${index}`}
            name={`attributeValue:${effectiveAttribute.attribute.id}`}
            type="hidden"
            value={entry}
          />
        ));
      })}
    </>
  );
}

function getAttributeInputValue({
  effectiveAttribute,
  existingValues,
  values
}: {
  effectiveAttribute: EffectiveCategoryAttribute;
  existingValues: PartFormAttributeValues;
  values: PartFormAttributeValues;
}): PartFormAttributeValue {
  const attributeId = effectiveAttribute.attribute.id;

  return (
    values[attributeId] ??
    existingValues[attributeId] ??
    effectiveAttribute.defaultValue?.displayValue ??
    ""
  );
}

function getPartAttributeGroups({
  categoryAttributesByCategoryId,
  copy,
  partCategories,
  selectedPrimaryCategoryId,
  selectedSecondaryCategoryId
}: {
  categoryAttributesByCategoryId: Record<string, EffectiveCategoryAttribute[]>;
  copy: Pick<Copy, "attributes" | "value"> | null;
  partCategories: PartCategoryListItem[];
  selectedPrimaryCategoryId: string;
  selectedSecondaryCategoryId: string;
}) {
  const primaryAttributes = selectedPrimaryCategoryId
    ? categoryAttributesByCategoryId[selectedPrimaryCategoryId] ?? []
    : [];
  const primaryAttributeIds = new Set(
    primaryAttributes.map((attribute) => attribute.attribute.id)
  );
  const secondaryAttributes = selectedSecondaryCategoryId
    ? (categoryAttributesByCategoryId[selectedSecondaryCategoryId] ?? []).filter(
        (attribute) => !primaryAttributeIds.has(attribute.attribute.id)
      )
    : [];
  const valueAttribute = primaryAttributes.find((attribute) => attribute.isValue);
  const valueAttributeId = valueAttribute?.attribute.id ?? null;
  const primaryPrimaryAttributes = primaryAttributes.filter(
    (attribute) => attribute.isPrimary && attribute.attribute.id !== valueAttributeId
  );
  const secondaryPrimaryAttributes = secondaryAttributes.filter(
    (attribute) => attribute.isPrimary
  );
  const primaryOtherAttributes = primaryAttributes.filter(
    (attribute) =>
      attribute.attribute.id !== valueAttributeId && !attribute.isPrimary
  );
  const secondaryOtherAttributes = secondaryAttributes.filter(
    (attribute) => !attribute.isPrimary
  );

  return {
    details: compactAttributeSections([
      {
        id: "value",
        title: copy?.value ?? "",
        attributes: valueAttribute ? [valueAttribute] : []
      },
      {
        id: "primary",
        title: copy?.attributes ?? "",
        attributes: [...primaryPrimaryAttributes, ...secondaryPrimaryAttributes]
      }
    ]),
    attributes: compactAttributeSections([
      {
        id: "primary-all",
        title: getCategoryAttributeSectionTitle({
          categoryId: selectedPrimaryCategoryId,
          partCategories
        }),
        attributes: [
          ...(valueAttribute ? [valueAttribute] : []),
          ...primaryPrimaryAttributes,
          ...primaryOtherAttributes
        ]
      },
      {
        id: "secondary-all",
        title: getCategoryAttributeSectionTitle({
          categoryId: selectedSecondaryCategoryId,
          partCategories
        }),
        attributes: [...secondaryPrimaryAttributes, ...secondaryOtherAttributes]
      }
    ])
  };
}

function compactAttributeSections(
  sections: Array<{
    id: string;
    title: string;
    attributes: EffectiveCategoryAttribute[];
  }>
) {
  return sections.filter((section) => section.attributes.length > 0);
}

function getCategoryAttributeSectionTitle({
  categoryId,
  partCategories
}: {
  categoryId: string;
  partCategories: PartCategoryListItem[];
}) {
  const category = partCategories.find((item) => item.id === categoryId);

  return category?.path ?? "";
}

function PartAttributeField({
  compact = false,
  disabled,
  effectiveAttribute,
  value,
  onValueChange
}: {
  compact?: boolean;
  disabled: boolean;
  effectiveAttribute: EffectiveCategoryAttribute;
  value: PartFormAttributeValue;
  onValueChange: (attributeId: string, value: PartFormAttributeValue) => void;
}) {
  const attribute = effectiveAttribute.attribute;
  const picksSeveral =
    attribute.type === "CHOICE" && (attribute.allowsSeveralOptions || Array.isArray(value));
  // A group of checkboxes has a label for each option, so its row cannot be a label itself.
  const Row = picksSeveral ? "div" : "label";
  const nameId = `${attribute.id}-name`;
  const descriptionId = `${attribute.id}-description`;
  const commonClassName = compact
    ? "min-h-8 rounded-md border border-[var(--color-border-strong)] bg-[var(--color-bg-elevated)] px-2.5 py-1 text-sm text-[var(--color-text-primary)] outline-none transition placeholder:text-[var(--color-text-placeholder)] hover:border-[var(--color-border-hover)] focus:border-[var(--color-border-hover)] focus:ring-2 focus:ring-[var(--color-ring)] disabled:cursor-not-allowed disabled:bg-[var(--color-bg-subtle)] disabled:text-[var(--color-text-placeholder)]"
    : "min-h-10 rounded-md border border-[var(--color-border-strong)] bg-[var(--color-bg-elevated)] px-3 py-1.5 text-sm text-[var(--color-text-primary)] outline-none transition placeholder:text-[var(--color-text-placeholder)] hover:border-[var(--color-border-hover)] focus:border-[var(--color-border-hover)] focus:ring-2 focus:ring-[var(--color-ring)] disabled:cursor-not-allowed disabled:bg-[var(--color-bg-subtle)] disabled:text-[var(--color-text-placeholder)]";

  return (
    <Row
      className={
        compact
          ? "grid grid-cols-[minmax(10rem,16rem)_minmax(12rem,1fr)] items-center gap-3 px-3 py-2 text-sm font-medium text-[var(--color-text-secondary)]"
          : "grid gap-1.5 p-3 text-sm font-medium text-[var(--color-text-secondary)]"
      }
    >
      <span className="min-w-0">
        <span className="block truncate" id={nameId}>
          {attribute.name}
        </span>
        {compact && attribute.description ? (
          <span
            id={descriptionId}
            className="mt-0.5 block truncate text-xs font-normal text-[var(--color-text-muted)]"
          >
            {attribute.description}
          </span>
        ) : null}
      </span>
      {picksSeveral ? (
        <ChoiceOptionsPicker
          describedBy={attribute.description ? descriptionId : undefined}
          disabled={disabled}
          labelledBy={nameId}
          options={attribute.choiceOptions}
          picked={[value].flat().filter(Boolean)}
          onChange={(picked) => onValueChange(attribute.id, picked)}
        />
      ) : attribute.type === "BOOLEAN" ? (
        <select
          aria-describedby={attribute.description ? descriptionId : undefined}
          className={commonClassName}
          disabled={disabled}
          value={String(value)}
          onChange={(event) =>
            onValueChange(attribute.id, event.currentTarget.value)
          }
        >
          <option value="">-</option>
          <option value="Yes">Yes</option>
          <option value="No">No</option>
        </select>
      ) : attribute.type === "CHOICE" ? (
        <select
          aria-describedby={attribute.description ? descriptionId : undefined}
          className={commonClassName}
          disabled={disabled}
          value={String(value)}
          onChange={(event) =>
            onValueChange(attribute.id, event.currentTarget.value)
          }
        >
          <option value="">-</option>
          {attribute.choiceOptions.map((choiceOption) => (
            <option key={choiceOption.id} value={choiceOption.label}>
              {choiceOption.label}
            </option>
          ))}
        </select>
      ) : (
        <input
          aria-describedby={attribute.description ? descriptionId : undefined}
          className={commonClassName}
          disabled={disabled}
          type={attribute.type === "NUMBER" ? "number" : "text"}
          value={String(value)}
          onChange={(event) =>
            onValueChange(attribute.id, event.currentTarget.value)
          }
        />
      )}
      {!compact && attribute.description ? (
        <span
          id={descriptionId}
          className="text-xs font-normal text-[var(--color-text-muted)]"
        >
          {attribute.description}
        </span>
      ) : null}
    </Row>
  );
}

/** Any number of an attribute's options, or none (#762). Labels, in the attribute's option order. */
function ChoiceOptionsPicker({
  describedBy,
  disabled,
  labelledBy,
  options,
  picked,
  onChange
}: {
  describedBy: string | undefined;
  disabled: boolean;
  labelledBy: string;
  options: Array<{ id: string; label: string }>;
  picked: string[];
  onChange: (picked: string[]) => void;
}) {
  // A label this page does not know (the option was renamed meanwhile) stays: the server then refuses
  // the value and names it, where leaving it out would take it from the part without a word.
  const unknown = picked.filter((label) => options.every((option) => option.label !== label));

  return (
    <div
      aria-describedby={describedBy}
      aria-labelledby={labelledBy}
      className="flex max-h-40 flex-wrap gap-x-4 gap-y-1 overflow-y-auto py-1"
      role="group"
    >
      {options.map((option) => (
        <label
          key={option.id}
          className="inline-flex items-center gap-1.5 text-sm font-normal text-[var(--color-text-primary)]"
        >
          <input
            checked={picked.includes(option.label)}
            className="accent-[var(--color-accent)]"
            disabled={disabled}
            type="checkbox"
            onChange={(event) => {
              const isPicked = event.currentTarget.checked;

              onChange([
                ...options
                  .map(({ label }) => label)
                  .filter((label) =>
                    label === option.label ? isPicked : picked.includes(label)
                  ),
                ...unknown
              ]);
            }}
          />
          {option.label}
        </label>
      ))}
    </div>
  );
}

const primaryButtonClassName =
  "min-h-9 rounded-md border border-[var(--color-action-primary)] bg-[var(--color-action-primary)] px-3 py-1.5 text-sm font-semibold text-white transition hover:border-[var(--color-action-primary-hover)] hover:bg-[var(--color-action-primary-hover)] focus:outline-none focus:ring-2 focus:ring-[var(--color-action-focus)] focus:ring-offset-2 disabled:cursor-not-allowed disabled:border-[var(--color-border)] disabled:bg-[var(--color-bg-muted)] disabled:text-[var(--color-text-placeholder)]";
