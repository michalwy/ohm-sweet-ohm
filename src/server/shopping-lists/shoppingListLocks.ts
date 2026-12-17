import "server-only";

import { Prisma } from "@/generated/prisma/client";

/**
 * Row locks for shopping lists and their items, held until the transaction ends (#458). Whether a
 * list item still counts as planned depends on whether an order item was made from it, so every
 * change that reads that and moves the planned quantity takes the item's lock first and reads
 * after it: overlapping conversions, "add to order" calls and edits then run one after the other.
 *
 * Lock order: a purchase order (when one is involved) before a shopping list, a shopping list
 * before its items, items in id order, and all of them before a part's row is updated.
 */
export async function lockShoppingListItems(
  tx: Prisma.TransactionClient,
  itemIds: Array<string | null>
) {
  const ids = [...new Set(itemIds.filter((id): id is string => id !== null))].sort();
  if (ids.length === 0) return;
  await tx.$queryRaw`
    SELECT id FROM "ShoppingListItem" WHERE id IN (${Prisma.join(ids)}) ORDER BY id FOR UPDATE
  `;
}

/** Locks a shopping list's row; `shopping-list-not-found` when it is not one of the workspace's. */
export async function lockShoppingList(tx: Prisma.TransactionClient, workspaceId: string, listId: string) {
  const locked = await tx.$queryRaw<Array<{ id: string }>>`
    SELECT id FROM "ShoppingList" WHERE id = ${listId} AND "workspaceId" = ${workspaceId} FOR UPDATE
  `;
  if (locked.length === 0) throw new Error("shopping-list-not-found");
}

/**
 * Locks the purchase orders made from a list, in id order. Deleting the list unlinks them, which
 * needs their rows, so it takes them first, as every other change takes an order before a list.
 */
export async function lockPurchaseOrdersMadeFromList(tx: Prisma.TransactionClient, listId: string) {
  await tx.$queryRaw`
    SELECT id FROM "PurchaseOrder" WHERE "sourceShoppingListId" = ${listId} ORDER BY id FOR UPDATE
  `;
}
