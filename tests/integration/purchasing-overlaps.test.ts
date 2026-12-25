import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { describe, test } from "node:test";

import { Prisma } from "../../src/generated/prisma/client";
import { getStockIntegrityReport } from "../../src/server/inventory/stockIntegrity";
import { toOperationFailure } from "../../src/server/api/execute";
import { prisma } from "./ownerPrisma";
import {
  addAdditionalCost,
  addOrderItem,
  addOrderItems,
  cancelOrder,
  closeOrder,
  createPurchaseOrder,
  deleteAdditionalCost,
  deletePurchaseOrder,
  getPurchaseOrderDetail,
  markOrdered,
  receiveItems,
  removeOrderItem,
  updateAdditionalCost,
  updateOrderItem
} from "../../src/server/purchase-orders/purchaseOrderMutations";
import {
  addShoppingListItem,
  addShoppingListItems,
  convertShoppingListToOrder,
  createShoppingList,
  deleteShoppingList,
  getShoppingListDetail,
  removeShoppingListItem,
  updateShoppingList,
  updateShoppingListItem
} from "../../src/server/shopping-lists/shoppingListMutations";

/**
 * Overlapping and bulk changes of shopping lists and purchase orders: bulk adds keep every quantity,
 * all or nothing (#489); cancelling an order hands its list items back (#490); additional costs are
 * serialized with a receive (#491); a call on a record deleted at the same moment answers not found
 * or try again, never a server error (#498).
 */

async function createFixture() {
  const suffix = randomBytes(4).toString("hex");
  const workspace = await prisma.workspace.create({
    data: { name: `Overlap ${suffix}`, slug: `overlap-${suffix}`, primaryCurrency: "EUR" }
  });
  const unit = await prisma.unit.create({
    data: { workspaceId: workspace.id, name: `pcs ${suffix}`, normalizedName: `pcs-${suffix}`, symbol: "pcs", allowsFraction: false }
  });
  const manufacturer = await prisma.organization.create({
    data: { workspaceId: workspace.id, name: `Maker ${suffix}`, normalizedName: `maker-${suffix}` }
  });
  const supplier = await prisma.organization.create({
    data: { workspaceId: workspace.id, name: `Supplier ${suffix}`, normalizedName: `supplier-${suffix}` }
  });
  const location = await prisma.storageLocation.create({
    data: { workspaceId: workspace.id, name: `Bin ${suffix}`, normalizedName: `bin-${suffix}`, isAssignable: true }
  });
  const user = await prisma.user.create({
    data: { email: `overlap-${suffix}@example.com`, name: "Overlap Tester", emailVerified: true }
  });
  let n = 0;
  const createPart = async () =>
    (
      await prisma.part.create({
        data: { workspaceId: workspace.id, unitId: unit.id, manufacturerId: manufacturer.id, catalogNumber: `P${n++}-${suffix}` }
      })
    ).id;

  return { workspaceId: workspace.id, supplierId: supplier.id, locationId: location.id, userId: user.id, createPart };
}

type Fixture = Awaited<ReturnType<typeof createFixture>>;

async function part(partId: string) {
  return prisma.part.findUniqueOrThrow({ where: { id: partId }, select: { plannedQty: true, onOrderQty: true } });
}

async function assertConsistent(workspaceId: string) {
  const report = await getStockIntegrityReport({ workspaceId });
  assert.deepEqual(report.partQuantities.rows, []);
  assert.equal(report.consistent, true);
}

async function draftOrder(f: Fixture) {
  return (await createPurchaseOrder({ workspaceId: f.workspaceId, supplierId: f.supplierId, currency: "EUR" })).id;
}

/** Every rejection is a domain answer: not found or try again, never `internal-error`. */
function assertNotFoundOrTryAgain(results: PromiseSettledResult<unknown>[], label: string) {
  for (const result of results) {
    if (result.status === "fulfilled") continue;
    const failure = toOperationFailure(result.reason);
    assert.ok(
      failure.error.code.endsWith("-not-found") || failure.error.code === "concurrent-change-try-again",
      `${label}: ${failure.error.code} (${String(result.reason)})`
    );
  }
}

