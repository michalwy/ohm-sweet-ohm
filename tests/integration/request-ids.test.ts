import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { prisma } from "../../src/server/db/prisma";
import { POST as createEntry } from "../../src/app/api/v1/inventory/entries/route";
import { POST as receive } from "../../src/app/api/v1/purchase-orders/[orderId]/receive/route";
import { createInventoryEntry } from "../../src/server/inventory/entryMutations";
import {
  addOrderItem,
  createPurchaseOrder,
  markOrdered
} from "../../src/server/purchase-orders/purchaseOrderMutations";
import { bearer, createApiTestWorkspace, createTestToken, uniqueSuffix } from "./apiFixtures";

/**
 * An optional request id makes a repeated movement or receipt harmless (#469): the same id books
 * once and answers as the first call, at once or one after the other; the same id with another
 * request is refused; without an id every call books, as before.
 */

const base = "http://localhost/api/v1";

async function setup(label: string) {
  const { workspace, owner } = await createApiTestWorkspace(label);
  const token = await createTestToken(owner.id, workspace.id, { access: "read-write" });
  const suffix = uniqueSuffix();
  const unit = await prisma.unit.create({
    data: {
      workspaceId: workspace.id,
      name: `pcs-${suffix}`,
      normalizedName: `pcs-${suffix}`,
      symbol: "pcs",
      allowsFraction: false
    }
  });
  const maker = await prisma.organization.create({
    data: { workspaceId: workspace.id, name: `Maker ${suffix}`, normalizedName: `maker ${suffix}` }
  });
  const supplier = await prisma.organization.create({
    data: {
      workspaceId: workspace.id,
      name: `Supplier ${suffix}`,
      normalizedName: `supplier ${suffix}`,
      roles: { create: [{ role: "supplier" }] }
    }
  });
  const part = await prisma.part.create({
    data: { workspaceId: workspace.id, unitId: unit.id, manufacturerId: maker.id, catalogNumber: `REQ-${suffix}` }
  });
  const location = await prisma.storageLocation.create({
    data: { workspaceId: workspace.id, name: `Bin ${suffix}`, normalizedName: `bin ${suffix}`, isAssignable: true }
  });
  await createInventoryEntry({
    workspaceId: workspace.id,
    partId: part.id,
    entryType: "RECEIPT",
    quantity: "20",
    toLocationId: location.id
  });

  async function orderedItem(quantity: string) {
    const order = await createPurchaseOrder({
      workspaceId: workspace.id,
      supplierId: supplier.id,
      createdByUserId: owner.id
    });
    const item = await addOrderItem({ workspaceId: workspace.id, orderId: order.id, partId: part.id, quantity });
    await markOrdered({ workspaceId: workspace.id, orderId: order.id });
    return { orderId: order.id, itemId: item.id };
  }

  return { workspaceId: workspace.id, partId: part.id, locationId: location.id, token: token.value, orderedItem };
}

function post(url: string, token: string, body: unknown) {
  return new Request(url, {
    method: "POST",
    headers: { ...bearer(token), "content-type": "application/json" },
    body: JSON.stringify(body)
  });
}

async function answer(response: Response) {
  return { status: response.status, body: (await response.json()) as Record<string, unknown> };
}

async function stockOf(partId: string) {
  const part = await prisma.part.findUniqueOrThrow({ where: { id: partId }, select: { currentStock: true } });
  return part.currentStock.toString();
}

async function movementCount(partId: string) {
  return prisma.inventoryEntry.count({ where: { partId } });
}

