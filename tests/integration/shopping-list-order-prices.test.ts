import "./middayClock";

import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";

import { PATCH as patchOrder } from "../../src/app/api/v1/purchase-orders/[orderId]/route";
import { POST as convert } from "../../src/app/api/v1/shopping-lists/[listId]/convert-to-purchase-order/route";
import { GET as getOrder } from "../../src/app/api/v1/purchase-orders/[orderId]/route";
import { prisma } from "./ownerPrisma";
import {
  addOrderItems,
  createPurchaseOrder,
  getPurchaseOrderDetail,
  markOrdered,
  receiveItems,
  updateOrderItem,
  updatePurchaseOrder
} from "../../src/server/purchase-orders/purchaseOrderMutations";
import {
  addShoppingListItem,
  convertShoppingListToOrder,
  createShoppingList,
  getShoppingListDetail
} from "../../src/server/shopping-lists/shoppingListMutations";
import { bearer, createApiTestWorkspace, createTestToken, uniqueSuffix } from "./apiFixtures";

/**
 * The estimated prices a shopping list takes to a purchase order (#712): which price a line gets, its
 * currency, the mark that says it is still to be checked, and what clears it. The rate provider never
 * answers here, so the only rates are the ones a test saves.
 */

const realFetch = globalThis.fetch;
before(() => {
  globalThis.fetch = async () => new Response("", { status: 404 });
});
after(() => {
  globalThis.fetch = realFetch;
});

const today = new Date(`${new Date().toISOString().slice(0, 10)}T00:00:00.000Z`);

async function fixture(label: string, supplier: { currency?: string; defaultPriceEntryMode?: string } = {}) {
  const suffix = uniqueSuffix();
  const { owner: user, workspace } = await createApiTestWorkspace(label);
  await prisma.workspace.update({ where: { id: workspace.id }, data: { primaryCurrency: "PLN" } });
  const unit = await prisma.unit.create({
    data: { workspaceId: workspace.id, name: `Piece ${suffix}`, normalizedName: `piece-${suffix}`, symbol: "pcs", allowsFraction: false }
  });
  const organization = (name: string, data: object = {}) =>
    prisma.organization.create({
      data: { workspaceId: workspace.id, name, normalizedName: `${name.toLowerCase()}-${suffix}`, ...data }
    });
  const [maker, shop, cheap, dear] = await Promise.all([
    organization("Maker"),
    organization("Shop", { currency: "PLN", defaultTaxRate: 23, ...supplier }),
    organization("Cheap"),
    organization("Dear")
  ]);
  const part = (name: string) =>
    prisma.part.create({
      data: { workspaceId: workspace.id, unitId: unit.id, manufacturerId: maker.id, catalogNumber: `${name}-${suffix}` }
    });
  const [a, b] = await Promise.all([part("A"), part("B")]);
  const list = await createShoppingList({ workspaceId: workspace.id, name: `List ${suffix}` });

  return {
    userId: user.id,
    workspaceId: workspace.id,
    listId: list.id,
    shop,
    cheap,
    dear,
    a,
    b,
    price: (partId: string, supplierId: string, currency: string, ...breaks: Array<[number, string]>) =>
      prisma.partSupplierPrice.create({
        data: {
          workspaceId: workspace.id,
          partId,
          supplierId,
          currency,
          source: "MANUAL",
          recordedAt: new Date(),
          breaks: { create: breaks.map(([minQuantity, unitPrice]) => ({ minQuantity, unitPrice })) }
        }
      }),
    rate: (from: string, rate: number) =>
      prisma.workspaceExchangeRate.create({
        data: { workspaceId: workspace.id, baseCurrency: from, quoteCurrency: "PLN", date: today, rate }
      }),
    add: async (partId: string, quantity: string) =>
      (await addShoppingListItem({ workspaceId: workspace.id, listId: list.id, partId, quantity })).id,
    convert: async (itemIds: string[], target: { supplierId?: string; existingOrderId?: string }) => {
      const order = await convertShoppingListToOrder({
        workspaceId: workspace.id,
        listId: list.id,
        selectedItemIds: itemIds,
        ...target
      });
      return detail(workspace.id, order.id);
    }
  };
}

async function detail(workspaceId: string, orderId: string) {
  const order = await getPurchaseOrderDetail(workspaceId, orderId);
  assert.ok(order);
  return order;
}

