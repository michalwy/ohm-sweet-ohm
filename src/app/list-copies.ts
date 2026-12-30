import type { InfiniteData, Query, QueryClient, QueryKey } from "@tanstack/react-query";

import type { ListPage } from "@/server/pagination";

/**
 * When a copy the browser keeps of something it has read is not to be shown again (#776). Without React,
 * so that it is tested with the query library alone; `use-list-pages.ts` and the
 * `PageRenewalProvider` connect it to the pages.
 */

export type ListPages<TItem> = InfiniteData<ListPage<TItem>, string | null>;

/**
 * `meta` of a read that asks DigiKey or TME. Nothing saved here changes their answer, and asking again costs a
 * request of the workspace's allowance, so a save leaves it.
 */
export const SUPPLIER_ANSWER = { supplierAnswer: true };

const arrivals = new WeakMap<object, number>();

/**
 * When the first page of a list, which the server drew into the page, came to the browser. Going back
 * brings the same object again, and with it the time it first came.
 */
export function arrivedAt(serverPage: object) {
  let arrival = arrivals.get(serverPage);

  if (arrival === undefined) {
    arrival = Date.now();
    arrivals.set(serverPage, arrival);
  }

  return arrival;
}

export function toListPages<TItem>(serverPage: ListPage<TItem>): ListPages<TItem> {
  return { pages: [serverPage], pageParams: [null] };
}

function findOlderCopy(queryClient: QueryClient, queryKey: QueryKey, serverPage: object) {
  const query = queryClient.getQueryCache().find<unknown, Error, ListPages<unknown>>({ queryKey, exact: true });

  return query?.state.data && query.state.dataUpdatedAt < arrivedAt(serverPage) ? query : undefined;
}

/**
 * Before a list is shown: the page has been opened since this list was read. What came with the page takes the
 * place of the older copy, or, where that is another list (sorted, filtered), has the copy read again.
 */
export function renewCopyBeforeShown<TItem>(
  queryClient: QueryClient,
  queryKey: QueryKey,
  serverPage: ListPage<TItem>,
  isThisList: boolean
) {
  const query = findOlderCopy(queryClient, queryKey, serverPage);

  // What is on the screen already is not changed while something is being drawn.
  if (!query || query.getObserversCount() > 0) {
    return;
  }

  if (isThisList) {
    queryClient.setQueryData(queryKey, toListPages(serverPage), { updatedAt: arrivedAt(serverPage) });
  } else {
    query.invalidate();
  }
}

/**
 * The page was drawn anew while its list is on the screen. A list scrolled past its first page stays:
 * it would jump back to the top, and the save that had the page drawn anew has the list read again itself.
 */
export function renewShownCopy<TItem>(queryClient: QueryClient, queryKey: QueryKey, serverPage: ListPage<TItem>) {
  const query = findOlderCopy(queryClient, queryKey, serverPage);

  if (query?.state.data?.pages.length === 1) {
    queryClient.setQueryData(queryKey, toListPages(serverPage), { updatedAt: arrivedAt(serverPage) });
  }
}

/**
 * After a save. It knows what its own page shows and has that read again; what else it changed, on another
 * page or in a panel that is closed, it does not know. So nothing read before it is shown again: what is not on the
 * screen goes, and what is there is read again when something else opens it. Nothing is read for it now.
 */
export function forgetCopiesAfterSave(queryClient: QueryClient) {
  const isOurs = (query: Query) => query.meta?.supplierAnswer !== true;

  queryClient.removeQueries({ predicate: (query) => isOurs(query) && query.getObserversCount() === 0 });
  void queryClient.invalidateQueries({ predicate: isOurs, refetchType: "none" });
}
