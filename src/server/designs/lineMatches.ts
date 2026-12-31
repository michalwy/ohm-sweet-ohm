import "server-only";

import { authorizeWorkspacePermission } from "@/server/access-control/authorize";
import { readWorkspace, workspaceDb } from "@/server/db/prisma";
import { lineQuantitySelect } from "@/server/designs/lineQuantities";

import { findMatchingParts, toMatchSpec, type MatchingPart } from "./matching";

/** A matching part and what is available of it in its unit, as the parts list counts it: in stock, not reserved. */
export type LineMatch = MatchingPart & {
  /** Null for whoever may not read the stock. */
  available: { quantity: string; unitSymbol: string } | null;
};

export type LineMatches = {
  /** How many parts match, those not listed included. */
  count: number;
  parts: LineMatch[];
};

/**
 * The first `limit` parts that match a saved BOM line (#873), as many as its `matchCount` says: for a line that
 * depends on a parameter, at the default. Those that are available come first, then by catalog number. Without the
 * right to read the stock the order does not tell of it either.
 */
export async function getLineMatches({
  userId,
  workspaceId,
  lineItemId,
  limit,
  canReadStock
}: {
  userId: string;
  workspaceId: string;
  lineItemId: string;
  limit: number;
  canReadStock: boolean;
}): Promise<LineMatches> {
  if (!Number.isSafeInteger(limit) || limit < 1) throw new Error("invalid-limit");

  const line = await readWorkspace(workspaceId, async (db) => {
    await authorizeWorkspacePermission({ userId, workspaceId, permission: "designs:read", db });
    return db.bomLineItem.findFirst({
      where: { id: lineItemId, workspaceId },
      select: {
        pinnedPartId: true,
        categoryId: true,
        ...lineQuantitySelect,
        matchers: {
          select: {
            attributeId: true,
            operator: true,
            textValue: true,
            numberValue: true,
            quantityBaseValue: true,
            booleanValue: true,
            choiceOptionId: true,
            attribute: { select: { type: true } }
          }
        }
      }
    });
  });
  if (!line) throw new Error("line-item-not-found");

  const matches = await findMatchingParts({ workspaceId, spec: toMatchSpec(line) });
  if (!canReadStock) {
    return { count: matches.length, parts: matches.slice(0, limit).map((part) => ({ ...part, available: null })) };
  }

  const stock = await workspaceDb(workspaceId).part.findMany({
    where: { workspaceId, id: { in: matches.map((part) => part.id) } },
    select: { id: true, availableQty: true, unit: { select: { symbol: true } } }
  });
  const stockById = new Map(stock.map((part) => [part.id, part]));
  const isInStock = (part: MatchingPart) => stockById.get(part.id)?.availableQty.greaterThan(0) ?? false;
  const inOrder = [...matches.filter(isInStock), ...matches.filter((part) => !isInStock(part))];

  return {
    count: matches.length,
    parts: inOrder.slice(0, limit).map((part) => {
      const row = stockById.get(part.id);
      return { ...part, available: { quantity: row?.availableQty.toString() ?? "0", unitSymbol: row?.unit.symbol ?? "" } };
    })
  };
}
