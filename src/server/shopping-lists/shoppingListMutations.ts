import "server-only";

import { Prisma } from "@/generated/prisma/client";
import { readWorkspace, workspaceDb } from "@/server/db/prisma";
import { parseDecimalInput } from "@/server/numbers";
import { lockPartsInIdOrder, lockStillDivisible } from "@/server/inventory/partLocks";
import {
  estimatedItemFigures,
  getPurchaseOrderCreateDefaults,
  lockPurchaseOrder,
  recomputeOrderTotalsFromItems,
  resolveDraftOrderRate,
  withGeneratedOrderNumber
} from "@/server/purchase-orders/purchaseOrderMutations";
import {
  lockPurchaseOrdersMadeFromList,
  lockShoppingList,
  lockShoppingListItems
} from "@/server/shopping-lists/shoppingListLocks";
import type { PartLifecycleStatus } from "@/lib/partLifecycle";
import { getShoppingListStatus, type ShoppingListStatus } from "@/lib/shoppingListStatus";
import { deserializeDateRangeFilter, dateRangeToUtcBounds } from "@/app/date-range-filter-value";
import {
  estimateShoppingListLines,
  NO_LINE_ESTIMATE,
  readOrderPriceProposals,
  type OrderPriceProposal,
  type ShoppingListEstimate,
  type ShoppingListLineEstimate
} from "@/server/shopping-lists/shoppingListEstimates";
import {
  decodeListCursor,
  encodeListCursor,
  getListPageSize,
  type ListPage
} from "@/server/pagination";
import { countUse } from "@/server/telemetry/usage";

export type ShoppingListItem = {
  id: string;
  partId: string;
  partCatalogNumber: string;
  partDescription: string | null;
  manufacturerName: string;
  /** The part's status now, not when it was added (#634). */
  partLifecycleStatus: PartLifecycleStatus | null;
  quantity: string;
  description: string | null;
  orderedInPurchaseOrderId: string | null;
  orderedInPurchaseOrderNumber: string | null;
  orderedInPurchaseOrderSupplierName: string | null;
} & ShoppingListLineEstimate;

export type ShoppingListDetail = {
  id: string;
  name: string;
  description: string | null;
  status: ShoppingListStatus;
  createdAt: string;
  updatedAt: string;
  createdByName: string | null;
  items: ShoppingListItem[];
} & ShoppingListEstimate;

export type ShoppingListSummary = {
  id: string;
  name: string;
  description: string | null;
  status: ShoppingListStatus;
  itemCount: number;
  createdAt: string;
  updatedAt: string;
  createdByName: string | null;
};

export type ShoppingListSortBy = "name" | "itemCount" | "createdAt";
export type ShoppingListSortDirection = "asc" | "desc";

export type ShoppingListsPageInput = {
  cursor?: string | null;
  pageSize?: number | null;
  sortBy?: ShoppingListSortBy | null;
  sortDirection?: ShoppingListSortDirection | null;
  pinnedId?: string | null;
  searchQuery?: string | null;
  createdAtFilter?: string | null;
  /** Only lists of this status; every list without it. */
  status?: ShoppingListStatus | null;
};

type NameCursor = { name: string; id: string };
type CreatedAtCursor = { createdAt: string; id: string };
type OffsetCursor = { offset: number };

/** An item that is on no purchase order, as its badge has it: a draft counts as one. */
const OPEN_ITEM: Prisma.ShoppingListItemWhereInput = { purchaseOrderItems: { none: {} } };

/** The same rule as `getShoppingListStatus`, for the database. */
const STATUS_WHERE: Record<ShoppingListStatus, Prisma.ShoppingListWhereInput> = {
  open: { OR: [{ items: { none: {} } }, { items: { some: OPEN_ITEM } }] },
  ordered: { items: { some: {}, none: OPEN_ITEM } }
};

export async function getShoppingLists(
  workspaceId: string,
  input: ShoppingListsPageInput = {}
): Promise<ListPage<ShoppingListSummary>> {
  return readWorkspace(workspaceId, (db) => readShoppingLists(db, workspaceId, input));
}

