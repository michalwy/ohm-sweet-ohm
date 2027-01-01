"use client";

import { useMemo, useRef, useState } from "react";
import { Tooltip } from "@/app/floating";
import { RowActionsMenu } from "@/app/row-actions-menu";
import { FilterBar } from "@/app/list-filter-bar";
import type { FilterBarHandle } from "@/app/list-filter-bar";
import type { FilterDefinition } from "@/app/list-filter-config";
import { useListFilterConfiguration } from "@/app/list-filter-config";
import { useFilterUrlState } from "@/app/use-filter-url-state";
import { NoMatchesState } from "@/app/no-matches-state";
import { useListPages } from "@/app/use-list-pages";
import { PurchaseOrderPlatformInput } from "@/app/purchase-order-platform-input";
import { CURRENCIES } from "@/app/currencies";
import {
  createColumnHelper,
  getCoreRowModel,
  useReactTable
} from "@tanstack/react-table";
import {
  useMutation,
  useQueryClient
} from "@tanstack/react-query";

import {
  createOrganizationAction,
  deleteOrganizationAction,
  getOrganizationsPageForWorkspace,
  updateOrganizationAction
} from "@/server/organizations/organizationActions";
import type { OrganizationSummary } from "@/server/organizations/organizations";

const ORGANIZATION_ROLES = ["manufacturer", "supplier"] as const;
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
import {
  useListTableConfiguration,
  type ListColumnDefinition
} from "@/app/list-table-config";
import { ListPageToolbar } from "@/app/list-page-toolbar";
import { ListTable } from "@/app/list-table";
import { EmptyCell } from "@/app/list-table-cell";
import { DateDisplay } from "@/app/date-display";

type Copy = {
  addOrganization: string;
  newOrganizationTitle: string;
  editOrganizationTitle: string;
  name: string;
  namePlaceholder: string;
  roles: string;
  roleManufacturer: string;
  roleSupplier: string;
  createdAt: string;
  actions: string;
  edit: string;
  delete: string;
  close: string;
  cancel: string;
  cancelDelete: string;
  confirmDelete: string;
  deleteConfirmationBody: string;
  deleteOrganization: string;
  createOrganization: string;
  saveChanges: string;
  noOrganizations: string;
  loadError: string;
  loadingOrganizations: string;
  loadingMore: string;
  nameRequired: string;
  roleRequired: string;
  nameTaken: string;
  referencedByParts: string;
  referencedByPurchaseOrders: string;
  referencedByEquipment: string;
  notFound: string;
  permissionDenied: string;
  requestFailed: string;
  createdToast: string;
  updatedToast: string;
  deletedToast: string;
  invalidInput: string;
  configureList: string;
  visibleColumns: string;
  listCountSummary: string;
  searchOrganizations: string;
  filterRole: string;
  currency: string;
  chooseCurrency: string;
  defaultPriceEntryMode: string;
  priceEntryModeNet: string;
  priceEntryModeGross: string;
  priceEntryModeNone: string;
  defaultTaxRate: string;
  defaultTaxRatePlaceholder: string;
  defaultPlatform: string;
  defaultPlatformPlaceholder: string;
  defaultsHelp: string;
};

type OrganizationsClientProps = {
  canWrite: boolean;
  copy: Copy;
  initialPage?: ListPage<OrganizationSummary>;
  /** What an empty field of a supplier takes on a new order, as shown in its place. */
  workspaceDefaults: { currency: string; priceEntryMode: string; taxRate: string };
  workspaceSlug: string;
};

const columnHelper = createColumnHelper<OrganizationSummary>();

function roleLabel(role: string, copy: Copy): string {
  if (role === "manufacturer") return copy.roleManufacturer;
  if (role === "supplier") return copy.roleSupplier;
  return role;
}

function getErrorMsg(copy: Copy, error: string): string {
  switch (error) {
    case "name-required": return copy.nameRequired;
    case "role-required": return copy.roleRequired;
    case "name-taken": return copy.nameTaken;
    case "referenced-by-parts": return copy.referencedByParts;
    case "referenced-by-purchase-orders": return copy.referencedByPurchaseOrders;
    case "referenced-by-equipment": return copy.referencedByEquipment;
    case "not-found": return copy.notFound;
    case "permission-denied": return copy.permissionDenied;
    case "database-unavailable": return copy.requestFailed;
    default: return copy.invalidInput;
  }
}

