import "server-only";

import { authorizeWorkspacePermission } from "@/server/access-control/authorize";
import { permissionSetGrants, type EffectivePermissions } from "@/server/access-control/effectivePermissions";
import type { PermissionKey } from "@/server/access-control/permissions";
import { readWorkspace, workspaceDb } from "@/server/db/prisma";
import { lineQuantitySelect } from "@/server/designs/lineQuantities";
import { getPartsListPage, type PartsListItem } from "@/server/parts/getParts";
import { PART_FIGURE_PERMISSIONS } from "@/server/parts/partFigurePermissions";

import { findMatchingParts, toMatchSpec, type MatchingPart } from "./matching";

/**
 * The stock figures and the average costs of a part as the parts list shows them (#886), each with what one has to
 * be allowed to read for it (the user guide's `parts.md`), besides the parts themselves.
 */
const STOCK_FIGURES = {
  currentStock: ["inventory:read"],
  reservedQuantity: ["inventory:read"],
  allocatedQuantity: ["inventory:read"],
  ...PART_FIGURE_PERMISSIONS,
  avgNetCost: ["inventory:read"],
  avgGrossCost: ["inventory:read"]
} as const satisfies Partial<Record<keyof PartsListItem, PermissionKey[]>>;

type StockFigure = keyof typeof STOCK_FIGURES;

/** What else the parts list shows of a part. */
const DETAILS = [
  "valueDisplayValue",
  "primaryCategoryPath",
  "secondaryCategoryPath",
  "defaultLocationName",
  "isAssembled",
  "lifecycleStatus",
  "createdAt",
  "attributeValues"
] as const satisfies ReadonlyArray<keyof PartsListItem>;

/** A matching part with what the parts list shows of it. */
export type LineMatch = MatchingPart & {
  /** The unit of its quantities. */
  unitSymbol: string;
  /** What is in stock and not reserved. Null for whoever may not read the stock. */
  available: { quantity: string; unitSymbol: string } | null;
  /** Those of the figures that the person may read. */
  stock: Partial<Pick<PartsListItem, StockFigure>>;
  /** Null for whoever may not read the parts. */
  details: Pick<PartsListItem, (typeof DETAILS)[number]> | null;
};

export type LineMatches = {
  /** How many parts match, those not listed included. */
  count: number;
  parts: LineMatch[];
};

/** A column of the parts list, by the name it is sorted by there. */
export type LineMatchSort = { columnId: string; desc: boolean };

const SORTED_BY_PART = ["catalogNumber", "manufacturerName", "description", "categories", "valueDisplayValue", "createdAt"];

function pick<Key extends keyof PartsListItem>(item: PartsListItem, keys: readonly Key[]) {
  return Object.fromEntries(keys.map((key) => [key, item[key]])) as Pick<PartsListItem, Key>;
}

/**
 * The first `limit` parts that match a saved BOM line (#873), as many as its `matchCount` says: for a line that
 * depends on a parameter, at the default. Those that are available come first, then by catalog number, unless `sort`
 * names a column: then all of them are in the order the parts list gives them by it. Neither order tells of a figure
 * that the person may not read.
 *
 * The figures come from the parts list itself, so they are the same there, and the number of queries does not depend
 * on the number of parts (#886).
 */
export async function getLineMatches({
  userId,
  workspaceId,
  lineItemId,
  limit,
  sort = null,
  permissions
}: {
  userId: string;
  workspaceId: string;
  lineItemId: string;
  limit: number;
  sort?: LineMatchSort | null;
  /** What the person may read. */
  permissions: EffectivePermissions;
}): Promise<LineMatches> {
  const can = (permission: PermissionKey) => permissionSetGrants(permissions, permission);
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
  const canReadStock = can("inventory:read");
  const rows = await workspaceDb(workspaceId).part.findMany({
    where: { workspaceId, id: { in: matches.map((part) => part.id) } },
    select: { id: true, availableQty: true, unit: { select: { symbol: true } } }
  });
  const rowById = new Map(rows.map((row) => [row.id, row]));
  const isInStock = (part: MatchingPart) =>
    canReadStock && (rowById.get(part.id)?.availableQty.greaterThan(0) ?? false);
  const inOrder = [...matches.filter(isInStock), ...matches.filter((part) => !isInStock(part))];

  const canReadParts = can("parts:read");
  const figures = (Object.keys(STOCK_FIGURES) as StockFigure[]).filter(
    (figure) => canReadParts && STOCK_FIGURES[figure].every(can)
  );
  const isSortable = (columnId: string) =>
    columnId.startsWith("attribute:") ||
    [...SORTED_BY_PART, ...figures, ...(canReadStock ? ["availableQuantity"] : [])].includes(columnId);
  const readItems = async (parts: MatchingPart[], sortedBy?: LineMatchSort) => {
    if (!canReadParts || parts.length === 0) return [];
    const { items } = await getPartsListPage(
      { user: { id: userId }, workspace: { id: workspaceId }, permissions },
      sortedBy ? { sortBy: sortedBy.columnId, sortDirection: sortedBy.desc ? "desc" : "asc" } : {},
      { partIds: parts.map((part) => part.id), limit }
    );
    return items;
  };
  // Nothing comes back for an attribute that is no longer there: then the order is the list's own.
  const sortedItems = sort && isSortable(sort.columnId) ? await readItems(matches, sort) : [];
  const matchById = new Map(matches.map((part) => [part.id, part]));
  const shown =
    sortedItems.length > 0 ? sortedItems.flatMap(({ id }) => matchById.get(id) ?? []) : inOrder.slice(0, limit);
  const items = sortedItems.length > 0 ? sortedItems : await readItems(shown);
  const itemById = new Map(items.map((item) => [item.id, item]));

  return {
    count: matches.length,
    parts: shown.map((part) => {
      const row = rowById.get(part.id);
      const unitSymbol = row?.unit.symbol ?? "";
      const item = itemById.get(part.id);
      return {
        ...part,
        unitSymbol,
        available: canReadStock ? { quantity: row?.availableQty.toString() ?? "0", unitSymbol } : null,
        stock: item ? pick(item, figures) : {},
        details: item ? pick(item, DETAILS) : null
      };
    })
  };
}
