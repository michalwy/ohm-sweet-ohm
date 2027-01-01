import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { prisma } from "./ownerPrisma";
import {
  addOrderItem,
  createPurchaseOrder,
  getPurchaseOrders,
  type PurchaseOrderSortBy
} from "../../src/server/purchase-orders/purchaseOrderMutations";
import { getBuildsForWorkspace } from "../../src/server/builds/builds";
import { getShoppingLists, type ShoppingListSortBy } from "../../src/server/shopping-lists/shoppingListMutations";
import { createApiTestWorkspace, uniqueSuffix } from "./apiFixtures";

/**
 * Walking the purchase orders and shopping lists lists page by page lists every row exactly once,
 * for every sort field and both directions, with orders without a number and rows created at the
 * same instant (#464).
 */

const PAGE_SIZE = 10;
const SAME_INSTANT = new Date("2026-12-17T08:00:00.000Z");

type Page = { items: Array<{ id: string }>; nextCursor: string | null };

async function walk(load: (cursor: string | null) => Promise<Page>) {
  const ids: string[] = [];
  let cursor: string | null = null;
  for (let pages = 0; pages < 20; pages++) {
    const page: Page = await load(cursor);
    ids.push(...page.items.map((item) => item.id));
    if (!page.nextCursor) return ids;
    cursor = page.nextCursor;
  }
  assert.fail("the walk did not end");
}

async function setup(label: string) {
  const { workspace } = await createApiTestWorkspace(label);
  const workspaceId = workspace.id;
  const suffix = uniqueSuffix();
  const unit = await prisma.unit.create({
    data: { workspaceId, name: `u-${suffix}`, normalizedName: `u-${suffix}`, symbol: "u", allowsFraction: false }
  });
  const maker = await prisma.organization.create({
    data: { workspaceId, name: `Maker ${suffix}`, normalizedName: `maker ${suffix}`, roles: { create: [{ role: "manufacturer" }] } }
  });
  const suppliers = await Promise.all(
    ["Alpha", "Beta"].map((name) =>
      prisma.organization.create({
        data: { workspaceId, name: `${name} ${suffix}`, normalizedName: `${name.toLowerCase()} ${suffix}`, roles: { create: [{ role: "supplier" }] } },
        select: { id: true }
      })
    )
  );
  const part = await prisma.part.create({
    data: { workspaceId, unitId: unit.id, manufacturerId: maker.id, catalogNumber: `P-${suffix}` },
    select: { id: true }
  });
  return { workspaceId, supplierIds: suppliers.map((supplier) => supplier.id), partId: part.id };
}

