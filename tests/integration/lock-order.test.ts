import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { prisma } from "./ownerPrisma";
import { getStockIntegrityReport } from "../../src/server/inventory/stockIntegrity";
import { toOperationFailure } from "../../src/server/api/execute";
import { createInventoryEntry } from "../../src/server/inventory/entryMutations";
import { postStockTake } from "../../src/server/inventory/stockTake";
import {
  addOrderItem,
  createPurchaseOrder,
  markOrdered,
  receiveItems
} from "../../src/server/purchase-orders/purchaseOrderMutations";
import { createDesign } from "../../src/server/designs/designs";
import { createBomLineItem } from "../../src/server/designs/bomLineItems";
import {
  assembleBuildUnit,
  cancelBuild,
  createBuild,
  setBuildLineAllocations,
  startBuild
} from "../../src/server/builds/builds";
import {
  addShoppingListItem,
  convertShoppingListToOrder,
  createShoppingList
} from "../../src/server/shopping-lists/shoppingListMutations";
import { CONCURRENT_CHANGE_TRY_AGAIN } from "../../src/server/db/retryableErrors";
import { createApiTestWorkspace, uniqueSuffix } from "./apiFixtures";

/**
 * Requests that change several parts take their locks in one order, so overlapping ones wait for
 * each other instead of deadlocking; a request the database does abort answers a "try again" code
 * (#463; creating a build and converting a shopping list, #596). Each overlap runs 20 rounds.
 */

const ROUNDS = 20;

async function setup(label: string) {
  const { workspace, owner } = await createApiTestWorkspace(label);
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
  const location = await prisma.storageLocation.create({
    data: { workspaceId, name: `Drawer ${suffix}`, normalizedName: `drawer ${suffix}`, isAssignable: true },
    select: { id: true }
  });
  const createPart = (name: string) =>
    prisma.part.create({
      data: { workspaceId, unitId: unit.id, manufacturerId: maker.id, catalogNumber: `${name}-${suffix}` },
      select: { id: true }
    });
  const [a, b] = await Promise.all([createPart("A"), createPart("B")]);
  return {
    workspaceId,
    userId: owner.id,
    workspaceName: workspace.name,
    unitId: unit.id,
    supplierId: supplier.id,
    locationId: location.id,
    partIds: [a.id, b.id] as [string, string],
    createPart
  };
}

type Scope = Awaited<ReturnType<typeof setup>>;

/** A draft order holding the parts in the given item order. */
async function orderWith(scope: Scope, partIds: string[]) {
  const order = await createPurchaseOrder({ workspaceId: scope.workspaceId, supplierId: scope.supplierId, currency: "EUR" });
  const items = [];
  for (const partId of partIds) {
    items.push(await addOrderItem({ workspaceId: scope.workspaceId, orderId: order.id, partId, quantity: "3", unitPrice: "1" }));
  }
  return { orderId: order.id, itemIds: items.map((item) => item.id) };
}

function receiveAll(scope: Scope, order: { orderId: string; itemIds: string[] }) {
  return receiveItems({
    workspaceId: scope.workspaceId,
    orderId: order.orderId,
    createdByUserId: scope.userId,
    items: order.itemIds.map((itemId) => ({ itemId, quantity: "3", locationId: scope.locationId }))
  });
}

function errorOf(outcome: PromiseSettledResult<unknown>) {
  return outcome.status === "rejected" ? String((outcome.reason as Error).message) : null;
}

/** A design taking one of each part per unit, one BOM line per part, and `stock` of each on hand. */
async function boardTaking(scope: Scope, partIds: string[], stock: string) {
  for (const partId of partIds) {
    await createInventoryEntry({
      workspaceId: scope.workspaceId,
      partId,
      entryType: "RECEIPT",
      quantity: stock,
      toLocationId: scope.locationId
    });
  }
  const design = await createDesign({
    userId: scope.userId,
    workspaceId: scope.workspaceId,
    workspaceName: scope.workspaceName,
    name: "Board",
    catalogNumber: `BOARD-${uniqueSuffix()}`,
    unitId: scope.unitId
  });
  assert.ok(design.ok, JSON.stringify(design));
  const revision = await prisma.designRevision.findFirstOrThrow({
    where: { designId: design.id },
    select: { id: true }
  });
  for (const [index, partId] of partIds.entries()) {
    const line = await createBomLineItem({
      userId: scope.userId,
      workspaceId: scope.workspaceId,
      revisionId: revision.id,
      input: { designators: `R${index + 1}`, pinnedPartId: partId, categoryId: null, matchers: [] }
    });
    assert.ok(line.ok, JSON.stringify(line));
  }
  const create = (targetQuantity: number) =>
    createBuild({
      userId: scope.userId,
      workspaceId: scope.workspaceId,
      designRevisionId: revision.id,
      targetQuantity,
      outputLocationId: scope.locationId
    });
  return { create };
}

