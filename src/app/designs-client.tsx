"use client";

import { useCallback, useMemo, useRef, useState } from "react";
import { Tooltip } from "@/app/floating";
import { RowActionsMenu } from "@/app/row-actions-menu";
import { FilterBar } from "@/app/list-filter-bar";
import type { FilterBarHandle } from "@/app/list-filter-bar";
import type { FilterDefinition } from "@/app/list-filter-config";
import { useListFilterConfiguration } from "@/app/list-filter-config";
import { useFilterUrlState } from "@/app/use-filter-url-state";
import { useDebouncedValue } from "@/app/use-debounced-value";
import {
  createColumnHelper,
  getCoreRowModel,
  useReactTable
} from "@tanstack/react-table";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import {
  addRevisionToDesignAction,
  createDesignAction,
  deleteDesignAction,
  getDesignDetailAction,
  getNextDesignCatalogNumberAction,
  updateDesignAction,
  updateDesignRevisionAction
} from "@/server/designs/designActions";
import { getPartProductionBuildsForWorkspace } from "@/server/builds/buildActions";
import type { DesignSummary } from "@/server/designs/designs";
import {
  createBomLineItemAction,
  deleteBomLineItemAction,
  getBomLineItemsAction,
  updateBomLineItemAction
} from "@/server/designs/bomActions";
import type { BomLineItemInput, BomLineItemSummary } from "@/server/designs/bomLineItems";
import type { ListPage } from "@/server/pagination";
import {
  closeDialog,
  DeleteConfirmationDialog,
  DialogActions,
  DialogBody,
  DialogShell,
  ErrorBubble,
  LabelWithError,
  openDialog
} from "@/app/dialog-shell";
import { getNextToastId, ToastNotice, type ToastMessage } from "@/app/toast-notice";
import { EmptyCell } from "@/app/list-table-cell";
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
import { BomLineItemDialog } from "@/app/bom-line-item-dialog";
import type { PartLifecycleCopy } from "@/app/part-lifecycle-badge";
import { DateDisplay } from "@/app/date-display";
import { isErrorCode } from "@/app/page-renewal";

type Copy = PartLifecycleCopy & {
  configureList: string;
  visibleColumns: string;
  newDesign: string;
  newDesignTitle: string;
  editDesignTitle: string;
  name: string;
  namePlaceholder: string;
  description: string;
  descriptionPlaceholder: string;
  catalogNumber: string;
  catalogNumberPlaceholder: string;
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
  createDesign: string;
  saveChanges: string;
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
  revisionsTab: string;
  revisionHint: string;
  buildsTab: string;
  noProductionBuilds: string;
  shortageTab: string;
  revisionNumber: string;
  revisionNotes: string;
  addRevision: string;
  addRevisionTitle: string;
  notesPlaceholder: string;
  addRevisionConfirm: string;
  noRevisions: string;
  editNotes: string;
  saveNotes: string;
  cancelEdit: string;
  addLineItem: string;
  noLineItems: string;
  lineItemDesignators: string;
  lineItemQuantity: string;
  lineItemSpec: string;
  lineItemMatches: string;
  pinnedLabel: string;
  pinnedPartArchived: string;
  deleteLineItem: string;
  deleteLineItemBody: string;
  lineItemCreatedToast: string;
  lineItemUpdatedToast: string;
  lineItemDeletedToast: string;
  productionBuildsColBuild: string;
  productionBuildsColState: string;
  productionBuildsColQty: string;
  buildStates: Record<string, string>;
  designCountSummary: string;
  searchDesigns: string;
  filterCreatedAt: string;
};

type DesignsClientProps = {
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
    case "not-found": return copy.notFound;
    case "workspace-permission-denied": return copy.permissionDenied;
    case "database-unavailable": return copy.requestFailed;
    default: return isErrorCode(error) ? copy.invalidInput : copy.requestFailed;
  }
}

