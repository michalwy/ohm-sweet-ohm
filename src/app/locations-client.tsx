"use client";

import type { KeyboardEvent as ReactKeyboardEvent } from "react";
import { useCallback, useMemo, useRef, useState } from "react";
import { FilterBar } from "@/app/list-filter-bar";
import type { FilterBarHandle } from "@/app/list-filter-bar";
import type { FilterDefinition } from "@/app/list-filter-config";
import { useListFilterConfiguration } from "@/app/list-filter-config";
import { useFilterUrlState } from "@/app/use-filter-url-state";
import { NoMatchesState } from "@/app/no-matches-state";
import { TREE_SELECT_NONE_ID } from "@/app/tree-select";
import { useMutation, useQuery } from "@tanstack/react-query";

import {
  createLocationForWorkspace,
  deleteLocationForWorkspace,
  updateLocationForWorkspace
} from "@/server/inventory/locationActions";
import type { StorageLocationListItem } from "@/server/inventory/locationMutations";
import type { LocationStockItem } from "@/server/inventory/locationStock";
import { formatConditionSplit } from "@/app/stock-condition-copy";
import { getLocationStockForWorkspace } from "@/server/inventory/entryActions";
import { DetailMessage, DetailPanel, ListSection, ListWithDetails } from "@/app/detail-panel";
import { DetailTableBar, type Loaded } from "@/app/detail-tab-content";
import { PartLink } from "@/app/entity-links";
import { equipmentCopy } from "@/app/equipment-copy";
import { InnerList, type InnerListColumn } from "@/app/inner-list";
import { sortableNumber } from "@/app/inner-list-layout";
import { nextRowIndex } from "@/app/list-table-keys";
import { writeSelectedRecordParam } from "@/app/selected-record-url";
import { useOpenRecord } from "@/app/use-open-record";
import {
  DeleteConfirmationDialog,
  DialogActions,
  DialogBody,
  DialogShell,
  ErrorBubble,
  LabelWithError,
  closeDialog,
  getFieldInputClassName,
  openDialog,
  submitForm
} from "@/app/dialog-shell";
import { buildTree } from "@/app/tree-picker-utils";
import {
  getTreeListRowToneClassName,
  TreeList,
  TreeListRow,
  TreeListRowActions,
  type TreeListRowContext,
  type TreeListToggleLabel
} from "@/app/tree-list";
import { toggleExpandedId } from "@/app/tree-list-expansion";
import {
  LocationTreeSelect,
  compactLocationSelectButtonClassName,
  type LocationTreeItem,
  type LocationTreeSelectCopy
} from "@/app/location-tree-select";
import {
  LocationGeneratorDialog,
  type LocationGeneratorCopy
} from "@/app/location-generator-dialog";
import { getNextToastId, ToastNotice, type ToastMessage } from "@/app/toast-notice";
import { LocationEquipment, useEquipmentAtLocation } from "@/app/location-equipment";
import { LocationStockTakeDialog, type StockTakeCopy } from "@/app/location-stock-take-dialog";

type Copy = {
  addLocation: string;
  generateLocations: string;
  generatedToast: string;
  generatedWithReusedToast: string;
  generator: LocationGeneratorCopy;
  addChild: string;
  edit: string;
  delete: string;
  close: string;
  cancelDelete: string;
  confirmDelete: string;
  deleteConfirmationBody: string;
  createLocation: string;
  saveChanges: string;
  newLocationTitle: string;
  editLocationTitle: string;
  name: string;
  parentLocation: string;
  rootLocation: string;
  type: string;
  assignable: string;
  organizational: string;
  archived: string;
  chooseParentLocation: string;
  searchLocations: string;
  noMatchingLocations: string;
  expandLocation: string;
  collapseLocation: string;
  noLocations: string;
  actions: string;
  invalidInput: string;
  duplicateLocationName: string;
  locationInUse: string;
  locationHasEquipment: string;
  locationHasChildren: string;
  locationHasStock: string;
  locationUsedByActiveBuild: string;
  filterArchived: string;
  filterParentLocation: string;
  anyParentLocation: string;
  storedParts: string;
  includeSublocations: string;
  part: string;
  location: string;
  stock: string;
  available: string;
  loadingStock: string;
  loadStockError: string;
  noStoredParts: string;
  noStoredPartsWithSublocations: string;
} & StockTakeCopy;

type LocationFormErrors = Partial<
  Record<"name" | "parentId" | "submit" | "delete", string>
>;