async function readShoppingLists(
  db: Prisma.TransactionClient,
  workspaceId: string,
  input: ShoppingListsPageInput
): Promise<ListPage<ShoppingListSummary>> {
  const size = getListPageSize(input.pageSize);
  const sortBy = input.sortBy ?? "createdAt";
  const dir = input.sortDirection ?? (sortBy === "createdAt" ? "desc" : "asc");

  const selectShape = {
    id: true,
    name: true,
    description: true,
    createdAt: true,
    updatedAt: true,
    createdByUser: { select: { name: true } },
    _count: { select: { items: true } }
  } as const;

  const baseWhere: Prisma.ShoppingListWhereInput = { workspaceId };
  const whereClauses: Prisma.ShoppingListWhereInput[] = [baseWhere];
  if (input.searchQuery) {
    whereClauses.push({ name: { contains: input.searchQuery, mode: "insensitive" } });
  }
  if (input.createdAtFilter) {
    const parsed = deserializeDateRangeFilter(input.createdAtFilter);
    if (parsed) whereClauses.push({ createdAt: dateRangeToUtcBounds(parsed) });
  }
  if (input.status) {
    whereClauses.push(STATUS_WHERE[input.status]);
  }
  const filteredWhere: Prisma.ShoppingListWhereInput =
    whereClauses.length > 1 ? { AND: whereClauses } : baseWhere;
  const hasFilters = whereClauses.length > 1;

  const totalCount = await db.shoppingList.count({ where: baseWhere });
  const filteredCount = hasFilters
    ? await db.shoppingList.count({ where: filteredWhere })
    : totalCount;

  if (input.pinnedId) {
    const list = await db.shoppingList.findFirst({
      where: { id: input.pinnedId, workspaceId },
      select: selectShape
    });
    return {
      items: list ? await toSummaries([list]) : [],
      nextCursor: null,
      totalCount,
      filteredCount: list ? 1 : 0
    };
  }

  async function toSummaries(
    rows: Array<{
      id: string;
      name: string;
      description: string | null;
      createdAt: Date;
      updatedAt: Date;
      createdByUser: { name: string | null } | null;
      _count: { items: number };
    }>
  ): Promise<ShoppingListSummary[]> {
    // One query for the whole page, and none where the filter has said it already. A list asked for by its
    // id is found whatever the filter.
    const known = input.pinnedId ? null : input.status;
    const openItems = known
      ? []
      : await db.shoppingListItem.groupBy({
          by: ["shoppingListId"],
          where: { shoppingListId: { in: rows.map((row) => row.id) }, ...OPEN_ITEM },
          _count: { _all: true }
        });
    const openItemCounts = new Map(openItems.map((group) => [group.shoppingListId, group._count._all]));

    return rows.map((list) => ({
      id: list.id,
      name: list.name,
      description: list.description,
      status:
        known ??
        getShoppingListStatus({
          itemCount: list._count.items,
          openItemCount: openItemCounts.get(list.id) ?? 0
        }),
      itemCount: list._count.items,
      createdAt: list.createdAt.toISOString(),
      updatedAt: list.updatedAt.toISOString(),
      createdByName: list.createdByUser?.name ?? null
    }));
  }

  if (sortBy === "itemCount") {
    // Load all matching, sort in-memory, slice with offset cursor
    const cursor = decodeListCursor<OffsetCursor>(input.cursor);
    const offset = cursor?.offset ?? 0;

    // Sorted with the id as the tie-break, so every page sees the same order (#464).
    const all = await db.shoppingList.findMany({
      where: filteredWhere,
      orderBy: { id: "asc" },
      select: selectShape
    });

    all.sort((a, b) => {
      const diff = a._count.items - b._count.items || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
      return dir === "asc" ? diff : -diff;
    });

    const sliced = all.slice(offset, offset + size + 1);
    const hasMore = sliced.length > size;
    const items = await toSummaries(sliced.slice(0, size));
    const nextCursor = hasMore
      ? encodeListCursor<OffsetCursor>({ offset: offset + size })
      : null;

    return { items, nextCursor, totalCount, filteredCount };
  }

  if (sortBy === "name") {
    const cursor = decodeListCursor<NameCursor>(input.cursor);

    const rows = await db.shoppingList.findMany({
      where: {
        ...filteredWhere,
        ...(cursor
          ? {
              OR: [
                { name: dir === "asc" ? { gt: cursor.name } : { lt: cursor.name } },
                { name: cursor.name, id: dir === "asc" ? { gt: cursor.id } : { lt: cursor.id } }
              ]
            }
          : {})
      },
      orderBy: [{ name: dir }, { id: dir }],
      take: size + 1,
      select: selectShape
    });

    const hasMore = rows.length > size;
    const items = await toSummaries(rows.slice(0, size));
    const last = items[items.length - 1];
    const nextCursor =
      hasMore && last
        ? encodeListCursor<NameCursor>({ name: last.name, id: last.id })
        : null;

    return { items, nextCursor, totalCount, filteredCount };
  }

  // Default: createdAt sort
  const cursor = decodeListCursor<CreatedAtCursor>(input.cursor);
  const createdAtDir = dir === "asc" ? "asc" : "desc";

  const rows = await db.shoppingList.findMany({
    where: {
      ...filteredWhere,
      ...(cursor
        ? {
            OR: [
              {
                createdAt:
                  createdAtDir === "desc"
                    ? { lt: new Date(cursor.createdAt) }
                    : { gt: new Date(cursor.createdAt) }
              },
              {
                createdAt: new Date(cursor.createdAt),
                id: createdAtDir === "desc" ? { lt: cursor.id } : { gt: cursor.id }
              }
            ]
          }
        : {})
    },
    // The id breaks ties in the same direction as the cursor reads them (#464).
    orderBy: [{ createdAt: createdAtDir }, { id: createdAtDir }],
    take: size + 1,
    select: selectShape
  });

  const hasMore = rows.length > size;
  const items = await toSummaries(rows.slice(0, size));
  const last = items[items.length - 1];
  const nextCursor =
    hasMore && last
      ? encodeListCursor<CreatedAtCursor>({ createdAt: last.createdAt, id: last.id })
      : null;

  return { items, nextCursor, totalCount, filteredCount };
}

