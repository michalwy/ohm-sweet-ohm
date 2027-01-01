"use client";

import { useMemo } from "react";

import type { SortingState } from "@tanstack/react-table";

import { useListPages } from "@/app/use-list-pages";
import { getDesignsPageForWorkspace } from "@/server/designs/designActions";
import type { DesignSortBy, DesignSummary } from "@/server/designs/designs";
import type { ListPage } from "@/server/pagination";

export type { DesignSummary };

type UseDesignsQueryOpts = {
  workspaceSlug: string;
  /** When false nothing is read. */
  enabled: boolean;
  initialPage?: ListPage<DesignSummary>;
  sorting: SortingState;
  searchQuery?: string | null;
  createdAtFilter?: string | null;
};

const SORT_COLUMN_TO_SORT_BY: Record<string, DesignSortBy> = {
  name: "name",
  outputPart: "catalogNumber",
  createdAt: "createdAt"
};

export function useDesignsQuery({ workspaceSlug, enabled, initialPage, sorting, searchQuery, createdAtFilter }: UseDesignsQueryOpts) {
  const activeSort = sorting[0];
  const sortBy: DesignSortBy = activeSort
    ? (SORT_COLUMN_TO_SORT_BY[activeSort.id] ?? "name")
    : "name";
  const sortDir = activeSort?.desc ? "desc" : "asc";

  const query = useListPages({
    queryKey: ["designs", workspaceSlug, { sorting, search: searchQuery, createdAt: createdAtFilter }],
    enabled,
    serverPage: initialPage,
    isPlainList: sorting.length === 0 && !searchQuery && !createdAtFilter,
    readPage: async (cursor) => {
      const result = await getDesignsPageForWorkspace({
        workspaceSlug,
        cursor,
        sortBy,
        sortDir,
        searchQuery,
        createdAtFilter
      });
      if (!result.ok) throw new Error(result.error);
      return result.data;
    }
  });

  const currentDesigns = useMemo(
    () => query.data?.pages.flatMap((p) => p.items) ?? [],
    [query.data]
  );
  const totalCount = query.data?.pages[0]?.totalCount ?? 0;
  const filteredCount = query.data?.pages[0]?.filteredCount;

  return {
    query,
    currentDesigns,
    totalCount,
    filteredCount,
    isLoading: query.isLoading,
    isError: query.isError,
    isFetchingNextPage: query.isFetchingNextPage,
    hasNextPage: query.hasNextPage,
    fetchNextPage: query.fetchNextPage
  };
}
