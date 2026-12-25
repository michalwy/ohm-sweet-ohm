import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { describe, test } from "node:test";

import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";

import { POST as mcpPost } from "../../src/app/api/mcp/route";
import { GET as getStockIntegrity } from "../../src/app/api/v1/inventory/stock-integrity/route";
import { defaultWorkspaceRoles } from "../../src/server/access-control/permissions";
import { getStockIntegrityReport, type StockIntegrityReport } from "../../src/server/inventory/stockIntegrity";
import { resolveTokenActor } from "../../src/server/api-tokens/apiTokenAccess";
import { executeOperation } from "../../src/server/api/execute";
import {
  assembleBuildUnit,
  createBuild,
  getBuildDetail,
  receiveBuildUnits,
  setBuildLineAllocations,
  startBuild
} from "../../src/server/builds/builds";
import { Prisma } from "../../src/generated/prisma/client";
import { prisma } from "./ownerPrisma";
import { createBomLineItem } from "../../src/server/designs/bomLineItems";
import { createDesign } from "../../src/server/designs/designs";
import { createInventoryEntry, getPartInventoryHistory } from "../../src/server/inventory/entryMutations";
import {
  getStockIntegrityReportImplementation,
  listInventoryEntriesImplementation
} from "../../src/server/inventory/inventoryApi";
import { postStockTake } from "../../src/server/inventory/stockTake";
import {
  addOrderItem,
  createPurchaseOrder,
  markOrdered,
  receiveItems
} from "../../src/server/purchase-orders/purchaseOrderMutations";
import {
  addShoppingListItem,
  convertShoppingListToOrder,
  createShoppingList
} from "../../src/server/shopping-lists/shoppingListMutations";
import { ensureDefaultUnitsForWorkspace, getDefaultPartUnitId } from "../../src/server/units/defaultUnits";
import { ensurePermissions } from "../../src/server/workspaces/createWorkspace";
import { bearer, createTestToken } from "./apiFixtures";

/**
 * The stock integrity report of a workspace (#422, #547): read-only, empty when consistent, lists
 * each drift, and only the workspace's own.
 */

const base = "http://localhost/api/v1";

async function connectMcp(token: string) {
  const transport = new StreamableHTTPClientTransport(new URL("http://localhost/api/mcp"), {
    requestInit: { headers: bearer(token) },
    fetch: async (input, init) => mcpPost(new Request(input, init))
  });
  const client = new Client({ name: "oso-integration-test", version: "1.0.0" });

  await client.connect(transport);

  return client;
}

function uniqueSuffix() {
  return randomBytes(4).toString("hex");
}

async function createWorkspace(suffix: string) {
  await ensurePermissions();
  const { workspaceId, userId } = await prisma.$transaction(async (tx) => {
    const user = await tx.user.create({
      data: { email: `integrity-${suffix}@ohmsweetohm.local`, emailVerified: true, name: "Integrity" }
    });
    const workspace = await tx.workspace.create({
      data: { name: `Integrity ${suffix}`, slug: `integrity-${suffix}` }
    });
    const ownerRole = await tx.role.create({
      data: {
        workspaceId: workspace.id,
        name: "owner",
        isSystem: true,
        permissions: { create: [{ permissionKey: "admin" }] }
      }
    });
    const member = await tx.workspaceMember.create({
      data: { userId: user.id, workspaceId: workspace.id },
      select: { id: true }
    });
    await tx.workspaceMemberRole.create({ data: { workspaceMemberId: member.id, roleId: ownerRole.id } });
    return { workspaceId: workspace.id, userId: user.id };
  });

  await ensureDefaultUnitsForWorkspace(prisma, workspaceId);
  const unitId = (await getDefaultPartUnitId(prisma, workspaceId)) as string;
  assert.ok(unitId);

  return { workspaceId, userId, unitId };
}

/**
 * A workspace that went through every flow that keeps a stored quantity: movements of each kind,
 * a shopping list (one item left on it, one put on an order), a draft order, an ordered and partly
 * received order, an allocating build and a started, partly assembled one.
 */