/**
 * A list with its items and, unless `estimates` is false, what it will cost from the parts' supplier
 * price lists (#421). Leaving estimates out skips the price and exchange-rate reads (their fields
 * are then empty), for callers that only need the items.
 */
export async function getShoppingListDetail(
  workspaceId: string,
  listId: string,
  options: { estimates?: boolean } = {}
): Promise<ShoppingListDetail | null> {
  const list = await workspaceDb(workspaceId).shoppingList.findFirst({
    where: { id: listId, workspaceId },
    select: {
      id: true,
      name: true,
      description: true,
      createdAt: true,
      updatedAt: true,
      createdByUser: { select: { name: true } },
      items: {
        // The id breaks the tie of items that one save added (#808).
        orderBy: [{ createdAt: "asc" }, { id: "asc" }],
        select: {
          id: true,
          partId: true,
          quantity: true,
          description: true,
          part: {
            select: {
              catalogNumber: true,
              description: true,
              lifecycleStatus: true,
              manufacturer: { select: { name: true } }
            }
          },
          purchaseOrderItems: {
            select: {
              purchaseOrderId: true,
              purchaseOrder: {
                select: {
                  orderNumber: true,
                  supplier: { select: { name: true } }
                }
              }
            },
            take: 1
          }
        }
      }
    }
  });

  if (!list) return null;

  const estimate =
    options.estimates === false
      ? null
      : await estimateShoppingListLines(
          workspaceId,
          list.items.map((item) => ({
            id: item.id,
            partId: item.partId,
            quantity: item.quantity,
            ordered: item.purchaseOrderItems.length > 0
          }))
        );

  return {
    id: list.id,
    name: list.name,
    description: list.description,
    status: getShoppingListStatus({
      itemCount: list.items.length,
      openItemCount: list.items.filter((item) => item.purchaseOrderItems.length === 0).length
    }),
    createdAt: list.createdAt.toISOString(),
    updatedAt: list.updatedAt.toISOString(),
    createdByName: list.createdByUser?.name ?? null,
    items: list.items.map((item) => ({
      id: item.id,
      partId: item.partId,
      partCatalogNumber: item.part.catalogNumber,
      partDescription: item.part.description,
      manufacturerName: item.part.manufacturer.name,
      partLifecycleStatus: item.part.lifecycleStatus,
      // Plain notation (never 1e-8), so a form that sends it back sends a plain decimal (#456).
      quantity: item.quantity.toFixed(),
      description: item.description,
      orderedInPurchaseOrderId: item.purchaseOrderItems[0]?.purchaseOrderId ?? null,
      orderedInPurchaseOrderNumber: item.purchaseOrderItems[0]?.purchaseOrder.orderNumber ?? null,
      orderedInPurchaseOrderSupplierName: item.purchaseOrderItems[0]?.purchaseOrder.supplier.name ?? null,
      ...(estimate?.lines.get(item.id) ?? NO_LINE_ESTIMATE)
    })),
    primaryCurrency: estimate?.list.primaryCurrency ?? "",
    estimatedTotal: estimate?.list.estimatedTotal ?? "0.00",
    linesWithoutPrice: estimate?.list.linesWithoutPrice ?? 0,
    oldExchangeRates: estimate?.list.oldExchangeRates ?? []
  };
}

