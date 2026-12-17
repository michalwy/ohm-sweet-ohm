"use server";

import { toActionErrorCode } from "@/server/actionErrors";
import { getAuthorizedSessionActor } from "@/server/auth/currentActor";
import { addLowStockToShoppingList } from "@/server/parts/lowStock";

export type AddLowStockToShoppingListResult =
  | { ok: true; addedCount: number; skippedCount: number }
  | { ok: false; error: string };

/** The low-stock page's "Add to shopping list" (#415): each part's gap, read when it is added. */
export async function addLowStockToShoppingListForWorkspace(input: {
  workspaceSlug: string;
  listId: string;
  partIds: string[];
}): Promise<AddLowStockToShoppingListResult> {
  try {
    const actor = await getAuthorizedSessionActor(input.workspaceSlug, "shopping-lists:write");
    const result = await addLowStockToShoppingList(actor, {
      listId: input.listId,
      partIds: input.partIds
    });

    return { ok: true, addedCount: result.addedCount, skippedCount: result.skippedPartIds.length };
  } catch (error) {
    return {
      ok: false,
      error: toActionErrorCode(error, "database-unavailable")
    };
  }
}