describe("lists lose no rows when paged (#464)", () => {
  test("purchase orders: every sort field, both directions, with orders without a number and one creation time", async () => {
    const scope = await setup("paging-orders");
    const ids: string[] = [];
    for (let index = 0; index < 25; index++) {
      const order = await createPurchaseOrder({
        workspaceId: scope.workspaceId,
        supplierId: scope.supplierIds[index % 2],
        currency: "EUR"
      });
      // A few items with a price on some orders, so item counts and totals tie and differ.
      for (let item = 0; item < index % 3; item++) {
        await addOrderItem({ workspaceId: scope.workspaceId, orderId: order.id, partId: scope.partId, quantity: "1", unitPrice: "2" });
      }
      ids.push(order.id);
    }
    // 12 orders without a number; all created at the same instant.
    await prisma.purchaseOrder.updateMany({ where: { id: { in: ids.slice(0, 12) } }, data: { orderNumber: null } });
    await prisma.purchaseOrder.updateMany({ where: { id: { in: ids } }, data: { createdAt: SAME_INSTANT } });

    const sortFields: PurchaseOrderSortBy[] = [
      "createdAt",
      "orderNumber",
      "supplierName",
      "status",
      "itemCount",
      "totalNetValue",
      "totalGrossValue",
      "totalNetValuePrimary",
      "totalGrossValuePrimary",
      "orderedAt",
      "receivedAt"
    ];
    for (const sortBy of sortFields) {
      for (const sortDirection of ["asc", "desc"] as const) {
        const listed = await walk((cursor) =>
          getPurchaseOrders(scope.workspaceId, { sortBy, sortDirection, pageSize: PAGE_SIZE, cursor })
        );
        assert.equal(listed.length, 25, `${sortBy} ${sortDirection}: ${listed.length} rows`);
        assert.deepEqual([...listed].sort(), [...ids].sort(), `${sortBy} ${sortDirection}`);
      }
    }

    // Orders without a number come after the numbered ones ascending, before them descending.
    const withoutNumber = new Set(ids.slice(0, 12));
    const ascending = await walk((cursor) =>
      getPurchaseOrders(scope.workspaceId, { sortBy: "orderNumber", sortDirection: "asc", pageSize: PAGE_SIZE, cursor })
    );
    assert.deepEqual(ascending.map((id) => withoutNumber.has(id)), [...Array(13).fill(false), ...Array(12).fill(true)]);
    const descending = await walk((cursor) =>
      getPurchaseOrders(scope.workspaceId, { sortBy: "orderNumber", sortDirection: "desc", pageSize: PAGE_SIZE, cursor })
    );
    assert.deepEqual(descending.map((id) => withoutNumber.has(id)), [...Array(12).fill(true), ...Array(13).fill(false)]);
  });

  test("purchase orders by order date: past dates in order over pages, orders without a date last", async () => {
    const scope = await setup("paging-ordered-at");
    // Created in one order, ordered in another: 18 orders on 9 past days, 7 without a date.
    const orders: Array<{ id: string; orderedAt: Date | null }> = [];
    for (let index = 0; index < 25; index++) {
      const { id } = await createPurchaseOrder({ workspaceId: scope.workspaceId, supplierId: scope.supplierIds[0], currency: "EUR" });
      const orderedAt = index % 4 === 1 || index === 24 ? null : new Date(Date.UTC(2025, (index * 5) % 9, 10));
      await prisma.purchaseOrder.update({ where: { id }, data: { orderedAt } });
      orders.push({ id, orderedAt });
    }

    for (const sortDirection of ["asc", "desc"] as const) {
      const sign = sortDirection === "asc" ? 1 : -1;
      const expected = [...orders]
        .sort((a, b) => {
          if (!a.orderedAt || !b.orderedAt) {
            return Number(!a.orderedAt) - Number(!b.orderedAt) || (a.id < b.id ? -1 : 1);
          }
          return sign * (a.orderedAt.getTime() - b.orderedAt.getTime()) || (a.id < b.id ? -1 : 1);
        })
        .map((order) => order.id);
      const listed = await walk((cursor) =>
        getPurchaseOrders(scope.workspaceId, { sortBy: "orderedAt", sortDirection, pageSize: PAGE_SIZE, cursor })
      );
      assert.deepEqual(listed, expected, sortDirection);
    }
  });

  test("purchase orders and builds in several statuses at once: every one of them, over pages and in the count (#881)", async () => {
    const scope = await setup("paging-statuses");
    const userId = (await prisma.workspaceMember.findFirstOrThrow({ where: { workspaceId: scope.workspaceId } })).userId;
    const orderStatuses = ["DRAFT", "ORDERED", "RECEIVED"] as const;
    const buildStates = ["ALLOCATING", "IN_PROGRESS", "COMPLETED"] as const;
    const design = await prisma.design.create({
      data: {
        workspaceId: scope.workspaceId,
        name: "Blinky",
        outputPartId: scope.partId,
        revisions: { create: { workspaceId: scope.workspaceId, revisionNumber: 1 } }
      },
      select: { revisions: { select: { id: true } } }
    });
    await prisma.purchaseOrder.createMany({
      data: Array.from({ length: 24 }, (_, index) => ({
        workspaceId: scope.workspaceId,
        supplierId: scope.supplierIds[0],
        status: orderStatuses[index % 3],
        createdAt: SAME_INSTANT
      }))
    });
    await prisma.build.createMany({
      data: Array.from({ length: 24 }, (_, index) => ({
        workspaceId: scope.workspaceId,
        designRevisionId: design.revisions[0].id,
        targetQuantity: 1,
        state: buildStates[index % 3],
        createdAt: SAME_INSTANT
      }))
    });
    const orders = await prisma.purchaseOrder.findMany({ where: { workspaceId: scope.workspaceId } });
    const builds = await prisma.build.findMany({ where: { workspaceId: scope.workspaceId } });

    // None is all, and one alone is what a page opened before this change still sends.
    const choose = <Status>([first, second, third]: readonly Status[]): Array<Status | Status[]> => [[], first, [second], [first, third]];
    const isIn = (status: string, chosen: string | string[]) => chosen.length === 0 || [chosen].flat().includes(status);

    for (const statusFilter of choose(orderStatuses)) {
      const expected = orders.filter(({ status }) => isIn(status, statusFilter)).map(({ id }) => id);
      const read = (cursor: string | null) =>
        getPurchaseOrders(scope.workspaceId, { statusFilter, pageSize: PAGE_SIZE, cursor });
      assert.deepEqual((await walk(read)).sort(), expected.sort(), String(statusFilter));
      assert.equal((await read(null)).filteredCount, expected.length, String(statusFilter));
    }

    for (const stateFilter of choose(buildStates)) {
      const expected = builds.filter(({ state }) => isIn(state, stateFilter)).map(({ id }) => id);
      const read = (cursor: string | null) =>
        getBuildsForWorkspace({ userId, workspaceId: scope.workspaceId, stateFilter, pageSize: PAGE_SIZE, cursor });
      assert.deepEqual((await walk(read)).sort(), expected.sort(), String(stateFilter));
      assert.equal((await read(null)).filteredCount, expected.length, String(stateFilter));
    }
  });

  test("shopping lists: every sort field, both directions and every status, with one creation time", async () => {
    const scope = await setup("paging-lists");
    const ids: string[] = [];
    for (let index = 0; index < 26; index++) {
      // Names repeat, so the name sort ties too.
      const list = await prisma.shoppingList.create({
        data: { workspaceId: scope.workspaceId, name: `List ${index % 4}`, createdAt: SAME_INSTANT },
        select: { id: true }
      });
      for (let item = 0; item < index % 2; item++) {
        await prisma.shoppingListItem.create({ data: { shoppingListId: list.id, partId: scope.partId, quantity: 1 } });
      }
      ids.push(list.id);
    }

    // Every fourth list is ordered: its one item is on an order (#868).
    const order = await createPurchaseOrder({ workspaceId: scope.workspaceId, supplierId: scope.supplierIds[0] });
    const ordered = ids.filter((_, index) => index % 4 === 1);
    const orderedItems = await prisma.shoppingListItem.findMany({ where: { shoppingListId: { in: ordered } } });
    await prisma.purchaseOrderItem.createMany({
      data: orderedItems.map((item) => ({
        purchaseOrderId: order.id,
        partId: item.partId,
        quantity: item.quantity,
        sourceShoppingListItemId: item.id
      }))
    });
    const byStatus = [
      { status: null, expected: ids },
      { status: "open" as const, expected: ids.filter((id) => !ordered.includes(id)) },
      { status: "ordered" as const, expected: ordered }
    ];

    const sortFields: ShoppingListSortBy[] = ["createdAt", "name", "itemCount"];
    for (const sortBy of sortFields) {
      for (const sortDirection of ["asc", "desc"] as const) {
        for (const { status, expected } of byStatus) {
          // Pages small enough that the ordered lists take more than one too.
          const pageSize = status === "ordered" ? 4 : PAGE_SIZE;
          const listed = await walk((cursor) =>
            getShoppingLists(scope.workspaceId, { sortBy, sortDirection, pageSize, cursor, status })
          );
          assert.equal(listed.length, expected.length, `${status} ${sortBy} ${sortDirection}: ${listed.length} rows`);
          assert.deepEqual([...listed].sort(), [...expected].sort(), `${status} ${sortBy} ${sortDirection}`);
        }
      }
    }
  });
});