async function createBusyWorkspace() {
  const suffix = uniqueSuffix();
  const { workspaceId, userId, unitId } = await createWorkspace(suffix);

  const maker = await prisma.organization.create({
    data: { workspaceId, name: `Maker ${suffix}`, normalizedName: `maker-${suffix}` }
  });
  const supplier = await prisma.organization.create({
    data: {
      workspaceId,
      name: `Supplier ${suffix}`,
      normalizedName: `supplier-${suffix}`,
      roles: { create: [{ role: "supplier" }] }
    }
  });
  const part = await prisma.part.create({
    data: { workspaceId, unitId, manufacturerId: maker.id, catalogNumber: `INT-${suffix}` }
  });
  const shelfA = await prisma.storageLocation.create({
    data: { workspaceId, name: `Shelf A ${suffix}`, normalizedName: `shelf-a-${suffix}` }
  });
  const shelfB = await prisma.storageLocation.create({
    data: { workspaceId, name: `Shelf B ${suffix}`, normalizedName: `shelf-b-${suffix}` }
  });

  // Movements: stock 30 at A, 5 moved to B, 1 issued from B, an adjustment of −2 at A.
  await createInventoryEntry({ workspaceId, partId: part.id, entryType: "RECEIPT", quantity: "30", toLocationId: shelfA.id });
  await createInventoryEntry({
    workspaceId,
    partId: part.id,
    entryType: "TRANSFER",
    quantity: "5",
    fromLocationId: shelfA.id,
    toLocationId: shelfB.id
  });
  await createInventoryEntry({ workspaceId, partId: part.id, entryType: "ISSUE", quantity: "1", fromLocationId: shelfB.id });
  await createInventoryEntry({ workspaceId, partId: part.id, entryType: "ADJUSTMENT", quantity: "-2", toLocationId: shelfA.id });

  // Shopping list: 5 stay planned, 4 go on an order that is ordered and 3 of them received.
  const list = await createShoppingList({ workspaceId, name: `List ${suffix}` });
  await addShoppingListItem({ workspaceId, listId: list.id, partId: part.id, quantity: "5" });
  const toOrder = await addShoppingListItem({ workspaceId, listId: list.id, partId: part.id, quantity: "4" });
  const ordered = await convertShoppingListToOrder({
    workspaceId,
    listId: list.id,
    selectedItemIds: [toOrder.id],
    supplierId: supplier.id,
    createdByUserId: userId
  });
  await markOrdered({ workspaceId, orderId: ordered.id });
  const orderedItem = await prisma.purchaseOrderItem.findFirstOrThrow({ where: { purchaseOrderId: ordered.id } });
  await receiveItems({
    workspaceId,
    orderId: ordered.id,
    createdByUserId: userId,
    items: [{ itemId: orderedItem.id, quantity: "3", locationId: shelfA.id }]
  });

  // A draft order with an item of its own: 7 planned.
  const draft = await createPurchaseOrder({ workspaceId, supplierId: supplier.id, createdByUserId: userId });
  await addOrderItem({ workspaceId, orderId: draft.id, partId: part.id, quantity: "7" });

  // A fully received order, closed as received.
  const done = await createPurchaseOrder({ workspaceId, supplierId: supplier.id, createdByUserId: userId });
  const doneItem = await addOrderItem({ workspaceId, orderId: done.id, partId: part.id, quantity: "2" });
  await markOrdered({ workspaceId, orderId: done.id });
  await receiveItems({
    workspaceId,
    orderId: done.id,
    createdByUserId: userId,
    items: [{ itemId: doneItem.id, quantity: "2", locationId: shelfB.id }]
  });

  // A design using the part at R1–R3, built twice: one build allocating, one started and partly assembled.
  const design = await createDesign({
    userId,
    workspaceId,
    workspaceName: `Integrity ${suffix}`,
    name: "Board",
    catalogNumber: `BOARD-${suffix}`,
    unitId
  });
  assert.ok(design.ok, JSON.stringify(design));
  const revision = await prisma.designRevision.findFirstOrThrow({ where: { workspaceId, designId: design.id } });
  const { outputPartId } = await prisma.design.findUniqueOrThrow({ where: { id: design.id } });
  const line = await createBomLineItem({
    userId,
    workspaceId,
    revisionId: revision.id,
    input: { designators: "R1, R2, R3", pinnedPartId: part.id, categoryId: null, matchers: [] }
  });
  assert.ok(line.ok, JSON.stringify(line));

  async function buildAllocated(targetQuantity: number) {
    const build = await createBuild({
      userId,
      workspaceId,
      designRevisionId: revision.id,
      targetQuantity,
      outputLocationId: shelfB.id
    });
    assert.ok(build.ok, JSON.stringify(build));
    const buildLine = await prisma.buildLineItem.findFirstOrThrow({ where: { buildId: build.data.id } });
    const allocated = await setBuildLineAllocations({
      userId,
      workspaceId,
      buildLineItemId: buildLine.id,
      entries: [{ partId: part.id, sourceLocationId: shelfA.id, quantity: buildLine.designatorCount * targetQuantity }]
    });
    assert.ok(allocated.ok, JSON.stringify(allocated));
    return build.data.id;
  }

  await buildAllocated(1);
  const started = await buildAllocated(2);
  const start = await startBuild({ userId, workspaceId, buildId: started });
  assert.ok(start.ok, JSON.stringify(start));
  const assembled = await assembleBuildUnit({ userId, workspaceId, buildId: started, unitIndex: 1 });
  assert.ok(assembled.ok, JSON.stringify(assembled));

  return { workspaceId, userId, part, outputPartId, shelfA, shelfB, draft, ordered, done, doneItem, started };
}