export function LocationsClient({
  canReadEquipment,
  canReadInventory,
  canWriteInventory,
  canWriteLocations,
  copy,
  initialLocations,
  initialSelectedLocationId,
  isDatabaseAvailable,
  workspaceSlug
}: {
  canReadEquipment: boolean;
  canReadInventory: boolean;
  /** Whether the stock-take of a location is offered (#417). */
  canWriteInventory: boolean;
  canWriteLocations: boolean;
  copy: Copy;
  initialLocations: StorageLocationListItem[];
  initialSelectedLocationId: string | null;
  isDatabaseAvailable: boolean;
  workspaceSlug: string;
}) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const generatorDialogRef = useRef<HTMLDialogElement>(null);
  const [generatorFormKey, setGeneratorFormKey] = useState(0);
  const nextToastIdRef = useRef(0);
  const [toastMessages, setToastMessages] = useState<ToastMessage[]>([]);
  const filterBarRef = useRef<FilterBarHandle>(null);
  const [formKey, setFormKey] = useState(0);
  const [locations, setLocations] = useState(initialLocations);
  const [editingLocation, setEditingLocation] = useState<StorageLocationListItem | null>(
    null
  );
  const [isCreateMode, setIsCreateMode] = useState(false);
  const [createParentId, setCreateParentId] = useState("");
  const [editParentId, setEditParentId] = useState("");
  const [locationPendingDelete, setLocationPendingDelete] =
    useState<StorageLocationListItem | null>(null);
  const [errors, setErrors] = useState<LocationFormErrors>({});
  const [expandedLocationIds, setExpandedLocationIds] = useState<Set<string>>(() =>
    getAncestorIds(initialLocations, initialSelectedLocationId)
  );
  const canOpenLocations = isDatabaseAvailable && (canReadInventory || canReadEquipment);
  const [selectedLocationId, setSelectedLocationId] = useState<string | null>(
    canOpenLocations ? initialSelectedLocationId : null
  );
  const selectedLocation = selectedLocationId
    ? (locations.find((location) => location.id === selectedLocationId) ?? null)
    : null;
  // One choice for both tabs of the preview: the parts and the equipment are of the same places.
  const [includeSublocations, setIncludeSublocations] = useState(false);
  const stockQuery = useLocationStock(
    workspaceSlug,
    canReadInventory ? (selectedLocation?.id ?? null) : null,
    includeSublocations
  );
  const equipmentQuery = useEquipmentAtLocation(
    workspaceSlug,
    canReadEquipment ? (selectedLocation?.id ?? null) : null,
    includeSublocations
  );
  const canStockTake =
    canWriteInventory && selectedLocation !== null && selectedLocation.isAssignable && !selectedLocation.isArchived;
  const [isStockTakeOpen, setIsStockTakeOpen] = useState(false);
  const listRef = useRef<HTMLDivElement>(null);
  const getLocationElement = useCallback(
    (id: string) => getLocationButtons(listRef.current).find((button) => button.dataset.locationId === id),
    []
  );
  const showOnMove = useOpenRecord(selectedLocation?.id ?? null, getLocationElement);

  function openLocationDetails(location: StorageLocationListItem) {
    setSelectedLocationId(location.id);
    writeSelectedRecordParam("selectedLocationId", location.id);
  }

  function closeLocationDetails() {
    setSelectedLocationId(null);
    writeSelectedRecordParam("selectedLocationId", null);
  }

  // The arrow keys go from name to name, as they go from row to row in the other lists.
  function handleListKeyDown(event: ReactKeyboardEvent<HTMLDivElement>) {
    const buttons = getLocationButtons(listRef.current);
    const current = buttons.findIndex((button) => button === event.target);
    if (current < 0) return;

    const nextIndex = nextRowIndex(event.key, current, buttons.length);
    if (nextIndex === null) return;

    event.preventDefault();
    const nextButton = buttons[nextIndex];
    const nextLocation = locations.find((location) => location.id === nextButton?.dataset.locationId);
    if (!nextButton || !nextLocation) return;
    nextButton.focus();
    showOnMove(nextLocation.id, () => openLocationDetails(nextLocation));
  }

  const createMutation = useMutation({
    mutationFn: createLocationForWorkspace,
    onSuccess: (result) => {
      if (!result.ok) {
        setErrors(getLocationFormErrors(copy, result.error));
        return;
      }
      setLocations([...locations, result.data]);
      closeForm();
    }
  });

  const updateMutation = useMutation({
    mutationFn: updateLocationForWorkspace,
    onSuccess: (result) => {
      if (!result.ok) {
        setErrors(getLocationFormErrors(copy, result.error));
        return;
      }
      setLocations(
        locations.map((location) =>
          location.id === result.data.id ? result.data : location
        )
      );
      closeForm();
    }
  });

  const deleteMutation = useMutation({
    mutationFn: deleteLocationForWorkspace,
    onSuccess: (result, variables) => {
      if (!result.ok) {
        setErrors(getLocationFormErrors(copy, result.error));
        return;
      }
      setLocations((prev) =>
        prev.filter((location) => location.id !== variables.locationId)
      );
      if (variables.locationId === selectedLocationId) {
        closeLocationDetails();
      }
      setLocationPendingDelete(null);
      setErrors({});
    }
  });

  const locationTree = useMemo(() => buildTree(locations), [locations]);
  const parentPickerLocations = useMemo(
    () => locations.filter((l) => !editingLocation || l.id !== editingLocation.id),
    [locations, editingLocation]
  );

  // --- Search filter ---

  const locationFilterDefs = useMemo<FilterDefinition[]>(
    () => [
      {
        id: "search",
        label: copy.searchLocations,
        type: "text",
        urlParam: "q",
        debounceMs: 300,
        isRemembered: false,
        alwaysVisible: true
      },
      {
        id: "archived",
        label: copy.filterArchived,
        type: "boolean",
        urlParam: "archived",
        defaultVisible: true
      },
      {
        id: "parentId",
        label: copy.filterParentLocation,
        type: "tree",
        urlParam: "parent",
        defaultVisible: true,
        isKnownValue: (value) =>
          value === TREE_SELECT_NONE_ID ||
          (isDatabaseAvailable ? locations.some((location) => location.id === value) : undefined),
        renderControl: ({ value, onChange, disabled }) => (
          <div className="grid gap-1.5">
            <span className="text-sm font-medium text-[var(--color-text-secondary)]">{copy.filterParentLocation}</span>
            <LocationTreeSelect
              buttonClassName={compactLocationSelectButtonClassName}
              locations={locations}
              locationTree={locationTree}
              copy={{
                chooseLocation: copy.filterParentLocation,
                searchLocations: copy.searchLocations,
                noMatchingLocations: copy.noMatchingLocations,
                expandLocation: copy.expandLocation,
                collapseLocation: copy.collapseLocation
              }}
              name="parentId-filter"
              selectedId={value || ""}
              onSelectedIdChange={onChange}
              noneOptionLabel={copy.rootLocation}
              emptyLabel={copy.anyParentLocation}
              clearable={Boolean(value)}
              onClear={() => onChange("")}
              className="w-48"
              disabled={disabled}
            />
          </div>
        )
      }
    ],
    [
      copy.searchLocations,
      copy.filterArchived,
      copy.filterParentLocation,
      copy.anyParentLocation,
      copy.noMatchingLocations,
      copy.expandLocation,
      copy.collapseLocation,
      copy.rootLocation,
      isDatabaseAvailable,
      locations,
      locationTree
    ]
  );

  const { filterValues, areFiltersLoaded, setFilterValue, clearFilterValues, hasActiveFilters } =
    useFilterUrlState(locationFilterDefs, "locations");

  const { filterVisibility, filterOrder, configurableFilters, setFilterVisible, setFilterOrder } =
    useListFilterConfiguration({
      storageKey: `oso:filter-config:locations:${workspaceSlug}`,
      filters: locationFilterDefs
    });

  const searchQuery = filterValues.search ?? "";

  const filteredLocations = useMemo(() => {
    const hasAnyFilter =
      Boolean(searchQuery.trim()) ||
      Boolean(filterValues.archived) ||
      Boolean(filterValues.parentId);
    if (!hasAnyFilter) return null;
    let result = locations;
    if (searchQuery.trim()) {
      const q = searchQuery.trim().toLowerCase();
      result = result.filter((l) => l.name.toLowerCase().includes(q));
    }
    if (filterValues.archived === "true") result = result.filter((l) => l.isArchived);
    else if (filterValues.archived === "false") result = result.filter((l) => !l.isArchived);
    if (filterValues.parentId === TREE_SELECT_NONE_ID)
      result = result.filter((l) => l.parentId === null);
    else if (filterValues.parentId)
      result = result.filter((l) => l.parentId === filterValues.parentId);
    return result;
  }, [locations, searchQuery, filterValues.archived, filterValues.parentId]);
  const parentPickerTree = useMemo(() => buildTree(parentPickerLocations), [parentPickerLocations]);

  function openCreateForm(parentId = "") {
    setEditingLocation(null);
    setIsCreateMode(true);
    setCreateParentId(parentId);
    setErrors({});
    setFormKey((current) => current + 1);
    window.requestAnimationFrame(() => openDialog(dialogRef.current));
  }

  function openGenerator() {
    setGeneratorFormKey((current) => current + 1);
    window.requestAnimationFrame(() => openDialog(generatorDialogRef.current));
  }

  function handleGenerated(result: {
    parentId: string | null;
    created: StorageLocationListItem[];
    reusedCount: number;
  }) {
    closeDialog(generatorDialogRef.current);
    const nextLocations = [...locations, ...result.created];
    setLocations(nextLocations);
    // Reveal the new branch: the parent and its ancestors open, the generated levels stay folded.
    if (result.parentId) {
      setExpandedLocationIds(
        new Set([
          ...expandedLocationIds,
          ...getAncestorIds(nextLocations, result.parentId),
          result.parentId
        ])
      );
    }
    const template =
      result.reusedCount > 0 ? copy.generatedWithReusedToast : copy.generatedToast;
    const id = getNextToastId(nextToastIdRef);
    setToastMessages((current) => [
      ...current,
      {
        id,
        message: template
          .replace("{created}", result.created.length.toLocaleString("en"))
          .replace("{reused}", result.reusedCount.toLocaleString("en"))
      }
    ]);
  }

  function openEditForm(location: StorageLocationListItem) {
    setEditingLocation(location);
    setIsCreateMode(false);
    setEditParentId(location.parentId ?? "");
    setErrors({});
    setFormKey((current) => current + 1);
    window.requestAnimationFrame(() => openDialog(dialogRef.current));
  }

  function closeForm() {
    closeDialog(dialogRef.current);
    setErrors({});
    setEditingLocation(null);
    setIsCreateMode(false);
    setCreateParentId("");
    setEditParentId("");
  }

  function submit(formData: FormData) {
    const name = getFormString(formData, "name");
    const parentId = getFormString(formData, "parentId") || null;
    const isArchived = formData.get("isArchived") === "true";
    const isAssignable = getFormString(formData, "type") !== "organizational";

    if (!name) {
      setErrors({ name: copy.invalidInput });
      return;
    }

    if (isCreateMode) {
      createMutation.mutate({
        workspaceSlug,
        name,
        parentId,
        isAssignable
      });
      return;
    }

    if (!editingLocation) {
      return;
    }

    updateMutation.mutate({
      workspaceSlug,
      locationId: editingLocation.id,
      name,
      parentId,
      isAssignable,
      isArchived
    });
  }

  return (
    <section className="flex min-h-0 flex-1 flex-col">
      <div className="mb-3 flex items-end gap-3">
        <div className="min-w-0 flex-1">
          <FilterBar
            ref={filterBarRef}
            configurableFilters={configurableFilters}
            disabled={false}
            filterOrder={filterOrder}
            filterValues={filterValues}
            filterVisibility={filterVisibility}
            filters={locationFilterDefs}
            onFilterChange={setFilterValue}
            setFilterOrder={setFilterOrder}
            setFilterVisible={setFilterVisible}
          />
        </div>
        <div className="flex shrink-0 items-center gap-2">
          <button
            className="min-h-9 text-sm font-medium text-[var(--color-text-muted)] transition hover:text-[var(--color-text-primary)] focus:outline-none focus:ring-2 focus:ring-[var(--color-ring)] focus:ring-offset-2"
            type="button"
            onClick={() => filterBarRef.current?.openConfigure()}
          >
            Configure filters
          </button>
          {hasActiveFilters ? (
            <button
              className="min-h-9 text-sm font-medium text-[var(--color-accent)] hover:underline focus:outline-none focus:ring-2 focus:ring-[var(--color-ring)] focus:ring-offset-2"
              type="button"
              onClick={clearFilterValues}
            >
              Clear filters
            </button>
          ) : null}
          <button
            className="inline-flex min-h-10 items-center rounded-md border border-[var(--color-border-strong)] bg-[var(--color-bg-elevated)] px-4 text-sm font-medium text-[var(--color-text-secondary)] transition hover:border-[var(--color-border-hover)] hover:bg-[var(--color-bg-hover)] focus:outline-none focus:ring-2 focus:ring-[var(--color-ring-strong)] focus:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-60"
            type="button"
            disabled={!isDatabaseAvailable || !canWriteLocations}
            onClick={openGenerator}
          >
            {copy.generateLocations}
          </button>
          <button
            className="inline-flex min-h-10 items-center rounded-md bg-[var(--color-accent)] px-4 text-sm font-semibold text-white transition hover:brightness-95 disabled:cursor-not-allowed disabled:opacity-60"
            type="button"
            disabled={!isDatabaseAvailable || !canWriteLocations}
            onClick={() => openCreateForm()}
          >
            {copy.addLocation}
          </button>
        </div>
      </div>
      <ListWithDetails>
        <ListSection>
          <div ref={listRef} className="min-h-0 flex-1 overflow-auto rounded-lg" onKeyDown={handleListKeyDown}>
            {/* Not every location for a moment, before it is known what narrows them. */}
            {!areFiltersLoaded ? null : locations.length === 0 ? (
              <p className="px-4 py-6 text-sm text-[var(--color-text-secondary)]">{copy.noLocations}</p>
            ) : filteredLocations !== null ? (
              <div className="p-4">
                {filteredLocations.length === 0 ? (
                  <NoMatchesState onClearFilters={clearFilterValues} />
                ) : (
                  <TreeList
                    expandedIds={expandedLocationIds}
                    getToggleLabel={getLocationToggleLabel(copy)}
                    items={filteredLocations.map((location) => ({ ...location, children: [] }))}
                    onToggleExpanded={() => undefined}
                    renderRow={(location, context) => (
                      <LocationRow
                        canOpen={canOpenLocations}
                        canWriteLocations={canWriteLocations}
                        context={context}
                        copy={copy}
                        isDatabaseAvailable={isDatabaseAvailable}
                        location={location}
                        onAddChild={(parentId) => openCreateForm(parentId)}
                        onDelete={(locationToDelete) => {
                          setErrors({});
                          setLocationPendingDelete(locationToDelete);
                        }}
                        onEdit={openEditForm}
                        onOpen={openLocationDetails}
                        selectedLocationId={selectedLocationId}
                      />
                    )}
                  />
                )}
              </div>
            ) : (
              <div className="p-4">
                <div className="mb-4 flex flex-wrap items-center gap-x-4 gap-y-2 text-xs text-[var(--color-text-muted)]">
                  <span className="inline-flex items-center gap-2">
                    <span className="h-3 w-3 rounded-sm border border-[var(--color-border-hover)] bg-[var(--color-bg-elevated)]" />
                    {copy.assignable}
                  </span>
                  <span className="inline-flex items-center gap-2">
                    <span className="h-3 w-3 rounded-sm border border-[var(--color-border-strong)] bg-[var(--color-bg-muted)]" />
                    {copy.organizational}
                  </span>
                </div>
                <TreeList
                  expandedIds={expandedLocationIds}
                  getToggleLabel={getLocationToggleLabel(copy)}
                  items={locationTree}
                  onToggleExpanded={(locationId) =>
                    setExpandedLocationIds((currentIds) => toggleExpandedId(currentIds, locationId))
                  }
                  renderRow={(location, context) => (
                    <LocationRow
                      canOpen={canOpenLocations}
                      canWriteLocations={canWriteLocations}
                      context={context}
                      copy={copy}
                      isDatabaseAvailable={isDatabaseAvailable}
                      location={location}
                      onAddChild={(parentId) => openCreateForm(parentId)}
                      onDelete={(locationToDelete) => {
                        setErrors({});
                        setLocationPendingDelete(locationToDelete);
                      }}
                      onEdit={openEditForm}
                      onOpen={openLocationDetails}
                      selectedLocationId={selectedLocationId}
                    />
                  )}
                />
              </div>
            )}
          </div>
        </ListSection>
        {selectedLocation ? (
          <DetailPanel
            closeLabel={copy.close}
            actions={[
              {
                label: copy.addChild,
                disabled: !isDatabaseAvailable || !canWriteLocations,
                onSelect: () => openCreateForm(selectedLocation.id)
              },
              ...(canStockTake
                ? [{ label: copy.stockTake, onSelect: () => setIsStockTakeOpen(true) }]
                : [])
            ]}
            listKey="locations"
            mainAction={{
              label: copy.edit,
              disabled: !isDatabaseAvailable || !canWriteLocations,
              onSelect: () => openEditForm(selectedLocation)
            }}
            menuActions={[
              {
                icon: "delete",
                label: copy.delete,
                destructive: true,
                disabled: !isDatabaseAvailable || !canWriteLocations,
                onSelect: () => {
                  setErrors({});
                  setLocationPendingDelete(selectedLocation);
                }
              }
            ]}
            state={
              selectedLocation.isArchived ? (
                <span className="rounded border border-[var(--color-border-strong)] bg-[var(--color-bg-subtle)] px-1.5 py-0.5 text-xs font-medium text-[var(--color-text-secondary)]">
                  {copy.archived}
                </span>
              ) : null
            }
            tabs={[
              ...(canReadInventory
                ? [
                    {
                      id: "stock",
                      label: copy.storedParts,
                      count: stockQuery.isError ? undefined : stockQuery.data?.length,
                      content: (
                        <>
                          <IncludeSublocations
                            checked={includeSublocations}
                            label={copy.includeSublocations}
                            onChange={setIncludeSublocations}
                          />
                          <LocationStock copy={copy} includeSublocations={includeSublocations} stock={stockQuery} />
                        </>
                      )
                    }
                  ]
                : []),
              ...(canReadEquipment
                ? [
                    {
                      id: "equipment",
                      label: equipmentCopy.atLocation.tab,
                      count: equipmentQuery.isError ? undefined : equipmentQuery.data?.length,
                      content: (
                        <>
                          <IncludeSublocations
                            checked={includeSublocations}
                            label={copy.includeSublocations}
                            onChange={setIncludeSublocations}
                          />
                          <LocationEquipment equipment={equipmentQuery} includeSublocations={includeSublocations} />
                        </>
                      )
                    }
                  ]
                : [])
            ]}
            title={selectedLocation.name}
            workspaceSlug={workspaceSlug}
            onClose={closeLocationDetails}
          />
        ) : null}
        {selectedLocation && canStockTake && isStockTakeOpen ? (
          <LocationStockTakeDialog
            copy={copy}
            locationId={selectedLocation.id}
            locationName={selectedLocation.name}
            open={isStockTakeOpen}
            onClose={() => setIsStockTakeOpen(false)}
            onPosted={(message) =>
              setToastMessages((current) => [
                ...current,
                { id: getNextToastId(nextToastIdRef), message }
              ])
            }
            workspaceSlug={workspaceSlug}
          />
        ) : null}
      </ListWithDetails>
      {errors.delete ? (
        <div className="mt-3">
          <ErrorBubble align="start">{errors.delete}</ErrorBubble>
        </div>
      ) : null}

      <DialogShell
        ref={dialogRef}
        closeLabel={copy.close}
        title={isCreateMode ? copy.newLocationTitle : copy.editLocationTitle}
        titleId="location-dialog-title"
        widthClassName="w-[min(34rem,calc(100vw-3rem))]"
        onClose={closeForm}
      >
        {isCreateMode || editingLocation ? (
          <form
            key={formKey}
            onSubmit={submitForm(submit)}
            className="flex min-h-0 flex-1 flex-col overflow-hidden"
          >
            <DialogBody className="grid gap-4">
              <label className="grid gap-2 text-sm font-medium text-[var(--color-text-secondary)]">
                <LabelWithError htmlFor="location-name" error={errors.name}>
                  {copy.name}
                </LabelWithError>
                <input
                  id="location-name"
                  name="name"
                  defaultValue={editingLocation?.name ?? ""}
                  className={getFieldInputClassName(
                    "min-h-10 rounded-md border border-[var(--color-border-strong)] bg-[var(--color-bg-elevated)] px-3 py-1.5 text-sm text-[var(--color-text-primary)] outline-none",
                    Boolean(errors.name)
                  )}
                />
              </label>
              <div className="grid gap-2 text-sm font-medium text-[var(--color-text-secondary)]">
                <span>{copy.parentLocation}</span>
                <input
                  name="parentId"
                  type="hidden"
                  value={isCreateMode ? createParentId : editParentId}
                />
                <LocationTreeSelect
                  locations={parentPickerLocations}
                  locationTree={parentPickerTree}
                  copy={{
                    chooseLocation: copy.chooseParentLocation,
                    searchLocations: copy.searchLocations,
                    noMatchingLocations: copy.noMatchingLocations,
                    expandLocation: copy.expandLocation,
                    collapseLocation: copy.collapseLocation
                  } satisfies LocationTreeSelectCopy}
                  name="parentId-picker"
                  selectedId={isCreateMode ? createParentId : editParentId}
                  onSelectedIdChange={(id) =>
                    isCreateMode ? setCreateParentId(id) : setEditParentId(id)
                  }
                  emptyLabel={copy.rootLocation}
                  clearable={true}
                  onClear={() =>
                    isCreateMode ? setCreateParentId("") : setEditParentId("")
                  }
                  className="w-full"
                />
              </div>
              <fieldset className="grid gap-2">
                <legend className="text-sm font-medium text-[var(--color-text-secondary)]">
                  {copy.type}
                </legend>
                <div className="grid grid-cols-2 gap-2">
                  <label className="relative">
                    <input
                      className="peer sr-only"
                      defaultChecked={!(editingLocation?.isAssignable ?? true)}
                      disabled={!isDatabaseAvailable}
                      name="type"
                      type="radio"
                      value="organizational"
                    />
                    <span className="grid min-h-11 cursor-pointer place-items-center rounded-md border border-[var(--color-border-strong)] bg-[var(--color-bg-elevated)] px-3 py-2 text-sm font-medium text-[var(--color-text-secondary)] transition peer-checked:border-[var(--color-border-hover)] peer-checked:bg-[var(--color-bg-muted)] peer-focus:ring-2 peer-focus:ring-[var(--color-ring)] peer-disabled:cursor-not-allowed peer-disabled:bg-[var(--color-bg-subtle)] peer-disabled:text-[var(--color-text-placeholder)]">
                      {copy.organizational}
                    </span>
                  </label>
                  <label className="relative">
                    <input
                      className="peer sr-only"
                      defaultChecked={editingLocation?.isAssignable ?? true}
                      disabled={!isDatabaseAvailable}
                      name="type"
                      type="radio"
                      value="assignable"
                    />
                    <span className="grid min-h-10 cursor-pointer place-items-center rounded-md border border-[var(--color-border-strong)] bg-[var(--color-bg-elevated)] px-3 py-1.5 text-sm font-medium text-[var(--color-text-secondary)] transition peer-checked:border-[var(--color-accent-border)] peer-checked:bg-[var(--color-accent-soft)] peer-focus:ring-2 peer-focus:ring-[var(--color-action-focus)] peer-disabled:cursor-not-allowed peer-disabled:bg-[var(--color-bg-subtle)] peer-disabled:text-[var(--color-text-placeholder)]">
                      {copy.assignable}
                    </span>
                  </label>
                </div>
              </fieldset>
              {!isCreateMode ? (
                <label className="inline-flex items-center gap-2 text-sm text-[var(--color-text-primary)]">
                  <input
                    type="checkbox"
                    name="isArchived"
                    value="true"
                    defaultChecked={editingLocation?.isArchived ?? false}
                  />
                  {copy.archived}
                </label>
              ) : null}
            </DialogBody>
            <DialogActions
              actionLabel={isCreateMode ? copy.createLocation : copy.saveChanges}
              disabled={createMutation.isPending || updateMutation.isPending}
            />
            {errors.submit ? <ErrorBubble>{errors.submit}</ErrorBubble> : null}
          </form>
        ) : null}
      </DialogShell>

      <LocationGeneratorDialog
        ref={generatorDialogRef}
        copy={copy.generator}
        formKey={generatorFormKey}
        locations={locations}
        locationTree={locationTree}
        workspaceSlug={workspaceSlug}
        onGenerated={handleGenerated}
      />

      <ToastNotice
        messages={toastMessages}
        onDismiss={(id) => setToastMessages((current) => current.filter((toast) => toast.id !== id))}
      />

      <DeleteConfirmationDialog
        body={copy.deleteConfirmationBody}
        cancelLabel={copy.cancelDelete}
        closeLabel={copy.close}
        confirmLabel={copy.confirmDelete}
        deleteLabel={copy.delete}
        isPending={deleteMutation.isPending}
        itemName={locationPendingDelete?.name ?? ""}
        open={Boolean(locationPendingDelete)}
        onCancel={() => setLocationPendingDelete(null)}
        onConfirm={() => {
          if (!locationPendingDelete) {
            return;
          }
          deleteMutation.mutate({
            workspaceSlug,
            locationId: locationPendingDelete.id
          });
        }}
      />
    </section>
  );
}