export function DesignsClient({
  canReadBuilds,
  canWrite,
  canWriteShoppingLists,
  copy,
  initialPage,
  initialSelectedDesignId,
  workspaceSlug
}: DesignsClientProps) {
  const queryClient = useQueryClient();
  const filterBarRef = useRef<FilterBarHandle>(null);
  const designDialogRef = useRef<HTMLDialogElement>(null);
  const revisionDialogRef = useRef<HTMLDialogElement>(null);
  const nextToastIdRef = useRef(0);

  const [dialogFormKey, setDialogFormKey] = useState(0);
  const [editingDesign, setEditingDesign] = useState<DesignSummary | null>(null);
  const [selectedDesignId, setSelectedDesignId] = useState<string | null>(
    initialSelectedDesignId ?? null
  );
  const [designPendingDelete, setDesignPendingDelete] = useState<DesignSummary | null>(null);
  const [toastMessages, setToastMessages] = useState<ToastMessage[]>([]);
  const [globalError, setGlobalError] = useState<string | null>(null);

  // Unified dialog form state
  const [dialogName, setDialogName] = useState("");
  const [dialogDescription, setDialogDescription] = useState("");
  const [dialogCatalogNumber, setDialogCatalogNumber] = useState("");
  const [dialogErrors, setDialogErrors] = useState<Record<string, string>>({});

  // Revision state
  const [editingRevisionId, setEditingRevisionId] = useState<string | null>(null);
  const [editingRevisionNotes, setEditingRevisionNotes] = useState("");

  // The revision chosen in the open design, null while none is; the panel then shows the latest.
  const [selectedRevisionId, setSelectedRevisionId] = useState<string | null>(null);
  const [shortageTargetQty, setShortageTargetQty] = useState(1);
  const [bomDialogOpen, setBomDialogOpen] = useState(false);
  const [bomDialogKey, setBomDialogKey] = useState(0);
  const [editingLineItem, setEditingLineItem] = useState<BomLineItemSummary | null>(null);
  const [bomSaveError, setBomSaveError] = useState<string | null>(null);
  const [lineItemPendingDelete, setLineItemPendingDelete] = useState<BomLineItemSummary | null>(null);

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

  const { filterValues, setFilterValue, clearFilterValues, hasActiveFilters } =
    useFilterUrlState(designFilterDefs);

  const { filterVisibility, filterOrder, configurableFilters, setFilterVisible, setFilterOrder } =
    useListFilterConfiguration({
      storageKey: `oso:filter-config:designs:${workspaceSlug}`,
      filters: designFilterDefs
    });

  const debouncedSearch = useDebouncedValue(filterValues.search ?? "", 300);

  // --- Data ---

  const { currentDesigns, totalCount, filteredCount, isLoading, isError, isFetchingNextPage, hasNextPage, fetchNextPage } =
    useDesignsQuery({ workspaceSlug, initialPage, sorting, searchQuery: debouncedSearch || null, createdAtFilter: filterValues.createdAt || null });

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

  function invalidateBom() {
    void queryClient.invalidateQueries({
      queryKey: ["bom-line-items", workspaceSlug, shownRevisionId]
    });
    // The shortage analysis is made from the lines.
    void queryClient.invalidateQueries({ queryKey: ["shortage", workspaceSlug] });
  }

  const createLineItemMutation = useMutation({
    mutationFn: async (input: BomLineItemInput) => {
      if (!shownRevisionId) throw new Error("no-revision");
      const result = await createBomLineItemAction({
        workspaceSlug,
        revisionId: shownRevisionId,
        lineItem: input
      });
      if (!result.ok) throw new Error(result.error);
    },
    onSuccess: () => {
      setBomDialogOpen(false);
      pushToast(copy.lineItemCreatedToast);
      invalidateBom();
    },
    onError: (error) => setBomSaveError(getErrorMsg(copy, (error as Error).message))
  });

  const updateLineItemMutation = useMutation({
    mutationFn: async (input: { lineItemId: string; lineItem: BomLineItemInput }) => {
      const result = await updateBomLineItemAction({ workspaceSlug, ...input });
      if (!result.ok) throw new Error(result.error);
    },
    onSuccess: () => {
      setBomDialogOpen(false);
      pushToast(copy.lineItemUpdatedToast);
      invalidateBom();
    },
    onError: (error) => setBomSaveError(getErrorMsg(copy, (error as Error).message))
  });

  const deleteLineItemMutation = useMutation({
    mutationFn: async (lineItemId: string) => {
      const result = await deleteBomLineItemAction({ workspaceSlug, lineItemId });
      if (!result.ok) throw new Error(result.error);
    },
    onSuccess: () => {
      setLineItemPendingDelete(null);
      pushToast(copy.lineItemDeletedToast);
      invalidateBom();
    }
  });

  function openLineItemDialog(lineItem: BomLineItemSummary | null) {
    setEditingLineItem(lineItem);
    setBomSaveError(null);
    setBomDialogKey((k) => k + 1);
    setBomDialogOpen(true);
  }

  function submitLineItem(input: BomLineItemInput) {
    setBomSaveError(null);
    if (editingLineItem) {
      updateLineItemMutation.mutate({ lineItemId: editingLineItem.id, lineItem: input });
    } else {
      createLineItemMutation.mutate(input);
    }
  }

  // A design opened by its address may not be on the loaded part of the list; its detail will do.
  const selectedDesign = selectedDesignId
    ? (currentDesigns.find((d) => d.id === selectedDesignId) ?? selectedDesignDetail ?? null)
    : null;

  const designProductionBuildsQuery = useQuery({
    queryKey: ["part-production-builds", workspaceSlug, selectedDesign?.outputPart.id],
    enabled: Boolean(selectedDesign) && canReadBuilds,
    queryFn: async () => {
      const result = await getPartProductionBuildsForWorkspace({
        workspaceSlug,
        partId: selectedDesign!.outputPart.id
      });
      if (!result.ok) throw new Error(result.error);
      return result.data;
    }
  });

  function openDesignDetails(design: DesignSummary) {
    setSelectedDesignId(design.id);
    setEditingRevisionId(null);
    setSelectedRevisionId(null);
    writeSelectedRecordParam("selectedDesignId", design.id);
  }

  function closeDesignDetails() {
    setSelectedDesignId(null);
    setEditingRevisionId(null);
    setSelectedRevisionId(null);
    writeSelectedRecordParam("selectedDesignId", null);
  }

  function openRevisionDialog(revisionId: string | null, currentNotes: string | null) {
    setEditingRevisionId(revisionId);
    setEditingRevisionNotes(currentNotes ?? "");
    setDialogFormKey((k) => k + 1);
    window.requestAnimationFrame(() => openDialog(revisionDialogRef.current));
  }

  // --- TanStack Table ---

  const openDesignDialog = useCallback(function openDesignDialog(design?: DesignSummary) {
    setEditingDesign(design ?? null);
    setDialogName(design?.name ?? "");
    setDialogDescription(design?.description ?? "");
    setDialogCatalogNumber("");
    setDialogErrors({});
    setGlobalError(null);
    setDialogFormKey((k) => k + 1);
    window.requestAnimationFrame(() => {
      openDialog(designDialogRef.current);
      if (!design) {
        void getNextDesignCatalogNumberAction({ workspaceSlug }).then((result) => {
          if (result.ok) setDialogCatalogNumber(result.data);
        });
      }
    });
  }, [workspaceSlug]);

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
        cell: ({ getValue }) => {
          const value = getValue();
          return value ? (
            <span className="text-[var(--color-text-secondary)]">{value}</span>
          ) : (
            <EmptyCell />
          );
        }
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
          canWrite ? (
            <div className="flex justify-end gap-2">
              <Tooltip label={copy.edit}>
                <button
                  aria-label={copy.edit}
                  className="min-h-8 rounded-md border border-[var(--color-border-strong)] bg-[var(--color-bg-elevated)] px-2.5 py-1 text-sm font-medium text-[var(--color-text-secondary)] transition hover:border-[var(--color-border-hover)] hover:bg-[var(--color-bg-subtle)] focus:outline-none focus:ring-2 focus:ring-[var(--color-ring-strong)] focus:ring-offset-2 disabled:cursor-not-allowed disabled:bg-[var(--color-bg-subtle)] disabled:text-[var(--color-text-placeholder)]"
                  type="button"
                  onClick={(event) => {
                    event.stopPropagation();
                    openDesignDialog(row.original);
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
                    onSelect: () => setDesignPendingDelete(row.original)
                  }
                ]}
              />
            </div>
          ) : null
      })
    ],
    [copy, canWrite, openDesignDialog]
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

  const createMutation = useMutation({
    mutationFn: async (input: { name: string; description: string; catalogNumber: string }) => {
      const result = await createDesignAction({
        workspaceSlug,
        name: input.name,
        description: input.description || null,
        catalogNumber: input.catalogNumber
      });
      if (!result.ok) throw new Error(result.error);
      return result.data;
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["designs", workspaceSlug] });
      void queryClient.invalidateQueries({ queryKey: ["parts-list", workspaceSlug] });
      closeDialog(designDialogRef.current);
      setToastMessages((prev) => [
        ...prev,
        { id: getNextToastId(nextToastIdRef), message: copy.createdToast }
      ]);
    },
    onError: (error) => {
      const msg = error instanceof Error ? error.message.replaceAll("_", "-") : "invalid-input";
      setGlobalError(getErrorMsg(copy, msg));
    }
  });

  const updateMutation = useMutation({
    mutationFn: async (input: { designId: string; name: string; description: string }) => {
      const result = await updateDesignAction({
        workspaceSlug,
        designId: input.designId,
        name: input.name,
        description: input.description || null
      });
      if (!result.ok) throw new Error(result.error);
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["designs", workspaceSlug] });
      void queryClient.invalidateQueries({ queryKey: ["design-detail", workspaceSlug] });
      closeDialog(designDialogRef.current);
      setToastMessages((prev) => [
        ...prev,
        { id: getNextToastId(nextToastIdRef), message: copy.updatedToast }
      ]);
    },
    onError: (error) => {
      const msg = error instanceof Error ? error.message.replaceAll("_", "-") : "invalid-input";
      setDialogErrors({ name: getErrorMsg(copy, msg) });
    }
  });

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

  const updateRevisionNotesMutation = useMutation({
    mutationFn: async (input: { revisionId: string; notes: string }) => {
      const result = await updateDesignRevisionAction({
        workspaceSlug,
        revisionId: input.revisionId,
        notes: input.notes || null
      });
      if (!result.ok) throw new Error(result.error);
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["design-detail", workspaceSlug, selectedDesignId] });
      closeDialog(revisionDialogRef.current);
    }
  });

  // --- Handlers ---

  function handleDesignSubmit(e: React.FormEvent) {
    e.preventDefault();
    const errors: Record<string, string> = {};
    if (!dialogName.trim()) errors.name = copy.nameRequired;
    if (!editingDesign && !dialogCatalogNumber.trim()) errors.catalogNumber = copy.catalogNumberRequired;
    if (Object.keys(errors).length > 0) { setDialogErrors(errors); return; }
    setGlobalError(null);
    if (editingDesign) {
      updateMutation.mutate({
        designId: editingDesign.id,
        name: dialogName,
        description: dialogDescription
      });
    } else {
      createMutation.mutate({
        name: dialogName,
        description: dialogDescription,
        catalogNumber: dialogCatalogNumber
      });
    }
  }

  function handleAddRevision() {
    if (!selectedDesignId) return;
    addRevisionMutation.mutate({ designId: selectedDesignId, notes: editingRevisionNotes });
  }

  function handleSaveRevisionNotes(revisionId: string) {
    updateRevisionNotesMutation.mutate({ revisionId, notes: editingRevisionNotes });
  }

  const isMutating = createMutation.isPending || updateMutation.isPending;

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
                onClick={() => openDesignDialog()}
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
          emptyState={
            <div className="flex flex-1 flex-col items-center justify-center gap-2 py-20 text-center">
              <p className="text-base font-medium text-[var(--color-text-primary)]">{copy.noDesigns}</p>
              <p className="text-sm text-[var(--color-text-muted)]">{copy.noDesignsBody}</p>
            </div>
          }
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
          mainAction={
            canWrite ? { label: copy.edit, onSelect: () => openDesignDialog(selectedDesign) } : undefined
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
          subtitle={selectedDesign.description ?? undefined}
          tabs={getDesignDetailTabs({
            copy,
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
            onAddRevision: () => openRevisionDialog(null, null),
            onEditRevisionNotes: (revision) => openRevisionDialog(revision.id, revision.notes),
            onAddLineItem: () => openLineItemDialog(null),
            onEditLineItem: openLineItemDialog,
            onDeleteLineItem: setLineItemPendingDelete,
            onToast: pushToast
          })}
          title={selectedDesign.name}
          workspaceSlug={workspaceSlug}
          onClose={closeDesignDetails}
        />
      ) : null}

      {/* Add / edit BOM line item dialog */}
      <BomLineItemDialog
        workspaceSlug={workspaceSlug}
        open={bomDialogOpen}
        instanceKey={bomDialogKey}
        editing={editingLineItem}
        isSaving={createLineItemMutation.isPending || updateLineItemMutation.isPending}
        saveError={bomSaveError}
        onClose={() => setBomDialogOpen(false)}
        onSubmit={submitLineItem}
      />

      <DeleteConfirmationDialog
        body={copy.deleteLineItemBody}
        cancelLabel={copy.cancelDelete}
        confirmLabel={copy.confirmDelete}
        closeLabel={copy.close}
        deleteLabel={copy.delete}
        isPending={deleteLineItemMutation.isPending}
        itemName={lineItemPendingDelete?.designators ?? ""}
        open={Boolean(lineItemPendingDelete)}
        onCancel={() => setLineItemPendingDelete(null)}
        onConfirm={() => {
          if (lineItemPendingDelete) deleteLineItemMutation.mutate(lineItemPendingDelete.id);
        }}
      />

      {/* Add / edit design dialog */}
      <DialogShell
        ref={designDialogRef}
        title={editingDesign ? copy.editDesignTitle : copy.newDesignTitle}
        titleId="design-dialog-title"
        closeLabel={copy.close}
        onClose={() => closeDialog(designDialogRef.current)}
      >
        <form key={dialogFormKey} className="flex min-h-0 flex-1 flex-col" onSubmit={handleDesignSubmit}>
          <DialogBody>
            <div className="grid gap-4">
              {globalError && <ErrorBubble>{globalError}</ErrorBubble>}
              <div>
                <LabelWithError htmlFor="design-name" error={dialogErrors.name}>
                  {copy.name}
                </LabelWithError>
                <input
                  id="design-name"
                  className="mt-1 w-full rounded-md border border-[var(--color-border-strong)] bg-[var(--color-bg-input)] px-3 py-2 text-sm text-[var(--color-text-primary)] placeholder-[var(--color-text-placeholder)] focus:border-[var(--color-accent)] focus:outline-none focus:ring-1 focus:ring-[var(--color-accent)]"
                  placeholder={copy.namePlaceholder}
                  type="text"
                  value={dialogName}
                  onChange={(e) => { setDialogName(e.target.value); setDialogErrors((prev) => ({ ...prev, name: "" })); }}
                />
              </div>
              <div>
                <label className="text-sm font-medium text-[var(--color-text-primary)]" htmlFor="design-description">
                  {copy.description}
                </label>
                <input
                  id="design-description"
                  className="mt-1 w-full rounded-md border border-[var(--color-border-strong)] bg-[var(--color-bg-input)] px-3 py-2 text-sm text-[var(--color-text-primary)] placeholder-[var(--color-text-placeholder)] focus:border-[var(--color-accent)] focus:outline-none focus:ring-1 focus:ring-[var(--color-accent)]"
                  placeholder={copy.descriptionPlaceholder}
                  type="text"
                  value={dialogDescription}
                  onChange={(e) => setDialogDescription(e.target.value)}
                />
              </div>
              {editingDesign ? (
                <div>
                  <p className="text-sm font-medium text-[var(--color-text-primary)]">{copy.outputPart}</p>
                  <p className="mt-1 font-mono text-sm text-[var(--color-text-secondary)]">
                    {editingDesign.outputPart.catalogNumber}
                  </p>
                </div>
              ) : (
                <div>
                  <LabelWithError htmlFor="design-catalog" error={dialogErrors.catalogNumber}>
                    {copy.catalogNumber}
                  </LabelWithError>
                  <input
                    id="design-catalog"
                    className="mt-1 w-full rounded-md border border-[var(--color-border-strong)] bg-[var(--color-bg-input)] px-3 py-2 font-mono text-sm text-[var(--color-text-primary)] placeholder-[var(--color-text-placeholder)] focus:border-[var(--color-accent)] focus:outline-none focus:ring-1 focus:ring-[var(--color-accent)]"
                    placeholder={copy.catalogNumberPlaceholder}
                    type="text"
                    value={dialogCatalogNumber}
                    onChange={(e) => { setDialogCatalogNumber(e.target.value); setDialogErrors((prev) => ({ ...prev, catalogNumber: "" })); }}
                  />
                </div>
              )}
            </div>
          </DialogBody>
          <DialogActions
            actionLabel={editingDesign ? copy.saveChanges : copy.createDesign}
            disabled={isMutating}
          />
        </form>
      </DialogShell>

      {/* Add / edit revision dialog */}
      <DialogShell
        ref={revisionDialogRef}
        title={editingRevisionId ? copy.editNotes : copy.addRevisionTitle}
        titleId="revision-dialog-title"
        closeLabel={copy.close}
        onClose={() => closeDialog(revisionDialogRef.current)}
      >
        <form
          key={`revision-${dialogFormKey}`}
          className="flex min-h-0 flex-1 flex-col"
          onSubmit={(e) => {
            e.preventDefault();
            if (editingRevisionId) handleSaveRevisionNotes(editingRevisionId);
            else handleAddRevision();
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
                  value={editingRevisionNotes}
                  onChange={(e) => setEditingRevisionNotes(e.target.value)}
                />
              </div>
            </div>
          </DialogBody>
          <DialogActions
            actionLabel={editingRevisionId ? copy.saveNotes : copy.addRevisionConfirm}
            disabled={editingRevisionId ? updateRevisionNotesMutation.isPending : addRevisionMutation.isPending}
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
