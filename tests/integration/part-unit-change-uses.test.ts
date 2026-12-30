// Before any module that loads Next.js: server actions need its request scope (isolation/requestScope.ts).
import "./isolation/nextRuntime";

import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { PATCH as updatePartRoute } from "../../src/app/api/v1/parts/[id]/route";
import { addOrderItem, createPurchaseOrder } from "../../src/server/purchase-orders/purchaseOrderMutations";
import { createTestToken, uniqueSuffix } from "./apiFixtures";
import { prisma } from "./ownerPrisma";
import { createPartScreenFixture, partRequest, withId, withMcp } from "./partScreenFixture";
import { move, order, receive, sendBack, setup as setupOrders, type Scope } from "./receiptFixtures";

/**
 * Changing the unit of a part without stock whose numbers stand elsewhere (#747, the owner's decision
 * of 2026-12-30): asked like for one with stock (#709), and the question says where.
 */

type Refusal = { error: { code: string; details: Record<string, string> } };
type Access = Parameters<typeof createTestToken>[2];

async function setup(label: string, access: Access = { access: "read-write" }) {
  const scope = await setupOrders(label);
  const { workspaceId } = scope;
  const suffix = uniqueSuffix();
  const metre = await prisma.unit.create({
    data: { workspaceId, name: `metre-${suffix}`, normalizedName: `metre-${suffix}`, symbol: "m", allowsFraction: true }
  });
  const { value: token } = await createTestToken(scope.userId, workspaceId, access);
  const patch = (body: Record<string, unknown>) =>
    updatePartRoute(partRequest(`/parts/${scope.partId}`, token, "PATCH", body), withId(scope.partId));
  const unitId = async () => (await prisma.part.findUniqueOrThrow({ where: { id: scope.partId } })).unitId;

  return {
    ...scope,
    metre,
    patch,
    /** The unit changed without a question. */
    async assertNotAsked() {
      assert.equal((await patch({ unitId: metre.id })).status, 200);
      assert.equal(await unitId(), metre.id);
    },
    /** Refused with nothing changed, then changed once confirmed; answers where it is used. */
    async assertAsked() {
      const refused = await patch({ unitId: metre.id });
      const { error } = (await refused.json()) as Refusal;
      assert.deepEqual([refused.status, error.code], [409, "unit-change-not-confirmed"]);
      assert.deepEqual([error.details.unit, error.details.newUnit], ["pcs", "m"]);
      assert.match(error.details.suggestion, /usedIn.*confirmUnitChange/);
      assert.equal(await unitId(), scope.unitId);

      assert.equal((await patch({ unitId: metre.id, confirmUnitChange: true })).status, 200);
      assert.equal(await unitId(), metre.id);
      return error.details.usedIn;
    }
  };
}

const numberOrder = (id: string, orderNumber: string) =>
  prisma.purchaseOrder.update({ where: { id }, data: { orderNumber } });

/** A design of another part, or of this one, with one revision. */
async function revision(scope: Scope, name: string, outputPartId = scope.twinId) {
  const { workspaceId } = scope;
  const design = await prisma.design.create({ data: { workspaceId, name, outputPartId } });
  return prisma.designRevision.create({ data: { workspaceId, designId: design.id, revisionNumber: 1 } });
}

const LINE = { designators: "W1", designatorCount: 1 };

