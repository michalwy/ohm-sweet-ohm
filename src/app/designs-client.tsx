"use client";

import { useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { Tooltip } from "@/app/floating";
import { RowActionsMenu } from "@/app/row-actions-menu";
import { FilterBar } from "@/app/list-filter-bar";
import type { FilterBarHandle } from "@/app/list-filter-bar";
import type { FilterDefinition } from "@/app/list-filter-config";
import { useListFilterConfiguration } from "@/app/list-filter-config";
import { useFilterUrlState } from "@/app/use-filter-url-state";
import { NoMatchesState } from "@/app/no-matches-state";
import {
  createColumnHelper,
  getCoreRowModel,
  useReactTable
} from "@tanstack/react-table";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import {
  addRevisionToDesignAction,
  deleteDesignAction,
  getDesignDetailAction
} from "@/server/designs/designActions";
import { getDesignProductionBuildsForWorkspace } from "@/server/builds/buildActions";
import type { DesignRevisionSummary, DesignSummary } from "@/server/designs/designs";
import { getBomLineItemsAction } from "@/server/designs/bomActions";
import type { DesignVariantSummary } from "@/server/designs/designVariants";
import type { ListPage } from "@/server/pagination";
import { getAttributeDictionaryForWorkspace } from "@/server/parts/attributeActions";
import {
  closeDialog,
  DeleteConfirmationDialog,
  DialogActions,
  DialogBody,
  DialogShell,
  openDialog
} from "@/app/dialog-shell";
import { getNextToastId, ToastNotice, type ToastMessage } from "@/app/toast-notice";
import { EmptyCell, OneLineCell } from "@/app/list-table-cell";
import {
  useListTableConfiguration,
  type ListColumnDefinition
} from "@/app/list-table-config";
import { ListPageToolbar } from "@/app/list-page-toolbar";
import { ListTable } from "@/app/list-table";
import { useDesignsQuery } from "@/app/use-designs-query";
import { getDesignDetailTabs, getShownRevision } from "@/app/design-detail-tabs";
import { DetailPanel, ListSection, ListWithDetails } from "@/app/detail-panel";
import { writeSelectedRecordParam } from "@/app/selected-record-url";
import type { BomLineMatchesCopy } from "@/app/bom-line-matches";
import { BomDialog, type BomDialogCopy } from "@/app/bom-dialog";
import type { FormulaCopy } from "@/app/bom-problems";
import { DesignDialog, type DesignDialogCopy } from "@/app/design-dialog";
import { DesignVariantDialog, type DesignVariantDialogCopy } from "@/app/design-variant-dialog";
import { NewBuildDialog } from "@/app/new-build-dialog";
import type { PartLifecycleCopy } from "@/app/part-lifecycle-badge";
import { DateDisplay } from "@/app/date-display";
import { isErrorCode } from "@/app/page-renewal";
import { typedFromShown } from "@/lib/designParameterValues";
import type { NewBuildStart } from "@/lib/newBuildForm";

type Copy = PartLifecycleCopy & FormulaCopy & BomLineMatchesCopy & {
  design: DesignDialogCopy;
  variant: DesignVariantDialogCopy;
  /** The words of the BOM's dialog. */
  bom: BomDialogCopy;
  bomSavedToast: string;
  createBuild: string;
  editBom: string;
  editDesign: string;
  editRevision: string;
  configureList: string;
  visibleColumns: string;
  newDesign: string;
  name: string;
  description: string;
  outputPart: string;
  revisions: string;
  latestRevision: string;
  createdAt: string;
  actions: string;
  edit: string;
  delete: string;
  close: string;
  cancel: string;
  cancelDelete: string;
  confirmDelete: string;
  deleteConfirmationBody: string;
  noDesigns: string;
  noDesignsBody: string;
  loadingDesigns: string;
  loadingMoreDesigns: string;
  loadError: string;
  nameRequired: string;
  catalogNumberRequired: string;
  catalogNumberTaken: string;
  outputPartHasStock: string;
  outputPartHasInventoryHistory: string;
  notFound: string;
  permissionDenied: string;
  requestFailed: string;
  createdToast: string;
  updatedToast: string;
  deletedToast: string;
  invalidInput: string;
  loadingDetails: string;
  bomTab: string;
  detailsTab: string;
  revisionsTab: string;
  revisionHint: string;
  buildsTab: string;
  noProductionBuilds: string;
  shortageTab: string;
  parameters: string;
  variantsTab: string;
  addVariant: string;
  variantValues: string;
  variantPart: string;
  variantStock: string;
  /** `{part}` is filled in. */
  variantAddedToast: string;
  variantExistsToast: string;
  linesAtDefaults: string;
  revisionNumber: string;
  revisionNotes: string;
  addRevision: string;
  addRevisionTitle: string;
  notesPlaceholder: string;
  addRevisionConfirm: string;
  noRevisions: string;
  noLineItems: string;
  lineItemDesignators: string;
  lineItemQuantity: string;
  lineItemSpec: string;
  lineItemMatches: string;
  pinnedLabel: string;
  pinnedPartArchived: string;
  productionBuildsColBuild: string;
  productionBuildsColState: string;
  productionBuildsColQty: string;
  buildStates: Record<string, string>;
  designCountSummary: string;
  searchDesigns: string;
  filterCreatedAt: string;
};

type DesignsClientProps = {
  /** May create builds and see them. */
  canCreateBuilds: boolean;
  canReadBuilds: boolean;
  canWrite: boolean;
  canWriteShoppingLists: boolean;
  copy: Copy;
  initialPage?: ListPage<DesignSummary>;
  initialSelectedDesignId?: string;
  workspaceSlug: string;
};

const columnHelper = createColumnHelper<DesignSummary>();

function getErrorMsg(copy: Copy, error: string): string {
  switch (error) {
    case "name-required": return copy.nameRequired;
    case "catalog-number-required": return copy.catalogNumberRequired;
    case "catalog-number-taken": return copy.catalogNumberTaken;
    case "output-part-has-stock": return copy.outputPartHasStock;
    case "output-part-has-inventory-history": return copy.outputPartHasInventoryHistory;
    case "design-not-found":
    case "not-found": return copy.notFound;
    case "workspace-permission-denied": return copy.permissionDenied;
    case "database-unavailable": return copy.requestFailed;
    default: return isErrorCode(error) ? copy.invalidInput : copy.requestFailed;
  }
}

export function DesignsClient({
  canCreateBuilds,
  canReadBuilds,
  canWrite,
  canWriteShoppingLists,
  copy,
  initialPage,
  initialSelectedDesignId,
  workspaceSlug
}: DesignsClientProps) {
  const router = useRouter();
  const queryClient = useQueryClient();
  const filterBarRef = useRef<FilterBarHandle>(null);
  const revisionDialogRef = useRef<HTMLDialogElement>(null);
  const nextToastIdRef = useRef(0);

  const [dialogFormKey, setDialogFormKey] = useState(0);
  // The design being edited, or a new one; null while the dialog is closed.
  const [designDialog, setDesignDialog] = useState<{ design: DesignSummary | null } | null>(null);
  // What the New build window is filled in with; null while it is closed.
  const [newBuild, setNewBuild] = useState<NewBuildStart | null>(null);
  const [isAddingVariant, setIsAddingVariant] = useState(false);
  const [selectedDesignId, setSelectedDesignId] = useState<string | null>(
    initialSelectedDesignId ?? null
  );
  const [designPendingDelete, setDesignPendingDelete] = useState<DesignSummary | null>(null);
  const [toastMessages, setToastMessages] = useState<ToastMessage[]>([]);
  const [globalError, setGlobalError] = useState<string | null>(null);

  const [newRevisionNotes, setNewRevisionNotes] = useState("");

  // The revision chosen in the open design, null while none is; the panel then shows the latest.
  const [selectedRevisionId, setSelectedRevisionId] = useState<string | null>(null);
  const [shortageTargetQty, setShortageTargetQty] = useState(1);
  // By symbol, so they are of the open design and go with it, as the quantity does.
  const [shortageValues, setShortageValues] = useState<Record<string, string>>({});
  // The revision whose BOM is being edited.
  const [editingBom, setEditingBom] = useState<{ design: DesignSummary; revision: DesignRevisionSummary } | null>(null);

  function pushToast(message: string) {
    setToastMessages((prev) => [...prev, { id: getNextToastId(nextToastIdRef), message }]);
  }

  // --- Column configuration ---

  const designColumns = useMemo<ListColumnDefinition[]>(
    () => [
      { id: "name", label: copy.name, group: "base", defaultWidth: 240, minWidth: 140, sortable: true },
      { id: "description", label: copy.description, group: "base", defaultWidth: 320, minWidth: 140 },
      { id: "outputPart", label: copy.outputPart, group: "base", defaultWidth: 180, minWidth: 120, sortable: true },
      { id: "revisions", label: copy.revisions, group: "base", defaultWidth: 120, minWidth: 90 },
      { id: "createdAt", label: copy.createdAt, group: "base", defaultWidth: 160, minWidth: 100, sortable: true }
    ],
    [copy]
  );
  const fixedColumnIds = useMemo(() => ["actions"], []);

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
    isLoaded: isConfigLoaded
  } = useListTableConfiguration({
    storageKey: `oso:list-config:designs:${workspaceSlug}`,
    columns: designColumns,
    fixedColumnIds
  });


  // --- Filters ---

  const designFilterDefs = useMemo<FilterDefinition[]>(
    () => [
      {
        id: "search",
        label: copy.searchDesigns,
        type: "text",
        urlParam: "q",
        debounceMs: 300,
        isRemembered: false,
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
    [copy.searchDesigns, copy.filterCreatedAt]
  );

  const { filterValues, settledFilterValues, areFiltersLoaded, setFilterValue, clearFilterValues, hasActiveFilters } =
    useFilterUrlState(designFilterDefs, "designs");

  const { filterVisibility, filterOrder, configurableFilters, setFilterVisible, setFilterOrder } =
    useListFilterConfiguration({
      storageKey: `oso:filter-config:designs:${workspaceSlug}`,
      filters: designFilterDefs
    });

  // --- Data ---

  const { currentDesigns, totalCount, filteredCount, isLoading, isError, isFetchingNextPage, hasNextPage, fetchNextPage } =
    useDesignsQuery({
      workspaceSlug,
      enabled: isConfigLoaded && areFiltersLoaded,
      initialPage,
      sorting,
      searchQuery: settledFilterValues.search || null,
      createdAtFilter: settledFilterValues.createdAt || null
    });

  // --- Detail panel ---

  const designDetailQuery = useQuery({
    queryKey: ["design-detail", workspaceSlug, selectedDesignId],
    queryFn: async () => {
      if (!selectedDesignId) return null;
      const result = await getDesignDetailAction({ workspaceSlug, designId: selectedDesignId });
      if (!result.ok) throw new Error(result.error);
      return result.data;
    },
    enabled: Boolean(selectedDesignId)
  });
  const selectedDesignDetail = designDetailQuery.data;

  // --- BOM line items for the revision shown ---

  const shownRevision = getShownRevision(selectedDesignDetail?.revisions ?? [], selectedRevisionId);
  const shownRevisionId = shownRevision?.id ?? null;

  const bomLineItemsQuery = useQuery({
    queryKey: ["bom-line-items", workspaceSlug, shownRevisionId],
    queryFn: async () => {
      if (!shownRevisionId) return [];
      const result = await getBomLineItemsAction({ workspaceSlug, revisionId: shownRevisionId });
      if (!result.ok) throw new Error(result.error);
      return result.data;
    },
    enabled: Boolean(shownRevisionId)
  });

  // Columns of the parts that match a line (#886).
  const attributesQuery = useQuery({
    queryKey: ["attribute-columns", workspaceSlug],
    queryFn: async () => {
      const result = await getAttributeDictionaryForWorkspace(workspaceSlug);
      if (!result.ok) throw new Error(result.error);
      return result.data.map(({ id, name, type }) => ({ id, name, type }));
    },
    enabled: Boolean(selectedDesignId)
  });

  function handleBomSaved() {
    setEditingBom(null);
    pushToast(copy.bomSavedToast);
    void queryClient.invalidateQueries({ queryKey: ["bom-line-items", workspaceSlug] });
    // The revisions' notes are in the design's detail, and the shortage analysis is made from the lines.
    void queryClient.invalidateQueries({ queryKey: ["design-detail", workspaceSlug] });
    void queryClient.invalidateQueries({ queryKey: ["shortage", workspaceSlug] });
  }

  function handleDesignSaved() {
    pushToast(designDialog?.design ? copy.updatedToast : copy.createdToast);
    setDesignDialog(null);
    void queryClient.invalidateQueries({ queryKey: ["designs", workspaceSlug] });
    void queryClient.invalidateQueries({ queryKey: ["design-detail", workspaceSlug] });
    void queryClient.invalidateQueries({ queryKey: ["parts-list", workspaceSlug] });
    // Both are worked out from the parameters: a formula's fraction leaves only divisible parts.
    void queryClient.invalidateQueries({ queryKey: ["bom-line-items", workspaceSlug] });
    void queryClient.invalidateQueries({ queryKey: ["shortage", workspaceSlug] });
  }

  function handleVariantCreated({ outputPart }: DesignVariantSummary) {
    const isKnown = selectedDesignDetail?.variants.some((variant) => variant.outputPart.id === outputPart.id);
    pushToast((isKnown ? copy.variantExistsToast : copy.variantAddedToast).replace("{part}", () => outputPart.catalogNumber));
    setIsAddingVariant(false);
    void queryClient.invalidateQueries({ queryKey: ["design-detail", workspaceSlug] });
    void queryClient.invalidateQueries({ queryKey: ["parts-list", workspaceSlug] });
  }

  // A design opened by its address may not be on the loaded part of the list; its detail will do.
  const selectedDesign = selectedDesignId
    ? (currentDesigns.find((d) => d.id === selectedDesignId) ?? selectedDesignDetail ?? null)
    : null;

  const designProductionBuildsQuery = useQuery({
    queryKey: ["design-production-builds", workspaceSlug, selectedDesign?.id],
    enabled: Boolean(selectedDesign) && canReadBuilds,
    queryFn: async () => {
      const result = await getDesignProductionBuildsForWorkspace({ workspaceSlug, designId: selectedDesign!.id });
      if (!result.ok) throw new Error(result.error);
      return result.data;
    }
  });

  function resetShortageInput() {
    setShortageTargetQty(1);
    setShortageValues({});
  }

  function openDesignDetails(design: DesignSummary) {
    if (design.id !== selectedDesignId) resetShortageInput();
    setSelectedDesignId(design.id);
    setSelectedRevisionId(null);
    writeSelectedRecordParam("selectedDesignId", design.id);
  }

  function closeDesignDetails() {
    resetShortageInput();
    setSelectedDesignId(null);
    setSelectedRevisionId(null);
    writeSelectedRecordParam("selectedDesignId", null);
  }

  function openRevisionDialog() {
    setNewRevisionNotes("");
    setDialogFormKey((k) => k + 1);
    window.requestAnimationFrame(() => openDialog(revisionDialogRef.current));
  }

  // --- TanStack Table ---

  const columns = useMemo(
    () => [
      columnHelper.accessor("name", {
        header: copy.name,
        size: 240,
        minSize: 140,
        cell: ({ getValue }) => (
          <span className="font-medium text-[var(--color-text-primary)]">{getValue()}</span>
        )
      }),
      columnHelper.accessor("description", {
        header: copy.description,
        size: 320,
        minSize: 140,
        enableSorting: false,
        cell: ({ getValue }) => <OneLineCell value={getValue()} />
      }),
      columnHelper.accessor((row) => row.outputPart.catalogNumber, {
        id: "outputPart",
        header: copy.outputPart,
        size: 180,
        minSize: 120,
        cell: ({ getValue }) => (
          <span className="font-mono text-[var(--color-text-primary)]">{getValue()}</span>
        )
      }),
      columnHelper.accessor("revisionCount", {
        id: "revisions",
        header: copy.revisions,
        size: 120,
        minSize: 90,
        enableSorting: false,
        cell: ({ row }) => {
          const { revisionCount, latestRevisionNumber } = row.original;
          if (revisionCount === 0) return <EmptyCell />;
          return (
            <span className="text-[var(--color-text-secondary)]">
              {revisionCount}{latestRevisionNumber !== null ? ` (v${latestRevisionNumber})` : ""}
            </span>
          );
        }
      }),
      columnHelper.accessor("createdAt", {
        header: copy.createdAt,
        size: 160,
        minSize: 100,
        cell: ({ getValue }) => (
          <DateDisplay value={getValue()} className="text-[var(--color-text-secondary)]" />
        )
      }),
      columnHelper.display({
        id: "actions",
        header: "",
        size: 120,
        minSize: 120,
        maxSize: 120,
        enableResizing: false,
        cell: ({ row }) =>
          canWrite || canCreateBuilds ? (
            <div className="flex justify-end gap-2">
              {canWrite ? (
                <Tooltip label={copy.edit}>
                  <button
                    aria-label={copy.edit}
                    className="min-h-8 rounded-md border border-[var(--color-border-strong)] bg-[var(--color-bg-elevated)] px-2.5 py-1 text-sm font-medium text-[var(--color-text-secondary)] transition hover:border-[var(--color-border-hover)] hover:bg-[var(--color-bg-hover)] focus:outline-none focus:ring-2 focus:ring-[var(--color-ring-strong)] focus:ring-offset-2 disabled:cursor-not-allowed disabled:bg-[var(--color-bg-subtle)] disabled:text-[var(--color-text-placeholder)]"
                    type="button"
                    onClick={(event) => {
                      event.stopPropagation();
                      setDesignDialog({ design: row.original });
                    }}
                  >
                    <svg aria-hidden="true" className="h-4 w-4" fill="none" viewBox="0 0 20 20" xmlns="http://www.w3.org/2000/svg">
                      <path d="M13.9 3.3a1.5 1.5 0 0 1 2.1 0l.7.7a1.5 1.5 0 0 1 0 2.1l-8.4 8.4-3.3.8.8-3.3 8.4-8.4Z" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" strokeWidth="1.5" />
                    </svg>
                  </button>
                </Tooltip>
              ) : null}
              <RowActionsMenu
                actions={[
                  ...(canCreateBuilds
                    ? [
                        {
                          label: copy.createBuild,
                          disabled: row.original.revisionCount === 0,
                          onSelect: () => setNewBuild({ designId: row.original.id })
                        }
                      ]
                    : []),
                  ...(canWrite
                    ? [
                        {
                          icon: "delete" as const,
                          label: copy.delete,
                          destructive: true,
                          onSelect: () => setDesignPendingDelete(row.original)
                        }
                      ]
                    : [])
                ]}
              />
            </div>
          ) : null
      })
    ],
    [copy, canCreateBuilds, canWrite]
  );

  const tableColumnOrder = useMemo(() => persistedColumnOrder, [persistedColumnOrder]);

  // eslint-disable-next-line react-hooks/incompatible-library
  const table = useReactTable({
    data: currentDesigns,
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

  // --- Mutations ---

  const deleteMutation = useMutation({
    mutationFn: async (designId: string) => {
      const result = await deleteDesignAction({ workspaceSlug, designId });
      if (!result.ok) throw new Error(result.error);
    },
    onSuccess: (_result, designId) => {
      if (designId === selectedDesignId) closeDesignDetails();
      void queryClient.invalidateQueries({ queryKey: ["designs", workspaceSlug] });
      void queryClient.invalidateQueries({ queryKey: ["parts-list", workspaceSlug] });
      setDesignPendingDelete(null);
      setToastMessages((prev) => [
        ...prev,
        { id: getNextToastId(nextToastIdRef), message: copy.deletedToast }
      ]);
    },
    onError: (error) => {
      const msg = error instanceof Error ? error.message.replaceAll("_", "-") : "invalid-input";
      setGlobalError(getErrorMsg(copy, msg));
      setDesignPendingDelete(null);
    }
  });

  const addRevisionMutation = useMutation({
    mutationFn: async (input: { designId: string; notes: string }) => {
      const result = await addRevisionToDesignAction({
        workspaceSlug,
        designId: input.designId,
        notes: input.notes || null
      });
      if (!result.ok) throw new Error(result.error);
      return result.data;
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["designs", workspaceSlug] });
      void queryClient.invalidateQueries({ queryKey: ["design-detail", workspaceSlug, selectedDesignId] });
      closeDialog(revisionDialogRef.current);
    }
  });

  // --- Handlers ---

  function handleAddRevision() {
    if (!selectedDesignId) return;
    addRevisionMutation.mutate({ designId: selectedDesignId, notes: newRevisionNotes });
  }

  // --- Render ---

  return (
    <ListWithDetails>
      <ListSection>
        <ListPageToolbar
          totalCount={totalCount}
          filteredCount={filteredCount}
          formatCount={(visible, total) =>
            copy.designCountSummary
              .replace("{visible}", String(visible))
              .replace("{total}", String(total))
          }
          configurableColumns={configurableColumns}
          columnVisibility={columnVisibility}
          setColumnVisible={setColumnVisible}
          configureListLabel={copy.configureList}
          visibleColumnsLabel={copy.visibleColumns}
          hasActiveFilters={hasActiveFilters}
          onClearFilters={clearFilterValues}
          onConfigureFilters={() => filterBarRef.current?.openConfigure()}
          filterContent={
            <FilterBar
              ref={filterBarRef}
              configurableFilters={configurableFilters}
              disabled={isLoading}
              filterOrder={filterOrder}
              filterValues={filterValues}
              filterVisibility={filterVisibility}
              filters={designFilterDefs}
              onFilterChange={setFilterValue}
              setFilterOrder={setFilterOrder}
              setFilterVisible={setFilterVisible}
            />
          }
          primaryAction={
            canWrite ? (
              <button
                className="inline-flex min-h-9 items-center rounded-md bg-[var(--color-accent)] px-4 text-sm font-semibold text-white transition hover:brightness-95 disabled:cursor-not-allowed disabled:opacity-60"
                type="button"
                onClick={() => setDesignDialog({ design: null })}
              >
                {copy.newDesign}
              </button>
            ) : null
          }
        />

        <ListTable
          table={table}
          columnDefs={designColumns}
          setColumnSorting={setColumnSorting}
          setColumnWidth={setColumnWidth}
          isEmpty={currentDesigns.length === 0}
          isInitialLoading={!isConfigLoaded || isLoading}
          isError={isError}
          hasNextPage={hasNextPage}
          isFetchingNextPage={isFetchingNextPage}
          loadingLabel={copy.loadingDesigns}
          loadingMoreLabel={copy.loadingMoreDesigns}
          loadMore={() => void fetchNextPage()}
          emptyState={hasActiveFilters && totalCount ? (
            <NoMatchesState onClearFilters={clearFilterValues} />
          ) : (
            <div className="flex flex-1 flex-col items-center justify-center gap-2 py-20 text-center">
              <p className="text-base font-medium text-[var(--color-text-primary)]">{copy.noDesigns}</p>
              <p className="text-sm text-[var(--color-text-muted)]">{copy.noDesignsBody}</p>
            </div>
          )}
          errorState={<p className="px-4 py-10 text-sm text-[var(--color-error)]">{copy.loadError}</p>}
          onRowClick={openDesignDetails}
          openRowId={selectedDesign?.id ?? null}
          setColumnOrder={setColumnOrder}
        />
      </ListSection>

      {/* Detail panel */}
      {selectedDesign ? (
        <DetailPanel
          closeLabel={copy.close}
          listKey="designs"
          actions={[
            ...(canCreateBuilds
              ? [
                  {
                    label: copy.createBuild,
                    disabled: !shownRevision,
                    onSelect: () =>
                      setNewBuild({
                        designId: selectedDesign.id,
                        revisionId: shownRevision?.id,
                        targetQuantity: shortageTargetQty,
                        parameterValues: shortageValues
                      })
                  }
                ]
              : []),
            ...(canWrite ? [{ label: copy.editDesign, onSelect: () => setDesignDialog({ design: selectedDesign }) }] : [])
          ]}
          mainAction={
            canWrite
              ? {
                  label: copy.editBom,
                  // Of the revision that the BOM and the shortage analysis show.
                  disabled: !shownRevision,
                  onSelect: () => shownRevision && setEditingBom({ design: selectedDesign, revision: shownRevision })
                }
              : undefined
          }
          menuActions={
            canWrite
              ? [
                  {
                    icon: "delete",
                    label: copy.delete,
                    destructive: true,
                    onSelect: () => setDesignPendingDelete(selectedDesign)
                  }
                ]
              : []
          }
          tabs={getDesignDetailTabs({
            copy,
            attributes: attributesQuery,
            workspaceSlug,
            design: selectedDesign,
            detail: designDetailQuery,
            revision: shownRevision,
            onSelectRevision: setSelectedRevisionId,
            lineItems: bomLineItemsQuery,
            productionBuilds: designProductionBuildsQuery,
            canReadBuilds,
            canWrite,
            canWriteShoppingLists,
            shortageTargetQuantity: shortageTargetQty,
            onShortageTargetQuantityChange: setShortageTargetQty,
            shortageParameterValues: shortageValues,
            onShortageParameterValuesChange: setShortageValues,
            onAddVariant: () => setIsAddingVariant(true),
            onBuildVariant: canCreateBuilds
              ? (variant) =>
                  setNewBuild({
                    designId: selectedDesign.id,
                    revisionId: shownRevision?.id,
                    parameterValues: typedFromShown(variant.parameterValues)
                  })
              : undefined,
            onAddRevision: openRevisionDialog,
            onEditRevision: (revision) => setEditingBom({ design: selectedDesign, revision }),
            onToast: pushToast
          })}
          title={selectedDesign.name}
          workspaceSlug={workspaceSlug}
          onClose={closeDesignDetails}
        />
      ) : null}

      {editingBom ? (
        <BomDialog
          key={editingBom.revision.id}
          copy={copy.bom}
          design={editingBom.design}
          getErrorMessage={(error) => getErrorMsg(copy, error)}
          revision={editingBom.revision}
          workspaceSlug={workspaceSlug}
          onClose={() => setEditingBom(null)}
          onSaved={handleBomSaved}
        />
      ) : null}

      {designDialog ? (
        <DesignDialog
          key={designDialog.design?.id ?? "new"}
          copy={copy.design}
          design={designDialog.design}
          getErrorMessage={(error) => getErrorMsg(copy, error)}
          workspaceSlug={workspaceSlug}
          onClose={() => setDesignDialog(null)}
          onSaved={handleDesignSaved}
        />
      ) : null}

      {isAddingVariant && selectedDesignDetail ? (
        <DesignVariantDialog
          copy={copy.variant}
          designId={selectedDesignDetail.id}
          getErrorMessage={(error) => getErrorMsg(copy, error)}
          parameters={selectedDesignDetail.parameters}
          workspaceSlug={workspaceSlug}
          onClose={() => setIsAddingVariant(false)}
          onCreated={handleVariantCreated}
        />
      ) : null}

      {newBuild ? (
        <NewBuildDialog
          canWriteShoppingLists={canWriteShoppingLists}
          start={newBuild}
          workspaceSlug={workspaceSlug}
          onClose={() => setNewBuild(null)}
          onCreated={(buildId) => {
            setNewBuild(null);
            // The next step, choosing the parts, is on the build itself.
            router.push(`/w/${encodeURIComponent(workspaceSlug)}/builds?selectedBuildId=${encodeURIComponent(buildId)}`);
          }}
          onToast={pushToast}
        />
      ) : null}

      {/* Add revision dialog */}
      <DialogShell
        ref={revisionDialogRef}
        title={copy.addRevisionTitle}
        titleId="revision-dialog-title"
        closeLabel={copy.close}
        onClose={() => closeDialog(revisionDialogRef.current)}
      >
        <form
          key={`revision-${dialogFormKey}`}
          className="flex min-h-0 flex-1 flex-col"
          onSubmit={(e) => {
            e.preventDefault();
            handleAddRevision();
          }}
        >
          <DialogBody>
            <div className="grid gap-4">
              <div>
                <label className="text-sm font-medium text-[var(--color-text-primary)]" htmlFor="revision-notes">
                  {copy.revisionNotes}
                </label>
                <input
                  id="revision-notes"
                  className="mt-1 w-full rounded-md border border-[var(--color-border-strong)] bg-[var(--color-bg-input)] px-3 py-2 text-sm text-[var(--color-text-primary)] placeholder-[var(--color-text-placeholder)] focus:border-[var(--color-accent)] focus:outline-none focus:ring-1 focus:ring-[var(--color-accent)]"
                  placeholder={copy.notesPlaceholder}
                  type="text"
                  value={newRevisionNotes}
                  onChange={(e) => setNewRevisionNotes(e.target.value)}
                />
              </div>
            </div>
          </DialogBody>
          <DialogActions
            actionLabel={copy.addRevisionConfirm}
            disabled={addRevisionMutation.isPending}
          />
        </form>
      </DialogShell>

      {/* Delete confirmation */}
      {designPendingDelete && (
        <DeleteConfirmationDialog
          open
          body={copy.deleteConfirmationBody}
          cancelLabel={copy.cancelDelete}
          closeLabel={copy.close}
          confirmLabel={copy.confirmDelete}
          deleteLabel={copy.delete}
          isPending={deleteMutation.isPending}
          itemName={designPendingDelete.name}
          onCancel={() => setDesignPendingDelete(null)}
          onConfirm={() => deleteMutation.mutate(designPendingDelete.id)}
        />
      )}

      {/* Global error toast */}
      {globalError && (
        <div className="fixed bottom-4 right-4 rounded-md bg-[var(--color-error)] px-4 py-3 text-sm text-white shadow-lg">
          {globalError}
        </div>
      )}

      {/* Toast messages */}
      <ToastNotice messages={toastMessages} onDismiss={(id) => setToastMessages((prev) => prev.filter((m) => m.id !== id))} />
    </ListWithDetails>
  );
}
