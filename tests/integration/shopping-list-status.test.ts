import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { prisma } from "./ownerPrisma";
import {
  cancelOrder,
  createPurchaseOrder,
  deletePurchaseOrder,
  markOrdered,
  removeOrderItem
} from "../../src/server/purchase-orders/purchaseOrderMutations";
import {
  addShoppingListItem,
  addShoppingListItems,
  convertShoppingListToOrder,
  createShoppingList,
  getShoppingListDetail,
  getShoppingLists,
  removeShoppingListItem
} from "../../src/server/shopping-lists/shoppingListMutations";
import { createApiTestWorkspace, uniqueSuffix } from "./apiFixtures";

/**
 * A shopping list whose items are all on orders is ordered, and any other is open (#868). The status is
 * worked out from the items, so whatever puts an item on an order or takes it off is seen at once.
 */

async function setup(label: string) {
  const { workspace } = await createApiTestWorkspace(label);
  const workspaceId = workspace.id;
  const suffix = uniqueSuffix();
  const unit = await prisma.unit.create({
    data: { workspaceId, name: `u-${suffix}`, normalizedName: `u-${suffix}`, symbol: "u", allowsFraction: false }
  });
  const organization = (role: string) =>
    prisma.organization.create({
      data: {
        workspaceId,
        name: `${role} ${suffix}`,
        normalizedName: `${role} ${suffix}`,
        roles: { create: [{ role }] }
      }
    });
  const maker = await organization("manufacturer");
  const supplier = await organization("supplier");
  const [partId, otherPartId] = await Promise.all(
    ["A", "B"].map(async (name) => {
      const part = await prisma.part.create({
        data: { workspaceId, unitId: unit.id, manufacturerId: maker.id, catalogNumber: `${name}-${suffix}` }
      });
      return part.id;
    })
  );

  return { workspaceId, supplierId: supplier.id, partId, otherPartId };
}

type Scope = Awaited<ReturnType<typeof setup>>;

/** The status on the list's own page and in the lists, which must agree, also about where it is found. */
async function statusOf({ workspaceId }: Scope, listId: string) {
  const status = (await getShoppingListDetail(workspaceId, listId))?.status;
  assert.ok(status);

  const all = await getShoppingLists(workspaceId);
  assert.equal(all.items.find((list) => list.id === listId)?.status, status);

  for (const filter of ["open", "ordered"] as const) {
    const found = (await getShoppingLists(workspaceId, { status: filter })).items.find((list) => list.id === listId);
    assert.equal(found?.status, filter === status ? status : undefined, filter);
  }

  return status;
}

async function listWithOneItem(scope: Scope) {
  const list = await createShoppingList({ workspaceId: scope.workspaceId, name: "Restock" });
  const item = await addShoppingListItem({
    workspaceId: scope.workspaceId,
    listId: list.id,
    partId: scope.partId,
    quantity: "2"
  });

  return { listId: list.id, itemId: item.id };
}

function putOnOrder(scope: Scope, listId: string, itemIds: string[]) {
  return convertShoppingListToOrder({
    workspaceId: scope.workspaceId,
    listId,
    selectedItemIds: itemIds,
    supplierId: scope.supplierId
  });
}

