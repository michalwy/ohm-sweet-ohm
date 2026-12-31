// Must come first: it installs the query-counting client the app's Prisma module then uses.
import { countQueries, queryCountingPrisma } from "./queryCounter";

import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { randomBytes } from "node:crypto";

import { prisma } from "./ownerPrisma";
import { prisma as appPrisma } from "../../src/server/db/prisma";
import { ensurePermissions } from "../../src/server/workspaces/createWorkspace";
import {
  ensureDefaultUnitsForWorkspace,
  getDefaultPartUnitId
} from "../../src/server/units/defaultUnits";
import { createDesign } from "../../src/server/designs/designs";
import { createBomLineItem } from "../../src/server/designs/bomLineItems";
import { createInventoryEntry } from "../../src/server/inventory/entryMutations";
import {
  assembleBuildUnit,
  assembleDesignator,
  cancelBuild,
  createBuild,
  startBuild
} from "../../src/server/builds/builds";

/**
 * Starting a build and assembling a unit finish whatever their size (#379). Assembly used to issue
 * one designator at a time, a few statements each, inside one transaction with a 5 s limit: a unit
 * of 600 designators failed. Asserted by counting statements, never by timing (see `testing.md`):
 * a unit with ten times the designators and ten times the parts sends the same number of
 * statements. The times are printed for the pull request only.
 */

type Board = {
  workspaceId: string;
  userId: string;
  revisionId: string;
  outputPartId: string;
  outputLocationId: string;
  sourceLocationIds: string[];
  partIds: string[];
};

/**
 * A board of `lines` BOM lines, each pinned to its own part with `designatorsPerLine` designators.
 * Each part holds `stockPerPart` at one of two source locations, so a build of it moves stock out
 * of both.
 */