export async function createShoppingList(input: {
  workspaceId: string;
  name: string;
  description?: string | null;
  createdByUserId?: string | null;
}) {
  const name = input.name.trim();
  if (!name) throw new Error("name-required");

  return workspaceDb(input.workspaceId).shoppingList.create({
    data: {
      workspaceId: input.workspaceId,
      name,
      description: normalizeOptionalText(input.description),
      createdByUserId: input.createdByUserId ?? null
    }
  });
}

export async function updateShoppingList(input: {
  workspaceId: string;
  listId: string;
  name: string;
  description?: string | null;
}) {
  const name = input.name.trim();
  if (!name) throw new Error("name-required");

  await assertListBelongsToWorkspace(input.workspaceId, input.listId);

  return workspaceDb(input.workspaceId).$transaction(async (tx) => {
    // A list deleted at the same moment answers not found, not a server error (#498).
    await lockShoppingList(tx, input.workspaceId, input.listId);
    return tx.shoppingList.update({
      where: { id: input.listId },
      data: {
        name,
        description: normalizeOptionalText(input.description)
      }
    });
  });
}

export async function deleteShoppingList(input: {
  workspaceId: string;
  listId: string;
}) {
  await assertListBelongsToWorkspace(input.workspaceId, input.listId);

  await workspaceDb(input.workspaceId).$transaction(async (tx) => {
    // The orders made from the list (deleting it unlinks them), the list's lock, then its items',
    // before reading which still count as planned (#458).
    await lockPurchaseOrdersMadeFromList(tx, input.listId);
    await lockShoppingList(tx, input.workspaceId, input.listId);
    const itemIds = await tx.shoppingListItem.findMany({
      where: { shoppingListId: input.listId },
      select: { id: true }
    });
    await lockShoppingListItems(tx, itemIds.map((item) => item.id));
    const items = await tx.shoppingListItem.findMany({
      where: { shoppingListId: input.listId },
      select: {
        partId: true,
        quantity: true,
        purchaseOrderItems: { select: { id: true }, take: 1 }
      }
    });

    // Every part it changes, in one statement, in id order (#463).
    await lockPartsInIdOrder(tx, input.workspaceId, items.map((item) => item.partId));

    await tx.shoppingList.delete({ where: { id: input.listId } });

    const deltaByPartId = sumQtyByPartId(
      items.filter((item) => item.purchaseOrderItems.length === 0)
    );

    for (const [partId, delta] of deltaByPartId) {
      await tx.part.update({
        where: { id: partId },
        data: { plannedQty: { decrement: delta } }
      });
    }
  });
}

export async function addShoppingListItem(input: {
  workspaceId: string;
  listId: string;
  partId: string;
  quantity: string;
  description?: string | null;
}) {
  await assertListBelongsToWorkspace(input.workspaceId, input.listId);

  const quantity = parseQuantity(input.quantity);

  const part = await assertPartBelongsToWorkspace(input.workspaceId, input.partId);
  assertQuantityFitsPart(quantity, part);

  return workspaceDb(input.workspaceId).$transaction(async (tx) => {
    // A list deleted at the same moment answers not found, not a server error (#498).
    await lockShoppingList(tx, input.workspaceId, input.listId);
    // Before the insert, whose foreign key takes a share of the part's lock (#596).
    if (!quantity.isInteger() && !(await lockStillDivisible(tx, input.workspaceId, [input.partId]))) {
      throw new Error("fractional-quantity-not-allowed");
    }
    const item = await tx.shoppingListItem.create({
      data: {
        shoppingListId: input.listId,
        partId: input.partId,
        quantity,
        description: normalizeOptionalText(input.description)
      }
    });

    await tx.part.update({
      where: { id: input.partId },
      data: { plannedQty: { increment: quantity } }
    });

    return item;
  });
}