/**
 * Writes a NaN the way a row stored before the number rules (#467) holds one: in one transaction,
 * the table's rule is dropped, the row written and the rule added back as it was (NOT VALID, so
 * the row stays). Only that table is locked, and only for the transaction.
 */
async function writeAroundNumberRule(table: string, update: Prisma.Sql) {
  const constraint = `${table}_numbers_not_nan`;
  await prisma.$transaction(
    async (tx) => {
      const [definition] = await tx.$queryRaw<Array<{ def: string }>>`
        SELECT pg_get_constraintdef(oid) AS def FROM pg_constraint WHERE conname = ${constraint}
      `;
      assert.ok(definition, constraint);
      await tx.$executeRawUnsafe(`ALTER TABLE "${table}" DROP CONSTRAINT "${constraint}"`);
      await tx.$executeRaw(update);
      await tx.$executeRawUnsafe(`ALTER TABLE "${table}" ADD CONSTRAINT "${constraint}" ${definition.def}`);
    },
    { timeout: 30_000, maxWait: 30_000 }
  );
}

function partDrift(report: StockIntegrityReport) {
  return report.partQuantities.rows.map((row) => `${row.field}:${row.stored}->${row.expected}`).sort();
}

describe("stock integrity report (#422)", () => {
  test("is empty for a workspace whose stored quantities match their sources", async () => {
    const { workspaceId, part, outputPartId } = await createBusyWorkspace();

    // The flows above really did move every quantity the report checks.
    const stored = await prisma.part.findUniqueOrThrow({ where: { id: part.id } });
    assert.equal(stored.currentStock.toString(), "29", "30 − 1 − 2, + 3 received, − 3 assembled, + 2 received");
    assert.equal(stored.onOrderQty.toString(), "1");
    assert.equal(stored.plannedQty.toString(), "12", "5 on the list + 7 on the draft order");
    assert.equal(stored.allocatedQty.toString(), "3");
    assert.equal(stored.reservedQty.toString(), "3");
    const output = await prisma.part.findUniqueOrThrow({ where: { id: outputPartId } });
    assert.equal(output.plannedQty.toString(), "1");
    assert.equal(output.inProductionQty.toString(), "2");

    const report = await getStockIntegrityReport({ workspaceId });

    assert.deepEqual(report.partQuantities.rows, []);
    assert.deepEqual(report.locationStock.rows, []);
    assert.deepEqual(report.negativeLocationBalances.rows, []);
    assert.deepEqual(report.unclosedReceivedOrders.rows, []);
    assert.equal(report.consistent, true);
  });

  test("lists a seeded drift of each kind and changes nothing", async () => {
    const { workspaceId, part, outputPartId, shelfA, shelfB, ordered } = await createBusyWorkspace();

    await prisma.part.update({
      where: { id: part.id },
      data: {
        currentStock: { increment: 10 },
        onOrderQty: { increment: 2 },
        plannedQty: { increment: 1 },
        allocatedQty: { increment: 4 },
        reservedQty: { decrement: 1 }
      }
    });
    await prisma.part.update({ where: { id: outputPartId }, data: { inProductionQty: { increment: 5 } } });
    // Shelf A's stored balance drifts upwards; shelf B's downwards. Below zero it cannot go: the
    // database refuses that since #381, so the report's negative-balance section stays empty.
    await prisma.partLocationStock.update({
      where: { partId_locationId: { partId: part.id, locationId: shelfA.id } },
      data: { quantity: { increment: "0.5" } }
    });
    await assert.rejects(
      prisma.partLocationStock.update({
        where: { partId_locationId: { partId: part.id, locationId: shelfB.id } },
        data: { quantity: -4 }
      }),
      { message: "stock-quantity-below-zero" }
    );
    await prisma.partLocationStock.update({
      where: { partId_locationId: { partId: part.id, locationId: shelfB.id } },
      data: { quantity: 2 }
    });
    // Every item of the ordered order received by hand, while the order still says ordered.
    await prisma.purchaseOrderItem.updateMany({
      where: { purchaseOrderId: ordered.id },
      data: { receivedQuantity: 4 }
    });

    const before = await prisma.part.findMany({ where: { workspaceId }, orderBy: { id: "asc" } });
    const report = await getStockIntegrityReport({ workspaceId });

    assert.deepEqual(partDrift(report), [
      "allocatedQty:7->3",
      "currentStock:39->29",
      "inProductionQty:7->2",
      // The order's remainder is now 0, and the stored value was raised by 2 from 1.
      "onOrderQty:3->0",
      "plannedQty:13->12",
      "reservedQty:2->3"
    ]);
    assert.equal(report.partQuantities.total, 6);
    assert.ok(report.partQuantities.rows.every((row) => row.partId === part.id || row.partId === outputPartId));

    // Sorted by location name: shelf A, then shelf B.
    assert.deepEqual(
      report.locationStock.rows.map((row) => [row.locationId, row.stored, row.expected]),
      [
        [shelfA.id, "23.5", "23"],
        [shelfB.id, "2", "6"]
      ]
    );

    assert.deepEqual(report.negativeLocationBalances.rows, []);
    assert.deepEqual(
      report.unclosedReceivedOrders.rows.map((row) => [row.orderId, row.status, row.itemCount]),
      [[ordered.id, "ORDERED", 1]]
    );
    assert.equal(report.consistent, false);

    // Read-only: nothing it looked at changed.
    const after = await prisma.part.findMany({ where: { workspaceId }, orderBy: { id: "asc" } });
    assert.deepEqual(after, before);
  });

  test("a difference planted in one workspace does not appear in another's report", async () => {
    const a = await createBusyWorkspace();
    const b = await createBusyWorkspace();
    const doneItem = a.doneItem;

    // One difference of each kind the database still lets through, all in workspace A. Shelf A's
    // balance of 1 both differs from its movements and holds less than the started build
    // reserves there.
    await prisma.part.update({ where: { id: a.part.id }, data: { currentStock: { increment: 1 } } });
    await prisma.partLocationStock.update({
      where: { partId_locationId: { partId: a.part.id, locationId: a.shelfA.id } },
      data: { quantity: 1 }
    });
    await prisma.purchaseOrderItem.updateMany({ where: { purchaseOrderId: a.ordered.id }, data: { receivedQuantity: 4 } });
    await prisma.purchaseOrderItem.update({ where: { id: doneItem.id }, data: { receivedQuantity: 3 } });
    await writeAroundNumberRule("Part", Prisma.sql`UPDATE "Part" SET "avgNetCostPrimary" = 'NaN' WHERE id = ${a.part.id}`);
    const open = await prisma.buildDesignatorAssignment.findFirstOrThrow({
      where: { buildLineItem: { buildId: a.started }, assembled: false },
      orderBy: [{ unitIndex: "asc" }, { designator: "asc" }]
    });
    await prisma.buildDesignatorAssignment.update({ where: { id: open.id }, data: { sourceLocationId: null } });

    const reportA = await getStockIntegrityReport({ workspaceId: a.workspaceId });
    const reportB = await getStockIntegrityReport({ workspaceId: b.workspaceId });

    // Every section but the negative balances (the database refuses those since #381) lists A's rows.
    const aParts = new Set([a.part.id, a.outputPartId]);
    assert.equal(reportA.consistent, false);
    for (const [name, rows] of [
      ["partQuantities", reportA.partQuantities.rows],
      ["locationStock", reportA.locationStock.rows],
      ["overReservedLocations", reportA.overReservedLocations.rows],
      ["unlocatedReservations", reportA.unlocatedReservations.rows],
      ["orderItemReceipts", reportA.orderItemReceipts.rows]
    ] as const) {
      assert.ok(rows.length > 0, `${name} lists A's difference`);
      assert.ok(rows.every((row) => aParts.has(row.partId)), `${name} lists only A's parts`);
    }
    assert.deepEqual(
      reportA.unclosedReceivedOrders.rows.map((row) => row.orderId),
      [a.ordered.id]
    );
    assert.deepEqual(
      reportA.notANumber.rows.map((row) => [row.record, row.recordId, row.field]),
      [["Part", a.part.id, "avgNetCostPrimary"]]
    );
    // The ordered order's item, now said to be fully received, and the received order's item.
    const orderedItem = await prisma.purchaseOrderItem.findFirstOrThrow({ where: { purchaseOrderId: a.ordered.id } });
    assert.deepEqual(
      reportA.orderItemReceipts.rows.map((row) => [row.itemId, row.received, row.booked]),
      [
        [orderedItem.id, "4", "3"],
        [doneItem.id, "3", "2"]
      ]
    );

    // B went through the same flows and sees none of it.
    assert.equal(reportB.consistent, true);
    for (const [name, section] of Object.entries(reportB)) {
      if (name !== "consistent") {
        assert.deepEqual(section, { rows: [], total: 0 }, name);
      }
    }
  });

  test("get_stock_integrity_report: a workspace administrator gets it over MCP and REST, anyone else is refused", async () => {
    const { workspaceId, part } = await createBusyWorkspace();
    await prisma.part.update({ where: { id: part.id }, data: { onOrderQty: { increment: 3 } } });
    const owner = await prisma.workspaceMember.findFirstOrThrow({ where: { workspaceId } });

    // The owner's read-only token is enough: the report reads and never writes.
    const ownerToken = await createTestToken(owner.userId, workspaceId, { access: "read-only" });
    const rest = await getStockIntegrity(
      new Request(`${base}/inventory/stock-integrity`, { headers: bearer(ownerToken.value) })
    );
    const restBody = (await rest.json()) as StockIntegrityReport;
    assert.equal(rest.status, 200, JSON.stringify(restBody));
    assert.equal(restBody.consistent, false);
    assert.deepEqual(
      restBody.partQuantities.rows.map((row) => [row.partId, row.field, row.stored, row.expected]),
      [[part.id, "onOrderQty", "4", "1"]]
    );
    for (const name of ["notANumber", "overReservedLocations", "unlocatedReservations", "orderItemReceipts"] as const) {
      assert.deepEqual(restBody[name], { rows: [], total: 0 }, name);
    }

    const client = await connectMcp(ownerToken.value);
    try {
      const result = await client.callTool({ name: "get_stock_integrity_report", arguments: {} });
      assert.notEqual(result.isError, true, JSON.stringify(result.content));
      assert.deepEqual(result.structuredContent, restBody);
    } finally {
      await client.close();
    }

    // A member without the administrative role is refused, with every read permission.
    const reader = await prisma.user.create({
      data: { email: `integrity-reader-${uniqueSuffix()}@ohmsweetohm.local`, emailVerified: true, name: "Reader" }
    });
    const readerRole = await prisma.role.create({
      data: {
        workspaceId,
        name: "reader",
        isSystem: true,
        permissions: { create: defaultWorkspaceRoles[1].permissions.map((permissionKey) => ({ permissionKey })) }
      }
    });
    await prisma.workspaceMember.create({
      data: { userId: reader.id, workspaceId, roles: { create: { roleId: readerRole.id } } }
    });
    const readerToken = await createTestToken(reader.id, workspaceId, { access: "read-only" });
    const readerActor = await resolveTokenActor(readerToken.value);
    assert.ok(readerActor);
    const refused = await executeOperation(readerActor, getStockIntegrityReportImplementation, {});
    assert.equal(refused.ok, false);
    assert.equal(!refused.ok && refused.error.code, "workspace-requires-admin");
    const readerRest = await getStockIntegrity(
      new Request(`${base}/inventory/stock-integrity`, { headers: bearer(readerToken.value) })
    );
    assert.equal(readerRest.status, 403);

    // And so is the owner's token without workspace:read.
    const narrow = await createTestToken(owner.userId, workspaceId, {
      access: "custom",
      permissions: ["inventory:read"]
    });
    const narrowRest = await getStockIntegrity(
      new Request(`${base}/inventory/stock-integrity`, { headers: bearer(narrow.value) })
    );
    assert.equal(narrowRest.status, 403);
  });
});