function getLocationFormErrors(copy: Copy, error: string): LocationFormErrors {
  if (error === "duplicate-location-name") {
    return { name: copy.duplicateLocationName };
  }
  if (error === "location-in-use") {
    return { delete: copy.locationInUse };
  }
  if (error === "location-has-children") {
    return { delete: copy.locationHasChildren };
  }
  if (error === "location-has-stock") {
    return { submit: copy.locationHasStock };
  }
  if (error === "location-has-equipment") {
    return { submit: copy.locationHasEquipment, delete: copy.locationHasEquipment };
  }
  if (error === "location-used-by-active-build") {
    return { submit: copy.locationUsedByActiveBuild };
  }
  return { submit: copy.invalidInput };
}

function getLocationToggleLabel(
  copy: Copy
): (location: LocationTreeItem, isExpanded: boolean) => TreeListToggleLabel {
  return (location, isExpanded) => {
    const label = isExpanded ? copy.collapseLocation : copy.expandLocation;
    return { label, title: `${label} ${location.name}` };
  };
}

function LocationRow({
  canOpen,
  canWriteLocations,
  context,
  copy,
  isDatabaseAvailable,
  location,
  onAddChild,
  onDelete,
  onEdit,
  onOpen,
  selectedLocationId
}: {
  canOpen: boolean;
  canWriteLocations: boolean;
  context: TreeListRowContext;
  copy: Copy;
  isDatabaseAvailable: boolean;
  location: LocationTreeItem;
  onAddChild: (parentId: string) => void;
  onDelete: (location: StorageLocationListItem) => void;
  onEdit: (location: StorageLocationListItem) => void;
  onOpen: (location: StorageLocationListItem) => void;
  selectedLocationId: string | null;
}) {
  const isSelected = location.id === selectedLocationId;

  return (
    <TreeListRow
      aria-current={isSelected ? "true" : undefined}
      className={getTreeListRowToneClassName({
        isAssignable: location.isAssignable,
        isInteractive: canOpen,
        isSelected
      })}
      context={context}
      onClick={canOpen ? () => onOpen(location) : undefined}
      actions={
        <TreeListRowActions
          addChildLabel={copy.addChild}
          deleteLabel={copy.delete}
          disabled={!isDatabaseAvailable || !canWriteLocations}
          editLabel={copy.edit}
          onAddChild={() => onAddChild(location.id)}
          onDelete={() => onDelete(location)}
          onEdit={() => onEdit(location)}
        />
      }
    >
      {canOpen ? (
        // Its click bubbles to the row, which opens the location; the button adds keyboard access.
        <button
          className="block max-w-full scroll-my-3 truncate rounded text-left text-sm font-medium focus:outline-none focus:ring-2 focus:ring-[var(--color-ring-strong)] focus:ring-offset-2"
          data-location-id={location.id}
          type="button"
        >
          {location.name}
        </button>
      ) : (
        <p className="truncate text-sm font-medium">{location.name}</p>
      )}
      {location.isArchived ? (
        <p className="text-xs text-[var(--color-text-muted)]">{copy.archived}</p>
      ) : null}
    </TreeListRow>
  );
}