/**
 * Adds several parts to a list at once, as the UI's bulk add, the low-stock list and the shortage
 * add do: a part already on the list, on a line not yet put on an order, gets its quantity added to
 * that line (keeping the line's description); any other part gets a new line. Shared by the server
 * action and the API (#281).
 *
 * A row may carry a note (a part's quick add does, #592): it becomes the new line's description, or
 * is added to the open line's own, so neither is lost.
 *
 * All rows or none, in one transaction under the list's lock (#489): a part named twice in one call
 * ends as one line holding the sum, and each quantity is added to what the line holds when it is
 * applied, so overlapping bulk adds each add theirs.
 */
export async function addShoppingListItems(input: {
  workspaceId: string;
  listId: string;
  items: Array<{ partId: string; quantity: string; description?: string | null }>;
}): Promise<{ addedCount: number }> {
  await assertListBelongsToWorkspace(input.workspaceId, input.listId);

  // Every quantity is checked before anything is added, so one bad row adds nothing (#456, #461).
  await assertBulkQuantities(input.workspaceId, input.items);
  const quantityByPartId = sumBulkRowsByPartId(input.items);
  const noteByPartId = joinBulkNotesByPartId(input.items);

  await workspaceDb(input.workspaceId).$transaction(async (tx) => {
    // The list's lock, then its lines', read after taking them: an overlapping bulk add, conversion
    // or deletion of the list runs before or after this one (#458, #489).
    await lockShoppingList(tx, input.workspaceId, input.listId);
    const partIds = [...quantityByPartId.keys()];
    const candidates = await tx.shoppingListItem.findMany({
      where: { shoppingListId: input.listId, partId: { in: partIds } },
      select: { id: true }
    });
    await lockShoppingListItems(tx, candidates.map((item) => item.id));
    const openLines = await tx.shoppingListItem.findMany({
      where: { shoppingListId: input.listId, partId: { in: partIds }, purchaseOrderItems: { none: {} } },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
      select: { id: true, partId: true, description: true }
    });
    const openLineByPartId = new Map<string, (typeof openLines)[number]>();
    for (const line of openLines) {
      if (!openLineByPartId.has(line.partId)) openLineByPartId.set(line.partId, line);
    }

    // Every part it changes, in one statement, in id order (#463).
    await lockPartsInIdOrder(tx, input.workspaceId, partIds);
    const fractionIds = input.items.filter((item) => !parseQuantity(item.quantity).isInteger()).map((item) => item.partId);
    if (!(await lockStillDivisible(tx, input.workspaceId, fractionIds))) {
      throw new Error("fractional-quantity-not-allowed");
    }

    for (const [partId, quantity] of quantityByPartId) {
      const line = openLineByPartId.get(partId);
      const note = noteByPartId.get(partId);
      if (line) {
        await tx.shoppingListItem.update({
          where: { id: line.id },
          data: {
            quantity: { increment: quantity },
            ...(note ? { description: joinNotes(line.description, note) } : {})
          }
        });
      } else {
        await tx.shoppingListItem.create({
          data: { shoppingListId: input.listId, partId, quantity, description: note ?? null }
        });
      }
      await tx.part.update({
        where: { id: partId },
        data: { plannedQty: { increment: quantity } }
      });
    }
  });

  return { addedCount: input.items.length };
}

export async function updateShoppingListItem(input: {
  workspaceId: string;
  listId: string;
  itemId: string;
  quantity: string;
  description?: string | null;
}) {
  await assertItemBelongsToList(input.workspaceId, input.listId, input.itemId);

  const newQuantity = parseQuantity(input.quantity);

  return workspaceDb(input.workspaceId).$transaction(async (tx) => {
    // Read under the item's lock: an overlapping edit or conversion runs before or after (#458).
    await lockShoppingListItems(tx, [input.itemId]);
    // An item removed at the same moment answers not found, not a server error (#498).
    const oldItem = await tx.shoppingListItem.findUnique({
      where: { id: input.itemId },
      select: {
        partId: true,
        quantity: true,
        part: { select: { divisible: true } },
        purchaseOrderItems: { select: { id: true }, take: 1 }
      }
    });
    if (!oldItem) throw new Error("shopping-list-item-not-found");
    // A fraction already stored (before #461) may stay while the description is edited.
    if (!newQuantity.equals(oldItem.quantity)) {
      assertQuantityFitsPart(newQuantity, oldItem.part);
      // Read again under the part's lock, which the check above was made without (#744).
      if (!newQuantity.isInteger() && !(await lockStillDivisible(tx, input.workspaceId, [oldItem.partId]))) {
        throw new Error("fractional-quantity-not-allowed");
      }
    }

    const updated = await tx.shoppingListItem.update({
      where: { id: input.itemId },
      data: {
        quantity: newQuantity,
        description: normalizeOptionalText(input.description)
      }
    });

    if (oldItem.purchaseOrderItems.length === 0) {
      const delta = newQuantity.minus(oldItem.quantity);
      if (!delta.isZero()) {
        await tx.part.update({
          where: { id: oldItem.partId },
          data: { plannedQty: { increment: delta } }
        });
      }
    }

    return updated;
  });
}

