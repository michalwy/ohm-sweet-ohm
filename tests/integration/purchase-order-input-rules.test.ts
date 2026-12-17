import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { resolveTokenActor } from "../../src/server/api-tokens/apiTokenAccess";
import { executeOperation } from "../../src/server/api/execute";
import { prisma } from "../../src/server/db/prisma";
import {
  addPurchaseOrderItemImplementation,
  createPurchaseOrderImplementation,
  updatePurchaseOrderImplementation,
  updatePurchaseOrderItemImplementation
} from "../../src/server/purchase-orders/purchaseOrderApi";
import {
  addOrderItem,
  createPurchaseOrder,
  getPurchaseOrderDetail,
  markOrdered,
  updateOrderItem,
  updatePurchaseOrder
} from "../../src/server/purchase-orders/purchaseOrderMutations";
import { createApiTestWorkspace, createTestToken, uniqueSuffix } from "./apiFixtures";

/**
 * The rules an order's input is held to in the service, so the UI (which calls it directly) and
 * REST and MCP (which call it through `executeOperation`) all get them: a unit price and a line
 * total sent together agree (#492), an ordered order keeps an order date that is not in the future
 * (#494), and an order's currency is fixed, its items are priced in it and a code is three capital
 * letters (#502).
 */

async function setup() {
  const { workspace, owner } = await createApiTestWorkspace("po-rules");
  const suffix = uniqueSuffix();
  const unit = await prisma.unit.create({
    data: { workspaceId: workspace.id, name: `pcs ${suffix}`, normalizedName: `pcs-${suffix}`, symbol: "pcs", allowsFraction: false }
  });
  const manufacturer = await prisma.organization.create({
    data: { workspaceId: workspace.id, name: `Maker ${suffix}`, normalizedName: `maker-${suffix}` }
  });
  const supplier = await prisma.organization.create({
    data: { workspaceId: workspace.id, name: `Supplier ${suffix}`, normalizedName: `supplier-${suffix}` }
  });
  const part = await prisma.part.create({
    data: { workspaceId: workspace.id, unitId: unit.id, manufacturerId: manufacturer.id, catalogNumber: `R-${suffix}` }
  });
  const token = await createTestToken(owner.id, workspace.id, { access: "read-write" });
  const actor = await resolveTokenActor(token.value);
  assert.ok(actor);
  return { workspaceId: workspace.id, supplierId: supplier.id, partId: part.id, actor };
}

type Setup = Awaited<ReturnType<typeof setup>>;

async function draft(s: Setup) {
  return (await createPurchaseOrder({ workspaceId: s.workspaceId, supplierId: s.supplierId, currency: "EUR" })).id;
}

async function apiCode(result: Promise<{ ok: boolean; error?: { code: string } }>) {
  const settled = await result;
  assert.equal(settled.ok, false);
  return settled.error!.code;
}

async function totals(s: Setup, orderId: string) {
  const detail = await getPurchaseOrderDetail(s.workspaceId, orderId);
  return { net: detail?.totalNetValue, items: detail?.items.map((item) => [item.quantity, item.unitPrice, item.lineNetValue]) };
}

describe("a unit price and a line total sent together agree (#492)", () => {
  const cases = [
    { quantity: "10", unitPrice: "1", lineNetTotal: "100", ok: false },
    { quantity: "3", unitPrice: "3.3333", lineNetTotal: "10", ok: true },
    { quantity: "3", unitPrice: "3.33", lineNetTotal: "9.99", ok: true }
  ];

  test("the service (the UI's channel), adding and changing an item", async () => {
    const s = await setup();
    const orderId = await draft(s);
    const base = await addOrderItem({ workspaceId: s.workspaceId, orderId, partId: s.partId, quantity: "1", unitPrice: "1" });
    for (const pair of cases) {
      const before = await totals(s, orderId);
      // One at a time: a refusal must not be left without a handler while the other call runs.
      const add = () => addOrderItem({ workspaceId: s.workspaceId, orderId, partId: s.partId, ...pair });
      const update = () => updateOrderItem({ workspaceId: s.workspaceId, orderId, itemId: base.id, ...pair });
      if (pair.ok) {
        await add();
        await update();
      } else {
        await assert.rejects(add, { message: "invalid-unit-price-line-total" });
        await assert.rejects(update, { message: "invalid-unit-price-line-total" });
        assert.deepEqual(await totals(s, orderId), before);
      }
    }
  });

  test("REST and MCP (executeOperation), adding and changing an item", async () => {
    const s = await setup();
    const orderId = await draft(s);
    const base = await addOrderItem({ workspaceId: s.workspaceId, orderId, partId: s.partId, quantity: "1", unitPrice: "1" });
    for (const pair of cases) {
      const added = await executeOperation(s.actor, addPurchaseOrderItemImplementation, { orderId, partId: s.partId, ...pair });
      const updated = await executeOperation(s.actor, updatePurchaseOrderItemImplementation, { orderId, itemId: base.id, ...pair });
      if (pair.ok) {
        assert.equal(added.ok, true, JSON.stringify(added));
        assert.equal(updated.ok, true, JSON.stringify(updated));
      } else {
        assert.equal(await apiCode(Promise.resolve(added)), "invalid-unit-price-line-total");
        assert.equal(await apiCode(Promise.resolve(updated)), "invalid-unit-price-line-total");
      }
    }
    // A line total alone and a unit price alone work as before.
    const alone = await executeOperation(s.actor, addPurchaseOrderItemImplementation, { orderId, partId: s.partId, quantity: "3", lineNetTotal: "10" });
    assert.equal(alone.ok, true);
  });
});

