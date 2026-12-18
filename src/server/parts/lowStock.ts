import "server-only";

import { Prisma } from "@/generated/prisma/client";
import { requireActorPermission, type WorkspaceActor } from "@/server/access-control/actor";
import { workspaceDb } from "@/server/db/prisma";
import {
  decodeListCursor,
  encodeListCursor,
  getListPageSize,
  type ListPage
} from "@/server/pagination";
import { addShoppingListItems } from "@/server/shopping-lists/shoppingListMutations";

/**
 * Minimum stock and the low-stock list (#415, the owner's decision Q8).
 *
 * A part is low when what is on hand plus what is on order is below its minimum stock; the gap is
 * minimum − on hand − on order. Both are read from `Part.lowStockGapQty`, a generated column, so
 * the list and the parts list's "below minimum" filter agree by construction. Archived parts are
 * left out, as from every other list.
 */

export type LowStockPart = {
  partId: string;
  catalogNumber: string;
  manufacturerName: string;
  description: string | null;
  minimumStock: string;
  currentStock: string;
  onOrderQuantity: string;
  plannedQuantity: string;
  gap: string;
};

type LowStockCursor = { manufacturerName: string; catalogNumber: string; id: string };

const lowStockWhere = (workspaceId: string): Prisma.PartWhereInput => ({
  workspaceId,
  isArchived: false,
  lowStockGapQty: { gt: 0 }
});

/** One page of the low-stock list, by manufacturer, catalog number and id. */
export async function getLowStockPartsPage(
  actor: WorkspaceActor,
  input: { cursor?: string | null; pageSize?: number | null } = {}
): Promise<ListPage<LowStockPart>> {
  requireActorPermission(actor, "parts:read");

  const workspaceId = actor.workspace.id;
  const pageSize = getListPageSize(input.pageSize);
  const cursor = decodeListCursor<LowStockCursor>(input.cursor);
  const where = lowStockWhere(workspaceId);

  const [count, parts] = await Promise.all([
    workspaceDb(workspaceId).part.count({ where }),
    workspaceDb(workspaceId).part.findMany({
      where: cursor ? { AND: [where, afterCursor(cursor)] } : where,
      orderBy: [{ manufacturer: { name: "asc" } }, { catalogNumber: "asc" }, { id: "asc" }],
      take: pageSize + 1,
      select: {
        id: true,
        catalogNumber: true,
        description: true,
        minimumStock: true,
        currentStock: true,
        onOrderQty: true,
        plannedQty: true,
        lowStockGapQty: true,
        manufacturer: { select: { name: true } }
      }
    })
  ]);

  const pageParts = parts.slice(0, pageSize);
  const last = pageParts.at(-1);

  return {
    items: pageParts.map((part) => ({
      partId: part.id,
      catalogNumber: part.catalogNumber,
      manufacturerName: part.manufacturer.name,
      description: part.description,
      minimumStock: (part.minimumStock ?? new Prisma.Decimal(0)).toString(),
      currentStock: part.currentStock.toString(),
      onOrderQuantity: part.onOrderQty.toString(),
      plannedQuantity: part.plannedQty.toString(),
      gap: (part.lowStockGapQty ?? new Prisma.Decimal(0)).toString()
    })),
    nextCursor:
      parts.length > pageSize && last
        ? encodeListCursor<LowStockCursor>({
            manufacturerName: last.manufacturer.name,
            catalogNumber: last.catalogNumber,
            id: last.id
          })
        : null,
    totalCount: count,
    filteredCount: count
  };
}

function afterCursor(cursor: LowStockCursor): Prisma.PartWhereInput {
  return {
    OR: [
      { manufacturer: { name: { gt: cursor.manufacturerName } } },
      { manufacturer: { name: cursor.manufacturerName }, catalogNumber: { gt: cursor.catalogNumber } },
      {
        manufacturer: { name: cursor.manufacturerName },
        catalogNumber: cursor.catalogNumber,
        id: { gt: cursor.id }
      }
    ]
  };
}

/**
 * Adds the gap of each given part to a shopping list (#415): minimum − on hand − on order, read
 * when the call is made. A part that is no longer low (or not in the workspace, or archived) is
 * skipped; a part already on the list gets the gap added to its line, as any bulk add does.
 */
export async function addLowStockToShoppingList(
  actor: WorkspaceActor,
  input: { listId: string; partIds: string[] }
): Promise<{ addedCount: number; skippedPartIds: string[] }> {
  requireActorPermission(actor, "shopping-lists:write");

  const list = await workspaceDb(actor.workspace.id).shoppingList.findFirst({
    where: { id: input.listId, workspaceId: actor.workspace.id },
    select: { id: true }
  });

  if (!list) {
    throw new Error("shopping-list-not-found");
  }

  const partIds = [...new Set(input.partIds)];
  const parts = await workspaceDb(actor.workspace.id).part.findMany({
    where: { ...lowStockWhere(actor.workspace.id), id: { in: partIds } },
    select: { id: true, lowStockGapQty: true }
  });
  const items = parts.flatMap((part) =>
    part.lowStockGapQty && part.lowStockGapQty.greaterThan(0)
      ? [{ partId: part.id, quantity: part.lowStockGapQty.toFixed() }]
      : []
  );
  const added = new Set(items.map((item) => item.partId));

  if (items.length > 0) {
    await addShoppingListItems({
      workspaceId: actor.workspace.id,
      listId: input.listId,
      items
    });
  }

  return {
    addedCount: items.length,
    skippedPartIds: partIds.filter((id) => !added.has(id))
  };
}