function assertBuildCreated(outcome: PromiseSettledResult<Awaited<ReturnType<typeof createBuild>>>, context: string) {
  assert.equal(errorOf(outcome), null, context);
  if (outcome.status === "fulfilled") assert.ok(outcome.value.ok, `${context}: ${JSON.stringify(outcome.value)}`);
}

async function assertConsistent(workspaceId: string, context: string) {
  const report = await getStockIntegrityReport({ workspaceId });
  assert.equal(report.consistent, true, `${context}: ${JSON.stringify(report)}`);
}

describe("overlapping requests on the same parts do not deadlock (#463)", () => {
  test("two receipts on orders holding A and B in opposite item order", async () => {
    const scope = await setup("lock-receive");
    const [a, b] = scope.partIds;

    for (let round = 0; round < ROUNDS; round++) {
      const first = await orderWith(scope, [a, b]);
      const second = await orderWith(scope, [b, a]);
      for (const order of [first, second]) {
        await markOrdered({ workspaceId: scope.workspaceId, orderId: order.orderId });
      }

      const outcomes = await Promise.allSettled([receiveAll(scope, first), receiveAll(scope, second)]);
      assert.deepEqual(outcomes.map(errorOf), [null, null], `round ${round}`);
      await assertConsistent(scope.workspaceId, `round ${round}`);
    }
  });

  test("two orders holding A and B in opposite item order marked ordered at once", async () => {
    const scope = await setup("lock-mark");
    const [a, b] = scope.partIds;

    for (let round = 0; round < ROUNDS; round++) {
      const first = await orderWith(scope, [a, b]);
      const second = await orderWith(scope, [b, a]);

      const outcomes = await Promise.allSettled(
        [first, second].map((order) => markOrdered({ workspaceId: scope.workspaceId, orderId: order.orderId }))
      );
      assert.deepEqual(outcomes.map(errorOf), [null, null], `round ${round}`);
      await assertConsistent(scope.workspaceId, `round ${round}`);
    }
  });

  test("a receipt overlapping a stock-take that counts the same parts", async () => {
    const scope = await setup("lock-stocktake");
    const [a, b] = scope.partIds;

    for (let round = 0; round < ROUNDS; round++) {
      const order = await orderWith(scope, [b, a]);
      await markOrdered({ workspaceId: scope.workspaceId, orderId: order.orderId });

      const outcomes = await Promise.allSettled([
        receiveAll(scope, order),
        postStockTake({
          workspaceId: scope.workspaceId,
          locationId: scope.locationId,
          counts: [
            { partId: a, condition: "NOT_STATED", countedQuantity: String(100 + round) },
            { partId: b, condition: "NOT_STATED", countedQuantity: String(100 + round) }
          ],
          createdByUserId: scope.userId
        })
      ]);
      assert.deepEqual(outcomes.map(errorOf), [null, null], `round ${round}`);
      await assertConsistent(scope.workspaceId, `round ${round}`);
    }
  });

  test("a build cancel overlapping a stock-take that counts its output part and a component", async () => {
    const scope = await setup("lock-build");
    const [component] = scope.partIds;
    await createInventoryEntry({
      workspaceId: scope.workspaceId,
      partId: component,
      entryType: "RECEIPT",
      quantity: "1000",
      toLocationId: scope.locationId
    });
    const design = await createDesign({
      userId: scope.userId,
      workspaceId: scope.workspaceId,
      workspaceName: scope.workspaceName,
      name: "Board",
      catalogNumber: `BOARD-${uniqueSuffix()}`,
      unitId: scope.unitId
    });
    assert.ok(design.ok, JSON.stringify(design));
    const revision = await prisma.designRevision.findFirstOrThrow({
      where: { designId: design.id },
      select: { id: true, design: { select: { outputPartId: true } } }
    });
    const line = await createBomLineItem({
      userId: scope.userId,
      workspaceId: scope.workspaceId,
      revisionId: revision.id,
      input: { designators: "R1, R2", pinnedPartId: component, categoryId: null, matchers: [] }
    });
    assert.ok(line.ok, JSON.stringify(line));
    const outputPartId = revision.design.outputPartId;

    for (let round = 0; round < ROUNDS; round++) {
      const created = await createBuild({
        userId: scope.userId,
        workspaceId: scope.workspaceId,
        designRevisionId: revision.id,
        targetQuantity: 2,
        outputLocationId: scope.locationId
      });
      assert.ok(created.ok, JSON.stringify(created));
      const buildId = created.data.id;
      const buildLine = await prisma.buildLineItem.findFirstOrThrow({ where: { buildId }, select: { id: true } });
      const allocated = await setBuildLineAllocations({
        userId: scope.userId,
        workspaceId: scope.workspaceId,
        buildLineItemId: buildLine.id,
        entries: [{ partId: component, sourceLocationId: scope.locationId, quantity: 4 }]
      });
      assert.ok(allocated.ok, JSON.stringify(allocated));
      assert.ok((await startBuild({ userId: scope.userId, workspaceId: scope.workspaceId, buildId })).ok);
      // One finished unit, so the cancel receives it (the output part) and releases the rest.
      assert.ok((await assembleBuildUnit({ userId: scope.userId, workspaceId: scope.workspaceId, buildId, unitIndex: 1 })).ok);

      const [cancelled, counted] = await Promise.allSettled([
        cancelBuild({ userId: scope.userId, workspaceId: scope.workspaceId, buildId }),
        postStockTake({
          workspaceId: scope.workspaceId,
          locationId: scope.locationId,
          counts: [
            { partId: component, countedQuantity: "1000" },
            { partId: outputPartId, condition: "NEW", countedQuantity: String(round + 5) }
          ],
          createdByUserId: scope.userId
        })
      ]);
      assert.equal(errorOf(counted), null, `round ${round}`);
      assert.equal(cancelled.status, "fulfilled", `round ${round}`);
      if (cancelled.status === "fulfilled") assert.ok(cancelled.value.ok, `round ${round}: ${JSON.stringify(cancelled.value)}`);
      await assertConsistent(scope.workspaceId, `round ${round}`);
    }
  });

  test("two builds of one design created at once (#596)", async () => {
    const scope = await setup("lock-build-create");
    const [a, b] = scope.partIds;
    const board = await boardTaking(scope, [b, a], "1000");

    for (let round = 0; round < ROUNDS; round++) {
      const outcomes = await Promise.allSettled([board.create(1), board.create(1)]);
      for (const outcome of outcomes) assertBuildCreated(outcome, `round ${round}`);
      await assertConsistent(scope.workspaceId, `round ${round}`);
    }
  });

  test("builds created at once do not pre-fill the same stock twice (#420, #596)", async () => {
    const scope = await setup("lock-build-prefill");
    const [a, b] = scope.partIds;
    // Enough for five of the six units the three builds take.
    const board = await boardTaking(scope, [a, b], "5");

    const outcomes = await Promise.allSettled([board.create(2), board.create(2), board.create(2)]);
    for (const outcome of outcomes) assertBuildCreated(outcome, "creation");

    const parts = await prisma.part.findMany({
      where: { id: { in: [a, b] } },
      select: { allocatedQty: true }
    });
    assert.deepEqual(parts.map((part) => part.allocatedQty.toString()), ["5", "5"]);
    await assertConsistent(scope.workspaceId, "after creation");
  });

  test("a build created while an order with the same parts is received (#596)", async () => {
    const scope = await setup("lock-build-receive");
    const [a, b] = scope.partIds;
    const board = await boardTaking(scope, [b, a], "1000");

    for (let round = 0; round < ROUNDS; round++) {
      const order = await orderWith(scope, [b, a]);
      await markOrdered({ workspaceId: scope.workspaceId, orderId: order.orderId });

      const [created, received] = await Promise.allSettled([board.create(1), receiveAll(scope, order)]);
      assertBuildCreated(created, `round ${round}`);
      assert.equal(errorOf(received), null, `round ${round}`);
      await assertConsistent(scope.workspaceId, `round ${round}`);
    }
  });

  for (const target of ["a new order", "an existing draft"]) {
    test(`a shopping list converted to ${target} while an order with the same parts is received (#596)`, async () => {
      const scope = await setup("lock-convert-receive");
      const [a, b] = scope.partIds;

      for (let round = 0; round < ROUNDS; round++) {
        const order = await orderWith(scope, [a, b]);
        await markOrdered({ workspaceId: scope.workspaceId, orderId: order.orderId });
        const list = await createShoppingList({ workspaceId: scope.workspaceId, name: `List ${round}` });
        const itemIds = [];
        for (const partId of [b, a]) {
          const item = await addShoppingListItem({
            workspaceId: scope.workspaceId,
            listId: list.id,
            partId,
            quantity: "2"
          });
          itemIds.push(item.id);
        }
        const draft =
          target === "an existing draft"
            ? await createPurchaseOrder({
                workspaceId: scope.workspaceId,
                supplierId: scope.supplierId,
                currency: "EUR"
              })
            : null;

        const outcomes = await Promise.allSettled([
          convertShoppingListToOrder({
            workspaceId: scope.workspaceId,
            listId: list.id,
            selectedItemIds: itemIds,
            ...(draft ? { existingOrderId: draft.id } : { supplierId: scope.supplierId })
          }),
          receiveAll(scope, order)
        ]);
        assert.deepEqual(outcomes.map(errorOf), [null, null], `round ${round}`);
        await assertConsistent(scope.workspaceId, `round ${round}`);
      }
    });
  }

  test("creating a build and converting a list hold no part while they wait for another (#596)", async () => {
    const scope = await setup("lock-no-share");
    // Both write the row that refers to the higher id first; every lock is taken lowest id first.
    const [low, high] = [...scope.partIds].sort();
    const board = await boardTaking(scope, [high, low], "10");
    const list = await createShoppingList({ workspaceId: scope.workspaceId, name: "List" });
    const itemIds: string[] = [];
    for (const partId of [high, low]) {
      const item = await addShoppingListItem({ workspaceId: scope.workspaceId, listId: list.id, partId, quantity: "2" });
      itemIds.push(item.id);
    }
    const requests = [
      async () => assert.ok((await board.create(1)).ok),
      () =>
        convertShoppingListToOrder({
          workspaceId: scope.workspaceId,
          listId: list.id,
          selectedItemIds: itemIds,
          supplierId: scope.supplierId
        })
    ];

    for (const [index, request] of requests.entries()) {
      // Another request holds the low part and, once this one waits for it, takes the high one too.
      let started: Promise<unknown> = Promise.resolve();
      const other = prisma.$transaction(async (tx) => {
        await tx.$queryRaw`SELECT id FROM "Part" WHERE id = ${low} FOR UPDATE`;
        started = request();
        started.catch(() => {});
        await new Promise((resolve) => setTimeout(resolve, 1000));
        await tx.$queryRaw`SELECT id FROM "Part" WHERE id = ${high} FOR UPDATE`;
      }, { timeout: 20_000 });

      assert.equal(errorOf((await Promise.allSettled([other]))[0]), null, `other request, ${index}`);
      assert.equal(errorOf((await Promise.allSettled([started]))[0]), null, `request ${index}`);
    }
    await assertConsistent(scope.workspaceId, "after both");
  });

  test("a request the database aborts as a deadlock answers the named try-again code", async () => {
    const scope = await setup("lock-deadlock");
    const [a, b] = scope.partIds;

    // Two transactions lock the parts in opposite order on purpose; the database aborts one.
    let arrived = 0;
    let release: () => void = () => {};
    const bothHoldOne = new Promise<void>((resolve) => {
      release = resolve;
    });
    const lockInOrder = (first: string, second: string) =>
      prisma.$transaction(async (tx) => {
        await tx.$queryRaw`SELECT id FROM "Part" WHERE id = ${first} FOR UPDATE`;
        arrived += 1;
        if (arrived === 2) release();
        await bothHoldOne;
        await tx.$queryRaw`SELECT id FROM "Part" WHERE id = ${second} FOR UPDATE`;
      }, { timeout: 20_000 });

    const outcomes = await Promise.allSettled([lockInOrder(a, b), lockInOrder(b, a)]);
    const refused = outcomes.filter((outcome) => outcome.status === "rejected");
    assert.equal(refused.length, 1, JSON.stringify(outcomes.map(errorOf)));
    const reason = (refused[0] as PromiseRejectedResult).reason;
    assert.equal((reason as Error).message, CONCURRENT_CHANGE_TRY_AGAIN);

    const failure = toOperationFailure(reason);
    assert.equal(failure.status, 409);
    assert.equal(failure.error.code, CONCURRENT_CHANGE_TRY_AGAIN);
  });
});
