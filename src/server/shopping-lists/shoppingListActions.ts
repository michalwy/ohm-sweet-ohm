"use server";

import { toActionErrorCode } from "@/server/actionErrors";
import { requireActorPermission } from "@/server/access-control/actor";
import { getAuthorizedSessionActor } from "@/server/auth/currentActor";
import {
  addShoppingListItem,
  addShoppingListItems,
  convertShoppingListToOrder,
  createShoppingList,
  deleteShoppingList,
  getPartShoppingListMembership,
  getShoppingListDetail,
  getShoppingLists,
  removeShoppingListItem,
  type PartShoppingListMembershipItem,
  type ShoppingListDetail,
  type ShoppingListSummary,
  type ShoppingListsPageInput,
  updateShoppingList,
  updateShoppingListItem
} from "@/server/shopping-lists/shoppingListMutations";
import { saveShoppingList, type ListSaveRefusal, type SaveShoppingListInput } from "@/server/shopping-lists/shoppingListSave";
import type { ListPage } from "@/server/pagination";
import { saveRefused, type SaveActionResult } from "@/server/recordSave";

export type ShoppingListActionResult<T> =
  | { ok: true; data: T; submittedAt: number }
  | { ok: false; error: string; submittedAt: number };

// --- Queries ---

export async function getShoppingListsForWorkspace(
  input: { workspaceSlug: string } & ShoppingListsPageInput
): Promise<ShoppingListActionResult<ListPage<ShoppingListSummary>>> {
  try {
    const context = await getAuthorizedContext(input.workspaceSlug, "shopping-lists:read");
    const page = await getShoppingLists(context.workspace.id, {
      cursor: input.cursor,
      pageSize: input.pageSize,
      sortBy: input.sortBy,
      sortDirection: input.sortDirection,
      pinnedId: input.pinnedId,
      searchQuery: input.searchQuery,
      createdAtFilter: input.createdAtFilter,
      status: input.status
    });
    return success(page);
  } catch (error) {
    return failure(error);
  }
}

export async function getShoppingListDetailForWorkspace(input: {
  workspaceSlug: string;
  listId: string;
}): Promise<ShoppingListActionResult<ShoppingListDetail | null>> {
  try {
    const context = await getAuthorizedContext(input.workspaceSlug, "shopping-lists:read");
    const detail = await getShoppingListDetail(context.workspace.id, input.listId);
    return success(detail);
  } catch (error) {
    return failure(error);
  }
}

export async function getPartShoppingListMembershipForWorkspace(input: {
  workspaceSlug: string;
  partId: string;
}): Promise<ShoppingListActionResult<PartShoppingListMembershipItem[]>> {
  try {
    const context = await getAuthorizedContext(input.workspaceSlug, "shopping-lists:read");
    const data = await getPartShoppingListMembership({
      workspaceId: context.workspace.id,
      partId: input.partId
    });
    return success(data);
  } catch (error) {
    return failure(error);
  }
}

/** The lists that parts can be added to from elsewhere: an ordered one is finished, so it is left out (#868). */
export async function getAllShoppingListsForWorkspace(input: {
  workspaceSlug: string;
}): Promise<ShoppingListActionResult<Array<{ id: string; name: string; itemCount: number }>>> {
  try {
    const context = await getAuthorizedContext(input.workspaceSlug, "shopping-lists:read");
    const page = await getShoppingLists(context.workspace.id, {
      pageSize: 500,
      sortBy: "name",
      sortDirection: "asc",
      status: "open"
    });
    return success(page.items.map((sl) => ({ id: sl.id, name: sl.name, itemCount: sl.itemCount })));
  } catch (error) {
    return failure(error);
  }
}

// --- Mutations ---

export async function createShoppingListForWorkspace(input: {
  workspaceSlug: string;
  name: string;
  description?: string | null;
}): Promise<ShoppingListActionResult<{ listId: string }>> {
  try {
    const context = await getAuthorizedContext(input.workspaceSlug, "shopping-lists:write");
    const list = await createShoppingList({
      workspaceId: context.workspace.id,
      name: input.name,
      description: input.description,
      createdByUserId: context.user.id
    });
    return success({ listId: list.id });
  } catch (error) {
    return failure(error);
  }
}

export async function updateShoppingListForWorkspace(input: {
  workspaceSlug: string;
  listId: string;
  name: string;
  description?: string | null;
}): Promise<ShoppingListActionResult<null>> {
  try {
    const context = await getAuthorizedContext(input.workspaceSlug, "shopping-lists:write");
    await updateShoppingList({
      workspaceId: context.workspace.id,
      listId: input.listId,
      name: input.name,
      description: input.description
    });
    return success(null);
  } catch (error) {
    return failure(error);
  }
}

