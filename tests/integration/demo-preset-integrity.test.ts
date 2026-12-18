import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { describe, test } from "node:test";

import { getStockIntegrityReport, type StockIntegrityReport } from "../../src/server/inventory/stockIntegrity";
import { prisma } from "../../src/server/db/prisma";
import { markOrdered } from "../../src/server/purchase-orders/purchaseOrderMutations";
import {
  convertShoppingListToOrder,
  deleteShoppingList,
  removeShoppingListItem,
  updateShoppingListItem
} from "../../src/server/shopping-lists/shoppingListMutations";
import { ensurePermissions } from "../../src/server/workspaces/createWorkspace";
import {
  createWorkspaceWithPreset,
  resetWorkspaceWithPreset
} from "../../src/server/workspaces/workspaceLifecycle";
import { WORKSPACE_CREATION_PRESETS } from "../../src/server/workspaces/workspaceOptions";

/**
 * Every creation preset gives a workspace whose stored quantities agree with its lists, orders,
 * builds and movements, at creation and at reset, and the fullest demo can be edited at once (#487).
 */

function suffix() {
  return randomBytes(4).toString("hex");
}

async function createUser() {
  await ensurePermissions();
  const s = suffix();
  return prisma.user.create({
    data: { email: `demo-integrity-${s}@ohmsweetohm.local`, emailVerified: true, name: "Demo Integrity" }
  });
}

function findings(report: StockIntegrityReport): string {
  return JSON.stringify(
    Object.fromEntries(
      Object.entries(report)
        .filter(([, value]) => typeof value === "object" && value.total > 0)
        .map(([key, value]) => [key, (value as { rows: unknown[] }).rows.slice(0, 3)])
    )
  );
}

async function assertConsistent(workspaceId: string, label: string) {
  const report = await getStockIntegrityReport({ workspaceId });
  assert.equal(report.consistent, true, `${label}: ${findings(report)}`);
}

describe("demo presets pass the stock integrity report (#487)", () => {
  for (const preset of WORKSPACE_CREATION_PRESETS) {
    test(`a workspace created with "${preset}" is consistent`, async () => {
      const user = await createUser();
      const workspace = await createWorkspaceWithPreset({
        userId: user.id,
        name: `Demo integrity ${preset} ${suffix()}`,
        primaryCurrency: "EUR",
        preset
      });
      await assertConsistent(workspace.id, `created with ${preset}`);
    });
  }

  for (const preset of ["parts-only", "parts-and-orders"] as const) {
    test(`a workspace reset to "${preset}" is consistent`, async () => {
      const user = await createUser();
      const workspace = await createWorkspaceWithPreset({
        userId: user.id,
        name: `Demo reset ${preset} ${suffix()}`,
        primaryCurrency: "EUR",
        preset: "parts-and-orders"
      });
      await resetWorkspaceWithPreset({ workspaceId: workspace.id, primaryCurrency: "EUR", preset });
      await assertConsistent(workspace.id, `reset to ${preset}`);
    });
  }

  test("the demo lists of parts-and-orders can be edited, converted, ordered and deleted", async () => {
    const user = await createUser();
    const workspace = await createWorkspaceWithPreset({
      userId: user.id,
      name: `Demo edits ${suffix()}`,
      primaryCurrency: "EUR",
      preset: "parts-and-orders"
    });
    const workspaceId = workspace.id;

    const lists = await prisma.shoppingList.findMany({
      where: { workspaceId },
      orderBy: { name: "asc" },
      select: { id: true, items: { orderBy: { id: "asc" }, select: { id: true, partId: true, quantity: true } } }
    });
    assert.ok(lists.length >= 2, "the preset has two demo lists");
    const [first, second] = lists;
    assert.ok(first!.items.length >= 3, "the first demo list has items to edit");

    // Lower one item's quantity: its part's planned quantity follows.
    const lowered = first!.items.find((item) => item.quantity.greaterThan(1)) ?? first!.items[0]!;
    const before = await prisma.part.findUniqueOrThrow({ where: { id: lowered.partId }, select: { plannedQty: true } });
    await updateShoppingListItem({
      workspaceId,
      listId: first!.id,
      itemId: lowered.id,
      quantity: "1"
    });
    const after = await prisma.part.findUniqueOrThrow({ where: { id: lowered.partId }, select: { plannedQty: true } });
    assert.equal(after.plannedQty.toString(), before.plannedQty.minus(lowered.quantity).plus(1).toString());

    // Remove another item.
    const removed = first!.items.find((item) => item.id !== lowered.id)!;
    await removeShoppingListItem({ workspaceId, listId: first!.id, itemId: removed.id });

    // Convert what remains to an order and mark it as ordered.
    const supplier = await prisma.organization.findFirstOrThrow({
      where: { workspaceId, roles: { some: { role: "supplier" } } },
      select: { id: true }
    });
    const remaining = first!.items.filter((item) => item.id !== removed.id).map((item) => item.id);
    const order = await convertShoppingListToOrder({
      workspaceId,
      listId: first!.id,
      selectedItemIds: remaining,
      supplierId: supplier.id
    });
    await markOrdered({ workspaceId, orderId: order.id, timeZone: "UTC" });

    // Delete the other demo list.
    await deleteShoppingList({ workspaceId, listId: second!.id });

    await assertConsistent(workspaceId, "after the edits");
  });
});