export async function removeShoppingListItem(input: {
  workspaceId: string;
  listId: string;
  itemId: string;
}) {
  await assertItemBelongsToList(input.workspaceId, input.listId, input.itemId);

  await workspaceDb(input.workspaceId).$transaction(async (tx) => {
    // Read under the item's lock: an overlapping edit or conversion runs before or after (#458).
    await lockShoppingListItems(tx, [input.itemId]);
    // An item removed at the same moment answers not found, not a server error (#498).
    const item = await tx.shoppingListItem.findUnique({
      where: { id: input.itemId },
      select: { partId: true, quantity: true, purchaseOrderItems: { select: { id: true }, take: 1 } }
    });
    if (!item) throw new Error("shopping-list-item-not-found");

    await tx.shoppingListItem.delete({ where: { id: input.itemId } });

    if (item.purchaseOrderItems.length === 0) {
      await tx.part.update({
        where: { id: item.partId },
        data: { plannedQty: { decrement: item.quantity } }
      });
    }
  });
}

type ConvertShoppingListInput = {
  workspaceId: string;
  listId: string;
  selectedItemIds: string[];
  supplierId?: string | null;
  existingOrderId?: string | null;
  /** Who creates the order, when a new one is made. */
  createdByUserId?: string | null;
};

export async function convertShoppingListToOrder(input: ConvertShoppingListInput) {
  const order = await convertListItems(input);

  // An item is converted once, so the items name the conversion.
  countUse("shopping_list_converted", {
    workspaceId: input.workspaceId,
    work: [...input.selectedItemIds].sort().join(" ")
  });

  return order;
}