describe("changing the unit of a part without stock that is used elsewhere (#747)", () => {
  test("a part used nowhere changes its unit without a question", async () => {
    await (await setup("unit-uses-none")).assertNotAsked();
  });

  test("on order: asked, and the ordered quantity and price stay", async () => {
    const scope = await setup("unit-uses-ordered");
    const bought = await order(scope, "100", "0.5");
    await numberOrder(bought.orderId, "PO-7");

    assert.equal(await scope.assertAsked(), "purchase orders PO-7");
    const item = await prisma.purchaseOrderItem.findUniqueOrThrow({ where: { id: bought.itemId } });
    assert.deepEqual([item.quantity.toString(), item.unitPrice?.toString()], ["100", "0.5"]);
  });

  test("on a draft order, in two lines: named once", async () => {
    const scope = await setup("unit-uses-draft");
    const ref = { workspaceId: scope.workspaceId };
    const { id: orderId } = await createPurchaseOrder({ ...ref, supplierId: scope.supplierId, currency: "EUR" });
    await addOrderItem({ ...ref, orderId, partId: scope.partId, quantity: "2" });
    await addOrderItem({ ...ref, orderId, partId: scope.partId, quantity: "3" });
    await numberOrder(orderId, "PO-8");

    assert.equal(await scope.assertAsked(), "purchase orders PO-8");
  });

  test("an order that waits for the part no more does not count; one that awaits a replacement does", async () => {
    const received = await setup("unit-uses-received");
    const bought = await order(received, "5", "1");
    // Another line keeps the order open.
    await prisma.purchaseOrderItem.create({
      data: { purchaseOrderId: bought.orderId, partId: received.twinId, quantity: 1 }
    });
    await receive(received, bought, "5");
    await move(received, { entryType: "ISSUE", quantity: "5", fromLocationId: received.a });
    const { status } = await prisma.purchaseOrder.findUniqueOrThrow({ where: { id: bought.orderId } });
    assert.equal(status, "ORDERED");
    await received.assertNotAsked();

    const awaited = await setup("unit-uses-awaited");
    const faulty = await order(awaited, "5", "1");
    await numberOrder(faulty.orderId, "PO-9");
    await receive(awaited, faulty, "5");
    await sendBack(awaited, faulty, "5", true);
    assert.equal(await awaited.assertAsked(), "purchase orders PO-9");
  });

  test("on shopping lists: the first five are named and the rest counted", async () => {
    const scope = await setup("unit-uses-lists");
    for (let index = 1; index <= 7; index += 1) {
      await prisma.shoppingList.create({
        data: {
          workspaceId: scope.workspaceId,
          name: `List ${index}`,
          createdAt: new Date(Date.UTC(2026, 0, index)),
          items: { create: [{ partId: scope.partId, quantity: 3 }] }
        }
      });
    }

    assert.equal(await scope.assertAsked(), "shopping lists List 7, List 6, List 5, List 4, List 3 and 2 more");
    const items = await prisma.shoppingListItem.findMany({ where: { partId: scope.partId } });
    assert.ok(items.every((item) => item.quantity.equals(3)));
  });

  test("in a BOM", async () => {
    const scope = await setup("unit-uses-bom");
    const { id: revisionId } = await revision(scope, "Amplifier");
    await prisma.bomLineItem.create({
      data: { workspaceId: scope.workspaceId, revisionId, pinnedPartId: scope.partId, designators: "W1", quantity: 1 }
    });

    assert.equal(await scope.assertAsked(), "designs Amplifier r1");
  });

  test("in a build that is not finished, as a component or as what it makes", async () => {
    for (const [state, assembled, asked] of [
      ["ALLOCATING", false, true],
      ["STARTED", false, true],
      ["IN_PROGRESS", true, false],
      ["COMPLETED", true, false],
      ["CANCELLED", false, false]
    ] as const) {
      const scope = await setup("unit-uses-build");
      const { workspaceId, partId } = scope;
      const { id: designRevisionId } = await revision(scope, "Amplifier");
      const rows =
        state === "ALLOCATING"
          ? { allocations: { create: [{ workspaceId, partId, quantity: 2 }] } }
          : { assignments: { create: [{ workspaceId, partId, designator: "W1", unitIndex: 0, assembled }] } };
      await prisma.build.create({
        data: { workspaceId, designRevisionId, targetQuantity: 2, state, lineItems: { create: [{ workspaceId, ...LINE, ...rows }] } }
      });

      if (asked) {
        assert.equal(await scope.assertAsked(), "builds Amplifier r1 ×2", state);
      } else {
        await scope.assertNotAsked();
      }
    }

    const made = await setup("unit-uses-build-output");
    const { id: designRevisionId } = await revision(made, "Module", made.partId);
    await prisma.build.create({ data: { workspaceId: made.workspaceId, designRevisionId, targetQuantity: 4 } });
    assert.equal(await made.assertAsked(), "builds Module r1 ×4");
  });

  test("a minimum stock that keeps its number; not one of 0 or one changed in the same call", async () => {
    const scope = await setup("unit-uses-minimum");
    const setMinimum = (minimumStock: number) =>
      prisma.part.update({ where: { id: scope.partId }, data: { minimumStock, unitId: scope.unitId } });

    await setMinimum(5);
    assert.equal(await scope.assertAsked(), "minimum stock 5");
    assert.equal((await prisma.part.findUniqueOrThrow({ where: { id: scope.partId } })).minimumStock?.toString(), "5");

    for (const minimumStock of ["20", null]) {
      await setMinimum(5);
      assert.equal((await scope.patch({ unitId: scope.metre.id, minimumStock })).status, 200);
    }

    await setMinimum(0);
    await scope.assertNotAsked();
  });

  test("a supplier price", async () => {
    const scope = await setup("unit-uses-price");
    const price = await prisma.partSupplierPrice.create({
      data: {
        workspaceId: scope.workspaceId,
        partId: scope.partId,
        supplierId: scope.supplierId,
        source: "MANUAL",
        currency: "EUR",
        recordedAt: new Date(),
        breaks: { create: [{ minQuantity: 1, unitPrice: 2 }] }
      },
      select: { supplier: { select: { name: true } } }
    });

    assert.equal(await scope.assertAsked(), `supplier prices ${price.supplier.name}`);
  });

  test("someone who may not read the records is asked, but not told their names", async () => {
    const scope = await setup("unit-uses-hidden", { access: "custom", permissions: ["parts:read", "parts:write"] });
    await numberOrder((await order(scope, "100", "0.5")).orderId, "PO-SECRET");
    await prisma.shoppingList.create({
      data: {
        workspaceId: scope.workspaceId,
        name: "Secret list",
        items: { create: [{ partId: scope.partId, quantity: 3 }] }
      }
    });

    assert.equal(await scope.assertAsked(), "purchase orders; shopping lists");
  });

  test("the part dialog and MCP: the question names the places, with stock as well", async () => {
    const { workspace, token, unitId, screenCreate, screenUpdate } = await createPartScreenFixture("unit-uses-screen");
    const metre = await prisma.unit.findFirstOrThrow({ where: { workspaceId: workspace.id, symbol: "m" } });
    const piece = await prisma.unit.findUniqueOrThrow({ where: { id: unitId } });
    const created = await screenCreate(`UU-${uniqueSuffix()}`, { minimumStock: "10" });
    assert.ok(created.ok);
    const { part } = created;
    await prisma.shoppingList.create({
      data: { workspaceId: workspace.id, name: "Weekend", items: { create: [{ partId: part.id, quantity: 3 }] } }
    });
    const stored = async () => (await prisma.part.findUniqueOrThrow({ where: { id: part.id } })).unitId;

    for (const stock of ["0", "100"]) {
      await prisma.part.update({ where: { id: part.id }, data: { currentStock: stock } });
      const refused = await screenUpdate(part, { unitId: metre.id, minimumStock: "10" });
      assert.ok(!refused.ok);
      assert.equal(refused.error, "unit-change-not-confirmed");
      assert.deepEqual(refused.unitChange, {
        stock,
        unit: piece.symbol,
        newUnit: "m",
        minimumStock: "10",
        uses: [{ kind: "shoppingLists", names: ["Weekend"], more: 0 }]
      });
      assert.equal(await stored(), unitId);
    }

    await prisma.part.update({ where: { id: part.id }, data: { currentStock: 0 } });
    assert.ok((await screenUpdate(part, { minimumStock: "10", description: "Same unit" })).ok);
    assert.ok((await screenUpdate(part, { unitId: metre.id, minimumStock: "10", confirmUnitChange: "true" })).ok);
    assert.equal(await stored(), metre.id);

    await withMcp(token, async (call) => {
      assert.equal((await call("update_part", { id: part.id, unitId })).error, "unit-change-not-confirmed");
      assert.equal(await stored(), metre.id);
      assert.equal((await call("update_part", { id: part.id, unitId, confirmUnitChange: true })).error, undefined);
      assert.equal(await stored(), unitId);
    });
  });
});