describe("bulk adds keep every quantity, all or nothing (#489)", () => {
  test("a part named twice in one add to a list joins its line: 5 + 3 + 4 = 12", async () => {
    const f = await createFixture();
    const partId = await f.createPart();
    const list = await createShoppingList({ workspaceId: f.workspaceId, name: "L" });
    await addShoppingListItem({ workspaceId: f.workspaceId, listId: list.id, partId, quantity: "5" });

    await addShoppingListItems({
      workspaceId: f.workspaceId,
      listId: list.id,
      items: [
        { partId, quantity: "3" },
        { partId, quantity: "4" }
      ]
    });

    const detail = await getShoppingListDetail(f.workspaceId, list.id, { estimates: false });
    assert.deepEqual(detail?.items.map((item) => item.quantity), ["12"]);
    assert.equal((await part(partId)).plannedQty.toString(), "12");
    await assertConsistent(f.workspaceId);
  });

  test("a new part named twice in one add becomes one line, on a list and on a draft order", async () => {
    const f = await createFixture();
    const partId = await f.createPart();
    const list = await createShoppingList({ workspaceId: f.workspaceId, name: "L" });
    await addShoppingListItems({
      workspaceId: f.workspaceId,
      listId: list.id,
      items: [
        { partId, quantity: "2" },
        { partId, quantity: "3" }
      ]
    });
    const listDetail = await getShoppingListDetail(f.workspaceId, list.id, { estimates: false });
    assert.deepEqual(listDetail?.items.map((item) => item.quantity), ["5"]);

    const orderId = await draftOrder(f);
    await addOrderItems({
      workspaceId: f.workspaceId,
      orderId,
      items: [
        { partId, quantity: "2" },
        { partId, quantity: "3" }
      ]
    });
    const order = await getPurchaseOrderDetail(f.workspaceId, orderId);
    assert.deepEqual(order?.items.map((item) => item.quantity), ["5"]);
    assert.equal((await part(partId)).plannedQty.toString(), "10");
    await assertConsistent(f.workspaceId);
  });

  test("a line already put on an order is not merged into: the part gets a new planned line", async () => {
    const f = await createFixture();
    const partId = await f.createPart();
    const list = await createShoppingList({ workspaceId: f.workspaceId, name: "L" });
    const line = await addShoppingListItem({ workspaceId: f.workspaceId, listId: list.id, partId, quantity: "5" });
    await convertShoppingListToOrder({
      workspaceId: f.workspaceId,
      listId: list.id,
      selectedItemIds: [line.id],
      supplierId: f.supplierId
    });
    await addShoppingListItems({ workspaceId: f.workspaceId, listId: list.id, items: [{ partId, quantity: "2" }] });

    const detail = await getShoppingListDetail(f.workspaceId, list.id, { estimates: false });
    assert.deepEqual(detail?.items.map((item) => item.quantity).sort(), ["2", "5"]);
    // 5 on the draft order, 2 on the new line.
    assert.equal((await part(partId)).plannedQty.toString(), "7");
    await assertConsistent(f.workspaceId);
  });

  test("a priced order item keeps its price and its totals follow the added quantity", async () => {
    const f = await createFixture();
    const partId = await f.createPart();
    const orderId = await draftOrder(f);
    await addOrderItem({ workspaceId: f.workspaceId, orderId, partId, quantity: "2", unitPrice: "1.5" });
    await addOrderItems({ workspaceId: f.workspaceId, orderId, items: [{ partId, quantity: "4" }] });
    const order = await getPurchaseOrderDetail(f.workspaceId, orderId);
    assert.equal(order?.items[0]?.quantity, "6");
    assert.equal(order?.items[0]?.unitPrice, "1.5");
    assert.equal(order?.items[0]?.lineNetValue, "9.00");
    assert.equal(order?.totalNetValue, "9.00");
  });

  test("overlapping bulk adds of one part each add theirs, to a list and to a draft order", async () => {
    const f = await createFixture();
    const partId = await f.createPart();
    const list = await createShoppingList({ workspaceId: f.workspaceId, name: "L" });
    const orderId = await draftOrder(f);
    let listExpected = 0;
    let orderExpected = 0;

    for (let round = 0; round < 20; round++) {
      const results = await Promise.allSettled([
        addShoppingListItems({ workspaceId: f.workspaceId, listId: list.id, items: [{ partId, quantity: "1" }] }),
        addShoppingListItems({ workspaceId: f.workspaceId, listId: list.id, items: [{ partId, quantity: "2" }] }),
        addOrderItems({ workspaceId: f.workspaceId, orderId, items: [{ partId, quantity: "1" }] }),
        addOrderItems({ workspaceId: f.workspaceId, orderId, items: [{ partId, quantity: "2" }] })
      ]);
      results.forEach((result, index) => {
        if (result.status === "rejected") return;
        if (index < 2) listExpected += index + 1;
        else orderExpected += index - 1;
      });
    }

    const listDetail = await getShoppingListDetail(f.workspaceId, list.id, { estimates: false });
    assert.equal(listDetail?.items.length, 1);
    assert.equal(listDetail?.items[0]?.quantity, String(listExpected));
    const order = await getPurchaseOrderDetail(f.workspaceId, orderId);
    assert.equal(order?.items.length, 1);
    assert.equal(order?.items[0]?.quantity, String(orderExpected));
    assert.ok(listExpected > 0 && orderExpected > 0);
    await assertConsistent(f.workspaceId);
  });

  test("a bulk add whose last row cannot be applied leaves the list and the order as they were", async () => {
    const f = await createFixture();
    const partA = await f.createPart();
    const partB = await f.createPart();
    const list = await createShoppingList({ workspaceId: f.workspaceId, name: "L" });
    await addShoppingListItem({ workspaceId: f.workspaceId, listId: list.id, partId: partA, quantity: "5" });
    const orderId = await draftOrder(f);
    await addOrderItem({ workspaceId: f.workspaceId, orderId, partId: partA, quantity: "5" });
    const unknownPart = "no-such-part";

    await assert.rejects(
      addShoppingListItems({
        workspaceId: f.workspaceId,
        listId: list.id,
        items: [
          { partId: partA, quantity: "1" },
          { partId: partB, quantity: "1" },
          { partId: unknownPart, quantity: "1" }
        ]
      }),
      { message: "part-not-found" }
    );
    await assert.rejects(
      addOrderItems({
        workspaceId: f.workspaceId,
        orderId,
        items: [
          { partId: partA, quantity: "1" },
          { partId: partB, quantity: "1" },
          { partId: partB, quantity: "0.5" }
        ]
      }),
      { message: "fractional-quantity-not-allowed" }
    );

    const listDetail = await getShoppingListDetail(f.workspaceId, list.id, { estimates: false });
    assert.deepEqual(listDetail?.items.map((item) => item.quantity), ["5"]);
    const order = await getPurchaseOrderDetail(f.workspaceId, orderId);
    assert.deepEqual(order?.items.map((item) => item.quantity), ["5"]);
    assert.equal((await part(partA)).plannedQty.toString(), "10");
    assert.equal((await part(partB)).plannedQty.toString(), "0");
    await assertConsistent(f.workspaceId);
  });

  test("a bulk add to a list that is gone books nothing", async () => {
    const f = await createFixture();
    const partA = await f.createPart();
    const list = await createShoppingList({ workspaceId: f.workspaceId, name: "L" });
    await prisma.shoppingList.delete({ where: { id: list.id } });
    await assert.rejects(
      addShoppingListItems({ workspaceId: f.workspaceId, listId: list.id, items: [{ partId: partA, quantity: "1" }] }),
      { message: "shopping-list-not-found" }
    );
    assert.equal((await part(partA)).plannedQty.toString(), "0");
  });
});