async function convertListItems(input: ConvertShoppingListInput) {
  if (input.selectedItemIds.length === 0) {
    throw new Error("no-items-selected");
  }
  if (!input.supplierId && !input.existingOrderId) {
    throw new Error("supplier-or-order-required");
  }

  await assertListBelongsToWorkspace(input.workspaceId, input.listId);

  // Under the list items' locks, read after taking them: of two overlapping conversions of the
  // same items the second sees the first's order items and is refused, as it is when the two run
  // one after the other (#458).
  const takeItems = async (
    tx: Prisma.TransactionClient,
    order: { supplierId: string; currency: string | null; taxRate: Prisma.Decimal | null },
    prices: ProposedPrices
  ) => {
    await lockShoppingList(tx, input.workspaceId, input.listId);
    await lockShoppingListItems(tx, input.selectedItemIds);
    const items = await tx.shoppingListItem.findMany({
      where: {
        id: { in: input.selectedItemIds },
        shoppingListId: input.listId
      },
      orderBy: { id: "asc" },
      select: {
        id: true,
        partId: true,
        quantity: true,
        description: true,
        _count: { select: { purchaseOrderItems: true } }
      }
    });

    if (items.length === 0) throw new Error("items-not-found");

    const alreadyConverted = items.some((i) => i._count.purchaseOrderItems > 0);
    if (alreadyConverted) throw new Error("items-already-on-order");

    // Every part in one statement, in id order, before the order's items are written: each item's
    // foreign key takes a share of its part's lock, in the items' order (#596).
    await lockPartsInIdOrder(tx, input.workspaceId, items.map((item) => item.partId));

    // A list item stops counting as planned and its order item, of a draft, counts with the same
    // quantity instead (#407): the planned quantity does not move.
    return items.map((item) => ({
      partId: item.partId,
      sourceShoppingListItemId: item.id,
      quantity: item.quantity,
      notes: item.description,
      ...estimatedItemFigures(order, prices.propose?.(item, order) ?? null, item.quantity, prices.primaryRate)
    }));
  };

  if (input.existingOrderId) {
    const existingOrderId = input.existingOrderId;
    const target = await workspaceDb(input.workspaceId).purchaseOrder.findFirst({
      where: { id: existingOrderId, workspaceId: input.workspaceId },
      select: { currency: true }
    });
    if (!target) throw new Error("purchase-order-not-found");
    // The currency is fixed once the order exists (#502), so what is read here holds under the lock.
    const prices = await readProposedPrices(input.workspaceId, input.listId, input.selectedItemIds, target.currency);
    return workspaceDb(input.workspaceId).$transaction(async (tx) => {
      // The order's lock first, as every other item change and transition of an order takes it:
      // the items are added to the order as it is now, a draft or refused (#370, #458).
      const order = await lockPurchaseOrder(tx, input.workspaceId, existingOrderId);
      if (order.status !== "DRAFT") throw new Error("order-not-in-draft");
      const newItems = await takeItems(tx, order, prices);

      await tx.purchaseOrderItem.createMany({
        data: newItems.map((item) => ({ ...item, purchaseOrderId: existingOrderId }))
      });
      await recomputeOrderTotalsFromItems(tx, existingOrderId);

      return tx.purchaseOrder.findUniqueOrThrow({ where: { id: existingOrderId } });
    });
  }

  const supplier = await workspaceDb(input.workspaceId).organization.findFirst({
    where: { id: input.supplierId!, workspaceId: input.workspaceId }
  });
  if (!supplier) throw new Error("supplier-not-found");

  // A new order gets what an order made in the New order dialog or by create_purchase_order gets:
  // the supplier's, else the workspace's, currency, tax rate and price entry mode, the supplier's platform, a generated
  // order number and its creator (#373).
  const defaults = await getPurchaseOrderCreateDefaults(input.workspaceId, input.supplierId!);
  const taxRate = defaults.taxRate ? new Prisma.Decimal(defaults.taxRate) : null;
  const prices = await readProposedPrices(input.workspaceId, input.listId, input.selectedItemIds, defaults.currency);
  // One transaction per attempt: a clashing order number aborts it, and the next attempt takes
  // the items' locks again.
  return withGeneratedOrderNumber(input.workspaceId, (orderNumber) =>
    workspaceDb(input.workspaceId).$transaction(async (tx) => {
      const newItems = await takeItems(
        tx,
        { supplierId: input.supplierId!, currency: defaults.currency, taxRate },
        prices
      );
      const order = await tx.purchaseOrder.create({
        data: {
          workspaceId: input.workspaceId,
          supplierId: input.supplierId!,
          createdByUserId: input.createdByUserId ?? null,
          orderNumber,
          currency: defaults.currency,
          taxRate,
          priceEntryMode: defaults.priceEntryMode,
          platform: defaults.platform,
          sourceShoppingListId: input.listId,
          items: { create: newItems }
        }
      });
      await recomputeOrderTotalsFromItems(tx, order.id);
      return tx.purchaseOrder.findUniqueOrThrow({ where: { id: order.id } });
    })
  );
}

/** What a list's items are priced from on an order: their proposed prices and the order's primary rate. */
type ProposedPrices = { propose: OrderPriceProposal | null; primaryRate: Prisma.Decimal | null };

/** Read before the transaction, which never waits for the rate provider (#411, #712). */
async function readProposedPrices(
  workspaceId: string,
  listId: string,
  itemIds: string[],
  currency: string | null
): Promise<ProposedPrices> {
  const items = await workspaceDb(workspaceId).shoppingListItem.findMany({
    where: { id: { in: itemIds }, shoppingListId: listId },
    select: { partId: true }
  });
  const propose = await readOrderPriceProposals(workspaceId, items.map((item) => item.partId), currency);
  return { propose, primaryRate: propose ? await resolveDraftOrderRate(workspaceId, currency) : null };
}

async function assertListBelongsToWorkspace(workspaceId: string, listId: string) {
  const list = await workspaceDb(workspaceId).shoppingList.findFirst({
    where: { id: listId, workspaceId },
    select: { id: true }
  });
  if (!list) throw new Error("shopping-list-not-found");
}

async function assertItemBelongsToList(
  workspaceId: string,
  listId: string,
  itemId: string
) {
  const item = await workspaceDb(workspaceId).shoppingListItem.findFirst({
    where: {
      id: itemId,
      shoppingListId: listId,
      shoppingList: { workspaceId }
    },
    select: { id: true }
  });
  if (!item) throw new Error("shopping-list-item-not-found");
}

