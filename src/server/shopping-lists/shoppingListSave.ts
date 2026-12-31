import "server-only";

import type { Prisma } from "@/generated/prisma/client";
import { createAscendingIds } from "@/server/db/ascendingIds";
import { numericArray } from "@/server/db/numericArray";
import { LARGE_TRANSACTION_OPTIONS, workspaceDb } from "@/server/db/prisma";
import { moveExpectedQuantities } from "@/server/inventory/expectedQuantities";
import { lockPartsInIdOrder } from "@/server/inventory/partLocks";
import {
  CHANGED_MEANWHILE,
  findNamed,
  SaveRefusals,
  staleFields,
  type SavePlace,
  type SaveRefusal
} from "@/server/recordSave";
import { lockShoppingList, lockShoppingListItems } from "@/server/shopping-lists/shoppingListLocks";
import {
  assertQuantityFitsPart,
  normalizeOptionalText,
  parseQuantity,
  type ShoppingListDetail,
  type ShoppingListItem
} from "@/server/shopping-lists/shoppingListMutations";

/**
 * Saves everything somebody changed on a shopping list at once, or nothing (#808): its name and notes and
 * its items. It also creates a list with them. For the app's list dialog; REST and MCP have the single
 * calls, whose rules these are. What it shares with the save of an order is in `recordSave.ts`.
 *
 * A change sends what the person saw (`seen`) beside what they typed (`set`), and is refused as
 * `changed-meanwhile` where the list now holds something else. So is a change of an item that was put on an
 * order meanwhile, or taken off it: from then on its quantity counts on the order and not on the list. An
 * item that the save does not name is left alone.
 *
 * The number of statements does not grow with the items.
 */

export type SeenList = Pick<ShoppingListDetail, "name" | "description">;
export type SeenListItem = Pick<ShoppingListItem, "quantity" | "description" | "orderedInPurchaseOrderId">;

type NewListItem = { partId: string; quantity: string; description?: string | null };

export type SaveShoppingListInput = {
  workspaceId: string;
  userId: string;
  list:
    | { id: string; change?: { seen: SeenList; set: { name?: string; description?: string | null } } }
    | { create: { name: string; description?: string | null } };
  items?: {
    /** Each becomes an item of its own. */
    added?: NewListItem[];
    changed?: Array<{ id: string; seen: SeenListItem; set: { quantity?: string; description?: string | null } }>;
    removed?: Array<{ id: string; seen: SeenListItem }>;
  };
};

type On = "list" | "item";
type Place = SavePlace<On>;
export type ListSaveRefusal = SaveRefusal<On>;

const ON_LIST: Place = { on: "list" };

const itemSelect = {
  id: true,
  partId: true,
  quantity: true,
  description: true,
  purchaseOrderItems: { select: { purchaseOrderId: true }, take: 1 }
} as const satisfies Prisma.ShoppingListItemSelect;
type StoredItem = Prisma.ShoppingListItemGetPayload<{ select: typeof itemSelect }>;

type ListState = { list: SeenList | null; items: StoredItem[]; divisible: Map<string, boolean> };

export async function saveShoppingList(input: SaveShoppingListInput): Promise<{ listId: string }> {
  const { workspaceId } = input;

  return workspaceDb(workspaceId).$transaction(async (tx) => {
    const existingId = "create" in input.list ? null : input.list.id;
    const { list, items } = existingId ? await lockList(tx, workspaceId, existingId) : { list: null, items: [] };
    const partIds = touchedPartIds(input, items);
    await lockPartsInIdOrder(tx, workspaceId, partIds);
    const parts = await tx.part.findMany({
      where: { workspaceId, id: { in: partIds } },
      select: { id: true, divisible: true }
    });
    const divisible = new Map(parts.map((part) => [part.id, part.divisible]));

    const plan = planSave(input, { list, items, divisible });

    if (existingId && plan.list) await tx.shoppingList.update({ where: { id: existingId }, data: plan.list });
    const listId =
      existingId ??
      (await tx.shoppingList.create({ data: { ...plan.list!, workspaceId, createdByUserId: input.userId } })).id;
    await writeItems(tx, workspaceId, listId, plan);
    return { listId };
  }, LARGE_TRANSACTION_OPTIONS);
}

/** The list under its lock and its items' locks, in the order in which every change takes them (#458). */
async function lockList(tx: Prisma.TransactionClient, workspaceId: string, listId: string) {
  const refusals = new SaveRefusals<On>();
  await refusals.checkAsync(ON_LIST, [], () => lockShoppingList(tx, workspaceId, listId));
  refusals.assertNone();
  const ids = await tx.shoppingListItem.findMany({ where: { shoppingListId: listId }, select: { id: true } });
  await lockShoppingListItems(tx, ids.map((item) => item.id));
  // Read after the locks: an overlapping edit or conversion ran before.
  const { items, ...list } = await tx.shoppingList.findUniqueOrThrow({
    where: { id: listId },
    select: { name: true, description: true, items: { select: itemSelect } }
  });
  return { list, items };
}

/** The parts of every item that is named: their planned quantity can move. */
function touchedPartIds({ items }: SaveShoppingListInput, stored: StoredItem[]): string[] {
  const named = new Set([...(items?.changed ?? []), ...(items?.removed ?? [])].map((item) => item.id));
  return [
    ...new Set([
      ...(items?.added ?? []).map((item) => item.partId),
      ...stored.flatMap((item) => (named.has(item.id) ? [item.partId] : []))
    ])
  ];
}

const LIST_FIELDS = {
  name: (list: SeenList) => list.name,
  description: (list: SeenList) => list.description
};
const ITEM_FIELDS = {
  quantity: (item: SeenListItem) => item.quantity,
  description: (item: SeenListItem) => item.description,
  orderedInPurchaseOrderId: (item: SeenListItem) => item.orderedInPurchaseOrderId
};