describe("cancelling an order hands its shopping list items back (#490)", () => {
  test("the list item counts as planned again, shows as not ordered and converts again", async () => {
    const f = await createFixture();
    const partId = await f.createPart();
    const list = await createShoppingList({ workspaceId: f.workspaceId, name: "L" });
    const listItem = await addShoppingListItem({ workspaceId: f.workspaceId, listId: list.id, partId, quantity: "7" });

    const order = await convertShoppingListToOrder({
      workspaceId: f.workspaceId,
      listId: list.id,
      selectedItemIds: [listItem.id],
      supplierId: f.supplierId
    });
    await markOrdered({ workspaceId: f.workspaceId, orderId: order.id });
    assert.equal((await part(partId)).onOrderQty.toString(), "7");
    assert.equal((await part(partId)).plannedQty.toString(), "0");

    await cancelOrder({ workspaceId: f.workspaceId, orderId: order.id });

    assert.equal((await part(partId)).plannedQty.toString(), "7");
    assert.equal((await part(partId)).onOrderQty.toString(), "0");
    const listDetail = await getShoppingListDetail(f.workspaceId, list.id, { estimates: false });
    assert.equal(listDetail?.items[0]?.orderedInPurchaseOrderId, null);
    await assertConsistent(f.workspaceId);

    // The cancelled order keeps its lines.
    const cancelled = await getPurchaseOrderDetail(f.workspaceId, order.id);
    assert.equal(cancelled?.status, "CANCELLED");
    assert.deepEqual(cancelled?.items.map((item) => [item.partId, item.quantity]), [[partId, "7"]]);

    // It converts again; deleting the cancelled order afterwards hands nothing back twice.
    const again = await convertShoppingListToOrder({
      workspaceId: f.workspaceId,
      listId: list.id,
      selectedItemIds: [listItem.id],
      supplierId: f.supplierId
    });
    assert.equal((await part(partId)).plannedQty.toString(), "7");
    await deletePurchaseOrder({ workspaceId: f.workspaceId, orderId: order.id });
    assert.equal((await part(partId)).plannedQty.toString(), "7");
    assert.ok(again.id);
    await assertConsistent(f.workspaceId);
  });

  test("closing short keeps the list item ordered", async () => {
    const f = await createFixture();
    const partId = await f.createPart();
    const list = await createShoppingList({ workspaceId: f.workspaceId, name: "L" });
    const listItem = await addShoppingListItem({ workspaceId: f.workspaceId, listId: list.id, partId, quantity: "7" });
    const order = await convertShoppingListToOrder({
      workspaceId: f.workspaceId,
      listId: list.id,
      selectedItemIds: [listItem.id],
      supplierId: f.supplierId
    });
    await markOrdered({ workspaceId: f.workspaceId, orderId: order.id });
    const detail = await getPurchaseOrderDetail(f.workspaceId, order.id);
    await receiveItems({
      workspaceId: f.workspaceId,
      orderId: order.id,
      createdByUserId: f.userId,
      items: [{ itemId: detail!.items[0]!.id, quantity: "3", locationId: f.locationId }]
    });
    await closeOrder({ workspaceId: f.workspaceId, orderId: order.id });

    const listDetail = await getShoppingListDetail(f.workspaceId, list.id, { estimates: false });
    assert.equal(listDetail?.items[0]?.orderedInPurchaseOrderId, order.id);
    assert.equal((await part(partId)).plannedQty.toString(), "0");
    assert.equal((await part(partId)).onOrderQty.toString(), "0");
    await assertConsistent(f.workspaceId);
  });
});