describe("stock integrity report: NaN values and build reservations (#462)", () => {
  test("lists stored numbers that are not a number, by table, row and column", async () => {
    const { workspaceId, part, shelfA, ordered } = await createBusyWorkspace();
    const orderItem = await prisma.purchaseOrderItem.findFirstOrThrow({ where: { purchaseOrderId: ordered.id } });
    // Rows stored before the database refused NaN (#467): the application refuses such values
    // (#456) and the database's rules do too, so each is written with its table's rule set aside.
    await writeAroundNumberRule("Part", Prisma.sql`UPDATE "Part" SET "avgNetCostPrimary" = 'NaN' WHERE id = ${part.id}`);
    await writeAroundNumberRule(
      "PartLocationStock",
      Prisma.sql`UPDATE "PartLocationStock" SET "quantity" = 'NaN' WHERE "partId" = ${part.id} AND "locationId" = ${shelfA.id}`
    );
    await writeAroundNumberRule(
      "PurchaseOrderItem",
      Prisma.sql`UPDATE "PurchaseOrderItem" SET "unitPrice" = 'NaN' WHERE id = ${orderItem.id}`
    );

    const report = await getStockIntegrityReport({ workspaceId });

    assert.deepEqual(
      report.notANumber.rows.map((row) => [row.record, row.recordId, row.field]),
      [
        ["Part", part.id, "avgNetCostPrimary"],
        ["PartLocationStock", `${part.id}:${shelfA.id}`, "quantity"],
        ["PurchaseOrderItem", orderItem.id, "unitPrice"]
      ]
    );
    assert.equal(report.notANumber.total, 3);
    assert.equal(report.consistent, false);
  });

  test("lists a location holding less than started builds reserve there", async () => {
    const { workspaceId, part, shelfA } = await createBusyWorkspace();
    // The started build's unit 2 reserves its three designators at shelf A.
    await prisma.partLocationStock.update({
      where: { partId_locationId: { partId: part.id, locationId: shelfA.id } },
      data: { quantity: 1 }
    });

    const report = await getStockIntegrityReport({ workspaceId });

    assert.deepEqual(
      report.overReservedLocations.rows.map((row) => [row.partId, row.locationId, row.reserved, row.stored]),
      [[part.id, shelfA.id, "3", "1"]]
    );
    assert.equal(report.consistent, false);
  });

  test("lists a started build's reservation without a location", async () => {
    const { workspaceId, part, started } = await createBusyWorkspace();
    const open = await prisma.buildDesignatorAssignment.findFirstOrThrow({
      where: { buildLineItem: { buildId: started }, assembled: false },
      orderBy: [{ unitIndex: "asc" }, { designator: "asc" }]
    });
    await prisma.buildDesignatorAssignment.update({ where: { id: open.id }, data: { sourceLocationId: null } });

    const report = await getStockIntegrityReport({ workspaceId });

    assert.deepEqual(
      report.unlocatedReservations.rows.map((row) => [row.buildId, row.partId, row.reserved]),
      [[started, part.id, "1"]]
    );
    assert.deepEqual(report.overReservedLocations.rows, []);
    assert.equal(report.consistent, false);
  });

  test("the new sections are empty for a consistent workspace, and the statement count does not grow with parts", async () => {
    const { workspaceId, unitId } = await createWorkspace(uniqueSuffix());
    const maker = await prisma.organization.create({
      data: { workspaceId, name: `Maker ${uniqueSuffix()}`, normalizedName: `maker-${uniqueSuffix()}` }
    });

    // The report runs on the app's own client (its restricted role, #554), inside the transaction
    // that acts for the workspace: that client is the one counted, and each statement keeps its
    // transaction (`this`).
    const appClient = (globalThis as unknown as { prisma: typeof prisma }).prisma;
    const original = appClient.$queryRaw;
    let statements = 0;
    const counted = async () => {
      statements = 0;
      (appClient as unknown as { $queryRaw: unknown }).$queryRaw = function (
        this: typeof prisma,
        ...args: Parameters<typeof original>
      ) {
        statements += 1;
        return original.apply(this, args);
      };
      try {
        return { report: await getStockIntegrityReport({ workspaceId }), statements };
      } finally {
        (appClient as unknown as { $queryRaw: unknown }).$queryRaw = original;
      }
    };

    await prisma.part.create({ data: { workspaceId, unitId, manufacturerId: maker.id, catalogNumber: `ONE-${uniqueSuffix()}` } });
    const few = await counted();
    await prisma.part.createMany({
      data: Array.from({ length: 40 }, (_, index) => ({
        workspaceId,
        unitId,
        manufacturerId: maker.id,
        catalogNumber: `MANY-${index}-${uniqueSuffix()}`
      }))
    });
    const many = await counted();

    assert.equal(few.statements, 9);
    assert.equal(many.statements, few.statements);
    for (const { report } of [few, many]) {
      assert.deepEqual(report.notANumber.rows, []);
      assert.deepEqual(report.overReservedLocations.rows, []);
      assert.deepEqual(report.unlocatedReservations.rows, []);
      assert.equal(report.consistent, true);
    }
  });
});

