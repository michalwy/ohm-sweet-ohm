"use client";

import { useMemo, useState } from "react";
import type { SortingState } from "@tanstack/react-table";

import { useListPages } from "@/app/use-list-pages";
import { getPartsListPageForWorkspace } from "@/server/parts/listActions";
import type { PartsListItem } from "@/server/parts/getParts";
import type { ListPage } from "@/server/pagination";
import type { FilterValues } from "@/app/use-filter-url-state";
import { useDebouncedValue } from "@/app/use-debounced-value";
import { toPartArchivedFilter } from "@/server/parts/partArchivedFilters";
import { toPartLifecycleFilter } from "@/lib/partLifecycle";

export type PartsListQueryOpts = {
  workspaceSlug: string;
  sorting: SortingState;
  filterValues: FilterValues;
  /** The first page of the plain list, read by the server. Missing when it could not be read. */
  initialPage?: ListPage<PartsListItem>;
  /** When false the query is disabled (e.g. database unavailable). Defaults to true. */
  enabled?: boolean;
  /** Pre-filter the list to a single part (set when navigating here via an entity link). */
  initialPinnedId?: string | null;
};

export function usePartsListQuery({
  workspaceSlug,
  sorting,
  filterValues,
  initialPage,
  enabled = true,
  initialPinnedId
}: PartsListQueryOpts) {
  const [pinnedId, setPinnedId] = useState<string | null>(initialPinnedId ?? null);

  const searchQuery = filterValues["search"] ?? "";
  const categoryFilterId = filterValues["category"] ?? "";
  const manufacturerFilter = filterValues["manufacturer"] ?? "";
  const locationFilterId = filterValues["location"] ?? "";
  const stockQuantityFilter = filterValues["stockQty"] ?? "";
  const lowStockFilter = filterValues["lowStock"] ?? "";
  const lifecycleFilter = toPartLifecycleFilter(filterValues["lifecycle"]);
  const createdAtFilter = filterValues["createdAt"] ?? "";
  // Archived parts are hidden unless the filter asks for them (#410).
  const archivedFilter = toPartArchivedFilter(filterValues["archived"]);

  const attributeFilters = useMemo(() => {
    const result: Record<string, string> = {};
    for (const [key, value] of Object.entries(filterValues)) {
      if (key.startsWith("attr:") && value) {
        result[key.slice("attr:".length)] = value;
      }
    }
    return result;
  }, [filterValues]);

  const debouncedSearchQuery = useDebouncedValue(searchQuery, 300);
  const debouncedManufacturerFilter = useDebouncedValue(manufacturerFilter, 300);

  const activeSorting = sorting[0] ?? null;

  const partsQueryKey = [
    "parts-list",
    workspaceSlug,
    {
      searchQuery: debouncedSearchQuery,
      categoryFilterId,
      manufacturerFilter: debouncedManufacturerFilter,
      locationFilterId,
      stockQuantityFilter,
      lowStockFilter,
      lifecycleFilter,
      createdAtFilter,
      archivedFilter,
      attributeFilters,
      sorting,
      pinnedId
    }
  ];

  const partsQuery = useListPages({
    queryKey: partsQueryKey,
    enabled,
    serverPage: initialPage,
    isPlainList:
      !debouncedSearchQuery &&
      !categoryFilterId &&
      !debouncedManufacturerFilter &&
      !locationFilterId &&
      !stockQuantityFilter &&
      !lowStockFilter &&
      !lifecycleFilter &&
      !createdAtFilter &&
      archivedFilter === "active" &&
      Object.keys(attributeFilters).length === 0 &&
      !pinnedId &&
      sorting.length === 0,
    readPage: async (cursor) => {
      const result = await getPartsListPageForWorkspace({
        workspaceSlug,
        cursor,
        searchQuery: debouncedSearchQuery,
        categoryFilterId,
        manufacturerFilter: debouncedManufacturerFilter,
        locationFilterId: locationFilterId || null,
        stockQuantityFilter: stockQuantityFilter || null,
        lowStockFilter: lowStockFilter || null,
        lifecycleFilter,
        createdAtFilter: createdAtFilter || null,
        archivedFilter,
        attributeFilters: Object.keys(attributeFilters).length > 0 ? attributeFilters : null,
        sortBy: activeSorting?.id ?? null,
        sortDirection: activeSorting?.desc ? "desc" : "asc",
        pinnedId
      });

      if (!result.ok) {
        throw new Error(result.error);
      }

      return result.page;
    }
  });

  const currentParts = useMemo(
    () => partsQuery.data?.pages.flatMap((page) => page.items) ?? [],
    [partsQuery.data]
  );

  const hasActiveFilters =
    Boolean(searchQuery.trim()) ||
    Boolean(categoryFilterId) ||
    Boolean(manufacturerFilter) ||
    Boolean(locationFilterId) ||
    Boolean(stockQuantityFilter) ||
    Boolean(lowStockFilter) ||
    lifecycleFilter !== null ||
    Boolean(createdAtFilter) ||
    archivedFilter !== "active" ||
    Object.keys(attributeFilters).length > 0;

  const partsCounts = partsQuery.data?.pages[0] ??
    initialPage ?? { totalCount: 0, filteredCount: 0, items: [], nextCursor: null };

  function clearPinnedId() {
    setPinnedId(null);
  }

  return {
    // Data
    currentParts,
    partsCounts,
    hasActiveFilters,
    isLoading: partsQuery.isLoading,
    isPlaceholderData: partsQuery.isPlaceholderData,
    isError: partsQuery.isError,
    isFetchingNextPage: partsQuery.isFetchingNextPage,
    hasNextPage: Boolean(partsQuery.hasNextPage),
    fetchNextPage: () => { void partsQuery.fetchNextPage(); },
    // Pinned (navigate-to) state
    pinnedId,
    clearPinnedId
  };
}