async function createBoard({
  lines,
  designatorsPerLine,
  stockPerPart
}: {
  lines: number;
  designatorsPerLine: number;
  stockPerPart: number;
}): Promise<Board> {
  const suffix = randomBytes(4).toString("hex");
  await ensurePermissions();
  const { workspaceId, userId } = await prisma.$transaction(async (tx) => {
    const user = await tx.user.create({
      data: { email: `large-build-${suffix}@ohmsweetohm.local`, emailVerified: true, name: "L" }
    });
    const workspace = await tx.workspace.create({
      data: { name: `Large build ${suffix}`, slug: `large-build-${suffix}` }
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
    await tx.workspaceMemberRole.create({
      data: { workspaceMemberId: member.id, roleId: ownerRole.id }
    });
    return { workspaceId: workspace.id, userId: user.id };
  });

  await ensureDefaultUnitsForWorkspace(prisma, workspaceId);
  const unitId = (await getDefaultPartUnitId(prisma, workspaceId)) as string;
  const manufacturer = await prisma.organization.create({
    data: { workspaceId, name: "ACME", normalizedName: "acme" },
    select: { id: true }
  });
  const locationIds: string[] = [];
  for (const name of ["Drawer A", "Drawer B", "Output"]) {
    const location = await prisma.storageLocation.create({
      data: { workspaceId, name, normalizedName: name.toLowerCase() },
      select: { id: true }
    });
    locationIds.push(location.id);
  }
  const sourceLocationIds = locationIds.slice(0, 2);

  const partIds: string[] = [];
  for (let index = 0; index < lines; index += 1) {
    const part = await prisma.part.create({
      data: {
        workspaceId,
        unitId,
        manufacturerId: manufacturer.id,
        catalogNumber: `P-${String(index).padStart(4, "0")}`
      },
      select: { id: true }
    });
    partIds.push(part.id);
    await createInventoryEntry({
      workspaceId,
      partId: part.id,
      entryType: "RECEIPT",
      quantity: String(stockPerPart),
      toLocationId: sourceLocationIds[index % 2]
    });
  }

  const design = await createDesign({
    userId,
    workspaceId,
    workspaceName: `Large build ${suffix}`,
    name: "Board",
    catalogNumber: `BOARD-${suffix}`,
    unitId
  });
  assert.ok(design.ok, JSON.stringify(design));
  const revision = await prisma.designRevision.findFirstOrThrow({
    where: { workspaceId, designId: design.id },
    select: { id: true, design: { select: { outputPartId: true } } }
  });
  for (let index = 0; index < lines; index += 1) {
    const first = index * designatorsPerLine + 1;
    const line = await createBomLineItem({
      userId,
      workspaceId,
      revisionId: revision.id,
      input: {
        designators: `C${first}-C${first + designatorsPerLine - 1}`,
        pinnedPartId: partIds[index],
        matchers: []
      }
    });
    assert.ok(line.ok, JSON.stringify(line));
  }

  return {
    workspaceId,
    userId,
    revisionId: revision.id,
    outputPartId: revision.design.outputPartId,
    outputLocationId: locationIds[2],
    sourceLocationIds,
    partIds
  };
}

async function createFullyAllocatedBuild(board: Board, targetQuantity: number) {
  const created = await createBuild({
    userId: board.userId,
    workspaceId: board.workspaceId,
    designRevisionId: board.revisionId,
    targetQuantity,
    outputLocationId: board.outputLocationId
  });
  assert.ok(created.ok, JSON.stringify(created));
  return created.data.id;
}

async function timed<T>(fn: () => Promise<T>): Promise<{ result: T; queries: number; ms: number }> {
  const started = performance.now();
  const { result, queries } = await countQueries(fn);
  return { result, queries, ms: Math.round(performance.now() - started) };
}

async function partCounters(workspaceId: string, partIds: string[]) {
  const parts = await prisma.part.findMany({
    where: { workspaceId, id: { in: partIds } },
    select: { id: true, currentStock: true, reservedQty: true, allocatedQty: true }
  });
  return new Map(
    parts.map((part) => [
      part.id,
      {
        currentStock: part.currentStock.toString(),
        reservedQty: part.reservedQty.toString(),
        allocatedQty: part.allocatedQty.toString()
      }
    ])
  );
}

async function storedStock(workspaceId: string, partIds: string[]) {
  const rows = await prisma.partLocationStock.findMany({
    where: { workspaceId, partId: { in: partIds } },
    select: { partId: true, locationId: true, quantity: true }
  });
  return new Map(rows.map((row) => [`${row.partId}:${row.locationId}`, row.quantity.toString()]));
}

describe("large builds (#379)", () => {
  test("the app's Prisma client is the counting one", () => {
    assert.equal(appPrisma, queryCountingPrisma);
  });

  test("a build of 6,000 designator-units starts and a unit of 600 designators assembles, with the same results", async () => {
    // 100 parts × 6 designators = 600 designators per unit; 10 units = 6,000 designator-units.
    const board = await createBoard({ lines: 100, designatorsPerLine: 6, stockPerPart: 70 });
    const { workspaceId, userId } = board;
    const buildId = await createFullyAllocatedBuild(board, 10);

    const started = await timed(() => startBuild({ userId, workspaceId, buildId }));
    assert.deepEqual(started.result, { ok: true, data: null });
    console.log(`#379 start, 6,000 designator-units: ${started.ms} ms, ${started.queries} statements`);

    assert.equal(
      await prisma.buildDesignatorAssignment.count({ where: { workspaceId, buildLineItem: { buildId } } }),
      6000
    );
    for (const counters of (await partCounters(workspaceId, board.partIds)).values()) {
      assert.deepEqual(counters, { currentStock: "70", reservedQty: "60", allocatedQty: "0" });
    }
    const output = await prisma.part.findUniqueOrThrow({
      where: { id: board.outputPartId },
      select: { plannedQty: true, inProductionQty: true }
    });
    assert.equal(output.plannedQty.toString(), "0");
    assert.equal(output.inProductionQty.toString(), "10");

    const assembled = await timed(() => assembleBuildUnit({ userId, workspaceId, buildId, unitIndex: 1 }));
    assert.deepEqual(assembled.result, { ok: true, data: { completed: false } });
    console.log(`#379 assemble one unit, 600 designators: ${assembled.ms} ms, ${assembled.queries} statements`);

    // Every designator of unit 1 is assembled, each with its own issue of one (ADR 0024).
    const unitRows = await prisma.buildDesignatorAssignment.findMany({
      where: { workspaceId, unitIndex: 1, buildLineItem: { buildId } },
      select: { designator: true, assembled: true, assembledAt: true, partId: true, sourceLocationId: true }
    });
    assert.equal(unitRows.length, 600);
    assert.ok(unitRows.every((row) => row.assembled && row.assembledAt));
    const issues = await prisma.inventoryEntry.findMany({
      where: { workspaceId, entryType: "ISSUE" },
      select: { partId: true, quantity: true, fromLocationId: true, note: true, createdByUserId: true }
    });
    assert.equal(issues.length, 600);
    const issueNotes = new Set(issues.map((issue) => issue.note));
    for (const row of unitRows) {
      assert.ok(issueNotes.has(`Build ${buildId} — designator ${row.designator} (unit 1)`), row.designator);
    }
    assert.ok(issues.every((issue) => issue.quantity.toString() === "1" && issue.createdByUserId === userId));

    // Each part gave 6 from its own location: stock, reserved and the stored balance agree.
    const stock = await storedStock(workspaceId, board.partIds);
    const counters = await partCounters(workspaceId, board.partIds);
    board.partIds.forEach((partId, index) => {
      assert.deepEqual(counters.get(partId), { currentStock: "64", reservedQty: "54", allocatedQty: "0" });
      assert.equal(stock.get(`${partId}:${board.sourceLocationIds[index % 2]}`), "64");
      assert.equal(
        issues.filter((issue) => issue.partId === partId && issue.fromLocationId === board.sourceLocationIds[index % 2]).length,
        6
      );
    });

    // The remaining units complete the build and receive its output.
    for (let unitIndex = 2; unitIndex <= 10; unitIndex += 1) {
      const result = await assembleBuildUnit({ userId, workspaceId, buildId, unitIndex });
      assert.deepEqual(result, { ok: true, data: { completed: unitIndex === 10 } });
    }
    const build = await prisma.build.findUniqueOrThrow({ where: { id: buildId }, select: { state: true } });
    assert.equal(build.state, "COMPLETED");
    for (const counters of (await partCounters(workspaceId, board.partIds)).values()) {
      assert.deepEqual(counters, { currentStock: "10", reservedQty: "0", allocatedQty: "0" });
    }
    const outputAfter = await prisma.part.findUniqueOrThrow({
      where: { id: board.outputPartId },
      select: { currentStock: true, inProductionQty: true }
    });
    assert.equal(outputAfter.currentStock.toString(), "10");
    assert.equal(outputAfter.inProductionQty.toString(), "0");
    assert.equal(
      (await storedStock(workspaceId, [board.outputPartId])).get(`${board.outputPartId}:${board.outputLocationId}`),
      "10"
    );
    assert.equal(await prisma.inventoryEntry.count({ where: { workspaceId, entryType: "ISSUE" } }), 6000);
  });

  test("starting and assembling send as many statements for 600 designators of 100 parts as for 60 of 10", async () => {
    async function measure(lines: number) {
      const board = await createBoard({ lines, designatorsPerLine: 6, stockPerPart: 20 });
      const { workspaceId, userId } = board;
      const buildId = await createFullyAllocatedBuild(board, 2);
      const started = await countQueries(() => startBuild({ userId, workspaceId, buildId }));
      assert.ok(started.result.ok, JSON.stringify(started.result));
      const unit = await countQueries(() => assembleBuildUnit({ userId, workspaceId, buildId, unitIndex: 1 }));
      assert.deepEqual(unit.result, { ok: true, data: { completed: false } });
      const last = await countQueries(() => assembleBuildUnit({ userId, workspaceId, buildId, unitIndex: 2 }));
      assert.deepEqual(last.result, { ok: true, data: { completed: true } });
      return { start: started.queries, assembleUnit: unit.queries, assembleLastUnit: last.queries };
    }

    const small = await measure(10);
    const large = await measure(100);
    assert.deepEqual(large, small, `statements for 60 designators ${JSON.stringify(small)}, for 600 ${JSON.stringify(large)}`);
  });

  test("a build is created and started up to its largest size, and not beyond", async () => {
    // Two lines of 5,000: the most one unit may have.
    const board = await createBoard({ lines: 2, designatorsPerLine: 5_000, stockPerPart: 5 });
    const { workspaceId, userId, revisionId } = board;
    const create = (targetQuantity: number) =>
      createBuild({
        userId,
        workspaceId,
        designRevisionId: revisionId,
        targetQuantity,
        outputLocationId: board.outputLocationId
      });

    assert.deepEqual(await create(6), { ok: false, error: "build-too-large" });
    assert.equal(await prisma.build.count({ where: { workspaceId } }), 0);

    const buildId = await createFullyAllocatedBuild(board, 5);
    const start = () => startBuild({ userId, workspaceId, buildId });
    assert.deepEqual(await start(), { ok: false, error: "build-not-fully-allocated" });

    // A larger one, from before there was a limit, stays as it is.
    await prisma.build.update({ where: { id: buildId }, data: { targetQuantity: 6 } });
    assert.deepEqual(await start(), { ok: false, error: "build-too-large" });
    const { state } = await prisma.build.findUniqueOrThrow({ where: { id: buildId }, select: { state: true } });
    assert.equal(state, "ALLOCATING");

    const line = await createBomLineItem({ userId, workspaceId, revisionId, input: { designators: "R1", matchers: [] } });
    assert.ok(line.ok, JSON.stringify(line));
    assert.deepEqual(await create(1), { ok: false, error: "build-too-large" });
  });

  test("assembling one designator still issues one from its own location", async () => {
    const board = await createBoard({ lines: 2, designatorsPerLine: 2, stockPerPart: 5 });
    const { workspaceId, userId } = board;
    const buildId = await createFullyAllocatedBuild(board, 1);
    assert.ok((await startBuild({ userId, workspaceId, buildId })).ok);

    const row = await prisma.buildDesignatorAssignment.findFirstOrThrow({
      where: { workspaceId, designator: "C1", buildLineItem: { buildId } },
      select: { id: true }
    });
    assert.deepEqual(await assembleDesignator({ userId, workspaceId, assignmentId: row.id }), {
      ok: true,
      data: { completed: false }
    });
    assert.deepEqual(await assembleDesignator({ userId, workspaceId, assignmentId: row.id }), {
      ok: false,
      error: "designator-already-assembled"
    });
    assert.deepEqual((await partCounters(workspaceId, [board.partIds[0]])).get(board.partIds[0]), {
      currentStock: "4",
      reservedQty: "1",
      allocatedQty: "0"
    });
    assert.equal(
      (await storedStock(workspaceId, [board.partIds[0]])).get(`${board.partIds[0]}:${board.sourceLocationIds[0]}`),
      "4"
    );
  });

  test("a database failure inside a build action returns a fixed code and no internal text", async () => {
    const board = await createBoard({ lines: 2, designatorsPerLine: 2, stockPerPart: 5 });
    const { workspaceId, userId } = board;
    const buildId = await createFullyAllocatedBuild(board, 1);

    // A trigger that fails every write of this workspace's assignments and movements with a
    // message that must not reach the caller. Scoped to this workspace, so parallel test files
    // are unaffected; dropped at the end.
    const secret = "internal detail /src/server/builds/builds.ts";
    const name = `fail_${workspaceId.replace(/[^a-z0-9]/gi, "")}`;
    await prisma.$executeRawUnsafe(`
      CREATE FUNCTION ${name}() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN RAISE EXCEPTION '${secret}'; END $$`);
    try {
      for (const table of ["BuildDesignatorAssignment", "InventoryEntry"]) {
        await prisma.$executeRawUnsafe(`
          CREATE TRIGGER ${name} BEFORE INSERT OR UPDATE ON "${table}" FOR EACH ROW
          WHEN (NEW."workspaceId" = '${workspaceId}') EXECUTE FUNCTION ${name}()`);
      }

      const originalError = console.error;
      const logged: unknown[][] = [];
      console.error = (...args: unknown[]) => logged.push(args);
      let start;
      try {
        start = await startBuild({ userId, workspaceId, buildId });
      } finally {
        console.error = originalError;
      }
      assert.deepEqual(start, { ok: false, error: "start-failed" });
      // The detail is logged on the server instead.
      assert.ok(logged.some((args) => String(args.map(String)).includes(secret)), "the failure is logged");

      await prisma.$executeRawUnsafe(`DROP TRIGGER ${name} ON "BuildDesignatorAssignment"`);
      assert.deepEqual(await startBuild({ userId, workspaceId, buildId }), { ok: true, data: null });

      console.error = () => {};
      try {
        assert.deepEqual(await assembleBuildUnit({ userId, workspaceId, buildId, unitIndex: 1 }), {
          ok: false,
          error: "assemble-failed"
        });
        const row = await prisma.buildDesignatorAssignment.findFirstOrThrow({
          where: { workspaceId, buildLineItem: { buildId } },
          select: { id: true }
        });
        assert.deepEqual(await assembleDesignator({ userId, workspaceId, assignmentId: row.id }), {
          ok: false,
          error: "assemble-failed"
        });
      } finally {
        console.error = originalError;
      }
      // Nothing was assembled; the build can still be cancelled.
      assert.equal(
        await prisma.buildDesignatorAssignment.count({ where: { workspaceId, assembled: true } }),
        0
      );
      assert.deepEqual(await cancelBuild({ userId, workspaceId, buildId }), { ok: true, data: null });
    } finally {
      await prisma.$executeRawUnsafe(`DROP TRIGGER IF EXISTS ${name} ON "BuildDesignatorAssignment"`);
      await prisma.$executeRawUnsafe(`DROP TRIGGER IF EXISTS ${name} ON "InventoryEntry"`);
      await prisma.$executeRawUnsafe(`DROP FUNCTION IF EXISTS ${name}()`);
    }
  });
});