function getLocationButtons(list: HTMLElement | null): HTMLElement[] {
  return Array.from(list?.querySelectorAll<HTMLElement>("[data-location-id]") ?? []);
}

function getFormString(formData: FormData, name: string) {
  const value = formData.get(name);
  return typeof value === "string" ? value.trim() : "";
}

function getAncestorIds(
  locations: StorageLocationListItem[],
  locationId: string | null
): Set<string> {
  const parentIdById = new Map(locations.map((location) => [location.id, location.parentId]));
  const ancestorIds = new Set<string>();
  let parentId = locationId ? parentIdById.get(locationId) : null;
  while (parentId && !ancestorIds.has(parentId)) {
    ancestorIds.add(parentId);
    parentId = parentIdById.get(parentId);
  }
  return ancestorIds;
}

/** What is in a location; nothing is read while `locationId` is null. */
function useLocationStock(workspaceSlug: string, locationId: string | null, includeSublocations: boolean) {
  return useQuery({
    queryKey: ["location-stock", workspaceSlug, locationId, includeSublocations],
    queryFn: async () => {
      const result = await getLocationStockForWorkspace({
        workspaceSlug,
        locationId: locationId!,
        includeSublocations
      });
      if (!result.ok) throw new Error(result.error);
      return result.data;
    },
    enabled: locationId !== null
  });
}