export function OrganizationsClient({
  canWrite,
  copy,
  initialPage,
  workspaceDefaults,
  workspaceSlug
}: OrganizationsClientProps) {
  const queryClient = useQueryClient();
  const filterBarRef = useRef<FilterBarHandle>(null);
  const dialogRef = useRef<HTMLDialogElement>(null);
  const nextToastIdRef = useRef(0);
  const [dialogMode, setDialogMode] = useState<"create" | "edit" | null>(null);
  const [editingOrg, setEditingOrg] = useState<OrganizationSummary | null>(null);
  const [orgPendingDelete, setOrgPendingDelete] = useState<OrganizationSummary | null>(null);
  const [formErrors, setFormErrors] = useState<Record<string, string>>({});
  const [dialogFormKey, setDialogFormKey] = useState(0);
  const [toastMessages, setToastMessages] = useState<ToastMessage[]>([]);

  // --- Column configuration ---

  const orgColumns = useMemo<ListColumnDefinition[]>(
    () => [
      { id: "name", label: copy.name, group: "base", defaultWidth: 280, minWidth: 120, sortable: true },
      { id: "roles", label: copy.roles, group: "base", defaultWidth: 200, minWidth: 120 },
      { id: "createdAt", label: copy.createdAt, group: "base", defaultWidth: 160, minWidth: 100 }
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
    storageKey: `oso:list-config:organizations:${workspaceSlug}`,
    columns: orgColumns,
    fixedColumnIds
  });

  // --- Filters ---

  const orgFilterDefs = useMemo<FilterDefinition[]>(
    () => [
      {
        id: "search",
        label: copy.searchOrganizations,
        type: "text",
        urlParam: "q",
        debounceMs: 300,
        isRemembered: false,
        alwaysVisible: true
      },
      {
        id: "role",
        label: copy.filterRole,
        type: "choice",
        urlParam: "role",
        defaultVisible: true,
        choiceOptions: [
          { id: ORGANIZATION_ROLES[0], label: copy.roleManufacturer },
          { id: ORGANIZATION_ROLES[1], label: copy.roleSupplier }
        ]
      }
    ],
    [copy.searchOrganizations, copy.filterRole, copy.roleManufacturer, copy.roleSupplier]
  );

  const { filterValues, settledFilterValues, areFiltersLoaded, setFilterValue, clearFilterValues, hasActiveFilters } =
    useFilterUrlState(orgFilterDefs, "organizations");

  const { filterVisibility, filterOrder, configurableFilters, setFilterVisible, setFilterOrder } =
    useListFilterConfiguration({
      storageKey: `oso:filter-config:organizations:${workspaceSlug}`,
      filters: orgFilterDefs
    });

  // --- Data ---

  const activeSorting = sorting[0] ?? null;
  const sortDir = activeSorting?.desc ? "desc" : "asc";

  const orgsQuery = useListPages({
    queryKey: ["organizations", workspaceSlug, { sorting, search: settledFilterValues.search, role: settledFilterValues.role }],
    enabled: isConfigLoaded && areFiltersLoaded,
    serverPage: initialPage,
    isPlainList: sorting.length === 0 && !settledFilterValues.search && !settledFilterValues.role,
    readPage: async (cursor) => {
      const result = await getOrganizationsPageForWorkspace({
        workspaceSlug,
        cursor,
        sortDir,
        searchQuery: settledFilterValues.search || null,
        roleFilter: settledFilterValues.role || null
      });
      if (!result.ok) throw new Error(result.error);
      return result.data;
    }
  });

  const orgs = useMemo(
    () => orgsQuery.data?.pages.flatMap((p) => p.items) ?? [],
    [orgsQuery.data]
  );

  function reloadOrgs() {
    void queryClient.invalidateQueries({ queryKey: ["organizations", workspaceSlug] });
  }

  // --- Mutations ---

  const createMutation = useMutation({
    mutationFn: createOrganizationAction,
    onSuccess: (result) => {
      if (!result.ok) {
        setFormErrors({ submit: getErrorMsg(copy, result.error) });
        return;
      }
      closeOrgDialog();
      addToast(copy.createdToast);
      reloadOrgs();
    }
  });

  const updateMutation = useMutation({
    mutationFn: updateOrganizationAction,
    onSuccess: (result) => {
      if (!result.ok) {
        setFormErrors({ submit: getErrorMsg(copy, result.error) });
        return;
      }
      closeOrgDialog();
      addToast(copy.updatedToast);
      reloadOrgs();
    }
  });

  const deleteMutation = useMutation({
    mutationFn: deleteOrganizationAction,
    onSuccess: (result) => {
      if (!result.ok) {
        setOrgPendingDelete(null);
        addToast(getErrorMsg(copy, result.error));
        return;
      }
      setOrgPendingDelete(null);
      addToast(copy.deletedToast);
      reloadOrgs();
    }
  });

  // --- Dialog helpers ---

  function openCreateDialog() {
    setEditingOrg(null);
    setDialogMode("create");
    setFormErrors({});
    setDialogFormKey((k) => k + 1);
    window.requestAnimationFrame(() => openDialog(dialogRef.current));
  }

  function openEditDialog(org: OrganizationSummary) {
    setEditingOrg(org);
    setDialogMode("edit");
    setFormErrors({});
    setDialogFormKey((k) => k + 1);
    window.requestAnimationFrame(() => openDialog(dialogRef.current));
  }

  function closeOrgDialog() {
    closeDialog(dialogRef.current);
    setDialogMode(null);
    setEditingOrg(null);
    setFormErrors({});
  }

  function addToast(message: string) {
    const id = getNextToastId(nextToastIdRef);
    setToastMessages((prev) => [...prev, { id, message }]);
  }

  function handleDialogSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const fd = new FormData(e.currentTarget);
    const name = (fd.get("name") as string | null) ?? "";
    const roles = ORGANIZATION_ROLES.filter((r) => fd.get(`role-${r}`) === "on");
    const currency = ((fd.get("currency") as string | null) ?? "").trim() || null;
    const defaultPriceEntryMode = ((fd.get("defaultPriceEntryMode") as string | null) ?? "").trim() || null;
    const defaultTaxRate = ((fd.get("defaultTaxRate") as string | null) ?? "").trim() || null;
    const defaultPlatform = ((fd.get("defaultPlatform") as string | null) ?? "").trim() || null;

    if (!name.trim()) {
      setFormErrors({ name: copy.nameRequired });
      return;
    }
    if (roles.length === 0) {
      setFormErrors({ roles: copy.roleRequired });
      return;
    }

    setFormErrors({});
    if (dialogMode === "create") {
      createMutation.mutate({ workspaceSlug, name, roles: [...roles], currency, defaultPriceEntryMode, defaultTaxRate, defaultPlatform });
    } else if (dialogMode === "edit" && editingOrg) {
      updateMutation.mutate({ workspaceSlug, id: editingOrg.id, name, roles: [...roles], currency, defaultPriceEntryMode, defaultTaxRate, defaultPlatform });
    }
  }

  const isMutating = createMutation.isPending || updateMutation.isPending;

  // --- TanStack Table ---

  const columns = useMemo(
    () => [
      columnHelper.accessor("name", {
        header: copy.name,
        size: 280,
        minSize: 120,
        cell: ({ getValue }) => (
          <span className="font-medium text-[var(--color-text-primary)]">{getValue()}</span>
        )
      }),
      columnHelper.accessor("roles", {
        header: copy.roles,
        size: 200,
        minSize: 120,
        enableSorting: false,
        cell: ({ getValue }) => {
          const roles = getValue();
          if (roles.length === 0) return <EmptyCell />;
          return (
            <span className="flex flex-wrap gap-1">
              {roles.map((r) => (
                <span
                  key={r}
                  className="inline-flex items-center rounded-full bg-[var(--color-bg-muted)] px-2 py-0.5 text-xs font-medium text-[var(--color-text-secondary)]"
                >
                  {roleLabel(r, copy)}
                </span>
              ))}
            </span>
          );
        }
      }),
      columnHelper.accessor("createdAt", {
        header: copy.createdAt,
        size: 160,
        minSize: 100,
        enableSorting: false,
        cell: ({ getValue }) => (
          <DateDisplay value={getValue()} className="text-[var(--color-text-muted)]" />
        )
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
                disabled={!canWrite}
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  openEditDialog(row.original);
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
                  disabled: !canWrite || deleteMutation.isPending,
                  onSelect: () => setOrgPendingDelete(row.original)
                }
              ]}
            />
          </div>
        )
      })
    ],
    [canWrite, copy, deleteMutation.isPending]
  );

  const tableColumnOrder = useMemo(() => persistedColumnOrder, [persistedColumnOrder]);

  // eslint-disable-next-line react-hooks/incompatible-library
  const table = useReactTable({
    data: orgs,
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
      <section className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-lg border border-[var(--color-border)] bg-[var(--color-bg-elevated)] shadow-sm">
        <ListPageToolbar
          columnVisibility={columnVisibility}
          configurableColumns={configurableColumns}
          configureListLabel={copy.configureList}
          filteredCount={orgsQuery.data?.pages[0]?.filteredCount}
          formatCount={(visible, total) =>
            copy.listCountSummary
              .replace("{visible}", String(visible))
              .replace("{total}", String(total))
          }
          hasActiveFilters={hasActiveFilters}
          onClearFilters={clearFilterValues}
          onConfigureFilters={() => filterBarRef.current?.openConfigure()}
          totalCount={orgsQuery.data?.pages[0]?.totalCount}
          visibleColumnsLabel={copy.visibleColumns}
          setColumnVisible={setColumnVisible}
          filterContent={
            <FilterBar
              ref={filterBarRef}
              configurableFilters={configurableFilters}
              disabled={orgsQuery.isLoading}
              filterOrder={filterOrder}
              filterValues={filterValues}
              filterVisibility={filterVisibility}
              filters={orgFilterDefs}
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
              onClick={openCreateDialog}
            >
              {copy.addOrganization}
            </button>
          }
        />

        <ListTable
          table={table}
          columnDefs={orgColumns}
          setColumnSorting={setColumnSorting}
          setColumnWidth={setColumnWidth}
          hasNextPage={orgsQuery.hasNextPage}
          isEmpty={orgs.length === 0}
          isError={orgsQuery.isError}
          isFetchingNextPage={orgsQuery.isFetchingNextPage}
          isInitialLoading={!isConfigLoaded || orgsQuery.isLoading}
          loadMore={() => void orgsQuery.fetchNextPage()}
          loadingLabel={copy.loadingOrganizations}
          loadingMoreLabel={copy.loadingMore}
          emptyState={
            hasActiveFilters && orgsQuery.data?.pages[0]?.totalCount ? (
              <NoMatchesState onClearFilters={clearFilterValues} />
            ) : (
              <p className="px-4 py-10 text-sm text-[var(--color-text-muted)]">{copy.noOrganizations}</p>
            )
          }
          errorState={<p className="px-4 py-10 text-sm text-[var(--color-error)]">{copy.loadError}</p>}
          setColumnOrder={setColumnOrder}
        />
      </section>

      {/* Create / Edit dialog */}
      <DialogShell
        ref={dialogRef}
        closeLabel={copy.close}
        title={dialogMode === "edit" ? copy.editOrganizationTitle : copy.newOrganizationTitle}
        titleId="org-dialog-title"
        onClose={closeOrgDialog}
      >
        <form key={dialogFormKey} onSubmit={handleDialogSubmit}>
          <DialogBody>
            <div className="grid gap-4">
              <div className="grid gap-1">
                <LabelWithError error={formErrors.name} htmlFor="org-name">
                  {copy.name}
                </LabelWithError>
                <input
                  autoComplete="off"
                  className={`w-full rounded-md border px-3 py-2 text-sm shadow-sm focus:outline-none focus:ring-2 focus:ring-[var(--color-accent)] ${
                    formErrors.name
                      ? "border-[var(--color-error-border)] focus:ring-[var(--color-error-border)]"
                      : "border-[var(--color-border-strong)]"
                  }`}
                  data-dialog-initial-focus
                  defaultValue={editingOrg?.name ?? ""}
                  id="org-name"
                  name="name"
                  placeholder={copy.namePlaceholder}
                  type="text"
                />
              </div>

              <fieldset>
                <legend
                  className={`mb-2 block text-sm font-medium ${
                    formErrors.roles ? "text-[var(--color-error)]" : "text-[var(--color-text-secondary)]"
                  }`}
                >
                  {copy.roles}
                  {formErrors.roles ? (
                    <span className="ml-2 text-xs font-normal text-[var(--color-error)]">
                      — {formErrors.roles}
                    </span>
                  ) : null}
                </legend>
                <div className="flex flex-col gap-2">
                  {ORGANIZATION_ROLES.map((role) => (
                    <label
                      key={role}
                      className="flex cursor-pointer items-center gap-2 text-sm text-[var(--color-text-secondary)]"
                    >
                      <input
                        className="h-4 w-4 rounded border-[var(--color-border-strong)] text-[var(--color-accent)] focus:ring-[var(--color-accent)]"
                        defaultChecked={editingOrg?.roles.includes(role) ?? false}
                        name={`role-${role}`}
                        type="checkbox"
                      />
                      {roleLabel(role, copy)}
                    </label>
                  ))}
                </div>
              </fieldset>

              <div className="grid gap-1">
                <label className="block text-sm font-medium text-[var(--color-text-secondary)]" htmlFor="org-currency">
                  {copy.currency}
                </label>
                <select
                  id="org-currency"
                  name="currency"
                  defaultValue={editingOrg?.currency ?? ""}
                  className="w-full rounded-md border border-[var(--color-border-strong)] bg-[var(--color-bg-elevated)] px-3 py-2 text-sm shadow-sm focus:outline-none focus:ring-2 focus:ring-[var(--color-accent)]"
                >
                  <option value="">{copy.chooseCurrency.replace("{value}", workspaceDefaults.currency)}</option>
                  {CURRENCIES.map((c) => (
                    <option key={c.code} value={c.code}>{c.code}</option>
                  ))}
                </select>
              </div>

              <div className="grid gap-1">
                <label className="block text-sm font-medium text-[var(--color-text-secondary)]" htmlFor="org-price-entry-mode">
                  {copy.defaultPriceEntryMode}
                </label>
                <select
                  id="org-price-entry-mode"
                  name="defaultPriceEntryMode"
                  defaultValue={editingOrg?.defaultPriceEntryMode ?? ""}
                  className="w-full rounded-md border border-[var(--color-border-strong)] bg-[var(--color-bg-elevated)] px-3 py-2 text-sm shadow-sm focus:outline-none focus:ring-2 focus:ring-[var(--color-accent)]"
                >
                  <option value="">{copy.priceEntryModeNone.replace("{value}", workspaceDefaults.priceEntryMode)}</option>
                  <option value="net">{copy.priceEntryModeNet}</option>
                  <option value="gross">{copy.priceEntryModeGross}</option>
                </select>
              </div>

              <div className="grid gap-1">
                <label className="block text-sm font-medium text-[var(--color-text-secondary)]" htmlFor="org-default-tax-rate">
                  {copy.defaultTaxRate}
                </label>
                <input
                  id="org-default-tax-rate"
                  name="defaultTaxRate"
                  type="text"
                  inputMode="decimal"
                  placeholder={copy.defaultTaxRatePlaceholder.replace("{value}", workspaceDefaults.taxRate)}
                  defaultValue={editingOrg?.defaultTaxRate ?? ""}
                  className="w-full rounded-md border border-[var(--color-border-strong)] bg-[var(--color-bg-elevated)] px-3 py-2 text-sm shadow-sm focus:outline-none focus:ring-2 focus:ring-[var(--color-accent)]"
                />
                <p className="text-xs text-[var(--color-text-muted)]">{copy.defaultsHelp}</p>
              </div>

              <PurchaseOrderPlatformInput
                workspaceSlug={workspaceSlug}
                id="org-default-platform"
                name="defaultPlatform"
                label={copy.defaultPlatform}
                placeholder={copy.defaultPlatformPlaceholder}
                defaultValue={editingOrg?.defaultPlatform}
              />
            </div>

            {formErrors.submit ? (
              <div className="relative mt-4">
                <ErrorBubble>{formErrors.submit}</ErrorBubble>
              </div>
            ) : null}
          </DialogBody>

          <DialogActions
            actionLabel={dialogMode === "edit" ? copy.saveChanges : copy.createOrganization}
            disabled={isMutating}
          />
        </form>
      </DialogShell>

      {/* Delete confirmation */}
      <DeleteConfirmationDialog
        body={copy.deleteConfirmationBody}
        cancelLabel={copy.cancelDelete}
        closeLabel={copy.close}
        confirmLabel={copy.confirmDelete}
        deleteLabel={copy.deleteOrganization}
        isPending={deleteMutation.isPending}
        itemName={orgPendingDelete?.name ?? ""}
        open={Boolean(orgPendingDelete)}
        onCancel={() => setOrgPendingDelete(null)}
        onConfirm={() => {
          if (orgPendingDelete) {
            deleteMutation.mutate({ workspaceSlug, id: orgPendingDelete.id });
          }
        }}
      />

      <ToastNotice
        messages={toastMessages}
        onDismiss={(id) => setToastMessages((m) => m.filter((t) => t.id !== id))}
      />
    </>
  );
}