const itemAsRead = (item: StoredItem): SeenListItem => ({
  quantity: item.quantity.toFixed(),
  description: item.description,
  orderedInPurchaseOrderId: item.purchaseOrderItems[0]?.purchaseOrderId ?? null
});

const isOrdered = (item: StoredItem) => item.purchaseOrderItems.length > 0;

type SavePlan = ReturnType<typeof planSave>;

/** Reads and judges everything that was sent against the list as it is. */
function planSave(input: SaveShoppingListInput, { list, items, divisible }: ListState) {
  const refusals = new SaveRefusals<On>();
  const { added = [], changed = [], removed = [] } = input.items ?? {};
  const taken = new Set<string>();
  const find = <Named extends { id: string }>(which: "changed" | "removed", named: Named[]) =>
    findNamed(refusals, { on: "item", list: which, notFound: "shopping-list-item-not-found" }, items, named, taken);

  const plan = {
    list: planList(refusals, input.list, list),
    removed: find("removed", removed).map(({ row, named, place }) => {
      const stale = staleFields(ITEM_FIELDS, ["quantity", "description", "orderedInPurchaseOrderId"], named.seen, itemAsRead(row));
      if (stale.length > 0) refusals.add(place, stale, CHANGED_MEANWHILE);
      return row;
    }),
    changed: find("changed", changed).flatMap(({ row, named, place }) => {
      const { set } = named;
      const sent = (["quantity", "description"] as const).filter((field) => set[field] !== undefined);
      if (sent.length === 0) return [];
      const stale = staleFields(ITEM_FIELDS, [...sent, "orderedInPurchaseOrderId"], named.seen, itemAsRead(row));
      if (stale.length > 0) refusals.add(place, stale, CHANGED_MEANWHILE);

      const quantity =
        set.quantity === undefined ? row.quantity : refusals.check(place, ["quantity"], () => parseQuantity(set.quantity!));
      if (!quantity) return [];
      // A fraction stored before #461 may stay while the description is edited.
      if (!quantity.equals(row.quantity)) {
        refusals.check(place, ["quantity"], () =>
          assertQuantityFitsPart(quantity, { divisible: divisible.get(row.partId) ?? false })
        );
      }
      const description = set.description === undefined ? row.description : normalizeOptionalText(set.description);
      return [{ row, quantity, description }];
    }),
    added: added.flatMap((item, index) => {
      const place: Place = { on: "item", list: "added", index };
      const isDivisible = divisible.get(item.partId);
      if (isDivisible === undefined) refusals.add(place, ["partId"], "part-not-found");
      const quantity = refusals.check(place, ["quantity"], () => {
        const read = parseQuantity(item.quantity);
        if (isDivisible !== undefined) assertQuantityFitsPart(read, { divisible: isDivisible });
        return read;
      });
      return quantity ? [{ partId: item.partId, quantity, description: normalizeOptionalText(item.description) }] : [];
    })
  };
  refusals.assertNone();
  return plan;
}

/** What to write on the list itself, or null when nothing of it was sent. */
function planList(refusals: SaveRefusals<On>, sent: SaveShoppingListInput["list"], now: SeenList | null) {
  const readName = (name: string) => {
    const read = name.trim();
    if (!read) refusals.add(ON_LIST, ["name"], "name-required");
    return read;
  };
  if ("create" in sent) {
    return { name: readName(sent.create.name), description: normalizeOptionalText(sent.create.description) };
  }
  const { change } = sent;
  if (!change || !now) return null;
  const { seen, set } = change;
  const fields = (["name", "description"] as const).filter((field) => set[field] !== undefined);
  if (fields.length === 0) return null;
  const stale = staleFields(LIST_FIELDS, fields, seen, now);
  if (stale.length > 0) refusals.add(ON_LIST, stale, CHANGED_MEANWHILE);
  return {
    name: set.name === undefined ? now.name : readName(set.name),
    description: set.description === undefined ? now.description : normalizeOptionalText(set.description)
  };
}

async function writeItems(
  tx: Prisma.TransactionClient,
  workspaceId: string,
  listId: string,
  { added, changed, removed }: SavePlan
) {
  if (removed.length > 0) {
    await tx.shoppingListItem.deleteMany({
      where: { shoppingListId: listId, id: { in: removed.map(({ id }) => id) } }
    });
  }
  if (changed.length > 0) {
    await tx.$executeRaw`
      UPDATE "ShoppingListItem" item
      SET "quantity" = change.quantity,
          "description" = change.description,
          "updatedAt" = ${new Date()}
      FROM UNNEST(
        ${changed.map(({ row }) => row.id)}::text[],
        ${numericArray(changed.map(({ quantity }) => quantity))},
        ${changed.map(({ description }) => description)}::text[]
      ) AS change(id, quantity, description)
      WHERE item.id = change.id AND item."shoppingListId" = ${listId}
    `;
  }
  if (added.length > 0) {
    const ids = createAscendingIds(added.length);
    await tx.shoppingListItem.createMany({
      data: added.map((item, index) => ({ ...item, id: ids[index]!, shoppingListId: listId }))
    });
  }
  // An item counts as planned until it is on an order; from then on the order counts it (#407).
  await moveExpectedQuantities(tx, workspaceId, [
    ...removed.filter((row) => !isOrdered(row)).map((row) => ({ partId: row.partId, planned: row.quantity.negated() })),
    ...changed
      .filter(({ row }) => !isOrdered(row))
      .map(({ row, quantity }) => ({ partId: row.partId, planned: quantity.minus(row.quantity) })),
    ...added.map(({ partId, quantity }) => ({ partId, planned: quantity }))
  ]);
}
