import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { prisma } from "../../src/server/db/prisma";
import { getStockIntegrityReport } from "../../src/server/inventory/stockIntegrity";
import {
  addOrderItem,
  createPurchaseOrder,
  deletePurchaseOrder,
  markOrdered
} from "../../src/server/purchase-orders/purchaseOrderMutations";
import {
  addShoppingListItem,
  convertShoppingListToOrder
} from "../../src/server/shopping-lists/shoppingListMutations";
import { createApiTestWorkspace, uniqueSuffix } from "./apiFixtures";

/**
 * Overlapping requests that make order items from the same shopping list items count the list
 * items out of planned once (#458): conversions, "add item" calls and a conversion overlapping
 * "mark ordered" of its order, 20 rounds each.
 */

const ROUNDS = 20;

async function setup(label: string) {
  const { workspace } = await createApiTestWorkspace(label);
  const workspaceId = workspace.id;
  const suffix = uniqueSuffix();
  const unit = await prisma.unit.create({
    data: { workspaceId, name: `u-${suffix}`, normalizedName: `u-${suffix}`, symbol: "u", allowsFraction: false }
  });
  const maker = await prisma.organization.create({
    data: { workspaceId, name: `Maker ${suffix}`, normalizedName: `maker ${suffix}`, roles: { create: [{ role: "manufacturer" }] } }
  });
  const supplier = await prisma.organization.create({
    data: { workspaceId, name: `Supplier ${suffix}`, normalizedName: `supplier ${suffix}`, roles: { create: [{ role: "supplier" }] } }
  });
  const parts = await Promise.all(
    ["A", "B"].map((name) =>
      prisma.part.create({
        data: { workspaceId, unitId: unit.id, manufacturerId: maker.id, catalogNumber: `${name}-${suffix}` },
        select: { id: true }
      })
    )
  );
  return { workspaceId, supplierId: supplier.id, partIds: parts.map((part) => part.id) };
}

type Scope = Awaited<ReturnType<typeof setup>>;

async function listWithItems(scope: Scope, round: number) {
  const list = await prisma.shoppingList.create({
    data: { workspaceId: scope.workspaceId, name: `List ${round} ${uniqueSuffix()}` }
  });
  const items = [];
  for (const [index, partId] of scope.partIds.entries()) {
    items.push(
      await addShoppingListItem({
        workspaceId: scope.workspaceId,
        listId: list.id,
        partId,
        quantity: String(index + 2)
      })
    );
  }
  return { listId: list.id, itemIds: items.map((item) => item.id) };
}

async function assertConsistent(workspaceId: string, context: string) {
  const report = await getStockIntegrityReport({ workspaceId });
  assert.equal(report.consistent, true, `${context}: ${JSON.stringify(report)}`);
}

async function orderItemsMadeFrom(itemIds: string[]) {
  return prisma.purchaseOrderItem.findMany({
    where: { sourceShoppingListItemId: { in: itemIds } },
    select: { purchaseOrderId: true, sourceShoppingListItemId: true }
  });
}

function errorMessage(outcome: PromiseSettledResult<unknown>) {
  return outcome.status === "rejected" ? (outcome.reason as Error).message : null;
}

describe("overlapping conversions of shopping list items count them once (#458)", () => {
  test("the same conversion sent twice at once: one order, one refusal", async () => {
    const scope = await setup("sl-overlap-convert");

    for (let round = 0; round < ROUNDS; round++) {
      const { listId, itemIds } = await listWithItems(scope, round);
      const convert = () =>
        convertShoppingListToOrder({
          workspaceId: scope.workspaceId,
          listId,
          selectedItemIds: itemIds,
          supplierId: scope.supplierId
        });

      const outcomes = await Promise.allSettled([convert(), convert()]);
      const fulfilled = outcomes.filter((outcome) => outcome.status === "fulfilled");
      assert.equal(fulfilled.length, 1, `round ${round}: ${JSON.stringify(outcomes.map(errorMessage))}`);
      assert.deepEqual(
        outcomes.map(errorMessage).filter((message) => message !== null),
        ["items-already-on-order"],
        `round ${round}`
      );

      const made = await orderItemsMadeFrom(itemIds);
      assert.equal(made.length, itemIds.length, `round ${round}: one order item per list item`);
      assert.equal(new Set(made.map((item) => item.purchaseOrderId)).size, 1, `round ${round}`);
      await assertConsistent(scope.workspaceId, `round ${round}`);
    }
  });

  test("two overlapping adds made from the same list item, then both orders ordered and deleted", async () => {
    const scope = await setup("sl-overlap-add");

    for (let round = 0; round < ROUNDS; round++) {
      const { itemIds } = await listWithItems(scope, round);
      const [listItemId] = itemIds;
      const orders = await Promise.all(
        [0, 1].map(() =>
          createPurchaseOrder({ workspaceId: scope.workspaceId, supplierId: scope.supplierId, currency: "EUR" })
        )
      );

      const outcomes = await Promise.allSettled(
        orders.map((order) =>
          addOrderItem({
            workspaceId: scope.workspaceId,
            orderId: order.id,
            partId: scope.partIds[0],
            quantity: "2",
            sourceShoppingListItemId: listItemId
          })
        )
      );
      assert.deepEqual(outcomes.map(errorMessage), [null, null], `round ${round}`);
      await assertConsistent(scope.workspaceId, `round ${round}, after adding`);

      for (const order of orders) {
        await markOrdered({ workspaceId: scope.workspaceId, orderId: order.id });
      }
      await assertConsistent(scope.workspaceId, `round ${round}, after ordering`);
      for (const order of orders) {
        await deletePurchaseOrder({ workspaceId: scope.workspaceId, orderId: order.id });
      }
      await assertConsistent(scope.workspaceId, `round ${round}, after deleting`);
    }
  });

  test("a conversion into a draft overlapping its mark ordered follows the order's state", async () => {
    const scope = await setup("sl-overlap-mark");

    for (let round = 0; round < ROUNDS; round++) {
      const { listId, itemIds } = await listWithItems(scope, round);
      const order = await createPurchaseOrder({
        workspaceId: scope.workspaceId,
        supplierId: scope.supplierId,
        currency: "EUR"
      });
      // An order needs an item to be marked ordered.
      await addOrderItem({ workspaceId: scope.workspaceId, orderId: order.id, partId: scope.partIds[1], quantity: "1" });

      const [converted, ordered] = await Promise.allSettled([
        convertShoppingListToOrder({
          workspaceId: scope.workspaceId,
          listId,
          selectedItemIds: itemIds,
          existingOrderId: order.id
        }),
        markOrdered({ workspaceId: scope.workspaceId, orderId: order.id })
      ]);
      assert.equal(ordered.status, "fulfilled", `round ${round}: ${errorMessage(ordered)}`);
      const made = await orderItemsMadeFrom(itemIds);
      if (converted.status === "fulfilled") {
        assert.equal(made.length, itemIds.length, `round ${round}`);
      } else {
        assert.equal(errorMessage(converted), "order-not-in-draft", `round ${round}`);
        assert.equal(made.length, 0, `round ${round}`);
      }
      await assertConsistent(scope.workspaceId, `round ${round}`);
    }
  });
});