describe("estimated prices on an order made from a shopping list (#712)", () => {
  test("a new order: its supplier's price wins over the list's estimate, at the break the quantity reaches", async () => {
    const f = await fixture("sl-prices-new");
    await f.price(f.a.id, f.cheap.id, "PLN", [1, "0.5"]);
    await f.price(f.a.id, f.shop.id, "PLN", [1, "2"], [100, "1.2345"]);
    const items = [await f.add(f.a.id, "150"), await f.add(f.b.id, "5")];

    const list = await getShoppingListDetail(f.workspaceId, f.listId);
    assert.equal(list?.items.find((item) => item.partId === f.a.id)?.estimateSupplierName, "Cheap");

    const order = await f.convert(items, { supplierId: f.shop.id });
    const priced = order.items.find((item) => item.partId === f.a.id);
    const unpriced = order.items.find((item) => item.partId === f.b.id);
    assert.deepEqual(
      [priced?.unitPrice, priced?.lineNetValue, priced?.lineGrossValue, priced?.lineNetValuePrimary, priced?.priceEstimated],
      ["1.2345", "185.18", "227.77", "185.18", true]
    );
    assert.deepEqual([unpriced?.unitPrice, unpriced?.lineNetValue, unpriced?.priceEstimated], [null, null, false]);
    assert.deepEqual([order.totalNetValue, order.totalGrossValue], ["185.18", "227.77"]);
  });

  test("an existing draft: the list's estimate when the supplier has no price, added to the order's totals", async () => {
    const f = await fixture("sl-prices-draft");
    await f.price(f.a.id, f.cheap.id, "PLN", [1, "0.5"]);
    await f.price(f.a.id, f.dear.id, "PLN", [1, "0.9"]);
    // Last ordered from the dearer one, which is therefore what the list shows.
    await prisma.purchaseOrder.create({
      data: {
        workspaceId: f.workspaceId,
        supplierId: f.dear.id,
        status: "CLOSED",
        orderedAt: new Date(),
        items: { create: [{ partId: f.a.id, quantity: 1 }] }
      }
    });
    const draft = await createPurchaseOrder({ workspaceId: f.workspaceId, supplierId: f.shop.id, currency: "PLN" });
    await addOrderItems({ workspaceId: f.workspaceId, orderId: draft.id, items: [{ partId: f.b.id, quantity: "1" }] });
    const own = (await detail(f.workspaceId, draft.id)).items[0];
    await updateOrderItem({ workspaceId: f.workspaceId, orderId: draft.id, itemId: own.id, quantity: "1", unitPrice: "10" });

    const order = await f.convert([await f.add(f.a.id, "10")], { existingOrderId: draft.id });
    const added = order.items.find((item) => item.partId === f.a.id);
    assert.deepEqual([added?.unitPrice, added?.priceEstimated], ["0.9", true]);
    assert.equal(order.items.find((item) => item.partId === f.b.id)?.priceEstimated, false);
    assert.equal(order.totalNetValue, "19.00");
  });

  test("another currency is converted at the latest known rate; without one the line has no price", async () => {
    const f = await fixture("sl-prices-currency", { currency: "EUR" });
    await f.rate("EUR", 4);
    await f.rate("USD", 3);
    await f.price(f.a.id, f.cheap.id, "USD", [1, "2"]);
    await f.price(f.b.id, f.cheap.id, "GBP", [1, "2"]);

    const order = await f.convert([await f.add(f.a.id, "10"), await f.add(f.b.id, "1")], { supplierId: f.shop.id });
    const converted = order.items.find((item) => item.partId === f.a.id);
    assert.equal(order.currency, "EUR");
    assert.deepEqual(
      [converted?.unitPrice, converted?.lineNetValue, converted?.lineNetValuePrimary, converted?.priceEstimated],
      ["1.5", "15.00", "60.00", true]
    );
    const unknown = order.items.find((item) => item.partId === f.b.id);
    assert.deepEqual([unknown?.unitPrice, unknown?.priceEstimated], [null, false]);
  });

  test("a price in the order's own currency needs no rate, and no rate refuses nothing", async () => {
    const f = await fixture("sl-prices-no-rate", { currency: "EUR" });
    await f.price(f.a.id, f.shop.id, "EUR", [1, "2"]);

    const order = await f.convert([await f.add(f.a.id, "3")], { supplierId: f.shop.id });
    assert.deepEqual(
      [order.items[0].unitPrice, order.items[0].lineNetValue, order.items[0].lineNetValuePrimary, order.totalNetValue, order.totalNetValuePrimary],
      ["2", "6.00", null, "6.00", null]
    );
  });

  test("an order priced gross takes the net price over, and shows its gross one", async () => {
    const f = await fixture("sl-prices-gross", { defaultPriceEntryMode: "gross" });
    await f.price(f.a.id, f.shop.id, "PLN", [1, "10"]);

    const order = await f.convert([await f.add(f.a.id, "2")], { supplierId: f.shop.id });
    assert.equal(order.priceEntryMode, "gross");
    assert.deepEqual([order.items[0].unitPrice, order.items[0].unitGrossPrice, order.items[0].lineGrossValue], ["10", "12.30", "24.60"]);
  });

  test("the mark stays through other edits, a bulk add and the order's tax rate, and goes with a new price", async () => {
    const f = await fixture("sl-prices-mark");
    await f.price(f.a.id, f.shop.id, "PLN", [1, "2"]);
    await f.price(f.b.id, f.shop.id, "PLN", [1, "3"]);
    const { workspaceId } = f;
    const order = await f.convert([await f.add(f.a.id, "2"), await f.add(f.b.id, "2")], { supplierId: f.shop.id });
    const orderId = order.id;
    const itemId = order.items.find((item) => item.partId === f.a.id)!.id;
    const marked = async () =>
      Object.fromEntries((await detail(workspaceId, orderId)).items.map((item) => [item.partId, item.priceEstimated]));

    await updateOrderItem({ workspaceId, orderId, itemId, quantity: "4", unitPrice: "2", notes: "for the lab", supplierSku: "X-1" });
    await addOrderItems({ workspaceId, orderId, items: [{ partId: f.a.id, quantity: "1" }] });
    await updatePurchaseOrder({ workspaceId, orderId, taxRate: "8", notes: "soon" });
    assert.deepEqual(await marked(), { [f.a.id]: true, [f.b.id]: true });

    await updateOrderItem({ workspaceId, orderId, itemId, quantity: "5", unitPrice: "2.1" });
    assert.deepEqual(await marked(), { [f.a.id]: false, [f.b.id]: true });

    const other = order.items.find((item) => item.partId === f.b.id)!.id;
    await updateOrderItem({ workspaceId, orderId, itemId: other, quantity: "2", unitPrice: null });
    assert.deepEqual(await marked(), { [f.a.id]: false, [f.b.id]: false });
  });

  test("an order with estimated prices is ordered and received; the mark can still be cleared", async () => {
    const f = await fixture("sl-prices-receive");
    await f.price(f.a.id, f.shop.id, "PLN", [1, "2"]);
    const { workspaceId } = f;
    const location = await prisma.storageLocation.create({ data: { workspaceId, name: "Box", normalizedName: "box", isAssignable: true } });
    const order = await f.convert([await f.add(f.a.id, "2")], { supplierId: f.shop.id });
    await markOrdered({ workspaceId, orderId: order.id });
    await receiveItems({
      workspaceId,
      orderId: order.id,
      createdByUserId: f.userId,
      items: [{ itemId: order.items[0].id, quantity: "1", locationId: location.id }]
    });
    assert.equal((await detail(workspaceId, order.id)).items[0].priceEstimated, true);

    await updatePurchaseOrder({ workspaceId, orderId: order.id, pricesChecked: true });
    const checked = await detail(workspaceId, order.id);
    assert.deepEqual([checked.items[0].priceEstimated, checked.items[0].unitPrice], [false, "2"]);
  });

  test("over the REST API: converting marks the price, and pricesChecked clears every mark at once", async () => {
    const f = await fixture("sl-prices-api");
    await f.price(f.a.id, f.shop.id, "PLN", [1, "2"]);
    await f.price(f.b.id, f.shop.id, "PLN", [1, "3"]);
    const token = await createTestToken(f.userId, f.workspaceId, { access: "read-write" });
    const call = (method: string, body?: unknown) =>
      new Request("http://localhost/api/v1/test", {
        method,
        headers: { ...bearer(token.value), "content-type": "application/json" },
        ...(body ? { body: JSON.stringify(body) } : {})
      });

    const converted = await convert(
      call("POST", { itemIds: [await f.add(f.a.id, "1"), await f.add(f.b.id, "1")], supplierId: f.shop.id }),
      { params: Promise.resolve({ listId: f.listId }) }
    );
    assert.equal(converted.status, 200);
    const { purchaseOrderId } = (await converted.json()) as { purchaseOrderId: string };
    const params = { params: Promise.resolve({ orderId: purchaseOrderId }) };

    const before = await (await getOrder(call("GET"), params)).json();
    assert.deepEqual(before.items.map((item: { priceEstimated: boolean }) => item.priceEstimated), [true, true]);
    const patched = await patchOrder(call("PATCH", { pricesChecked: true }), params);
    assert.equal(patched.status, 200);
    const checked = await patched.json();
    assert.deepEqual(checked.items.map((item: { priceEstimated: boolean }) => item.priceEstimated), [false, false]);
    assert.equal(checked.totalNetValue, "5.00");
  });
});
