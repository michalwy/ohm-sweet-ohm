"use client";

import { useEffect } from "react";
import { keepPreviousData, useInfiniteQuery, useQueryClient, type QueryKey } from "@tanstack/react-query";

import { arrivedAt, renewCopyBeforeShown, renewShownCopy, toListPages } from "@/app/list-copies";
import type { ListPage } from "@/server/pagination";

type UseListPagesOptions<TItem> = {
  /** Holds everything the list is narrowed and sorted by. */
  queryKey: QueryKey;
  /** The first page of the plain list, read by the server for the page. Missing when it could not be read. */
  serverPage?: ListPage<TItem>;
  /** Nothing in the key narrows or sorts the list, so that `serverPage` is its first page. */
  isPlainList: boolean;
  /** When false nothing is read and nothing shown. Defaults to true. */
  enabled?: boolean;
  readPage: (cursor: string | null) => Promise<ListPage<TItem>>;
};

/** The pages of an endless list that starts with what the server drew into the page (#776). */
export function useListPages<TItem>({
  queryKey,
  serverPage,
  isPlainList,
  enabled = true,
  readPage
}: UseListPagesOptions<TItem>) {
  const queryClient = useQueryClient();

  if (serverPage && enabled) {
    renewCopyBeforeShown(queryClient, queryKey, serverPage, isPlainList);
  }

  useEffect(() => {
    if (serverPage && isPlainList) {
      renewShownCopy(queryClient, queryKey, serverPage);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only a page drawn anew brings something newer
  }, [serverPage]);

  const start = isPlainList && enabled ? serverPage : undefined;

  return useInfiniteQuery({
    // While it is not known yet what narrows the list, a copy of another list must not be shown in its place.
    queryKey: enabled ? queryKey : [...queryKey, "not-asked"],
    enabled,
    initialPageParam: null as string | null,
    queryFn: ({ pageParam }) => readPage(pageParam),
    getNextPageParam: (lastPage) => lastPage.nextCursor,
    placeholderData: keepPreviousData,
    initialData: start && toListPages(start),
    initialDataUpdatedAt: start && arrivedAt(start)
  });
}