describe("additional costs and a receive of the same order run one after the other (#491)", () => {
  async function orderedWithPricedItem(f: Fixture) {
    const partId = await f.createPart();
    const orderId = await draftOrder(f);
    const item = await addOrderItem({ workspaceId: f.workspaceId, orderId, partId, quantity: "10", unitPrice: "1" });
    return { partId, orderId, itemId: item.id };
  }

  async function bookedNet(orderId: string) {
    const receipts = await prisma.inventoryEntry.findMany({
      where: { purchaseOrderItem: { purchaseOrderId: orderId } },
      select: { quantity: true, unitCostPrimary: true }
    });
    // A cost added after the receipt puts its share on the pieces itself (#714).
    const added = await prisma.purchaseOrderCostShare.findMany({
      where: { purchaseOrderItem: { purchaseOrderId: orderId } },
      select: { quantity: true, unitCostPrimary: true }
    });
    return [...receipts, ...added]
      .reduce((sum, entry) => sum.plus(entry.quantity.mul(entry.unitCostPrimary ?? 0)), new Prisma.Decimal(0))
      .toDecimalPlaces(2)
      .toFixed(2);
  }

  async function assertCostAndReceiveAgree(
    change: (f: Fixture, order: { orderId: string; costId: string | null }) => Promise<unknown>,
    withCost: boolean,
    refusal = "additional-costs-locked-after-receive"
  ) {
    for (let round = 0; round < 6; round++) {
      const f = await createFixture();
      const order = await orderedWithPricedItem(f);
      const costId = withCost
        ? (await addAdditionalCost({ workspaceId: f.workspaceId, orderId: order.orderId, label: "Shipping", amount: "20" })).id
        : null;
      await markOrdered({ workspaceId: f.workspaceId, orderId: order.orderId });

      const [received, changed] = await Promise.allSettled([
        receiveItems({
          workspaceId: f.workspaceId,
          orderId: order.orderId,
          createdByUserId: f.userId,
          items: [{ itemId: order.itemId, quantity: "10", locationId: f.locationId }]
        }),
        change(f, { orderId: order.orderId, costId })
      ]);
      assert.equal(received.status, "fulfilled", String((received as PromiseRejectedResult).reason));
      if (changed.status === "rejected") {
        assert.equal((changed.reason as Error).message, refusal);
      }

      const detail = await getPurchaseOrderDetail(f.workspaceId, order.orderId);
      assert.equal(detail?.status, "RECEIVED");
      assert.equal(await bookedNet(order.orderId), detail?.totalNetValue);
    }
  }

  test("adding a cost", async () => {
    await assertCostAndReceiveAgree(
      (f, order) => addAdditionalCost({ workspaceId: f.workspaceId, orderId: order.orderId, label: "Fee", amount: "50" }),
      false,
      // Priced as a cost the receipt spreads, which it no longer is; sent again it is a later one (#714).
      "concurrent-change-try-again"
    );
  });

  test("changing a cost", async () => {
    await assertCostAndReceiveAgree(
      (f, order) =>
        updateAdditionalCost({ workspaceId: f.workspaceId, orderId: order.orderId, costId: order.costId!, label: "Shipping", amount: "70" }),
      true
    );
  });

  test("deleting a cost", async () => {
    await assertCostAndReceiveAgree(
      (f, order) => deleteAdditionalCost({ workspaceId: f.workspaceId, orderId: order.orderId, costId: order.costId! }),
      true
    );
  });
});

