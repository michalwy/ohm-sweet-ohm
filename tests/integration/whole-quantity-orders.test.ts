import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { prisma } from "../../src/server/db/prisma";
import { PATCH as updatePartRoute } from "../../src/app/api/v1/parts/[id]/route";
import { POST as addOrderItemRoute } from "../../src/app/api/v1/purchase-orders/[orderId]/items/route";
import { POST as addOrderItemsRoute } from "../../src/app/api/v1/purchase-orders/[orderId]/items/batch/route";
import { PATCH as updateOrderItemRoute } from "../../src/app/api/v1/purchase-orders/[orderId]/items/[itemId]/route";
import { POST as addListItemRoute } from "../../src/app/api/v1/shopping-lists/[listId]/items/route";
import { POST as addListItemsRoute } from "../../src/app/api/v1/shopping-lists/[listId]/items/batch/route";
import { PATCH as updateListItemRoute } from "../../src/app/api/v1/shopping-lists/[listId]/items/[itemId]/route";
import {
  addOrderItem,
  addOrderItems,
  createPurchaseOrder,
  updateOrderItem
} from "../../src/server/purchase-orders/purchaseOrderMutations";
import {
  addShoppingListItem,
  addShoppingListItems,
  updateShoppingListItem
} from "../../src/server/shopping-lists/shoppingListMutations";
import { bearer, createApiTestWorkspace, createTestToken, uniqueSuffix } from "./apiFixtures";

/**
 * A part that is not divisible takes whole quantities on purchase orders and shopping lists too
 * (#461, the owner's Q12), in every channel; divisible parts and free-text order lines take fractions.
 */

const base = "http://localhost/api/v1";

function params(values: Record<string, string>) {
  return { params: Promise.resolve(values) };
}

function jsonRequest(url: string, method: string, token: string, body: unknown) {
  return new Request(url, {
    method,
    headers: { ...bearer(token), "content-type": "application/json" },
    body: JSON.stringify(body)
  });
}

async function setup(label: string) {
  const { workspace, owner } = await createApiTestWorkspace(label);
  const token = (await createTestToken(owner.id, workspace.id, { access: "read-write" })).value;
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
  const part = (catalogNumber: string, divisible: boolean) =>
    prisma.part.create({
      data: { workspaceId, unitId: unit.id, manufacturerId: maker.id, catalogNumber: `${catalogNumber}-${suffix}`, divisible }
    });
  const whole = await part("WHOLE", false);
  const divisible = await part("WIRE", true);
  const order = await createPurchaseOrder({ workspaceId, supplierId: supplier.id, currency: "EUR" });
  const orderItem = await addOrderItem({ workspaceId, orderId: order.id, partId: whole.id, quantity: "2" });
  const list = await prisma.shoppingList.create({ data: { workspaceId, name: `List ${suffix}` } });
  const listItem = await addShoppingListItem({ workspaceId, listId: list.id, partId: whole.id, quantity: "2" });

  return {
    workspaceId,
    token,
    supplierId: supplier.id,
    wholeId: whole.id,
    divisibleId: divisible.id,
    orderId: order.id,
    orderItemId: orderItem.id,
    listId: list.id,
    listItemId: listItem.id
  };
}

async function quantities(scope: Awaited<ReturnType<typeof setup>>) {
  const [part, orderItems, listItems] = await Promise.all([
    prisma.part.findUniqueOrThrow({ where: { id: scope.wholeId }, select: { plannedQty: true } }),
    prisma.purchaseOrderItem.findMany({ where: { purchaseOrderId: scope.orderId }, select: { quantity: true } }),
    prisma.shoppingListItem.findMany({ where: { shoppingListId: scope.listId }, select: { quantity: true } })
  ]);
  return {
    planned: part.plannedQty.toString(),
    orderItems: orderItems.map((item) => item.quantity.toString()),
    listItems: listItems.map((item) => item.quantity.toString())
  };
}

