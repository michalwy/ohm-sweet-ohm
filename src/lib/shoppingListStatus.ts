import { readFilterChoices } from "@/lib/filterChoices";

/**
 * Whether a shopping list still has something to buy (#868, the owner's decision of 2026-12-31): `ordered`
 * when it has items and every one of them is on a purchase order, else `open`, an empty list too. It is worked
 * out from the items and never stored, so an item that comes off its order opens the list again. "On an order"
 * is what the item's *On order* badge says: a draft counts. Pure, so the server, the operations and the client
 * share it.
 */
export const SHOPPING_LIST_STATUSES = ["open", "ordered"] as const;

export type ShoppingListStatus = (typeof SHOPPING_LIST_STATUSES)[number];

export function getShoppingListStatus(counts: { itemCount: number; openItemCount: number }): ShoppingListStatus {
  return counts.itemCount > 0 && counts.openItemCount === 0 ? "ordered" : "open";
}

/** What the page can show: the lists of one status, or all. */
export type ShoppingListStatusFilter = ShoppingListStatus | "all";

/** What the page shows until somebody chooses otherwise. */
export const SHOPPING_LIST_START_STATUSES: ShoppingListStatus[] = ["open"];

/** The Status filter's text as what to show; both statuses or none of them is all, no status is the default. */
export function toShoppingListStatusFilter(value: string | null | undefined): ShoppingListStatusFilter {
  const chosen = readFilterChoices(value, SHOPPING_LIST_STATUSES, SHOPPING_LIST_START_STATUSES);
  return chosen.length === 1 ? chosen[0] : "all";
}