describe("a call on a list or order deleted at the same moment answers not found (#498)", () => {
  const ROUNDS = 8;

  test("adding to a list that is being deleted", async () => {
    const f = await createFixture();
    const partId = await f.createPart();
    for (let round = 0; round < ROUNDS; round++) {
      const list = await createShoppingList({ workspaceId: f.workspaceId, name: `L${round}` });
      const results = await Promise.allSettled([
        addShoppingListItem({ workspaceId: f.workspaceId, listId: list.id, partId, quantity: "1" }),
        addShoppingListItems({ workspaceId: f.workspaceId, listId: list.id, items: [{ partId, quantity: "1" }] }),
        updateShoppingList({ workspaceId: f.workspaceId, listId: list.id, name: "Renamed" }),
        deleteShoppingList({ workspaceId: f.workspaceId, listId: list.id })
      ]);
      assertNotFoundOrTryAgain(results, "list");
    }
    await assertConsistent(f.workspaceId);
  });

  test("changing a list item that is being removed", async () => {
    const f = await createFixture();
    const partId = await f.createPart();
    const list = await createShoppingList({ workspaceId: f.workspaceId, name: "L" });
    for (let round = 0; round < ROUNDS; round++) {
      const item = await addShoppingListItem({ workspaceId: f.workspaceId, listId: list.id, partId, quantity: "1" });
      const results = await Promise.allSettled([
        updateShoppingListItem({ workspaceId: f.workspaceId, listId: list.id, itemId: item.id, quantity: "2" }),
        removeShoppingListItem({ workspaceId: f.workspaceId, listId: list.id, itemId: item.id }),
        removeShoppingListItem({ workspaceId: f.workspaceId, listId: list.id, itemId: item.id })
      ]);
      assertNotFoundOrTryAgain(results, "list item");
    }
    await assertConsistent(f.workspaceId);
  });

  test("adding costs and items to an order that is being deleted", async () => {
    const f = await createFixture();
    const partId = await f.createPart();
    for (let round = 0; round < ROUNDS; round++) {
      const orderId = await draftOrder(f);
      const results = await Promise.allSettled([
        addAdditionalCost({ workspaceId: f.workspaceId, orderId, label: "Fee", amount: "1" }),
        addOrderItems({ workspaceId: f.workspaceId, orderId, items: [{ partId, quantity: "1" }] }),
        addOrderItem({ workspaceId: f.workspaceId, orderId, partId, quantity: "1" }),
        deletePurchaseOrder({ workspaceId: f.workspaceId, orderId })
      ]);
      assertNotFoundOrTryAgain(results, "order");
    }
    await assertConsistent(f.workspaceId);
  });

  test("changing order items and costs that are being removed", async () => {
    const f = await createFixture();
    const partId = await f.createPart();
    const orderId = await draftOrder(f);
    for (let round = 0; round < ROUNDS; round++) {
      const item = await addOrderItem({ workspaceId: f.workspaceId, orderId, partId, quantity: "1" });
      const cost = await addAdditionalCost({ workspaceId: f.workspaceId, orderId, label: "Fee", amount: "1" });
      const results = await Promise.allSettled([
        updateOrderItem({ workspaceId: f.workspaceId, orderId, itemId: item.id, quantity: "2" }),
        removeOrderItem({ workspaceId: f.workspaceId, orderId, itemId: item.id }),
        removeOrderItem({ workspaceId: f.workspaceId, orderId, itemId: item.id }),
        updateAdditionalCost({ workspaceId: f.workspaceId, orderId, costId: cost.id, label: "Fee", amount: "2" }),
        deleteAdditionalCost({ workspaceId: f.workspaceId, orderId, costId: cost.id }),
        deleteAdditionalCost({ workspaceId: f.workspaceId, orderId, costId: cost.id })
      ]);
      assertNotFoundOrTryAgain(results, "order item");
    }
    await assertConsistent(f.workspaceId);
  });
});
