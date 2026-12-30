import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, mock, test } from "node:test";

import {
  InfiniteQueryObserver,
  MutationObserver,
  QueryClientProvider,
  QueryObserver,
  type QueryClient
} from "@tanstack/react-query";
import { createElement } from "react";
import { renderToString } from "react-dom/server";

import { renewShownCopy, SUPPLIER_ANSWER } from "../../src/app/list-copies";
import { createClientWithRenewal } from "../../src/app/page-renewal-provider";
import { useListPages } from "../../src/app/use-list-pages";

/** Which copy of a list the browser shows (#776), with the client the app gives its pages. */

type Order = { id: string };
type Page = { items: Order[]; nextCursor: string | null; totalCount: number; filteredCount: number };

function pageOf(...ids: string[]): Page {
  return {
    items: ids.map((id) => ({ id })),
    nextCursor: null,
    totalCount: ids.length,
    filteredCount: ids.length
  };
}

const plainKey = ["purchase-orders", "ws", { sorting: "", status: "" }];
const sortedKey = ["purchase-orders", "ws", { sorting: "supplier", status: "" }];
const filteredKey = ["purchase-orders", "ws", { sorting: "", status: "DRAFT" }];

let queryClient: QueryClient;

/** Opens the list and answers what its first drawing shows; null while it is loading. */
function draw(queryKey: unknown[], serverPage?: Page) {
  let shown: string[] | null = null;

  function List() {
    const query = useListPages<Order>({
      queryKey,
      serverPage,
      isPlainList: queryKey === plainKey,
      readPage: async () => pageOf("read")
    });
    shown = query.data?.pages.flatMap((page) => page.items.map((order) => order.id)) ?? null;
    return null;
  }

  renderToString(createElement(QueryClientProvider, { client: queryClient }, createElement(List)));
  return shown;
}

/** Puts a list on the screen, as a drawn page does; the answer takes it off again. */
function show(queryKey: unknown[], reads: { count: number } = { count: 0 }) {
  return new InfiniteQueryObserver(queryClient, {
    queryKey,
    initialPageParam: null as string | null,
    queryFn: async () => {
      reads.count += 1;
      return pageOf("read");
    },
    getNextPageParam: (lastPage: Page) => lastPage.nextCursor
  }).subscribe(() => {});
}

function isReadWhenOpened(queryKey: unknown[]) {
  const query = queryClient.getQueryCache().find({ queryKey });
  return !query || query.isStaleByTime(30_000);
}

async function save(answer: () => Promise<unknown> = async () => ({ ok: true })) {
  await new MutationObserver(queryClient, { mutationFn: answer, onError: () => {} }).mutate().catch(() => {});
}

beforeEach(() => {
  mock.timers.enable({ apis: ["Date", "setTimeout"], now: 1_000_000 });
  Object.assign(globalThis, { document: { querySelector: () => null } });
  queryClient = createClientWithRenewal(
    () => {},
    () => {}
  ).queryClient;
});

afterEach(() => {
  queryClient.clear();
  mock.timers.reset();
  Reflect.deleteProperty(globalThis, "document");
});

describe("a list opened again", () => {
  test("shows what came with the page, not the older copy: a change by Claude or the API", () => {
    draw(plainKey, pageOf("old"));
    mock.timers.tick(1000);

    assert.deepEqual(draw(plainKey, pageOf("new", "old")), ["new", "old"]);
    assert.equal(isReadWhenOpened(plainKey), false, "it is not read once more");
  });

  test("keeps the copy that is newer than what came with the page: going back", () => {
    const serverPage = pageOf("old");
    draw(plainKey, serverPage);
    mock.timers.tick(1000);
    queryClient.setQueryData(plainKey, { pages: [pageOf("new", "old")], pageParams: [null] });

    assert.deepEqual(draw(plainKey, serverPage), ["new", "old"]);
  });

  test("reads again what came with the page long ago", () => {
    const serverPage = pageOf("old");
    draw(plainKey, serverPage);
    queryClient.clear();
    mock.timers.tick(31_000);

    assert.deepEqual(draw(plainKey, serverPage), ["old"]);
    assert.equal(isReadWhenOpened(plainKey), true);
  });

  test("reads a sorted list again when the page was opened since", () => {
    queryClient.setQueryData(sortedKey, { pages: [pageOf("old")], pageParams: [null] });
    assert.equal(isReadWhenOpened(sortedKey), false);
    mock.timers.tick(1000);

    assert.deepEqual(draw(sortedKey, pageOf("new", "old")), ["old"]);
    assert.equal(isReadWhenOpened(sortedKey), true);
  });

  test("never starts a filtered list from the plain one", () => {
    assert.equal(draw(filteredKey, pageOf("ordered", "draft")), null);
  });

  test("is loading, not empty, when the server could not read it", () => {
    assert.equal(draw(plainKey, undefined), null);
  });
});

describe("a page drawn anew while its list is shown", () => {
  test("brings the list up to date", () => {
    draw(plainKey, pageOf("old"));
    const hide = show(plainKey);
    mock.timers.tick(1000);

    const serverPage = pageOf("new", "old");
    assert.deepEqual(draw(plainKey, serverPage), ["old"], "not in the middle of drawing");
    renewShownCopy(queryClient, plainKey, serverPage);
    assert.deepEqual(draw(plainKey, serverPage), ["new", "old"]);
    hide();
  });

  test("leaves a list that was scrolled on", () => {
    queryClient.setQueryData(plainKey, { pages: [pageOf("a"), pageOf("b")], pageParams: [null, "a"] });
    const hide = show(plainKey);
    mock.timers.tick(1000);

    const serverPage = pageOf("new");
    renewShownCopy(queryClient, plainKey, serverPage);
    assert.deepEqual(draw(plainKey, serverPage), ["a", "b"]);
    hide();
  });
});

describe("after a save", () => {
  test("an order made from a shopping list is in the orders at once, plain or sorted", async () => {
    draw(plainKey, pageOf("old"));
    queryClient.setQueryData(sortedKey, { pages: [pageOf("old")], pageParams: [null] });
    await save();

    assert.deepEqual(draw(plainKey, pageOf("new", "old")), ["new", "old"]);
    assert.equal(draw(sortedKey, pageOf("new", "old")), null, "read, never shown without the order");
  });

  test("so is one whose save got no answer: it may have been done", async () => {
    queryClient.setQueryData(sortedKey, { pages: [pageOf("old")], pageParams: [null] });
    await save(async () => {
      throw new TypeError("Failed to fetch");
    });

    assert.equal(draw(sortedKey), null);
  });

  test("what is on the screen stays, costs no read, and is read when opened again", async () => {
    const reads = { count: 0 };
    draw(plainKey, pageOf("old"));
    const hide = show(plainKey, reads);
    await save();

    assert.equal(reads.count, 0);
    assert.deepEqual(draw(plainKey), ["old"]);
    hide();
    assert.equal(isReadWhenOpened(plainKey), true);
  });

  test("a supplier's answer is not asked for again", async () => {
    const queryKey = ["digikey-search", "ws", "LM358"];
    const search = new QueryObserver(queryClient, {
      queryKey,
      queryFn: async () => "answer",
      meta: SUPPLIER_ANSWER
    });
    const close = search.subscribe(() => {});
    await search.refetch();
    await save();
    assert.equal(isReadWhenOpened(queryKey), false);

    close();
    await save();
    assert.equal(queryClient.getQueryData(queryKey), "answer");
  });
});
