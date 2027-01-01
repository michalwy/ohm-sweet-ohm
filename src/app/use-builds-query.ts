"use client";

import { useMemo } from "react";

import type { SortingState } from "@tanstack/react-table";

import { useListPages } from "@/app/use-list-pages";
import { getBuildsPageForWorkspace } from "@/server/builds/buildActions";
import type { BuildSortBy, BuildState, BuildSummary } from "@/server/builds/builds";
import type { ListPage } from "@/server/pagination";

export type { BuildSummary };

type UseBuildsQueryOpts = {
  workspaceSlug: string;
  /** When false nothing is read. */
  enabled: boolean;
  initialPage?: ListPage<BuildSummary>;
  /** Pre-filter the list to a single build (set when navigating here via an entity link). */
  pinnedId?: string | null;
  sorting?: SortingState;
  searchQuery?: string | null;
  /** None means all. */
  stateFilter: BuildState[];
  createdAtFilter?: string | null;
  designIdFilter?: string | null;
};

export function useBuildsQuery({ workspaceSlug, enabled, initialPage, pinnedId, sorting, searchQuery, stateFilter, createdAtFilter, designIdFilter }: UseBuildsQueryOpts) {
  const sortBy = sorting?.[0]?.id as BuildSortBy | undefined;
  const sortDir = sorting?.[0] ? (sorting[0].desc ? "desc" : "asc") : undefined;

  const query = useListPages({
    queryKey: ["builds", workspaceSlug, { pinnedId, sortBy, sortDir, search: searchQuery, state: stateFilter, createdAt: createdAtFilter, design: designIdFilter }],
    enabled,
    serverPage: initialPage,
    isPlainList: !pinnedId && !sortBy && !searchQuery && stateFilter.length === 0 && !createdAtFilter && !designIdFilter,
    readPage: async (cursor) => {
      const result = await getBuildsPageForWorkspace({
        workspaceSlug,
        cursor,
        pinnedId,
        sortBy,
        sortDir,
        searchQuery,
        stateFilter,
        createdAtFilter,
        designIdFilter
      });
      if (!result.ok) throw new Error(result.error);
      return result.data;
    }
  });

  const currentBuilds = useMemo(
    () => query.data?.pages.flatMap((p) => p.items) ?? [],
    [query.data]
  );
  const totalCount = query.data?.pages[0]?.totalCount ?? 0;
  const filteredCount = query.data?.pages[0]?.filteredCount;

  return {
    currentBuilds,
    totalCount,
    filteredCount,
    isLoading: query.isLoading,
    isError: query.isError,
    isFetchingNextPage: query.isFetchingNextPage,
    hasNextPage: query.hasNextPage,
    fetchNextPage: query.fetchNextPage
  };
}
