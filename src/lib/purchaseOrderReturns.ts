import { LOCATION_PATH_SEPARATOR, type LocationTreeNode } from "@/lib/locationTree";
import { outstandingQuantity } from "@/lib/purchaseOrderAmounts";
import type { StockCondition } from "@/lib/stockConditions";

/** What the return dialog and the order's list of returns show (#423, ADR 0050). */

/**
 * How many received pieces of an item can still go back to the supplier; `"0"` for none. Pieces that were
 * gone when their delivery was entered cannot (#789).
 */
export function returnableQuantity(item: {
  receivedQuantity: string;
  returnedQuantity: string;
  goneQuantity: string;
}): string {
  const cameIn = outstandingQuantity({ quantity: item.receivedQuantity, receivedQuantity: item.goneQuantity });
  return outstandingQuantity({ quantity: cameIn, receivedQuantity: item.returnedQuantity });
}

export type ReturnSource = {
  locationId: string;
  path: string;
  /** Pieces there that no started build has reserved. */
  availableQuantity: string;
  conditions: Array<{ condition: StockCondition; quantity: string }>;
};

/** Where the part's pieces can be taken from: the locations with free pieces, by path. */
export function getReturnSources(
  balances: Array<{
    locationId: string;
    availableQuantity: string;
    conditions: Array<{ condition: StockCondition; quantity: string }>;
  }>,
  locations: LocationTreeNode[]
): ReturnSource[] {
  const locationsById = new Map(locations.map((location) => [location.id, location]));
  const pathOf = (locationId: string) => {
    const names: string[] = [];
    const seen = new Set<string>();
    let current = locationsById.get(locationId);
    while (current && !seen.has(current.id)) {
      seen.add(current.id);
      names.unshift(current.name);
      current = current.parentId ? locationsById.get(current.parentId) : undefined;
    }
    return names.join(LOCATION_PATH_SEPARATOR);
  };

  return balances
    .filter((balance) => Number(balance.availableQuantity) > 0)
    .map((balance) => ({
      locationId: balance.locationId,
      path: pathOf(balance.locationId),
      availableQuantity: balance.availableQuantity,
      conditions: balance.conditions.filter((held) => Number(held.quantity) > 0)
    }))
    .sort((a, b) => a.path.localeCompare(b.path));
}

/**
 * How a return stands: the money comes back, a replacement is awaited, all of it came, or the order
 * was closed before all of it did.
 */
export type ReturnState = "money" | "awaited" | "replaced" | "given-up";

export function getReturnState(row: {
  quantity: string;
  replacement: boolean;
  awaitedQuantity: string;
  replacedQuantity: string;
}): ReturnState {
  if (!row.replacement) return "money";
  if (Number(row.awaitedQuantity) > 0) return "awaited";
  return Number(row.replacedQuantity) >= Number(row.quantity) ? "replaced" : "given-up";
}