describe("shopping list status (#868)", () => {
  test("open while empty and while one item is on no order; ordered with the last, on a draft too", async () => {
    const scope = await setup("sl-status-last");
    const { workspaceId } = scope;
    const list = await createShoppingList({ workspaceId, name: "Restock" });

    assert.equal(await statusOf(scope, list.id), "open");

    const first = await addShoppingListItem({ workspaceId, listId: list.id, partId: scope.partId, quantity: "1" });
    const second = await addShoppingListItem({ workspaceId, listId: list.id, partId: scope.otherPartId, quantity: "1" });

    await putOnOrder(scope, list.id, [first.id]);
    assert.equal(await statusOf(scope, list.id), "open");

    const order = await putOnOrder(scope, list.id, [second.id]);
    assert.equal(await statusOf(scope, list.id), "ordered");

    await markOrdered({ workspaceId, orderId: order.id });
    assert.equal(await statusOf(scope, list.id), "ordered");
  });

  test("removing the last item that was on no order leaves an ordered list", async () => {
    const scope = await setup("sl-status-remove");
    const { workspaceId } = scope;
    const { listId, itemId } = await listWithOneItem(scope);

    await putOnOrder(scope, listId, [itemId]);
    const open = await addShoppingListItem({ workspaceId, listId, partId: scope.otherPartId, quantity: "1" });
    assert.equal(await statusOf(scope, listId), "open");

    await removeShoppingListItem({ workspaceId, listId, itemId: open.id });
    assert.equal(await statusOf(scope, listId), "ordered");
  });

  test("adding a part opens it again, also one that the list already has on an order", async () => {
    const scope = await setup("sl-status-add");
    const { workspaceId } = scope;

    for (const partId of [scope.otherPartId, scope.partId]) {
      const { listId, itemId } = await listWithOneItem(scope);

      await putOnOrder(scope, listId, [itemId]);
      assert.equal(await statusOf(scope, listId), "ordered");

      await addShoppingListItems({ workspaceId, listId, items: [{ partId, quantity: "1" }] });
      assert.equal(await statusOf(scope, listId), "open");
    }
  });

  test("an order that is cancelled or deleted, or loses the line, opens it again", async () => {
    const scope = await setup("sl-status-off");
    const { workspaceId } = scope;
    const takeOff: Record<string, (orderId: string) => Promise<unknown>> = {
      cancelled: async (orderId) => {
        await markOrdered({ workspaceId, orderId });
        await cancelOrder({ workspaceId, orderId });
      },
      deleted: (orderId) => deletePurchaseOrder({ workspaceId, orderId }),
      "without the line": async (orderId) => {
        const line = await prisma.purchaseOrderItem.findFirstOrThrow({ where: { purchaseOrderId: orderId } });
        await removeOrderItem({ workspaceId, orderId, itemId: line.id });
      }
    };

    for (const [name, take] of Object.entries(takeOff)) {
      const { listId, itemId } = await listWithOneItem(scope);
      const order = await putOnOrder(scope, listId, [itemId]);
      assert.equal(await statusOf(scope, listId), "ordered", name);

      await take(order.id);
      assert.equal(await statusOf(scope, listId), "open", name);
    }
  });

  test("a filter counts its own lists beside all, and a list asked for by its id is found whatever its status", async () => {
    const scope = await setup("sl-status-count");
    const { workspaceId } = scope;
    const { listId, itemId } = await listWithOneItem(scope);

    await putOnOrder(scope, listId, [itemId]);
    await listWithOneItem(scope);
    await createShoppingList({ workspaceId, name: "Empty" });

    const open = await getShoppingLists(workspaceId, { status: "open" });
    assert.deepEqual([open.items.length, open.filteredCount, open.totalCount], [2, 2, 3]);

    const ordered = await getShoppingLists(workspaceId, { status: "ordered", searchQuery: "rest" });
    assert.deepEqual(ordered.items.map((list) => list.id), [listId]);

    // What a link to the list asks for.
    const pinned = await getShoppingLists(workspaceId, { status: "open", pinnedId: listId });
    assert.deepEqual(pinned.items.map((list) => [list.id, list.status]), [[listId, "ordered"]]);
  });

  test("another workspace's orders and lists are not counted", async () => {
    const [mine, theirs] = await Promise.all([setup("sl-status-mine"), setup("sl-status-theirs")]);
    const { listId } = await listWithOneItem(mine);
    const other = await listWithOneItem(theirs);

    await putOnOrder(theirs, other.listId, [other.itemId]);
    await createPurchaseOrder({ workspaceId: mine.workspaceId, supplierId: mine.supplierId });

    assert.equal(await statusOf(mine, listId), "open");
    assert.equal((await getShoppingLists(mine.workspaceId, { status: "ordered" })).totalCount, 1);
    assert.equal((await getShoppingLists(mine.workspaceId, { status: "ordered" })).items.length, 0);
  });
});
