import assert from "node:assert/strict";
import { describe, test } from "node:test";

import {
  createBuild,
  getBuildDetail,
  reassignDesignatorAssignment,
  setBuildAllocations,
  setBuildLineAllocations,
  startBuild
} from "../../src/server/builds/builds";
import { createBomLineItem, updateBomLineItem, type BomLineItemInput } from "../../src/server/designs/bomLineItems";
import { createDesign } from "../../src/server/designs/designs";
import { createInventoryEntry } from "../../src/server/inventory/entryMutations";
import { createPartCategory } from "../../src/server/parts/categories";
import {
  addOrderItem,
  addOrderItems,
  createPurchaseOrder,
  updateOrderItem
} from "../../src/server/purchase-orders/purchaseOrderMutations";
import {
  addShoppingListItem,
  addShoppingListItems,
  createShoppingList,
  updateShoppingListItem
} from "../../src/server/shopping-lists/shoppingListMutations";
import { uniqueSuffix } from "./apiFixtures";
import { prisma } from "./ownerPrisma";
import { setup, type Scope } from "./receiptFixtures";

/**
 * A fraction written while Divisible is being switched off (#744). The switch is stood in for by a
 * transaction that holds the part's lock and turns Divisible off: the writer checks the part before
 * it (and still finds it divisible), waits for the lock, and has to check again once it has it.
 */
const REFUSED = "fractional-quantity-not-allowed";

