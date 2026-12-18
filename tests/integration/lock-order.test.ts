import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { prisma } from "../../src/server/db/prisma";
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
import { CONCURRENT_CHANGE_TRY_AGAIN } from "../../src/server/db/retryableErrors";
import { createApiTestWorkspace, uniqueSuffix } from "./apiFixtures";

/**
 * Requests that change several parts take their locks in one order, so overlapping ones wait for
 * each other instead of deadlocking; a request the database does abort answers a "try again" code
 * (#463). Each overlap runs 20 rounds.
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
            { partId: a, countedQuantity: String(100 + round) },
            { partId: b, countedQuantity: String(100 + round) }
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
            { partId: outputPartId, countedQuantity: String(round + 5) }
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