describe("request ids (#469)", () => {
  test("create_inventory_entry: the same id in a row and at once books once and answers alike", async () => {
    const scope = await setup("req-entry");
    const issue = (requestId?: string) =>
      createEntry(
        post(`${base}/inventory/entries`, scope.token, {
          partId: scope.partId,
          entryType: "ISSUE",
          quantity: "3",
          fromLocationId: scope.locationId,
          ...(requestId ? { requestId } : {})
        })
      ).then(answer);

    const first = await issue("issue-1");
    const repeat = await issue("issue-1");
    assert.equal(first.status, 200, JSON.stringify(first.body));
    assert.deepEqual(repeat, first, "the repeat answers what the first call answered");
    assert.equal(await stockOf(scope.partId), "17");
    assert.equal(await movementCount(scope.partId), 2);

    const together = await Promise.all([issue("issue-2"), issue("issue-2"), issue("issue-2")]);
    assert.equal(together[0]?.status, 200, JSON.stringify(together[0]?.body));
    assert.deepEqual(together[1], together[0]);
    assert.deepEqual(together[2], together[0]);
    assert.equal(await stockOf(scope.partId), "14", "three calls at once with one id book once");

    // Without an id, each call books, as before.
    await issue();
    await issue();
    assert.equal(await stockOf(scope.partId), "8");
    assert.equal(await movementCount(scope.partId), 5);
  });

  test("create_inventory_entry: the same id with another request is refused with request-id-reused", async () => {
    const scope = await setup("req-entry-reuse");
    const body = { partId: scope.partId, entryType: "ISSUE", quantity: "1", fromLocationId: scope.locationId };
    const first = await answer(await createEntry(post(`${base}/inventory/entries`, scope.token, { ...body, requestId: "r" })));
    assert.equal(first.status, 200);

    const other = await answer(
      await createEntry(post(`${base}/inventory/entries`, scope.token, { ...body, quantity: "2", requestId: "r" }))
    );
    assert.equal(other.status, 409);
    assert.equal((other.body.error as { code: string }).code, "request-id-reused");
    assert.equal(await stockOf(scope.partId), "19");
  });

  test("receive_purchase_order_items: the same id in a row and at once receives once and answers alike", async () => {
    const scope = await setup("req-receive");
    const { orderId, itemId } = await scope.orderedItem("10");
    const receiveFour = (requestId?: string) =>
      receive(
        post(`${base}/purchase-orders/${orderId}/receive`, scope.token, {
          items: [{ itemId, quantity: "4", locationId: scope.locationId }],
          ...(requestId ? { requestId } : {})
        }),
        { params: Promise.resolve({ orderId }) }
      ).then(answer);

    const first = await receiveFour("delivery-1");
    const repeat = await receiveFour("delivery-1");
    assert.equal(first.status, 200, JSON.stringify(first.body));
    assert.deepEqual(repeat, first);
    assert.equal(await stockOf(scope.partId), "24");

    const together = await Promise.all([receiveFour("delivery-2"), receiveFour("delivery-2")]);
    assert.equal(together[0]?.status, 200, JSON.stringify(together[0]?.body));
    assert.deepEqual(together[1], together[0]);
    assert.equal(await stockOf(scope.partId), "28", "two receipts at once with one id receive once");
    const item = await prisma.purchaseOrderItem.findUniqueOrThrow({ where: { id: itemId } });
    assert.equal(item.receivedQuantity.toString(), "8");

    // Without an id, each call receives: 2 more and then an over-delivery of 2.
    const plain = await receiveFour();
    assert.equal(plain.status, 200, JSON.stringify(plain.body));
    assert.equal(await stockOf(scope.partId), "32");
  });

  test("receive_purchase_order_items: a repeat after the order was fully received still answers as the first", async () => {
    const scope = await setup("req-receive-full");
    const { orderId, itemId } = await scope.orderedItem("5");
    const receiveAll = (quantity: string) =>
      receive(
        post(`${base}/purchase-orders/${orderId}/receive`, scope.token, {
          items: [{ itemId, quantity, locationId: scope.locationId }],
          requestId: "all"
        }),
        { params: Promise.resolve({ orderId }) }
      ).then(answer);

    const first = await receiveAll("5");
    assert.equal(first.status, 200, JSON.stringify(first.body));
    assert.equal((first.body.purchaseOrder as { status: string }).status, "RECEIVED");
    assert.deepEqual(await receiveAll("5"), first);
    assert.equal(await stockOf(scope.partId), "25");

    const other = await receiveAll("4");
    assert.equal(other.status, 409);
    assert.equal((other.body.error as { code: string }).code, "request-id-reused");
  });

  test("an id is per workspace and per call", async () => {
    const one = await setup("req-scope-a");
    const two = await setup("req-scope-b");
    const issueIn = (scope: typeof one) =>
      createEntry(
        post(`${base}/inventory/entries`, scope.token, {
          partId: scope.partId,
          entryType: "ISSUE",
          quantity: "1",
          fromLocationId: scope.locationId,
          requestId: "shared"
        })
      ).then(answer);

    assert.equal((await issueIn(one)).status, 200);
    assert.equal((await issueIn(two)).status, 200);
    assert.equal(await stockOf(one.partId), "19");
    assert.equal(await stockOf(two.partId), "19");

    // The id of a movement cannot be used for a receipt.
    const { orderId, itemId } = await one.orderedItem("2");
    const receipt = await answer(
      await receive(
        post(`${base}/purchase-orders/${orderId}/receive`, one.token, {
          items: [{ itemId, quantity: "2", locationId: one.locationId }],
          requestId: "shared"
        }),
        { params: Promise.resolve({ orderId }) }
      )
    );
    assert.equal(receipt.status, 409);
    assert.equal((receipt.body.error as { code: string }).code, "request-id-reused");
  });

  test("an id older than the retention is applied again", async () => {
    const scope = await setup("req-expired");
    const issue = () =>
      createEntry(
        post(`${base}/inventory/entries`, scope.token, {
          partId: scope.partId,
          entryType: "ISSUE",
          quantity: "1",
          fromLocationId: scope.locationId,
          requestId: "old"
        })
      ).then(answer);

    assert.equal((await issue()).status, 200);
    await prisma.appliedRequest.updateMany({
      where: { workspaceId: scope.workspaceId, requestId: "old" },
      data: { createdAt: new Date(Date.now() - 8 * 24 * 60 * 60 * 1000) }
    });
    assert.equal((await issue()).status, 200);
    assert.equal(await stockOf(scope.partId), "18");
    assert.equal(await prisma.appliedRequest.count({ where: { workspaceId: scope.workspaceId } }), 1);
  });
});