describe("#468: a movement records the order item or build it came from", () => {
  test("receipts name their order item, a build's issues and output name the build, others name nothing", async () => {
    const { workspaceId, userId, part, outputPartId, shelfA, ordered, doneItem, started } =
      await createBusyWorkspace();
    // Unit 1 is received on its own; assembling unit 2, the last, receives it and completes the build.
    const received = await receiveBuildUnits({ userId, workspaceId, buildId: started, unitIndexes: [1] });
    assert.ok(received.ok, JSON.stringify(received));
    const finished = await assembleBuildUnit({ userId, workspaceId, buildId: started, unitIndex: 2 });
    assert.ok(finished.ok, JSON.stringify(finished));
    const taken = await postStockTake({
      workspaceId,
      locationId: shelfA.id,
      counts: [{ partId: part.id, countedQuantity: "1" }],
      createdByUserId: userId
    });
    assert.equal(taken.posted, true);

    const orderedItem = await prisma.purchaseOrderItem.findFirstOrThrow({ where: { purchaseOrderId: ordered.id } });
    const sources = (
      await prisma.inventoryEntry.findMany({
        where: { workspaceId },
        orderBy: [{ createdAt: "asc" }, { id: "asc" }],
        select: {
          partId: true,
          entryType: true,
          quantity: true,
          adjustmentReason: true,
          purchaseOrderItemId: true,
          buildId: true
        }
      })
    ).map((entry) => [
      entry.partId === part.id ? "part" : entry.partId === outputPartId ? "output" : "other",
      entry.entryType,
      entry.quantity.toString(),
      entry.adjustmentReason,
      entry.purchaseOrderItemId,
      entry.buildId
    ]);

    assert.deepEqual(sources, [
      // Recorded by hand: no source.
      ["part", "RECEIPT", "30", null, null, null],
      ["part", "TRANSFER", "5", null, null, null],
      ["part", "ISSUE", "1", null, null, null],
      ["part", "ADJUSTMENT", "-2", "OTHER", null, null],
      // Receiving purchase orders: the item received.
      ["part", "RECEIPT", "3", null, orderedItem.id, null],
      ["part", "RECEIPT", "2", null, doneItem.id, null],
      // Assembling the build's units, then receiving one finished unit: the build.
      ["part", "ISSUE", "1", null, null, started],
      ["part", "ISSUE", "1", null, null, started],
      ["part", "ISSUE", "1", null, null, started],
      ["output", "RECEIPT", "1", null, null, started],
      ["part", "ISSUE", "1", null, null, started],
      ["part", "ISSUE", "1", null, null, started],
      ["part", "ISSUE", "1", null, null, started],
      ["output", "RECEIPT", "1", null, null, started],
      // The stock-take: no source.
      ["part", "ADJUSTMENT", sources.at(-1)?.[2] as string, "STOCK_TAKE", null, null]
    ]);

    // The history shows the source; the API links it to the record.
    const history = await getPartInventoryHistory({ workspaceId, partId: part.id });
    const receipt = history.find((item) => item.purchaseOrder?.itemId === doneItem.id);
    assert.ok(receipt);
    assert.equal(receipt.purchaseOrder?.id, doneItem.purchaseOrderId);
    assert.equal(receipt.build, null);
    const issue = history.find((item) => item.build !== null);
    assert.deepEqual(issue?.build, { id: started, designName: "Board", revisionNumber: 1 });
    assert.equal(issue?.purchaseOrder, null);

    const owner = await prisma.workspaceMember.findFirstOrThrow({ where: { workspaceId } });
    const token = await createTestToken(owner.userId, workspaceId, { access: "read-only" });
    const actor = await resolveTokenActor(token.value);
    assert.ok(actor);
    const page = await executeOperation(actor, listInventoryEntriesImplementation, { partId: part.id, pageSize: 100 });
    assert.ok(page.ok, JSON.stringify(page));
    const linkedReceipt = page.data.items.find((item) => item.purchaseOrder?.itemId === doneItem.id);
    assert.match(linkedReceipt?.purchaseOrder?.url ?? "", /purchase-orders\?selectedOrderId=/);
    const linkedIssue = page.data.items.find((item) => item.build !== null);
    assert.match(linkedIssue?.build?.url ?? "", /builds\?selectedBuildId=/);
    const manual = page.data.items.find((item) => item.entryType === "TRANSFER");
    assert.equal(manual?.purchaseOrder, null);
    assert.equal(manual?.build, null);
  });

  test("the report lists an order item whose received quantity differs from its receipts, not one received before", async () => {
    const { workspaceId, ordered, doneItem } = await createBusyWorkspace();
    assert.deepEqual((await getStockIntegrityReport({ workspaceId })).orderItemReceipts, { rows: [], total: 0 });

    // An item received before receipts named their item: its receipt names none.
    const orderedItem = await prisma.purchaseOrderItem.findFirstOrThrow({ where: { purchaseOrderId: ordered.id } });
    await prisma.inventoryEntry.updateMany({
      where: { purchaseOrderItemId: orderedItem.id },
      data: { purchaseOrderItemId: null }
    });
    // Built directly: the received quantities drift from the receipts.
    await prisma.purchaseOrderItem.update({ where: { id: orderedItem.id }, data: { receivedQuantity: 4 } });
    await prisma.purchaseOrderItem.update({ where: { id: doneItem.id }, data: { receivedQuantity: 1 } });

    const report = await getStockIntegrityReport({ workspaceId });
    assert.deepEqual(
      report.orderItemReceipts.rows.map((row) => [row.orderId, row.itemId, row.received, row.booked]),
      [[doneItem.purchaseOrderId, doneItem.id, "1", "2"]]
    );
    assert.equal(report.orderItemReceipts.total, 1);
    assert.equal(report.consistent, false);
  });

  test("a build's output cost is read from the receipts that name the build, whatever their note", async () => {
    const { workspaceId, userId, part, outputPartId, started } = await createBusyWorkspace();
    // The consumed part gets an average cost, so the output has one.
    await prisma.part.update({ where: { id: part.id }, data: { avgNetCostPrimary: "0.5", avgGrossCostPrimary: "0.6" } });
    await prisma.partConditionCost.updateMany({
      where: { partId: part.id },
      data: { avgNetCostPrimary: "0.5", avgGrossCostPrimary: "0.6" }
    });
    // Assembling the last unit receives both units and completes the build.
    const finished = await assembleBuildUnit({ userId, workspaceId, buildId: started, unitIndex: 2 });
    assert.ok(finished.ok, JSON.stringify(finished));
    const before = await getBuildDetail({ userId, workspaceId, buildId: started });
    assert.equal(before?.state, "COMPLETED");
    assert.equal(before?.outputUnitCost, "1.50", "three designators at 0.5");

    await prisma.inventoryEntry.updateMany({
      where: { partId: outputPartId, buildId: started },
      data: { note: "renamed" }
    });
    const after = await getBuildDetail({ userId, workspaceId, buildId: started });
    assert.equal(after?.outputUnitCost, before?.outputUnitCost);

    // A receipt that does not name the build is not its output, even with the build's note.
    await prisma.inventoryEntry.updateMany({
      where: { partId: outputPartId, buildId: started },
      data: { buildId: null, note: `Build ${started} — output` }
    });
    const unnamed = await getBuildDetail({ userId, workspaceId, buildId: started });
    assert.equal(unnamed?.outputUnitCost, null);
  });
});