export async function assertPartBelongsToWorkspace(workspaceId: string, partId: string) {
  const part = await workspaceDb(workspaceId).part.findFirst({
    where: { id: partId, workspaceId },
    select: { id: true, divisible: true }
  });
  if (!part) throw new Error("part-not-found");
  return part;
}

/**
 * The rows of a bulk add, checked before any is written: each quantity a plain decimal above zero
 * (#456), whole unless its part is divisible (#461), and each part one of the workspace's.
 */
async function assertBulkQuantities(workspaceId: string, items: Array<{ partId: string; quantity: string }>) {
  const parts = await workspaceDb(workspaceId).part.findMany({
    where: { workspaceId, id: { in: [...new Set(items.map((item) => item.partId))] } },
    select: { id: true, divisible: true }
  });
  const byId = new Map(parts.map((part) => [part.id, part]));

  for (const item of items) {
    const quantity = parseQuantity(item.quantity);
    const part = byId.get(item.partId);
    if (!part) throw new Error("part-not-found");
    assertQuantityFitsPart(quantity, part);
  }
}

/** The rows of a bulk add summed per part, in the order each part is first named (#489). */
function sumBulkRowsByPartId(items: Array<{ partId: string; quantity: string }>): Map<string, Prisma.Decimal> {
  const result = new Map<string, Prisma.Decimal>();
  for (const item of items) {
    const quantity = parseQuantity(item.quantity);
    result.set(item.partId, (result.get(item.partId) ?? new Prisma.Decimal(0)).plus(quantity));
  }
  return result;
}

/** The notes of a bulk add's rows joined per part; a part whose rows carry none is absent. */
function joinBulkNotesByPartId(
  items: Array<{ partId: string; description?: string | null }>
): Map<string, string> {
  const result = new Map<string, string>();
  for (const item of items) {
    const note = normalizeOptionalText(item.description);
    if (note) result.set(item.partId, joinNotes(result.get(item.partId), note));
  }
  return result;
}

/** A note added to what a line already says; the same text is not written twice. */
function joinNotes(current: string | null | undefined, added: string): string {
  if (!current) return added;
  return current === added ? current : `${current}; ${added}`;
}

/**
 * Only a divisible part is bought in fractions (#461, the owner's Q12): a fraction of a part that is
 * not is `fractional-quantity-not-allowed`.
 */
export function assertQuantityFitsPart(quantity: Prisma.Decimal, part: { divisible: boolean }) {
  if (!part.divisible && !quantity.isInteger()) {
    throw new Error("fractional-quantity-not-allowed");
  }
}

export function parseQuantity(rawValue: string) {
  const normalized = rawValue.trim();
  if (!normalized) throw new Error("missing-required-fields");

  // A plain decimal only (#456); a quantity too small to be stored is zero.
  const quantity = parseDecimalInput(normalized, "invalid-quantity");

  if (quantity.lessThanOrEqualTo(0)) throw new Error("invalid-quantity");

  return quantity;
}

function sumQtyByPartId(
  items: Array<{ partId: string; quantity: Prisma.Decimal }>
): Map<string, Prisma.Decimal> {
  const result = new Map<string, Prisma.Decimal>();
  for (const item of items) {
    result.set(
      item.partId,
      (result.get(item.partId) ?? new Prisma.Decimal(0)).plus(item.quantity)
    );
  }
  return result;
}

export function normalizeOptionalText(value?: string | null) {
  const normalized = value?.trim();
  return normalized ? normalized : null;
}

export type PartShoppingListMembershipItem = {
  shoppingListId: string;
  shoppingListName: string;
  quantity: string;
  notes: string | null;
};

export async function getPartShoppingListMembership(input: {
  workspaceId: string;
  partId: string;
}): Promise<PartShoppingListMembershipItem[]> {
  const items = await workspaceDb(input.workspaceId).shoppingListItem.findMany({
    where: {
      partId: input.partId,
      shoppingList: { workspaceId: input.workspaceId }
    },
    select: {
      quantity: true,
      description: true,
      shoppingList: { select: { id: true, name: true } }
    },
    orderBy: { shoppingList: { name: "asc" } }
  });

  return items.map((item) => ({
    shoppingListId: item.shoppingList.id,
    shoppingListName: item.shoppingList.name,
    quantity: item.quantity.toString(),
    notes: item.description
  }));
}