describe("an ordered order keeps an order date that is not in the future (#494)", () => {
  const day = 24 * 60 * 60 * 1000;

  async function ordered(s: Setup) {
    const orderId = await draft(s);
    await addOrderItem({ workspaceId: s.workspaceId, orderId, partId: s.partId, quantity: "1" });
    await markOrdered({ workspaceId: s.workspaceId, orderId });
    const { orderedAt } = await prisma.purchaseOrder.findUniqueOrThrow({ where: { id: orderId }, select: { orderedAt: true } });
    return { orderId, orderedAt: orderedAt! };
  }

  test("the service (the UI's channel)", async () => {
    const s = await setup();
    const { orderId, orderedAt } = await ordered(s);
    await assert.rejects(updatePurchaseOrder({ workspaceId: s.workspaceId, orderId, orderedAt: null }), {
      message: "order-date-required"
    });
    await assert.rejects(
      updatePurchaseOrder({ workspaceId: s.workspaceId, orderId, orderedAt: new Date(Date.now() + 7 * day) }),
      { message: "invalid-order-date-in-future" }
    );
    const kept = await prisma.purchaseOrder.findUniqueOrThrow({ where: { id: orderId }, select: { orderedAt: true } });
    assert.equal(kept.orderedAt?.toISOString(), orderedAt.toISOString());

    const yesterday = new Date(Date.now() - day);
    await updatePurchaseOrder({ workspaceId: s.workspaceId, orderId, orderedAt: yesterday });
    const moved = await prisma.purchaseOrder.findUniqueOrThrow({ where: { id: orderId }, select: { orderedAt: true } });
    assert.equal(moved.orderedAt?.toISOString(), yesterday.toISOString());
  });

  test("REST and MCP (executeOperation)", async () => {
    const s = await setup();
    const { orderId, orderedAt } = await ordered(s);
    assert.equal(
      await apiCode(executeOperation(s.actor, updatePurchaseOrderImplementation, { orderId, orderedAt: null })),
      "order-date-required"
    );
    assert.equal(
      await apiCode(
        executeOperation(s.actor, updatePurchaseOrderImplementation, {
          orderId,
          orderedAt: new Date(Date.now() + 7 * day).toISOString()
        })
      ),
      "invalid-order-date-in-future"
    );
    const kept = await prisma.purchaseOrder.findUniqueOrThrow({ where: { id: orderId }, select: { orderedAt: true } });
    assert.equal(kept.orderedAt?.toISOString(), orderedAt.toISOString());
    const accepted = await executeOperation(s.actor, updatePurchaseOrderImplementation, {
      orderId,
      orderedAt: new Date(Date.now() - day).toISOString()
    });
    assert.equal(accepted.ok, true, JSON.stringify(accepted));
  });
});

describe("an order's currency rules hold in the service (#502)", () => {
  test("another currency on an existing order is refused, and the totals stay", async () => {
    const s = await setup();
    const orderId = await draft(s);
    const item = await addOrderItem({ workspaceId: s.workspaceId, orderId, partId: s.partId, quantity: "2", unitPrice: "5" });
    await markOrdered({ workspaceId: s.workspaceId, orderId });
    const before = await getPurchaseOrderDetail(s.workspaceId, orderId);

    await assert.rejects(updatePurchaseOrder({ workspaceId: s.workspaceId, orderId, currency: "USD" }), {
      message: "invalid-currency-change"
    });
    await assert.rejects(
      addOrderItem({ workspaceId: s.workspaceId, orderId, partId: s.partId, quantity: "1", unitPrice: "1", currency: "USD" }),
      { message: "invalid-item-currency" }
    );
    await assert.rejects(
      updateOrderItem({ workspaceId: s.workspaceId, orderId, itemId: item.id, quantity: "2", unitPrice: "5", currency: "USD" }),
      { message: "invalid-item-currency" }
    );
    // Sending the order's own currency back is not a change.
    await updatePurchaseOrder({ workspaceId: s.workspaceId, orderId, currency: "EUR", notes: "same currency" });

    const after = await getPurchaseOrderDetail(s.workspaceId, orderId);
    assert.equal(after?.currency, "EUR");
    assert.equal(after?.items.length, before?.items.length);
    assert.equal(after?.totalNetValue, before?.totalNetValue);
    assert.equal(after?.totalNetValuePrimary, before?.totalNetValuePrimary);
  });

  test("a currency code is three capital letters", async () => {
    const s = await setup();
    for (const currency of ["pln", "PLNX", "pln "]) {
      await assert.rejects(createPurchaseOrder({ workspaceId: s.workspaceId, supplierId: s.supplierId, currency }), {
        message: "invalid-currency"
      });
    }
    assert.equal(await prisma.purchaseOrder.count({ where: { workspaceId: s.workspaceId } }), 0);
    const created = await executeOperation(s.actor, createPurchaseOrderImplementation, { supplierId: s.supplierId, currency: "PLN" });
    assert.equal(created.ok, true, JSON.stringify(created));
  });
});