/** Runs `write` against a switch-off that commits once the write waits for the part. */
async function duringSwitchOff(partId: string, write: () => Promise<unknown>): Promise<string> {
  let outcome: Promise<string> | undefined;
  await prisma.$transaction(
    async (tx) => {
      await tx.$queryRaw`SELECT id FROM "Part" WHERE id = ${partId} FOR UPDATE`;
      await tx.part.update({ where: { id: partId }, data: { divisible: false } });
      const [{ pid }] = await tx.$queryRaw<Array<{ pid: number }>>`SELECT pg_backend_pid() AS pid`;

      let settled = false;
      outcome = write()
        .then(
          (result) => {
            const answer = result as { ok?: boolean; error?: string } | null | undefined;
            return answer?.ok === false ? answer.error! : "written";
          },
          (error: unknown) => (error instanceof Error ? error.message : String(error))
        )
        .finally(() => {
          settled = true;
        });

      for (let attempt = 0; !settled; attempt += 1) {
        const [{ waiting }] = await prisma.$queryRaw<Array<{ waiting: boolean }>>`
          SELECT EXISTS (
            SELECT 1 FROM pg_stat_activity WHERE ${pid}::int = ANY(pg_blocking_pids(pid))
          ) AS waiting
        `;
        if (waiting) return;
        assert.ok(attempt < 500, "the write never waited for the part");
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
    },
    { timeout: 30_000 }
  );
  return outcome!;
}

const refsOf = (scope: Scope) => ({ workspaceId: scope.workspaceId });
const actor = (scope: Scope) => ({ userId: scope.userId, workspaceId: scope.workspaceId });

async function draftOrder(scope: Scope) {
  return createPurchaseOrder({ ...refsOf(scope), supplierId: scope.supplierId, currency: "EUR", taxRate: "0" });
}

async function shoppingList(scope: Scope) {
  return createShoppingList({ ...refsOf(scope), name: `List ${uniqueSuffix()}` });
}

async function revision(scope: Scope) {
  const design = await createDesign({
    ...actor(scope),
    workspaceName: "Race",
    name: `Harness ${uniqueSuffix()}`,
    catalogNumber: `HARNESS-${uniqueSuffix()}`,
    unitId: scope.unitId
  });
  assert.ok(design.ok, JSON.stringify(design));
  return (
    await prisma.designRevision.findFirstOrThrow({
      where: { workspaceId: scope.workspaceId, designId: design.id },
      select: { id: true }
    })
  ).id;
}

/** A revision with one line of 0.5 per designator, of a category both the scope's parts are in. */
async function fractionalRevision(scope: Scope) {
  const category = await createPartCategory({
    ...refsOf(scope),
    parentId: null,
    name: `Wire ${uniqueSuffix()}`,
    isAssignable: true
  });
  await prisma.part.updateMany({
    where: { id: { in: [scope.partId, scope.twinId] } },
    data: { primaryCategoryId: category.id }
  });
  const revisionId = await revision(scope);
  const line = await createBomLineItem({
    ...actor(scope),
    revisionId,
    input: { designators: "W1", categoryId: category.id, quantityPerDesignator: "0.5", matchers: [] }
  });
  assert.ok(line.ok, JSON.stringify(line));
  return revisionId;
}

const stockUp = (scope: Scope, partId: string) =>
  createInventoryEntry({
    ...refsOf(scope),
    partId,
    createdByUserId: scope.userId,
    entryType: "RECEIPT",
    quantity: "5",
    toLocationId: scope.a
  });

const build = (scope: Scope, designRevisionId: string) =>
  createBuild({ ...actor(scope), designRevisionId, targetQuantity: 1, outputLocationId: scope.b });

/** A build of the fractional line with nothing allocated: the stock arrives after it is created. */
async function emptyBuild(scope: Scope) {
  const revisionId = await fractionalRevision(scope);
  const created = await build(scope, revisionId);
  assert.ok(created.ok, JSON.stringify(created));
  await stockUp(scope, scope.partId);
  const detail = await getBuildDetail({ ...actor(scope), buildId: created.data.id });
  return { buildId: created.data.id, lineId: detail!.lines[0]!.id };
}

async function assertNotDivisible(scope: Scope, stored: Promise<number>) {
  const part = await prisma.part.findUniqueOrThrow({ where: { id: scope.partId }, select: { divisible: true } });
  assert.equal(part.divisible, false);
  assert.equal(await stored, 0);
}

describe("a fraction written while Divisible is being switched off (#744)", () => {
  test("a purchase order line, added alone", async () => {
    const scope = await setup("race-po-add");
    const created = await draftOrder(scope);
    const outcome = await duringSwitchOff(scope.partId, () =>
      addOrderItem({ ...refsOf(scope), orderId: created.id, partId: scope.partId, quantity: "0.5" })
    );
    assert.equal(outcome, REFUSED);
    await assertNotDivisible(scope, prisma.purchaseOrderItem.count({ where: { partId: scope.partId } }));
  });

  test("purchase order lines, added together", async () => {
    const scope = await setup("race-po-bulk");
    const created = await draftOrder(scope);
    const outcome = await duringSwitchOff(scope.partId, () =>
      addOrderItems({ ...refsOf(scope), orderId: created.id, items: [{ partId: scope.partId, quantity: "0.5" }] })
    );
    assert.equal(outcome, REFUSED);
    await assertNotDivisible(scope, prisma.purchaseOrderItem.count({ where: { partId: scope.partId } }));
  });

  test("a purchase order line's quantity", async () => {
    const scope = await setup("race-po-change");
    const created = await draftOrder(scope);
    const ref = { ...refsOf(scope), orderId: created.id };
    const item = await addOrderItem({ ...ref, partId: scope.partId, quantity: "1" });
    const outcome = await duringSwitchOff(scope.partId, () =>
      updateOrderItem({ ...ref, itemId: item.id, quantity: "1.5" })
    );
    assert.equal(outcome, REFUSED);
    await assertNotDivisible(
      scope,
      prisma.purchaseOrderItem.count({ where: { partId: scope.partId, quantity: { not: 1 } } })
    );
  });

  test("a shopping list line, added alone", async () => {
    const scope = await setup("race-list-add");
    const list = await shoppingList(scope);
    const outcome = await duringSwitchOff(scope.partId, () =>
      addShoppingListItem({ ...refsOf(scope), listId: list.id, partId: scope.partId, quantity: "0.5" })
    );
    assert.equal(outcome, REFUSED);
    await assertNotDivisible(scope, prisma.shoppingListItem.count({ where: { partId: scope.partId } }));
  });

  test("shopping list lines, added together", async () => {
    const scope = await setup("race-list-bulk");
    const list = await shoppingList(scope);
    const outcome = await duringSwitchOff(scope.partId, () =>
      addShoppingListItems({ ...refsOf(scope), listId: list.id, items: [{ partId: scope.partId, quantity: "0.5" }] })
    );
    assert.equal(outcome, REFUSED);
    await assertNotDivisible(scope, prisma.shoppingListItem.count({ where: { partId: scope.partId } }));
  });

  test("a shopping list line's quantity", async () => {
    const scope = await setup("race-list-change");
    const list = await shoppingList(scope);
    const ref = { ...refsOf(scope), listId: list.id };
    const item = await addShoppingListItem({ ...ref, partId: scope.partId, quantity: "1" });
    const outcome = await duringSwitchOff(scope.partId, () =>
      updateShoppingListItem({ ...ref, itemId: item.id, quantity: "1.5" })
    );
    assert.equal(outcome, REFUSED);
    await assertNotDivisible(
      scope,
      prisma.shoppingListItem.count({ where: { partId: scope.partId, quantity: { not: 1 } } })
    );
  });

  test("a new build's pre-filled allocation", async () => {
    const scope = await setup("race-build-new");
    const revisionId = await fractionalRevision(scope);
    await stockUp(scope, scope.partId);
    const outcome = await duringSwitchOff(scope.partId, () => build(scope, revisionId));
    assert.equal(outcome, REFUSED);
    await assertNotDivisible(scope, prisma.buildLineAllocation.count({ where: { partId: scope.partId } }));
  });

  test("a build line's allocation", async () => {
    const scope = await setup("race-build-line");
    const { lineId } = await emptyBuild(scope);
    const outcome = await duringSwitchOff(scope.partId, () =>
      setBuildLineAllocations({
        ...actor(scope),
        buildLineItemId: lineId,
        entries: [{ partId: scope.partId, sourceLocationId: scope.a, quantity: 0.5 }]
      })
    );
    assert.equal(outcome, REFUSED);
    await assertNotDivisible(scope, prisma.buildLineAllocation.count({ where: { partId: scope.partId } }));
  });

  test("a whole build's allocations", async () => {
    const scope = await setup("race-build-all");
    const { buildId, lineId } = await emptyBuild(scope);
    const outcome = await duringSwitchOff(scope.partId, () =>
      setBuildAllocations({
        ...actor(scope),
        buildId,
        lines: [
          { buildLineItemId: lineId, entries: [{ partId: scope.partId, sourceLocationId: scope.a, quantity: 0.5 }] }
        ]
      })
    );
    assert.equal(outcome, REFUSED);
    await assertNotDivisible(scope, prisma.buildLineAllocation.count({ where: { partId: scope.partId } }));
  });

  test("a started build's row moved to another part", async () => {
    const scope = await setup("race-build-reassign");
    const revisionId = await fractionalRevision(scope);
    await stockUp(scope, scope.twinId);
    const created = await build(scope, revisionId);
    assert.ok(created.ok, JSON.stringify(created));
    const started = await startBuild({ ...actor(scope), buildId: created.data.id });
    assert.ok(started.ok, JSON.stringify(started));
    await stockUp(scope, scope.partId);
    const row = await prisma.buildDesignatorAssignment.findFirstOrThrow({
      where: { buildLineItem: { buildId: created.data.id } },
      select: { id: true }
    });
    const outcome = await duringSwitchOff(scope.partId, () =>
      reassignDesignatorAssignment({
        ...actor(scope),
        assignmentId: row.id,
        partId: scope.partId,
        sourceLocationId: scope.a
      })
    );
    assert.equal(outcome, REFUSED);
    await assertNotDivisible(scope, prisma.buildDesignatorAssignment.count({ where: { partId: scope.partId } }));
  });

  const pinned = (scope: Scope, quantityPerDesignator: string): BomLineItemInput => ({
    designators: "W1",
    pinnedPartId: scope.partId,
    quantityPerDesignator,
    matchers: []
  });
  const fractionalPins = (scope: Scope) =>
    prisma.bomLineItem.count({ where: { pinnedPartId: scope.partId, quantityPerDesignator: { not: 1 } } });

  test("a new pinned BOM line", async () => {
    const scope = await setup("race-bom-new");
    const revisionId = await revision(scope);
    const outcome = await duringSwitchOff(scope.partId, () =>
      createBomLineItem({ ...actor(scope), revisionId, input: pinned(scope, "0.5") })
    );
    assert.equal(outcome, REFUSED);
    await assertNotDivisible(scope, fractionalPins(scope));
  });

  test("a changed pinned BOM line", async () => {
    const scope = await setup("race-bom-change");
    const revisionId = await revision(scope);
    const line = await createBomLineItem({ ...actor(scope), revisionId, input: pinned(scope, "1") });
    assert.ok(line.ok, JSON.stringify(line));
    const outcome = await duringSwitchOff(scope.partId, () =>
      updateBomLineItem({ ...actor(scope), lineItemId: line.data.id, input: pinned(scope, "0.5") })
    );
    assert.equal(outcome, REFUSED);
    await assertNotDivisible(scope, fractionalPins(scope));
  });
});