function IncludeSublocations({
  checked,
  label,
  onChange
}: {
  checked: boolean;
  label: string;
  onChange: (checked: boolean) => void;
}) {
  return (
    <DetailTableBar>
      <label className="inline-flex items-center gap-2 text-sm text-[var(--color-text-secondary)]">
        <input checked={checked} type="checkbox" onChange={(event) => onChange(event.target.checked)} />
        {label}
      </label>
    </DetailTableBar>
  );
}

function LocationStock({
  copy,
  includeSublocations,
  stock
}: {
  copy: Copy;
  includeSublocations: boolean;
  stock: Loaded<LocationStockItem[]>;
}) {
  const columns: InnerListColumn<LocationStockItem>[] = [
    {
      id: "part",
      label: copy.part,
      grows: true,
      defaultWidth: 180,
      sortBy: (row) => row.catalogNumber,
      cell: (row) => (
        <>
          <div className="font-medium text-[var(--color-text-primary)]">
            <PartLink partId={row.partId} name={row.catalogNumber} />
          </div>
          <div className="text-xs text-[var(--color-text-muted)]">{row.manufacturerName}</div>
          {row.description ? <div className="text-xs">{row.description}</div> : null}
        </>
      )
    },
    {
      id: "location",
      label: copy.location,
      defaultWidth: 160,
      // Without the sublocations every row is of the location itself.
      isAbsent: !includeSublocations,
      sortBy: (row) => row.locationPath,
      cell: (row) => row.locationPath
    },
    {
      id: "stock",
      label: copy.stock,
      align: "right",
      defaultWidth: 90,
      cellClassName: "font-semibold text-[var(--color-text-primary)]",
      sortBy: (row) => sortableNumber(row.quantity),
      cell: (row) => (
        <>
          {row.quantity}
          {formatConditionSplit(row.conditions) ? (
            <div className="text-xs font-normal text-[var(--color-text-secondary)]">
              {formatConditionSplit(row.conditions)}
            </div>
          ) : null}
        </>
      )
    },
    {
      id: "available",
      label: copy.available,
      align: "right",
      defaultWidth: 90,
      cellClassName: "font-semibold text-[var(--color-text-primary)]",
      sortBy: (row) => sortableNumber(row.availableQuantity),
      cell: (row) => row.availableQuantity
    }
  ];

  if (stock.isError) return <DetailMessage>{copy.loadStockError}</DetailMessage>;
  if (!stock.data) return <DetailMessage>{copy.loadingStock}</DetailMessage>;
  if (stock.data.length === 0) {
    return (
      <DetailMessage>{includeSublocations ? copy.noStoredPartsWithSublocations : copy.noStoredParts}</DetailMessage>
    );
  }

  return (
    <InnerList
      alignTop
      columns={columns}
      getRowKey={(row) => `${row.partId}:${row.locationId}`}
      label={copy.storedParts}
      listKey="location-stock"
      rows={stock.data}
    />
  );
}