describe("whole-number parts take whole quantities on orders and shopping lists (#461)", () => {
  test("the forms' path refuses 2.5 of a whole-number part and accepts 3", async () => {
    const scope = await setup("whole-forms");
    const { workspaceId, wholeId } = scope;
    const before = await quantities(scope);

    const refused: Array<[string, () => Promise<unknown>]> = [
      ["add order item", () => addOrderItem({ workspaceId, orderId: scope.orderId, partId: wholeId, quantity: "2.5" })],
      ["update order item", () =>
        updateOrderItem({ workspaceId, orderId: scope.orderId, itemId: scope.orderItemId, quantity: "2.5" })],
      ["bulk add to order", () =>
        addOrderItems({ workspaceId, orderId: scope.orderId, items: [{ partId: wholeId, quantity: "0.5" }] })],
      ["add list item", () => addShoppingListItem({ workspaceId, listId: scope.listId, partId: wholeId, quantity: "2.5" })],
      ["update list item", () =>
        updateShoppingListItem({ workspaceId, listId: scope.listId, itemId: scope.listItemId, quantity: "2.5" })],
      ["bulk add to list", () =>
        addShoppingListItems({
          workspaceId,
          listId: scope.listId,
          // The divisible row is fine, but nothing is added when one row is refused.
          items: [
            { partId: scope.divisibleId, quantity: "1.5" },
            { partId: wholeId, quantity: "0.5" }
          ]
        })]
    ];

    for (const [label, call] of refused) {
      await assert.rejects(call(), { message: "fractional-quantity-not-allowed" }, label);
    }
    assert.deepEqual(await quantities(scope), before);
    assert.equal(
      await prisma.shoppingListItem.count({ where: { shoppingListId: scope.listId, partId: scope.divisibleId } }),
      0
    );

    await updateOrderItem({ workspaceId, orderId: scope.orderId, itemId: scope.orderItemId, quantity: "3" });
    await updateShoppingListItem({ workspaceId, listId: scope.listId, itemId: scope.listItemId, quantity: "3" });
    assert.deepEqual(await quantities(scope), { planned: "6", orderItems: ["3"], listItems: ["3"] });
  });

  test("REST refuses 2.5 of a whole-number part with fractional-quantity-not-allowed", async () => {
    const scope = await setup("whole-rest");
    const { token, wholeId } = scope;
    const before = await quantities(scope);

    const calls: Array<[string, () => Promise<Response>]> = [
      ["POST order item", () =>
        addOrderItemRoute(
          jsonRequest(`${base}/purchase-orders/${scope.orderId}/items`, "POST", token, { partId: wholeId, quantity: "2.5" }),
          params({ orderId: scope.orderId })
        )],
      ["POST order items batch", () =>
        addOrderItemsRoute(
          jsonRequest(`${base}/purchase-orders/${scope.orderId}/items/batch`, "POST", token, {
            items: [{ partId: wholeId, quantity: "2.5" }]
          }),
          params({ orderId: scope.orderId })
        )],
      ["PATCH order item", () =>
        updateOrderItemRoute(
          jsonRequest(`${base}/purchase-orders/${scope.orderId}/items/${scope.orderItemId}`, "PATCH", token, {
            quantity: "2.5"
          }),
          params({ orderId: scope.orderId, itemId: scope.orderItemId })
        )],
      ["POST list item", () =>
        addListItemRoute(
          jsonRequest(`${base}/shopping-lists/${scope.listId}/items`, "POST", token, { partId: wholeId, quantity: "2.5" }),
          params({ listId: scope.listId })
        )],
      ["POST list items batch", () =>
        addListItemsRoute(
          jsonRequest(`${base}/shopping-lists/${scope.listId}/items/batch`, "POST", token, {
            items: [{ partId: wholeId, quantity: "2.5" }]
          }),
          params({ listId: scope.listId })
        )],
      ["PATCH list item", () =>
        updateListItemRoute(
          jsonRequest(`${base}/shopping-lists/${scope.listId}/items/${scope.listItemId}`, "PATCH", token, {
            quantity: "2.5"
          }),
          params({ listId: scope.listId, itemId: scope.listItemId })
        )]
    ];

    for (const [label, call] of calls) {
      const response = await call();
      const body = (await response.json()) as { error?: { code: string } };
      assert.equal(response.status, 409, `${label}: ${JSON.stringify(body)}`);
      assert.equal(body.error?.code, "fractional-quantity-not-allowed", label);
    }
    assert.deepEqual(await quantities(scope), before);

    const accepted = await addOrderItemRoute(
      jsonRequest(`${base}/purchase-orders/${scope.orderId}/items`, "POST", token, { partId: wholeId, quantity: "3" }),
      params({ orderId: scope.orderId })
    );
    assert.equal(accepted.status, 200, await accepted.clone().text());
  });

  test("a divisible part and a free-text order line take 2.5", async () => {
    const scope = await setup("whole-fractions-ok");
    const { workspaceId } = scope;

    const divisibleItem = await addOrderItem({ workspaceId, orderId: scope.orderId, partId: scope.divisibleId, quantity: "2.5" });
    const freeText = await addOrderItem({ workspaceId, orderId: scope.orderId, description: "Heat shrink", quantity: "2.5" });
    const listItem = await addShoppingListItem({ workspaceId, listId: scope.listId, partId: scope.divisibleId, quantity: "2.5" });

    assert.equal(divisibleItem.quantity.toString(), "2.5");
    assert.equal(freeText.quantity.toString(), "2.5");
    assert.equal(listItem.quantity.toString(), "2.5");
  });

  test("a part cannot stop being divisible while a list item or an open order item holds a fraction", async () => {
    const scope = await setup("whole-divisible-off");
    const { workspaceId, token, divisibleId } = scope;
    const turnOff = async () => {
      const response = await updatePartRoute(
        jsonRequest(`${base}/parts/${divisibleId}`, "PATCH", token, { divisible: false }),
        params({ id: divisibleId })
      );
      return { status: response.status, body: (await response.json()) as { error?: { code: string } } };
    };

    const listItem = await addShoppingListItem({ workspaceId, listId: scope.listId, partId: divisibleId, quantity: "1.5" });
    let answer = await turnOff();
    assert.equal(answer.status, 409, JSON.stringify(answer.body));
    assert.equal(answer.body.error?.code, "part-has-fractional-stock");

    await updateShoppingListItem({ workspaceId, listId: scope.listId, itemId: listItem.id, quantity: "2" });
    const orderItem = await addOrderItem({ workspaceId, orderId: scope.orderId, partId: divisibleId, quantity: "0.5" });
    answer = await turnOff();
    assert.equal(answer.status, 409, JSON.stringify(answer.body));
    assert.equal(answer.body.error?.code, "part-has-fractional-stock");

    // Once nothing holds a fraction, it can.
    await updateOrderItem({ workspaceId, orderId: scope.orderId, itemId: orderItem.id, quantity: "1" });
    answer = await turnOff();
    assert.equal(answer.status, 200, JSON.stringify(answer.body));
  });
});
