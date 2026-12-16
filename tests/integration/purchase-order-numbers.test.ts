import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { randomBytes } from "node:crypto";

import { prisma } from "../../src/server/db/prisma";
import {
  createPurchaseOrder,
  deletePurchaseOrder,
  generateOrderNumber,
  updatePurchaseOrder
} from "../../src/server/purchase-orders/purchaseOrderMutations";

// Generated order numbers never repeat, and an order number is unique within a workspace (#375).

async function createFixture(label: string) {
  const suffix = `${label}-${randomBytes(4).toString("hex")}`;
  const normalized = suffix.toLowerCase().replace(/[^a-z0-9]+/g, "-");
  const workspace = await prisma.workspace.create({
    data: { name: `PO Numbers ${suffix}`, slug: `po-numbers-${normalized}` }
  });
  const supplier = await prisma.organization.create({
    data: {
      workspaceId: workspace.id,
      name: `PO Numbers Supplier ${suffix}`,
      normalizedName: `po-numbers-supplier-${normalized}`
    }
  });
  return { workspaceId: workspace.id, supplierId: supplier.id };
}

async function rejection(run: () => Promise<unknown>) {
  try {
    await run();
  } catch (error) {
    return (error as Error).message;
  }
  assert.fail("expected the call to be refused");
}

const year = new Date().getFullYear();

describe("generated purchase order numbers", () => {
  test("after a deletion the next number differs from every existing one", async () => {
    const { workspaceId, supplierId } = await createFixture("delete");
    const first = await createPurchaseOrder({ workspaceId, supplierId });
    const second = await createPurchaseOrder({ workspaceId, supplierId });
    const third = await createPurchaseOrder({ workspaceId, supplierId });

    assert.deepEqual(
      [first.orderNumber, second.orderNumber, third.orderNumber],
      [`PO-${year}-001`, `PO-${year}-002`, `PO-${year}-003`]
    );

    await deletePurchaseOrder({ workspaceId, orderId: second.id });
    const next = await createPurchaseOrder({ workspaceId, supplierId });

    assert.notEqual(next.orderNumber, first.orderNumber);
    assert.notEqual(next.orderNumber, third.orderNumber);
    assert.equal(next.orderNumber, `PO-${year}-004`);
  });

  test("a typed number does not hold the sequence back, and other formats are ignored", async () => {
    const { workspaceId, supplierId } = await createFixture("typed");
    await createPurchaseOrder({ workspaceId, supplierId, orderNumber: `PO-${year}-041` });
    await createPurchaseOrder({ workspaceId, supplierId, orderNumber: "DK-7892341" });
    await createPurchaseOrder({ workspaceId, supplierId, orderNumber: `PO-${year}-9x` });

    assert.equal(await generateOrderNumber(workspaceId), `PO-${year}-042`);
  });

  test("orders created at the same moment get different numbers", async () => {
    const { workspaceId, supplierId } = await createFixture("concurrent");
    const orders = await Promise.all(
      Array.from({ length: 4 }, () => createPurchaseOrder({ workspaceId, supplierId }))
    );
    const numbers = orders.map((order) => order.orderNumber);

    assert.equal(new Set(numbers).size, numbers.length, numbers.join(", "));
  });
});

describe("order numbers are unique within a workspace", () => {
  test("creating an order with a taken number is refused", async () => {
    const { workspaceId, supplierId } = await createFixture("create-taken");
    await createPurchaseOrder({ workspaceId, supplierId, orderNumber: "SHOP-1" });

    assert.equal(
      await rejection(() => createPurchaseOrder({ workspaceId, supplierId, orderNumber: "SHOP-1" })),
      "duplicate-order-number"
    );
    assert.equal(await prisma.purchaseOrder.count({ where: { workspaceId } }), 1);
  });

  test("renaming an order to a taken number is refused", async () => {
    const { workspaceId, supplierId } = await createFixture("rename-taken");
    await createPurchaseOrder({ workspaceId, supplierId, orderNumber: "SHOP-1" });
    const other = await createPurchaseOrder({ workspaceId, supplierId, orderNumber: "SHOP-2" });

    assert.equal(
      await rejection(() => updatePurchaseOrder({ workspaceId, orderId: other.id, orderNumber: "SHOP-1" })),
      "duplicate-order-number"
    );
    const unchanged = await prisma.purchaseOrder.findUniqueOrThrow({ where: { id: other.id } });
    assert.equal(unchanged.orderNumber, "SHOP-2");

    // Saving an order with its own number is not a clash.
    const same = await updatePurchaseOrder({ workspaceId, orderId: other.id, orderNumber: "SHOP-2" });
    assert.equal(same.orderNumber, "SHOP-2");
  });

  test("orders without a number are accepted, any number of them", async () => {
    const { workspaceId, supplierId } = await createFixture("no-number");
    const a = await createPurchaseOrder({ workspaceId, supplierId });
    const b = await createPurchaseOrder({ workspaceId, supplierId });
    await updatePurchaseOrder({ workspaceId, orderId: a.id, orderNumber: null });
    await updatePurchaseOrder({ workspaceId, orderId: b.id, orderNumber: null });

    const numbers = await prisma.purchaseOrder.findMany({ where: { workspaceId }, select: { orderNumber: true } });
    assert.deepEqual(numbers, [{ orderNumber: null }, { orderNumber: null }]);
  });

  test("the same number may be used in another workspace", async () => {
    const one = await createFixture("ws-one");
    const two = await createFixture("ws-two");
    await createPurchaseOrder({ ...one, orderNumber: "SHOP-1" });
    const other = await createPurchaseOrder({ ...two, orderNumber: "SHOP-1" });

    assert.equal(other.orderNumber, "SHOP-1");
  });
});