/**
 * Saves everything changed on a list at once, or nothing: its name, notes and items (#808). Creates it with
 * them when it names no list.
 */
export async function saveShoppingListForWorkspace(input: {
  workspaceSlug: string;
  list: SaveShoppingListInput["list"];
  items?: SaveShoppingListInput["items"];
}): Promise<SaveActionResult<{ listId: string }, ListSaveRefusal["on"]>> {
  try {
    const context = await getAuthorizedContext(input.workspaceSlug, "shopping-lists:write");
    const data = await saveShoppingList({
      workspaceId: context.workspace.id,
      userId: context.user.id,
      list: input.list,
      items: input.items
    });
    return { ok: true, data, submittedAt: Date.now() };
  } catch (error) {
    return saveRefused(error, "database-unavailable");
  }
}

export async function deleteShoppingListForWorkspace(input: {
  workspaceSlug: string;
  listId: string;
}): Promise<ShoppingListActionResult<null>> {
  try {
    const context = await getAuthorizedContext(input.workspaceSlug, "shopping-lists:write");
    await deleteShoppingList({
      workspaceId: context.workspace.id,
      listId: input.listId
    });
    return success(null);
  } catch (error) {
    return failure(error);
  }
}

export async function addShoppingListItemForWorkspace(input: {
  workspaceSlug: string;
  listId: string;
  partId: string;
  quantity: string;
  description?: string | null;
}): Promise<ShoppingListActionResult<null>> {
  try {
    const context = await getAuthorizedContext(input.workspaceSlug, "shopping-lists:write");
    await addShoppingListItem({
      workspaceId: context.workspace.id,
      listId: input.listId,
      partId: input.partId,
      quantity: input.quantity,
      description: input.description
    });
    return success(null);
  } catch (error) {
    return failure(error);
  }
}

export async function updateShoppingListItemForWorkspace(input: {
  workspaceSlug: string;
  listId: string;
  itemId: string;
  quantity: string;
  description?: string | null;
}): Promise<ShoppingListActionResult<null>> {
  try {
    const context = await getAuthorizedContext(input.workspaceSlug, "shopping-lists:write");
    await updateShoppingListItem({
      workspaceId: context.workspace.id,
      listId: input.listId,
      itemId: input.itemId,
      quantity: input.quantity,
      description: input.description
    });
    return success(null);
  } catch (error) {
    return failure(error);
  }
}

export async function removeShoppingListItemForWorkspace(input: {
  workspaceSlug: string;
  listId: string;
  itemId: string;
}): Promise<ShoppingListActionResult<null>> {
  try {
    const context = await getAuthorizedContext(input.workspaceSlug, "shopping-lists:write");
    await removeShoppingListItem({
      workspaceId: context.workspace.id,
      listId: input.listId,
      itemId: input.itemId
    });
    return success(null);
  } catch (error) {
    return failure(error);
  }
}

export async function convertShoppingListToOrderForWorkspace(input: {
  workspaceSlug: string;
  listId: string;
  selectedItemIds: string[];
  supplierId?: string | null;
  existingOrderId?: string | null;
}): Promise<ShoppingListActionResult<{ purchaseOrderId: string }>> {
  try {
    const context = await getAuthorizedContext(input.workspaceSlug, "shopping-lists:write");
    // The conversion creates or extends a purchase order.
    requireActorPermission(context, "purchase-orders:write");
    const order = await convertShoppingListToOrder({
      workspaceId: context.workspace.id,
      listId: input.listId,
      selectedItemIds: input.selectedItemIds,
      supplierId: input.supplierId,
      existingOrderId: input.existingOrderId,
      createdByUserId: context.user.id
    });
    return success({ purchaseOrderId: order.id });
  } catch (error) {
    return failure(error);
  }
}

export async function addMultipleShoppingListItemsForWorkspace(input: {
  workspaceSlug: string;
  listId: string;
  items: Array<{ partId: string; quantity: string; description?: string | null }>;
}): Promise<ShoppingListActionResult<{ addedCount: number }>> {
  try {
    const context = await getAuthorizedContext(input.workspaceSlug, "shopping-lists:write");
    const result = await addShoppingListItems({
      workspaceId: context.workspace.id,
      listId: input.listId,
      items: input.items
    });

    return success(result);
  } catch (error) {
    return failure(error);
  }
}

// --- Helpers ---

async function getAuthorizedContext(
  workspaceSlug: string,
  permission: "shopping-lists:read" | "shopping-lists:write"
) {
  return getAuthorizedSessionActor(workspaceSlug, permission);
}


function success<T>(data: T): ShoppingListActionResult<T> {
  return { ok: true, data, submittedAt: Date.now() };
}

function failure(error: unknown): ShoppingListActionResult<never> {
  return { ok: false, error: toActionErrorCode(error, "database-unavailable"), submittedAt: Date.now() };
}
