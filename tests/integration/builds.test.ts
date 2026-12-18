import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { randomBytes } from "node:crypto";

import { Prisma } from "../../src/generated/prisma/client";
import { prisma } from "../../src/server/db/prisma";
import { getStockIntegrityReport } from "../../src/server/inventory/stockIntegrity";
import { ensurePermissions } from "../../src/server/workspaces/createWorkspace";
import {
  ensureDefaultUnitsForWorkspace,
  getDefaultPartUnitId
} from "../../src/server/units/defaultUnits";
import { createDesign } from "../../src/server/designs/designs";
import { createBomLineItem } from "../../src/server/designs/bomLineItems";
import { createPartCategory } from "../../src/server/parts/categories";
import {
  createInventoryEntry,
  getPartInventoryHistory,
  getPartLocationAvailableBalances,
  getPartLocationBalances
} from "../../src/server/inventory/entryMutations";
import { resolveMemberActor } from "../../src/server/access-control/actor";
import { executeOperation } from "../../src/server/api/execute";
import {
  closeBuildImplementation,
  getBuildImplementation,
  reassignBuildDesignatorImplementation,
  receiveBuildUnitsImplementation
} from "../../src/server/builds/buildApi";
import { deleteStorageLocation } from "../../src/server/inventory/locationMutations";
import {
  assembleBuildUnit,
  assembleDesignator,
  cancelBuild,
  closeBuild,
  createBuild,
  deleteBuild,
  getBuildDetail,
  reassignDesignatorAssignment,
  receiveBuildUnits,
  setBuildAllocations,
  setBuildLineAllocations,
  startBuild
} from "../../src/server/builds/builds";

function uniqueSuffix() {
  return randomBytes(4).toString("hex");
}

type Scenario = {
  workspaceId: string;
  userId: string;
  revisionId: string;
  buildLinePartId: string;
  outputPartId: string;
  sourceLocationId: string;
  secondLocationId: string;
  outputLocationId: string;
};

async function createWorkspaceWithOwner(suffix: string) {
  await ensurePermissions();
  const { workspaceId, userId } = await prisma.$transaction(async (tx) => {
    const user = await tx.user.create({
      data: {
        email: `builds-${suffix}@ohmsweetohm.local`,
        emailVerified: true,
        name: "Builds User"
      }
    });
    const workspace = await tx.workspace.create({
      data: { name: `Builds Workspace ${suffix}`, slug: `builds-${suffix}` }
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
  const unitId = await getDefaultPartUnitId(prisma, workspaceId);
  assert.ok(unitId, "default unit must exist");
  return { workspaceId, userId, unitId: unitId as string };
}

async function createLocation(workspaceId: string, name: string, normalized: string) {
  return prisma.storageLocation.create({
    data: { workspaceId, name, normalizedName: normalized, isAssignable: true },
    select: { id: true }
  });
}

async function receive(
  workspaceId: string,
  partId: string,
  quantity: string,
  toLocationId: string
) {
  if (quantity === "0") return;
  await createInventoryEntry({
    workspaceId,
    partId,
    entryType: "RECEIPT",
    quantity,
    toLocationId
  });
}

/**
 * Build a workspace with one component part, two locations, an output design + revision, and a
 * BOM line pinned to the component with designators R1-R3. `stockAtSource` parts are received into
 * the source location (default 6).
 */
async function createScenario(
  suffix: string,
  options: { stockAtSource?: string; stockAtSecond?: string } = {}
): Promise<Scenario> {
  const { workspaceId, userId, unitId } = await createWorkspaceWithOwner(suffix);

  const manufacturer = await prisma.organization.create({
    data: {
      workspaceId,
      name: `Builds Manufacturer ${suffix}`,
      normalizedName: `builds-manufacturer-${suffix}`
    },
    select: { id: true }
  });

  const componentPart = await prisma.part.create({
    data: { workspaceId, unitId, manufacturerId: manufacturer.id, catalogNumber: `RES-${suffix}` },
    select: { id: true }
  });

  const sourceLocation = await createLocation(workspaceId, `Source ${suffix}`, `source-${suffix}`);
  const secondLocation = await createLocation(workspaceId, `Second ${suffix}`, `second-${suffix}`);
  const outputLocation = await createLocation(workspaceId, `Output ${suffix}`, `output-${suffix}`);

  await receive(workspaceId, componentPart.id, options.stockAtSource ?? "6", sourceLocation.id);
  if (options.stockAtSecond) {
    await receive(workspaceId, componentPart.id, options.stockAtSecond, secondLocation.id);
  }

  const { revisionId, outputPartId } = await createDesignWithLine(
    suffix,
    workspaceId,
    userId,
    unitId,
    { designators: "R1, R2, R3", pinnedPartId: componentPart.id, matchers: [] }
  );

  return {
    workspaceId,
    userId,
    revisionId,
    buildLinePartId: componentPart.id,
    outputPartId,
    sourceLocationId: sourceLocation.id,
    secondLocationId: secondLocation.id,
    outputLocationId: outputLocation.id
  };
}

type SplitScenario = {
  workspaceId: string;
  userId: string;
  revisionId: string;
  partAId: string;
  partBId: string;
  outsiderPartId: string;
  locationAId: string;
  locationBId: string;
  outputPartId: string;
  outputLocationId: string;
};

/**
 * Build a workspace with a category holding two matching parts (A, B), one non-matching outsider
 * part, per-part locations, and an unpinned category-based BOM line. This drives split allocation
 * across multiple parts and assembly-time reassignment.
 */
async function createSplitScenario(
  suffix: string,
  options: {
    designators?: string;
    secondLineDesignators?: string;
    stockA?: string;
    stockB?: string;
  } = {}
): Promise<SplitScenario> {
  const { workspaceId, userId, unitId } = await createWorkspaceWithOwner(suffix);

  const manufacturer = await prisma.organization.create({
    data: {
      workspaceId,
      name: `Split Manufacturer ${suffix}`,
      normalizedName: `split-manufacturer-${suffix}`
    },
    select: { id: true }
  });

  const category = await createPartCategory({
    workspaceId,
    parentId: null,
    name: `Resistors ${suffix}`,
    isAssignable: true
  });

  const partA = await prisma.part.create({
    data: {
      workspaceId,
      unitId,
      manufacturerId: manufacturer.id,
      catalogNumber: `A-${suffix}`,
      primaryCategoryId: category.id
    },
    select: { id: true }
  });
  const partB = await prisma.part.create({
    data: {
      workspaceId,
      unitId,
      manufacturerId: manufacturer.id,
      catalogNumber: `B-${suffix}`,
      primaryCategoryId: category.id
    },
    select: { id: true }
  });
  // A part outside the category never satisfies the line spec.
  const outsider = await prisma.part.create({
    data: { workspaceId, unitId, manufacturerId: manufacturer.id, catalogNumber: `Z-${suffix}` },
    select: { id: true }
  });

  const locationA = await createLocation(workspaceId, `Drawer A ${suffix}`, `drawer-a-${suffix}`);
  const locationB = await createLocation(workspaceId, `Drawer B ${suffix}`, `drawer-b-${suffix}`);
  const outputLocation = await createLocation(workspaceId, `Output ${suffix}`, `output-${suffix}`);

  await receive(workspaceId, partA.id, options.stockA ?? "10", locationA.id);
  await receive(workspaceId, partB.id, options.stockB ?? "10", locationB.id);

  const { revisionId, outputPartId } = await createDesignWithLine(
    suffix,
    workspaceId,
    userId,
    unitId,
    { designators: options.designators ?? "R1, R2, R3", categoryId: category.id, matchers: [] }
  );

  if (options.secondLineDesignators) {
    const second = await createBomLineItem({
      userId,
      workspaceId,
      revisionId,
      input: { designators: options.secondLineDesignators, categoryId: category.id, matchers: [] }
    });
    assert.ok(second.ok, JSON.stringify(second));
  }

  return {
    workspaceId,
    userId,
    revisionId,
    partAId: partA.id,
    partBId: partB.id,
    outsiderPartId: outsider.id,
    locationAId: locationA.id,
    locationBId: locationB.id,
    outputPartId,
    outputLocationId: outputLocation.id
  };
}

async function createDesignWithLine(
  suffix: string,
  workspaceId: string,
  userId: string,
  unitId: string,
  line: { designators: string; pinnedPartId?: string; categoryId?: string; matchers: [] }
) {
  const design = await createDesign({
    userId,
    workspaceId,
    workspaceName: `Builds Workspace ${suffix}`,
    name: "Board",
    catalogNumber: `BOARD-${suffix}`,
    unitId
  });
  assert.ok(design.ok, JSON.stringify(design));

  const revision = await prisma.designRevision.findFirstOrThrow({
    where: { workspaceId, designId: design.id },
    select: { id: true }
  });
  const designRow = await prisma.design.findUniqueOrThrow({
    where: { id: design.id },
    select: { outputPartId: true }
  });

  const created = await createBomLineItem({
    userId,
    workspaceId,
    revisionId: revision.id,
    input: {
      designators: line.designators,
      pinnedPartId: line.pinnedPartId ?? null,
      categoryId: line.categoryId ?? null,
      matchers: line.matchers
    }
  });
  assert.ok(created.ok, JSON.stringify(created));

  return { revisionId: revision.id, outputPartId: designRow.outputPartId };
}

async function partStock(workspaceId: string, partId: string) {
  const part = await prisma.part.findFirstOrThrow({
    where: { id: partId, workspaceId },
    select: {
      currentStock: true,
      reservedQty: true,
      allocatedQty: true,
      inProductionQty: true,
      plannedQty: true
    }
  });
  return {
    currentStock: part.currentStock.toString(),
    reservedQty: part.reservedQty.toString(),
    allocatedQty: part.allocatedQty.toString(),
    inProductionQty: part.inProductionQty.toString(),
    plannedQty: part.plannedQty.toString()
  };
}

async function firstLineId(buildId: string) {
  const line = await prisma.buildLineItem.findFirstOrThrow({
    where: { buildId },
    select: { id: true, designatorCount: true }
  });
  return line;
}

async function createBuildFor(
  scenario: { userId: string; workspaceId: string; revisionId: string; outputLocationId: string },
  targetQuantity: number
) {
  const build = await createBuild({
    userId: scenario.userId,
    workspaceId: scenario.workspaceId,
    designRevisionId: scenario.revisionId,
    targetQuantity,
    outputLocationId: scenario.outputLocationId
  });
  assert.ok(build.ok, JSON.stringify(build));
  return build.data.id;
}

async function setAllocations(
  scenario: { userId: string; workspaceId: string },
  buildLineItemId: string,
  entries: { partId: string; sourceLocationId: string | null; quantity: number }[]
) {
  const result = await setBuildLineAllocations({
    userId: scenario.userId,
    workspaceId: scenario.workspaceId,
    buildLineItemId,
    entries
  });
  assert.ok(result.ok, JSON.stringify(result));
}

/** Single-part build allocated fully at the source location. */
async function createAndAllocateBuild(scenario: Scenario, targetQuantity = 2) {
  const buildId = await createBuildFor(scenario, targetQuantity);
  const line = await firstLineId(buildId);
  await setAllocations(scenario, line.id, [
    {
      partId: scenario.buildLinePartId,
      sourceLocationId: scenario.sourceLocationId,
      quantity: line.designatorCount * targetQuantity
    }
  ]);
  return { buildId, lineId: line.id };
}

describe("build flow", () => {
  test("createBuild snapshots one line and pre-fills its allocation", async () => {
    const scenario = await createScenario(uniqueSuffix());
    const buildId = await createBuildFor(scenario, 2);

    const lines = await prisma.buildLineItem.findMany({
      where: { buildId },
      select: {
        designatorCount: true,
        assignments: { select: { id: true } },
        allocations: { select: { partId: true, sourceLocationId: true, quantity: true } }
      }
    });
    assert.equal(lines.length, 1);
    assert.equal(lines[0]?.designatorCount, 3);
    // Designator assignment rows are only created at start (distribution), not at creation.
    assert.equal(lines[0]?.assignments.length, 0);
    // The pinned part is greedily pre-filled from its stocked location for the full requirement.
    assert.equal(lines[0]?.allocations.length, 1);
    assert.equal(lines[0]?.allocations[0]?.partId, scenario.buildLinePartId);
    assert.equal(lines[0]?.allocations[0]?.sourceLocationId, scenario.sourceLocationId);
    assert.equal(lines[0]?.allocations[0]?.quantity.toNumber(), 6);
  });

  test("createBuild pre-fill caps a pinned line's entry to what's actually at the best location, splitting across a second location instead of over-suggesting", async () => {
    const scenario = await createScenario(uniqueSuffix(), { stockAtSource: "11", stockAtSecond: "10" });
    const buildId = await createBuildFor(scenario, 4); // 3 designators × 4 = 12 required

    const line = await prisma.buildLineItem.findFirstOrThrow({
      where: { buildId },
      select: { allocations: { select: { sourceLocationId: true, quantity: true } } }
    });
    // Must never suggest more than a location physically holds (the bug: 12 all from a
    // location with only 11), and must cover the requirement by splitting across both locations.
    for (const allocation of line.allocations) {
      assert.ok(allocation.quantity.lessThanOrEqualTo(11), "no single entry may exceed its location's balance");
    }
    assert.equal(
      line.allocations.reduce((sum, a) => sum + a.quantity.toNumber(), 0),
      12
    );
    const bySourceLocation = new Map(line.allocations.map((a) => [a.sourceLocationId, a.quantity.toNumber()]));
    assert.equal(bySourceLocation.get(scenario.sourceLocationId), 11);
    assert.equal(bySourceLocation.get(scenario.secondLocationId), 1);
  });

  test("createBuild pre-fill falls back to incoming stock for a pinned line when on-hand stock is insufficient (issue #185)", async () => {
    const scenario = await createScenario(uniqueSuffix(), { stockAtSource: "11" });
    await prisma.part.update({
      where: { id: scenario.buildLinePartId },
      data: { onOrderQty: 5 }
    });
    const buildId = await createBuildFor(scenario, 4); // 3 designators × 4 = 12 required

    const line = await prisma.buildLineItem.findFirstOrThrow({
      where: { buildId },
      select: { allocations: { select: { sourceLocationId: true, quantity: true } } }
    });
    assert.equal(line.allocations.length, 2);
    const onHand = line.allocations.find((a) => a.sourceLocationId === scenario.sourceLocationId);
    const incoming = line.allocations.find((a) => a.sourceLocationId === null);
    assert.equal(onHand?.quantity.toNumber(), 11, "on-hand entry capped to the location's actual balance");
    assert.equal(incoming?.quantity.toNumber(), 1, "the remaining unit falls back to incoming stock");
    assert.equal(
      (await partStock(scenario.workspaceId, scenario.buildLinePartId)).allocatedQty,
      "12",
      "both the on-hand and incoming-backed portions count toward the live allocatedQty"
    );
  });

  test("createBuild rejects a missing output location", async () => {
    const scenario = await createScenario(uniqueSuffix());
    const build = await createBuild({
      userId: scenario.userId,
      workspaceId: scenario.workspaceId,
      designRevisionId: scenario.revisionId,
      targetQuantity: 2,
      outputLocationId: null
    });
    assert.equal(build.ok, false);
    assert.equal((build as { ok: false; error: string }).error, "output-location-required");
  });

  test("allocate → start reserves stock; assemble consumes and completes", async () => {
    const scenario = await createScenario(uniqueSuffix(), { stockAtSource: "6" });
    const { buildId } = await createAndAllocateBuild(scenario, 2);

    // Allocation is live from the moment entries are saved (ADR 0025) — no separate "allocate" step.
    assert.equal((await partStock(scenario.workspaceId, scenario.buildLinePartId)).allocatedQty, "6");

    const started = await startBuild({
      userId: scenario.userId,
      workspaceId: scenario.workspaceId,
      buildId
    });
    assert.ok(started.ok, JSON.stringify(started));

    let component = await partStock(scenario.workspaceId, scenario.buildLinePartId);
    assert.equal(component.reservedQty, "6", "reservation applied");
    assert.equal(component.allocatedQty, "0", "allocation converted to reservation");
    assert.equal(component.currentStock, "6", "stock not yet consumed");

    const assignments = await prisma.buildDesignatorAssignment.findMany({
      where: { buildLineItem: { buildId } },
      orderBy: [{ designator: "asc" }, { unitIndex: "asc" }],
      select: { id: true, partId: true, designator: true, unitIndex: true }
    });
    // 3 designators × targetQuantity 2 = 6 (designator, unit) rows.
    assert.equal(assignments.length, 6);
    assert.ok(assignments.every((a) => a.partId === scenario.buildLinePartId));

    // Partially assemble the first designator: unit 1 of its 2 units.
    const partial = await assembleDesignator({
      userId: scenario.userId,
      workspaceId: scenario.workspaceId,
      assignmentId: assignments[0]!.id
    });
    assert.ok(partial.ok, JSON.stringify(partial));
    assert.equal(partial.data.completed, false);

    component = await partStock(scenario.workspaceId, scenario.buildLinePartId);
    assert.equal(component.currentStock, "5", "only one unit consumed");
    assert.equal(component.reservedQty, "5");
    assert.equal(
      (await prisma.build.findFirstOrThrow({ where: { id: buildId }, select: { state: true } })).state,
      "IN_PROGRESS"
    );

    // Assemble unit 2 of the first designator, then both units of the remaining two designators.
    for (const assignment of assignments.slice(1, 5)) {
      await assembleDesignator({
        userId: scenario.userId,
        workspaceId: scenario.workspaceId,
        assignmentId: assignment.id
      });
    }
    const third = await assembleDesignator({
      userId: scenario.userId,
      workspaceId: scenario.workspaceId,
      assignmentId: assignments[5]!.id
    });
    assert.ok(third.ok, JSON.stringify(third));
    assert.equal(third.data.completed, true);

    component = await partStock(scenario.workspaceId, scenario.buildLinePartId);
    assert.equal(component.currentStock, "0", "all component stock consumed");
    assert.equal(component.reservedQty, "0", "all reservation released");

    const build = await prisma.build.findFirstOrThrow({
      where: { id: buildId },
      select: { state: true, completedAt: true }
    });
    assert.equal(build.state, "COMPLETED");
    assert.ok(build.completedAt);

    const output = await prisma.part.findFirstOrThrow({
      where: { id: scenario.outputPartId },
      select: { currentStock: true }
    });
    assert.equal(output.currentStock.toString(), "2", "output part received targetQuantity");
  });

  test("split allocation across two parts reserves and assembles each part", async () => {
    const scenario = await createSplitScenario(uniqueSuffix(), { stockA: "10", stockB: "10" });
    const buildId = await createBuildFor(scenario, 2); // R1-R3 × 2 = 6 units
    const line = await firstLineId(buildId);

    // 4 from part A, 2 from part B.
    await setAllocations(scenario, line.id, [
      { partId: scenario.partAId, sourceLocationId: scenario.locationAId, quantity: 4 },
      { partId: scenario.partBId, sourceLocationId: scenario.locationBId, quantity: 2 }
    ]);

    assert.equal((await partStock(scenario.workspaceId, scenario.partAId)).allocatedQty, "4");
    assert.equal((await partStock(scenario.workspaceId, scenario.partBId)).allocatedQty, "2");

    const started = await startBuild({ userId: scenario.userId, workspaceId: scenario.workspaceId, buildId });
    assert.ok(started.ok, JSON.stringify(started));
    assert.equal((await partStock(scenario.workspaceId, scenario.partAId)).reservedQty, "4");
    assert.equal((await partStock(scenario.workspaceId, scenario.partBId)).reservedQty, "2");

    const assignments = await prisma.buildDesignatorAssignment.findMany({
      where: { buildLineItem: { buildId } },
      orderBy: [{ designator: "asc" }, { unitIndex: "asc" }],
      select: { id: true, designator: true, partId: true, unitIndex: true }
    });
    // R1, R2 -> part A (2 units each); R3 -> part B (2 units). One row per (designator, unit).
    assert.equal(assignments.length, 6);
    const partAUnits = assignments.filter((a) => a.partId === scenario.partAId).length;
    const partBUnits = assignments.filter((a) => a.partId === scenario.partBId).length;
    assert.equal(partAUnits, 4);
    assert.equal(partBUnits, 2);

    // Assemble everything and confirm each part is consumed from its own stock.
    for (const assignment of assignments) {
      const result = await assembleDesignator({
        userId: scenario.userId,
        workspaceId: scenario.workspaceId,
        assignmentId: assignment.id
      });
      assert.ok(result.ok, JSON.stringify(result));
    }

    assert.equal((await partStock(scenario.workspaceId, scenario.partAId)).currentStock, "6");
    assert.equal((await partStock(scenario.workspaceId, scenario.partBId)).currentStock, "8");
    assert.equal(
      (await prisma.build.findFirstOrThrow({ where: { id: buildId }, select: { state: true } })).state,
      "COMPLETED"
    );
    assert.equal(
      (await prisma.part.findFirstOrThrow({ where: { id: scenario.outputPartId }, select: { currentStock: true } }))
        .currentStock.toString(),
      "2"
    );
  });

  test("assembleBuildUnit assembles every designator for one unit and completes only when all units are done", async () => {
    const scenario = await createScenario(uniqueSuffix(), { stockAtSource: "6" });
    const { buildId } = await createAndAllocateBuild(scenario, 2); // 3 designators × 2 units

    await startBuild({ userId: scenario.userId, workspaceId: scenario.workspaceId, buildId });

    const unit1 = await assembleBuildUnit({
      userId: scenario.userId,
      workspaceId: scenario.workspaceId,
      buildId,
      unitIndex: 1
    });
    assert.ok(unit1.ok, JSON.stringify(unit1));
    assert.equal(unit1.data.completed, false);

    const rowsAfterUnit1 = await prisma.buildDesignatorAssignment.findMany({
      where: { buildLineItem: { buildId } },
      select: { unitIndex: true, assembled: true }
    });
    assert.ok(rowsAfterUnit1.filter((r) => r.unitIndex === 1).every((r) => r.assembled));
    assert.ok(rowsAfterUnit1.filter((r) => r.unitIndex === 2).every((r) => !r.assembled));

    const partial = await partStock(scenario.workspaceId, scenario.buildLinePartId);
    assert.equal(partial.currentStock, "3", "one whole unit (3 designators) consumed");
    assert.equal(
      (await prisma.build.findFirstOrThrow({ where: { id: buildId }, select: { state: true } })).state,
      "IN_PROGRESS"
    );

    // Re-assembling an already-complete unit is rejected.
    const again = await assembleBuildUnit({
      userId: scenario.userId,
      workspaceId: scenario.workspaceId,
      buildId,
      unitIndex: 1
    });
    assert.equal(again.ok, false);
    if (!again.ok) assert.equal(again.error, "unit-already-assembled");

    const unit2 = await assembleBuildUnit({
      userId: scenario.userId,
      workspaceId: scenario.workspaceId,
      buildId,
      unitIndex: 2
    });
    assert.ok(unit2.ok, JSON.stringify(unit2));
    assert.equal(unit2.data.completed, true);

    const build = await prisma.build.findFirstOrThrow({
      where: { id: buildId },
      select: { state: true }
    });
    assert.equal(build.state, "COMPLETED");
  });

  test("per-unit split assigns mixed parts to a single designator", async () => {
    // 2 designators × build qty 5 = 10 units; 7 from A + 3 from B splits R2 across both.
    const scenario = await createSplitScenario(uniqueSuffix(), {
      designators: "R1, R2",
      stockA: "10",
      stockB: "10"
    });
    const buildId = await createBuildFor(scenario, 5);
    const line = await firstLineId(buildId);

    await setAllocations(scenario, line.id, [
      { partId: scenario.partAId, sourceLocationId: scenario.locationAId, quantity: 7 },
      { partId: scenario.partBId, sourceLocationId: scenario.locationBId, quantity: 3 }
    ]);
    const started = await startBuild({ userId: scenario.userId, workspaceId: scenario.workspaceId, buildId });
    assert.ok(started.ok, JSON.stringify(started));

    const r2Rows = await prisma.buildDesignatorAssignment.findMany({
      where: { buildLineItem: { buildId }, designator: "R2" },
      orderBy: { unitIndex: "asc" },
      select: { partId: true, unitIndex: true }
    });
    // R1 takes 5 of A, so R2 is 2×A + 3×B — 5 (designator, unit) rows split across two parts.
    assert.equal(r2Rows.length, 5);
    const r2ByPart = new Map<string, number>();
    for (const row of r2Rows) {
      r2ByPart.set(row.partId as string, (r2ByPart.get(row.partId as string) ?? 0) + 1);
    }
    assert.equal(r2ByPart.get(scenario.partAId), 2);
    assert.equal(r2ByPart.get(scenario.partBId), 3);

    assert.equal((await partStock(scenario.workspaceId, scenario.partAId)).reservedQty, "7");
    assert.equal((await partStock(scenario.workspaceId, scenario.partBId)).reservedQty, "3");
  });

  test("reassign moves a designator to another matching part and rejects invalid targets", async () => {
    const scenario = await createSplitScenario(uniqueSuffix(), {
      designators: "R1, R2, R3",
      stockA: "10",
      stockB: "10"
    });
    const buildId = await createBuildFor(scenario, 1); // 3 units
    const line = await firstLineId(buildId);
    await setAllocations(scenario, line.id, [
      { partId: scenario.partAId, sourceLocationId: scenario.locationAId, quantity: 3 }
    ]);
    await startBuild({ userId: scenario.userId, workspaceId: scenario.workspaceId, buildId });

    assert.equal((await partStock(scenario.workspaceId, scenario.partAId)).reservedQty, "3");

    const rows = await prisma.buildDesignatorAssignment.findMany({
      where: { buildLineItem: { buildId } },
      orderBy: { designator: "asc" },
      select: { id: true }
    });

    // Reject a non-matching part.
    const badPart = await reassignDesignatorAssignment({
      userId: scenario.userId,
      workspaceId: scenario.workspaceId,
      assignmentId: rows[0]!.id,
      partId: scenario.outsiderPartId,
      sourceLocationId: scenario.locationAId
    });
    assert.equal(badPart.ok, false);
    if (!badPart.ok) assert.equal(badPart.error, "part-does-not-match-spec");

    // Move R1 from part A to part B.
    const moved = await reassignDesignatorAssignment({
      userId: scenario.userId,
      workspaceId: scenario.workspaceId,
      assignmentId: rows[0]!.id,
      partId: scenario.partBId,
      sourceLocationId: scenario.locationBId
    });
    assert.ok(moved.ok, JSON.stringify(moved));
    assert.equal((await partStock(scenario.workspaceId, scenario.partAId)).reservedQty, "2");
    assert.equal((await partStock(scenario.workspaceId, scenario.partBId)).reservedQty, "1");

    // An already-assembled row can no longer be reassigned.
    await assembleDesignator({
      userId: scenario.userId,
      workspaceId: scenario.workspaceId,
      assignmentId: rows[1]!.id
    });
    const tooLate = await reassignDesignatorAssignment({
      userId: scenario.userId,
      workspaceId: scenario.workspaceId,
      assignmentId: rows[1]!.id,
      partId: scenario.partBId,
      sourceLocationId: scenario.locationBId
    });
    assert.equal(tooLate.ok, false);
    if (!tooLate.ok) assert.equal(tooLate.error, "designator-already-assembled");
  });

  test("setBuildLineAllocations rejects allocating more than available stock", async () => {
    const scenario = await createSplitScenario(uniqueSuffix(), { stockA: "3", stockB: "3" });
    const buildId = await createBuildFor(scenario, 2); // R1-R3 × 2 = 6 units
    const line = await firstLineId(buildId);

    // Over part A's available (3).
    const overPart = await setBuildLineAllocations({
      userId: scenario.userId,
      workspaceId: scenario.workspaceId,
      buildLineItemId: line.id,
      entries: [{ partId: scenario.partAId, sourceLocationId: scenario.locationAId, quantity: 6 }]
    });
    assert.equal(overPart.ok, false);
    if (!overPart.ok) assert.equal(overPart.error, "insufficient-available-stock");

    // Give part A enough overall (6) but keep only 3 at location A; allocating 6 there overdraws
    // the location even though the part-level total would cover it.
    await createInventoryEntry({
      workspaceId: scenario.workspaceId,
      partId: scenario.partAId,
      entryType: "RECEIPT",
      quantity: "3",
      toLocationId: scenario.locationBId
    });
    const overLocation = await setBuildLineAllocations({
      userId: scenario.userId,
      workspaceId: scenario.workspaceId,
      buildLineItemId: line.id,
      entries: [{ partId: scenario.partAId, sourceLocationId: scenario.locationAId, quantity: 6 }]
    });
    assert.equal(overLocation.ok, false);
    if (!overLocation.ok) assert.equal(overLocation.error, "insufficient-location-stock");

    // Within stock: 3 from A (location A) + 3 from A (location B).
    const ok = await setBuildLineAllocations({
      userId: scenario.userId,
      workspaceId: scenario.workspaceId,
      buildLineItemId: line.id,
      entries: [
        { partId: scenario.partAId, sourceLocationId: scenario.locationAId, quantity: 3 },
        { partId: scenario.partAId, sourceLocationId: scenario.locationBId, quantity: 3 }
      ]
    });
    assert.ok(ok.ok, JSON.stringify(ok));
  });

  test("setBuildLineAllocations allows a location-less entry backed by incoming stock (issue #185)", async () => {
    const scenario = await createScenario(uniqueSuffix(), { stockAtSource: "2" });
    const buildId = await createBuildFor(scenario, 2); // R1-R3 × 2 = 6 units
    const line = await firstLineId(buildId);

    // Only 2 on hand; the remaining 4 must come from incoming stock (onOrderQty + inProductionQty).
    await prisma.part.update({
      where: { id: scenario.buildLinePartId },
      data: { onOrderQty: 1, inProductionQty: 3 }
    });

    const overIncoming = await setBuildLineAllocations({
      userId: scenario.userId,
      workspaceId: scenario.workspaceId,
      buildLineItemId: line.id,
      entries: [
        { partId: scenario.buildLinePartId, sourceLocationId: scenario.sourceLocationId, quantity: 2 },
        { partId: scenario.buildLinePartId, sourceLocationId: null, quantity: 5 }
      ]
    });
    assert.equal(overIncoming.ok, false, "on hand (2) + incoming (4) = 6, one more than available");
    if (!overIncoming.ok) assert.equal(overIncoming.error, "insufficient-available-stock");

    const ok = await setBuildLineAllocations({
      userId: scenario.userId,
      workspaceId: scenario.workspaceId,
      buildLineItemId: line.id,
      entries: [
        { partId: scenario.buildLinePartId, sourceLocationId: scenario.sourceLocationId, quantity: 2 },
        { partId: scenario.buildLinePartId, sourceLocationId: null, quantity: 4 }
      ]
    });
    assert.ok(ok.ok, JSON.stringify(ok));

    // Both the on-hand and the incoming-backed portion count toward the live allocatedQty.
    assert.equal((await partStock(scenario.workspaceId, scenario.buildLinePartId)).allocatedQty, "6");

    // The line is not fully allocated for start-readiness purposes (the incoming entry has no
    // location), so starting the build must still fail even though the quantities balance.
    const started = await startBuild({ userId: scenario.userId, workspaceId: scenario.workspaceId, buildId });
    assert.equal(started.ok, false);
    if (!started.ok) assert.equal(started.error, "build-not-fully-allocated");

    // Once the incoming stock actually lands as real currentStock, editing the entry to add a
    // location (no reopen step needed, ADR 0025) makes the build start-ready.
    await createInventoryEntry({
      workspaceId: scenario.workspaceId,
      partId: scenario.buildLinePartId,
      entryType: "RECEIPT",
      quantity: "4",
      toLocationId: scenario.sourceLocationId
    });
    await prisma.part.update({
      where: { id: scenario.buildLinePartId },
      data: { onOrderQty: 0, inProductionQty: 0 }
    });
    const relocated = await setBuildLineAllocations({
      userId: scenario.userId,
      workspaceId: scenario.workspaceId,
      buildLineItemId: line.id,
      entries: [{ partId: scenario.buildLinePartId, sourceLocationId: scenario.sourceLocationId, quantity: 6 }]
    });
    assert.ok(relocated.ok, JSON.stringify(relocated));
    // Re-saving the same total quantity for the part must not double-count allocatedQty.
    assert.equal((await partStock(scenario.workspaceId, scenario.buildLinePartId)).allocatedQty, "6");

    const startedAfterArrival = await startBuild({
      userId: scenario.userId,
      workspaceId: scenario.workspaceId,
      buildId
    });
    assert.ok(startedAfterArrival.ok, JSON.stringify(startedAfterArrival));
  });

  test("setBuildLineAllocations still rejects when on hand plus incoming stock is insufficient", async () => {
    const scenario = await createScenario(uniqueSuffix(), { stockAtSource: "1" });
    const buildId = await createBuildFor(scenario, 2); // requires 6
    const line = await firstLineId(buildId);

    await prisma.part.update({
      where: { id: scenario.buildLinePartId },
      data: { onOrderQty: 2, inProductionQty: 1 }
    });

    const result = await setBuildLineAllocations({
      userId: scenario.userId,
      workspaceId: scenario.workspaceId,
      buildLineItemId: line.id,
      entries: [
        { partId: scenario.buildLinePartId, sourceLocationId: scenario.sourceLocationId, quantity: 1 },
        { partId: scenario.buildLinePartId, sourceLocationId: null, quantity: 5 }
      ]
    });
    // On hand (1) + incoming (3) = 4, short of the 6 required.
    assert.equal(result.ok, false);
    if (!result.ok) assert.equal(result.error, "insufficient-available-stock");
  });

  test("setBuildAllocations saves all lines atomically and rejects aggregate over-allocation", async () => {
    // Two lines share part A (only 5 in stock): line 1 needs 5, line 2 needs 1.
    const scenario = await createSplitScenario(uniqueSuffix(), {
      designators: "R1, R2, R3, R4, R5",
      secondLineDesignators: "R6",
      stockA: "5",
      stockB: "10"
    });
    const buildId = await createBuildFor(scenario, 1);
    const lines = await prisma.buildLineItem.findMany({
      where: { buildId },
      orderBy: { createdAt: "asc" },
      select: { id: true }
    });
    const [line1, line2] = lines;

    // Both lines on A at once would need 6 > 5 — rejected atomically.
    const over = await setBuildAllocations({
      userId: scenario.userId,
      workspaceId: scenario.workspaceId,
      buildId,
      lines: [
        { buildLineItemId: line1!.id, entries: [{ partId: scenario.partAId, sourceLocationId: scenario.locationAId, quantity: 5 }] },
        { buildLineItemId: line2!.id, entries: [{ partId: scenario.partAId, sourceLocationId: scenario.locationAId, quantity: 1 }] }
      ]
    });
    assert.equal(over.ok, false);
    if (!over.ok) assert.equal(over.error, "insufficient-available-stock");

    // Valid: line 1 uses all of A, line 2 uses B.
    const ok = await setBuildAllocations({
      userId: scenario.userId,
      workspaceId: scenario.workspaceId,
      buildId,
      lines: [
        { buildLineItemId: line1!.id, entries: [{ partId: scenario.partAId, sourceLocationId: scenario.locationAId, quantity: 5 }] },
        { buildLineItemId: line2!.id, entries: [{ partId: scenario.partBId, sourceLocationId: scenario.locationBId, quantity: 1 }] }
      ]
    });
    assert.ok(ok.ok, JSON.stringify(ok));

    // Reallocate atomically — move A off line 1 and onto line 2 in a single save. Because it is one
    // transaction, the intermediate "A on both lines" over-allocation can never be persisted.
    const moved = await setBuildAllocations({
      userId: scenario.userId,
      workspaceId: scenario.workspaceId,
      buildId,
      lines: [
        { buildLineItemId: line1!.id, entries: [] },
        { buildLineItemId: line2!.id, entries: [{ partId: scenario.partAId, sourceLocationId: scenario.locationAId, quantity: 1 }] }
      ]
    });
    assert.ok(moved.ok, JSON.stringify(moved));

    const line1Allocs = await prisma.buildLineAllocation.count({ where: { buildLineItemId: line1!.id } });
    const line2Allocs = await prisma.buildLineAllocation.findMany({
      where: { buildLineItemId: line2!.id },
      select: { partId: true, quantity: true }
    });
    assert.equal(line1Allocs, 0, "line 1 emptied");
    assert.equal(line2Allocs.length, 1);
    assert.equal(line2Allocs[0]?.partId, scenario.partAId);
    assert.equal(line2Allocs[0]?.quantity.toNumber(), 1);
  });

  test("createBuild pre-fill does not over-allocate a part shared by two lines", async () => {
    // Part A has only 3 in stock; two lines each need 2. The greedy pre-fill must split A across the
    // lines rather than suggest 2+2, so its total suggested quantity of A never exceeds 3.
    const scenario = await createSplitScenario(uniqueSuffix(), {
      designators: "R1, R2",
      secondLineDesignators: "R3, R4",
      stockA: "3",
      stockB: "5"
    });
    const buildId = await createBuildFor(scenario, 1); // each line requires 2

    const allocations = await prisma.buildLineAllocation.findMany({
      where: { buildLineItem: { buildId }, partId: scenario.partAId },
      select: { quantity: true }
    });
    const totalA = allocations.reduce((sum, a) => sum + a.quantity.toNumber(), 0);
    assert.ok(totalA <= 3, `pre-fill suggested ${totalA} of part A but only 3 exist`);
  });

  test("allocation nets stock already allocated by the build's other lines", async () => {
    // Two lines share the same matching part A, which has only 5 available.
    const scenario = await createSplitScenario(uniqueSuffix(), {
      designators: "R1, R2",
      secondLineDesignators: "R3, R4",
      stockA: "5",
      stockB: "0"
    });
    const buildId = await createBuildFor(scenario, 1); // each line requires 2
    const lines = await prisma.buildLineItem.findMany({
      where: { buildId },
      orderBy: { createdAt: "asc" },
      select: { id: true }
    });
    const [line1, line2] = lines;

    // Line 2 takes 2 of A.
    await setAllocations(scenario, line2!.id, [
      { partId: scenario.partAId, sourceLocationId: scenario.locationAId, quantity: 2 }
    ]);

    // Line 1 cannot take 4: only 3 of A remain once line 2's 2 are netted out.
    const over = await setBuildLineAllocations({
      userId: scenario.userId,
      workspaceId: scenario.workspaceId,
      buildLineItemId: line1!.id,
      entries: [{ partId: scenario.partAId, sourceLocationId: scenario.locationAId, quantity: 4 }]
    });
    assert.equal(over.ok, false);
    if (!over.ok) assert.equal(over.error, "insufficient-available-stock");

    // 3 fits within what remains.
    const ok = await setBuildLineAllocations({
      userId: scenario.userId,
      workspaceId: scenario.workspaceId,
      buildLineItemId: line1!.id,
      entries: [{ partId: scenario.partAId, sourceLocationId: scenario.locationAId, quantity: 3 }]
    });
    assert.ok(ok.ok, JSON.stringify(ok));
  });

  test("start is rejected when available stock drops after allocation", async () => {
    // Allocation succeeds against 6 on hand; stock is then consumed elsewhere so start no longer
    // has enough available — the start guard is the safety net once allocation is locked in.
    const scenario = await createScenario(uniqueSuffix(), { stockAtSource: "6" });
    const { buildId } = await createAndAllocateBuild(scenario, 2); // requires 6

    await createInventoryEntry({
      workspaceId: scenario.workspaceId,
      partId: scenario.buildLinePartId,
      entryType: "ISSUE",
      quantity: "3",
      fromLocationId: scenario.sourceLocationId
    });

    const started = await startBuild({
      userId: scenario.userId,
      workspaceId: scenario.workspaceId,
      buildId
    });
    assert.equal(started.ok, false);
    if (!started.ok) assert.equal(started.error, "insufficient-available-stock");

    const component = await partStock(scenario.workspaceId, scenario.buildLinePartId);
    assert.equal(component.reservedQty, "0", "no reservation on failed start");
  });

  test("start is rejected when the source location balance drops after allocation", async () => {
    // Allocate 6 at the source, then move 3 away so part-level available (6) still covers the
    // requirement but the chosen source location no longer does.
    const scenario = await createScenario(uniqueSuffix(), { stockAtSource: "6" });
    const { buildId } = await createAndAllocateBuild(scenario, 2); // requires 6 at source

    await createInventoryEntry({
      workspaceId: scenario.workspaceId,
      partId: scenario.buildLinePartId,
      entryType: "TRANSFER",
      quantity: "3",
      fromLocationId: scenario.sourceLocationId,
      toLocationId: scenario.secondLocationId
    });

    const started = await startBuild({
      userId: scenario.userId,
      workspaceId: scenario.workspaceId,
      buildId
    });
    assert.equal(started.ok, false);
    if (!started.ok) assert.equal(started.error, "insufficient-location-stock");
  });

  test("transfer after start carries reserved units along so source available never goes negative", async () => {
    // Start reserves 3 of the 6 units at the source (targetQuantity 1 × 3 designators). Transferring
    // 5 of the 6 units away dips 2 units into the reservation, so 2 of the 3 reserved designator
    // assignments must relocate to the destination, leaving the source with 1 unreserved unit.
    const scenario = await createScenario(uniqueSuffix(), { stockAtSource: "6" });
    const { buildId } = await createAndAllocateBuild(scenario, 1); // requires 3 at source
    const started = await startBuild({
      userId: scenario.userId,
      workspaceId: scenario.workspaceId,
      buildId
    });
    assert.ok(started.ok, JSON.stringify(started));

    await createInventoryEntry({
      workspaceId: scenario.workspaceId,
      partId: scenario.buildLinePartId,
      entryType: "TRANSFER",
      quantity: "5",
      fromLocationId: scenario.sourceLocationId,
      toLocationId: scenario.secondLocationId
    });

    const available = await getPartLocationAvailableBalances({
      workspaceId: scenario.workspaceId,
      partId: scenario.buildLinePartId
    });
    assert.equal(available.get(scenario.sourceLocationId)?.toString(), "0", "source available never negative");
    assert.equal(available.get(scenario.secondLocationId)?.toString(), "3");

    const balances = await getPartLocationBalances({
      workspaceId: scenario.workspaceId,
      partId: scenario.buildLinePartId
    });
    assert.equal(balances.get(scenario.sourceLocationId)?.toString(), "1");
    assert.equal(balances.get(scenario.secondLocationId)?.toString(), "5");

    const assignmentsBySource = await prisma.buildDesignatorAssignment.groupBy({
      by: ["sourceLocationId"],
      where: { buildLineItem: { buildId }, assembled: false },
      _count: { _all: true }
    });
    const countByLocation = new Map(
      assignmentsBySource.map((row) => [row.sourceLocationId, row._count._all])
    );
    assert.equal(countByLocation.get(scenario.sourceLocationId), 1, "one reservation stays at source");
    assert.equal(countByLocation.get(scenario.secondLocationId), 2, "two reservations relocate with the transfer");
  });

  test("getBuildDetail flags an ALLOCATING build whose available stock dropped since allocation", async () => {
    const scenario = await createScenario(uniqueSuffix(), { stockAtSource: "6" });
    const { buildId, lineId } = await createAndAllocateBuild(scenario, 2); // requires 6

    const beforeDetail = await getBuildDetail({
      userId: scenario.userId,
      workspaceId: scenario.workspaceId,
      buildId
    });
    assert.equal(beforeDetail?.allocationWarnings.length, 0);

    await createInventoryEntry({
      workspaceId: scenario.workspaceId,
      partId: scenario.buildLinePartId,
      entryType: "ISSUE",
      quantity: "3",
      fromLocationId: scenario.sourceLocationId
    });

    const detail = await getBuildDetail({
      userId: scenario.userId,
      workspaceId: scenario.workspaceId,
      buildId
    });
    assert.equal(detail?.allocationWarnings.length, 1);
    assert.equal(detail?.allocationWarnings[0]?.lineItemId, lineId);
    assert.equal(detail?.allocationWarnings[0]?.partId, scenario.buildLinePartId);
    assert.equal(detail?.allocationWarnings[0]?.reason, "insufficient-available-stock");

    // The build is still allocated, not reserved — the warning does not itself change stock.
    const component = await partStock(scenario.workspaceId, scenario.buildLinePartId);
    assert.equal(component.reservedQty, "0");
  });

  test("getBuildDetail flags an ALLOCATING build whose source-location balance dropped since allocation", async () => {
    const scenario = await createScenario(uniqueSuffix(), { stockAtSource: "6" });
    const { buildId } = await createAndAllocateBuild(scenario, 2); // requires 6 at source

    await createInventoryEntry({
      workspaceId: scenario.workspaceId,
      partId: scenario.buildLinePartId,
      entryType: "TRANSFER",
      quantity: "3",
      fromLocationId: scenario.sourceLocationId,
      toLocationId: scenario.secondLocationId
    });

    const detail = await getBuildDetail({
      userId: scenario.userId,
      workspaceId: scenario.workspaceId,
      buildId
    });
    assert.equal(detail?.allocationWarnings.length, 1);
    assert.equal(detail?.allocationWarnings[0]?.reason, "insufficient-location-stock");
  });

  test("getBuildDetail does not warn about an incoming-backed entry falling short of currentStock (issue #185)", async () => {
    const scenario = await createScenario(uniqueSuffix(), { stockAtSource: "2" });
    const buildId = await createBuildFor(scenario, 2); // requires 6
    const line = await firstLineId(buildId);

    await prisma.part.update({
      where: { id: scenario.buildLinePartId },
      data: { onOrderQty: 4 }
    });

    // 2 on hand (matches the location exactly) + 4 incoming (no location) = 6, fully covering the
    // requirement — this is the expected, steady-state shape of an incoming-backed allocation, not
    // drift, and must not be flagged.
    await setAllocations(scenario, line.id, [
      { partId: scenario.buildLinePartId, sourceLocationId: scenario.sourceLocationId, quantity: 2 },
      { partId: scenario.buildLinePartId, sourceLocationId: null, quantity: 4 }
    ]);

    const detail = await getBuildDetail({
      userId: scenario.userId,
      workspaceId: scenario.workspaceId,
      buildId
    });
    assert.equal(detail?.allocationWarnings.length, 0);
  });

  test("cancel from started releases reservation without reversing assembled parts", async () => {
    const scenario = await createScenario(uniqueSuffix(), { stockAtSource: "6" });
    const { buildId } = await createAndAllocateBuild(scenario, 2);

    await startBuild({ userId: scenario.userId, workspaceId: scenario.workspaceId, buildId });

    const assignments = await prisma.buildDesignatorAssignment.findMany({
      where: { buildLineItem: { buildId } },
      orderBy: [{ designator: "asc" }, { unitIndex: "asc" }],
      select: { id: true }
    });
    // Assemble both units of the first designator.
    await assembleDesignator({
      userId: scenario.userId,
      workspaceId: scenario.workspaceId,
      assignmentId: assignments[0]!.id
    });
    await assembleDesignator({
      userId: scenario.userId,
      workspaceId: scenario.workspaceId,
      assignmentId: assignments[1]!.id
    });

    const cancelled = await cancelBuild({
      userId: scenario.userId,
      workspaceId: scenario.workspaceId,
      buildId
    });
    assert.ok(cancelled.ok, JSON.stringify(cancelled));

    const component = await partStock(scenario.workspaceId, scenario.buildLinePartId);
    assert.equal(component.currentStock, "4", "assembled parts stay consumed");
    assert.equal(component.reservedQty, "0", "remaining reservation released");

    assert.equal(
      (await prisma.build.findFirstOrThrow({ where: { id: buildId }, select: { state: true } })).state,
      "CANCELLED"
    );
  });

  test("cancel from allocating releases the soft allocation", async () => {
    const scenario = await createScenario(uniqueSuffix(), { stockAtSource: "6" });
    const { buildId } = await createAndAllocateBuild(scenario, 2);

    assert.equal((await partStock(scenario.workspaceId, scenario.buildLinePartId)).allocatedQty, "6");

    const cancelled = await cancelBuild({
      userId: scenario.userId,
      workspaceId: scenario.workspaceId,
      buildId
    });
    assert.ok(cancelled.ok);

    const component = await partStock(scenario.workspaceId, scenario.buildLinePartId);
    assert.equal(component.allocatedQty, "0", "soft allocation released");
    assert.equal(component.reservedQty, "0");
  });

  test("output part's plannedQty/inProductionQty (issue #184): planned while allocating, moves to in-production on start, cleared on completion", async () => {
    const scenario = await createScenario(uniqueSuffix(), { stockAtSource: "6" });
    const { buildId } = await createAndAllocateBuild(scenario, 2);

    let outputStock = await partStock(scenario.workspaceId, scenario.outputPartId);
    assert.equal(outputStock.plannedQty, "2", "ALLOCATING is a soft commitment counted as planned");
    assert.equal(outputStock.inProductionQty, "0", "ALLOCATING does not count toward in-production");

    const started = await startBuild({ userId: scenario.userId, workspaceId: scenario.workspaceId, buildId });
    assert.ok(started.ok, JSON.stringify(started));
    outputStock = await partStock(scenario.workspaceId, scenario.outputPartId);
    assert.equal(outputStock.plannedQty, "0", "STARTED moves the quantity out of planned");
    assert.equal(outputStock.inProductionQty, "2", "STARTED holds the full targetQuantity as in-production");

    const assignments = await prisma.buildDesignatorAssignment.findMany({
      where: { buildLineItem: { buildId } },
      orderBy: [{ designator: "asc" }, { unitIndex: "asc" }],
      select: { id: true }
    });
    for (const assignment of assignments.slice(0, assignments.length - 1)) {
      await assembleDesignator({
        userId: scenario.userId,
        workspaceId: scenario.workspaceId,
        assignmentId: assignment.id
      });
    }
    assert.equal(
      (await partStock(scenario.workspaceId, scenario.outputPartId)).inProductionQty,
      "2",
      "no partial receipt: still the full targetQuantity while IN_PROGRESS"
    );

    const last = assignments[assignments.length - 1]!;
    const completedAssembly = await assembleDesignator({
      userId: scenario.userId,
      workspaceId: scenario.workspaceId,
      assignmentId: last.id
    });
    assert.ok(completedAssembly.ok && completedAssembly.data.completed);
    outputStock = await partStock(scenario.workspaceId, scenario.outputPartId);
    assert.equal(outputStock.inProductionQty, "0", "cleared once the build completes and the output is received");
    assert.equal(outputStock.plannedQty, "0");
  });

  test("output part's plannedQty/inProductionQty (issue #184): released on cancel from STARTED and from ALLOCATING", async () => {
    const scenario = await createScenario(uniqueSuffix(), { stockAtSource: "6" });
    const { buildId: startedBuildId } = await createAndAllocateBuild(scenario, 2);
    await startBuild({ userId: scenario.userId, workspaceId: scenario.workspaceId, buildId: startedBuildId });
    assert.equal(
      (await partStock(scenario.workspaceId, scenario.outputPartId)).inProductionQty,
      "2"
    );

    const cancelledStarted = await cancelBuild({
      userId: scenario.userId,
      workspaceId: scenario.workspaceId,
      buildId: startedBuildId
    });
    assert.ok(cancelledStarted.ok, JSON.stringify(cancelledStarted));
    let outputStock = await partStock(scenario.workspaceId, scenario.outputPartId);
    assert.equal(outputStock.inProductionQty, "0", "cancelling a STARTED build releases its in-production hold");
    assert.equal(outputStock.plannedQty, "0", "STARTED had already moved it out of planned before cancel");

    const { buildId: allocatedBuildId } = await createAndAllocateBuild(scenario, 1);
    assert.equal((await partStock(scenario.workspaceId, scenario.outputPartId)).plannedQty, "1");

    const cancelledAllocated = await cancelBuild({
      userId: scenario.userId,
      workspaceId: scenario.workspaceId,
      buildId: allocatedBuildId
    });
    assert.ok(cancelledAllocated.ok, JSON.stringify(cancelledAllocated));
    outputStock = await partStock(scenario.workspaceId, scenario.outputPartId);
    assert.equal(outputStock.inProductionQty, "0", "cancelling an ALLOCATING build never touched in-production");
    assert.equal(outputStock.plannedQty, "0", "cancelling an ALLOCATING build releases its planned hold");
  });

  test("per-location available balance nets out another build's hard reservation at that location (refs #172)", async () => {
    const scenario = await createScenario(uniqueSuffix(), { stockAtSource: "10" });

    // Build A reserves 6 units of the component at the source location (STARTED).
    const { buildId: buildAId } = await createAndAllocateBuild(scenario, 2); // 3 designators × 2
    const startedA = await startBuild({ userId: scenario.userId, workspaceId: scenario.workspaceId, buildId: buildAId });
    assert.ok(startedA.ok, JSON.stringify(startedA));

    // Raw physical stock at the location is untouched by reservation; only what's usable shrinks.
    const rawBalances = await getPartLocationBalances({
      workspaceId: scenario.workspaceId,
      partId: scenario.buildLinePartId
    });
    assert.equal(rawBalances.get(scenario.sourceLocationId)?.toString(), "10");

    const availableBalances = await getPartLocationAvailableBalances({
      workspaceId: scenario.workspaceId,
      partId: scenario.buildLinePartId
    });
    assert.equal(availableBalances.get(scenario.sourceLocationId)?.toString(), "4");

    // A second, still-ALLOCATING build's allocation picker must offer the reservation-aware figure,
    // not the raw physical balance, for the same source location.
    const buildBId = await createBuildFor(scenario, 1); // 3 designators × 1
    const detail = await getBuildDetail({
      userId: scenario.userId,
      workspaceId: scenario.workspaceId,
      buildId: buildBId
    });
    const line = detail?.lines[0];
    const partBalances = line?.partBalances.find((pb) => pb.partId === scenario.buildLinePartId);
    const sourceBalance = partBalances?.balances.find((b) => b.locationId === scenario.sourceLocationId);
    assert.equal(sourceBalance?.balance, "4");
  });
});

type Outcome = { ok: true } | { ok: false; error: string };

/** Run two calls at once; exactly one must succeed and the other be refused with `refusals`. */
async function expectOneOfTwo<T extends Outcome>(
  calls: [() => Promise<T>, () => Promise<T>],
  refusals: string[]
) {
  const results = await Promise.all(calls.map((call) => call()));
  assert.equal(results.filter((r) => r.ok).length, 1, JSON.stringify(results));
  const refused = results.find((r) => !r.ok) as { ok: false; error: string } | undefined;
  assert.ok(refused && refusals.includes(refused.error), JSON.stringify(results));
  return results;
}

async function assertNoNegativeQuantities(workspaceId: string, partIds: string[]) {
  for (const partId of partIds) {
    const stock = await partStock(workspaceId, partId);
    for (const [field, value] of Object.entries(stock)) {
      assert.ok(Number(value) >= 0, `${field} of ${partId} is ${value}`);
    }
  }
}

async function assignmentsOf(buildId: string) {
  return prisma.buildDesignatorAssignment.findMany({
    where: { buildLineItem: { buildId } },
    orderBy: [{ unitIndex: "asc" }, { designator: "asc" }],
    select: { id: true }
  });
}

async function issueCount(workspaceId: string, partId: string) {
  return prisma.inventoryEntry.count({ where: { workspaceId, partId, entryType: "ISSUE" } });
}

async function receiptCount(workspaceId: string, partId: string) {
  return prisma.inventoryEntry.count({ where: { workspaceId, partId, entryType: "RECEIPT" } });
}

describe("build actions apply exactly once when repeated (#371)", () => {
  test("assembling the last designator twice at once issues it once and receives the output once", async () => {
    const scenario = await createScenario(uniqueSuffix(), { stockAtSource: "3" });
    const { buildId } = await createAndAllocateBuild(scenario, 1);
    const started = await startBuild({ userId: scenario.userId, workspaceId: scenario.workspaceId, buildId });
    assert.ok(started.ok, JSON.stringify(started));

    const assignments = await assignmentsOf(buildId);
    assert.equal(assignments.length, 3);
    for (const assignment of assignments.slice(0, 2)) {
      const result = await assembleDesignator({
        userId: scenario.userId,
        workspaceId: scenario.workspaceId,
        assignmentId: assignment.id
      });
      assert.ok(result.ok, JSON.stringify(result));
    }

    const last = () =>
      assembleDesignator({
        userId: scenario.userId,
        workspaceId: scenario.workspaceId,
        assignmentId: assignments[2]!.id
      });
    const results = await expectOneOfTwo([last, last], ["designator-already-assembled"]);
    assert.ok(results.some((r) => r.ok && r.data.completed), "the request that ran completed the build");

    assert.equal(await issueCount(scenario.workspaceId, scenario.buildLinePartId), 3, "one issue per designator");
    const component = await partStock(scenario.workspaceId, scenario.buildLinePartId);
    assert.equal(component.currentStock, "0");
    assert.equal(component.reservedQty, "0", "reserved back to zero");

    assert.equal(await receiptCount(scenario.workspaceId, scenario.outputPartId), 1, "output received once");
    const output = await partStock(scenario.workspaceId, scenario.outputPartId);
    assert.equal(output.currentStock, "1");
    assert.equal(output.inProductionQty, "0");
    assert.equal(
      (await prisma.build.findFirstOrThrow({ where: { id: buildId }, select: { state: true } })).state,
      "COMPLETED"
    );
    await assertNoNegativeQuantities(scenario.workspaceId, [scenario.buildLinePartId, scenario.outputPartId]);
  });

  test("assembling the same unit twice at once issues its designators once", async () => {
    const scenario = await createScenario(uniqueSuffix(), { stockAtSource: "6" });
    const { buildId } = await createAndAllocateBuild(scenario, 2);
    const started = await startBuild({ userId: scenario.userId, workspaceId: scenario.workspaceId, buildId });
    assert.ok(started.ok, JSON.stringify(started));

    const unit = () =>
      assembleBuildUnit({ userId: scenario.userId, workspaceId: scenario.workspaceId, buildId, unitIndex: 1 });
    await expectOneOfTwo([unit, unit], ["unit-already-assembled"]);

    assert.equal(await issueCount(scenario.workspaceId, scenario.buildLinePartId), 3, "unit 1's three designators");
    const component = await partStock(scenario.workspaceId, scenario.buildLinePartId);
    assert.equal(component.currentStock, "3");
    assert.equal(component.reservedQty, "3", "unit 2 still reserved");
    assert.equal(await receiptCount(scenario.workspaceId, scenario.outputPartId), 0, "build not complete yet");
    await assertNoNegativeQuantities(scenario.workspaceId, [scenario.buildLinePartId, scenario.outputPartId]);
  });

  test("cancelling a started build twice at once releases the reservation once", async () => {
    const scenario = await createScenario(uniqueSuffix(), { stockAtSource: "6" });
    const { buildId } = await createAndAllocateBuild(scenario, 2);
    const started = await startBuild({ userId: scenario.userId, workspaceId: scenario.workspaceId, buildId });
    assert.ok(started.ok, JSON.stringify(started));
    const [first] = await assignmentsOf(buildId);
    const assembled = await assembleDesignator({
      userId: scenario.userId,
      workspaceId: scenario.workspaceId,
      assignmentId: first!.id
    });
    assert.ok(assembled.ok, JSON.stringify(assembled));

    const cancel = () => cancelBuild({ userId: scenario.userId, workspaceId: scenario.workspaceId, buildId });
    await expectOneOfTwo([cancel, cancel], ["invalid-build-transition"]);

    const component = await partStock(scenario.workspaceId, scenario.buildLinePartId);
    assert.equal(component.currentStock, "5", "the assembled unit stays consumed");
    assert.equal(component.reservedQty, "0", "released once");
    const output = await partStock(scenario.workspaceId, scenario.outputPartId);
    assert.equal(output.inProductionQty, "0", "in production released once");
    await assertNoNegativeQuantities(scenario.workspaceId, [scenario.buildLinePartId, scenario.outputPartId]);
  });

  test("cancelling an allocating build twice at once releases the allocation once", async () => {
    const scenario = await createScenario(uniqueSuffix(), { stockAtSource: "6" });
    const { buildId } = await createAndAllocateBuild(scenario, 2);

    const cancel = () => cancelBuild({ userId: scenario.userId, workspaceId: scenario.workspaceId, buildId });
    await expectOneOfTwo([cancel, cancel], ["invalid-build-transition"]);

    const component = await partStock(scenario.workspaceId, scenario.buildLinePartId);
    assert.equal(component.allocatedQty, "0");
    const output = await partStock(scenario.workspaceId, scenario.outputPartId);
    assert.equal(output.plannedQty, "0");
    await assertNoNegativeQuantities(scenario.workspaceId, [scenario.buildLinePartId, scenario.outputPartId]);
  });

  test("saving the build's allocations twice at once leaves allocated equal to the saved rows", async () => {
    const scenario = await createScenario(uniqueSuffix(), { stockAtSource: "6" });
    const buildId = await createBuildFor(scenario, 1);
    const line = await firstLineId(buildId);
    // Start from nothing allocated (creation pre-fills the line).
    await setAllocations(scenario, line.id, []);
    assert.equal((await partStock(scenario.workspaceId, scenario.buildLinePartId)).allocatedQty, "0");

    const save = () =>
      setBuildAllocations({
        userId: scenario.userId,
        workspaceId: scenario.workspaceId,
        buildId,
        lines: [
          {
            buildLineItemId: line.id,
            entries: [{ partId: scenario.buildLinePartId, sourceLocationId: scenario.sourceLocationId, quantity: 3 }]
          }
        ]
      });
    const results = await Promise.all([save(), save()]);
    assert.ok(results.every((r) => r.ok), JSON.stringify(results));

    const rows = await prisma.buildLineAllocation.findMany({ where: { buildLineItemId: line.id }, select: { quantity: true } });
    assert.equal(rows.reduce((sum, r) => sum + r.quantity.toNumber(), 0), 3, "saved rows total 3");
    assert.equal((await partStock(scenario.workspaceId, scenario.buildLinePartId)).allocatedQty, "3");
  });

  test("saving one line's allocation twice at once leaves allocated equal to the saved rows", async () => {
    const scenario = await createScenario(uniqueSuffix(), { stockAtSource: "6" });
    const buildId = await createBuildFor(scenario, 1);
    const line = await firstLineId(buildId);
    await setAllocations(scenario, line.id, []);

    const save = () =>
      setBuildLineAllocations({
        userId: scenario.userId,
        workspaceId: scenario.workspaceId,
        buildLineItemId: line.id,
        entries: [{ partId: scenario.buildLinePartId, sourceLocationId: scenario.sourceLocationId, quantity: 3 }]
      });
    const results = await Promise.all([save(), save()]);
    assert.ok(results.every((r) => r.ok), JSON.stringify(results));

    const rows = await prisma.buildLineAllocation.findMany({ where: { buildLineItemId: line.id }, select: { quantity: true } });
    assert.equal(rows.reduce((sum, r) => sum + r.quantity.toNumber(), 0), 3);
    assert.equal((await partStock(scenario.workspaceId, scenario.buildLinePartId)).allocatedQty, "3");
  });

  test("starting twice at once starts once and refuses the other with a build error", async () => {
    const scenario = await createScenario(uniqueSuffix(), { stockAtSource: "6" });
    const { buildId } = await createAndAllocateBuild(scenario, 2);

    const start = () => startBuild({ userId: scenario.userId, workspaceId: scenario.workspaceId, buildId });
    await expectOneOfTwo([start, start], ["invalid-build-transition"]);

    assert.equal((await assignmentsOf(buildId)).length, 6, "assignment rows created once");
    const component = await partStock(scenario.workspaceId, scenario.buildLinePartId);
    assert.equal(component.reservedQty, "6");
    assert.equal(component.allocatedQty, "0");
    const output = await partStock(scenario.workspaceId, scenario.outputPartId);
    assert.equal(output.plannedQty, "0");
    assert.equal(output.inProductionQty, "2");
    await assertNoNegativeQuantities(scenario.workspaceId, [scenario.buildLinePartId, scenario.outputPartId]);
  });

  test("deleting an allocating build twice at once releases its holds once", async () => {
    const scenario = await createScenario(uniqueSuffix(), { stockAtSource: "6" });
    const { buildId } = await createAndAllocateBuild(scenario, 2);

    const remove = () => deleteBuild({ userId: scenario.userId, workspaceId: scenario.workspaceId, buildId });
    await expectOneOfTwo([remove, remove], ["build-not-found"]);

    assert.equal(await prisma.build.count({ where: { id: buildId } }), 0);
    const component = await partStock(scenario.workspaceId, scenario.buildLinePartId);
    assert.equal(component.allocatedQty, "0");
    const output = await partStock(scenario.workspaceId, scenario.outputPartId);
    assert.equal(output.plannedQty, "0");
    await assertNoNegativeQuantities(scenario.workspaceId, [scenario.buildLinePartId, scenario.outputPartId]);
  });
});

describe("the output of a build carries the cost of what it consumed (#412)", () => {
  async function receiveAt(
    workspaceId: string,
    partId: string,
    quantity: string,
    toLocationId: string,
    net: string,
    gross: string
  ) {
    await createInventoryEntry({
      workspaceId,
      partId,
      entryType: "RECEIPT",
      quantity,
      toLocationId,
      unitCost: new Prisma.Decimal(net),
      costCurrency: "EUR",
      unitCostPrimary: new Prisma.Decimal(net),
      unitGrossCostPrimary: new Prisma.Decimal(gross)
    });
  }

  async function assembleAll(scenario: Scenario, buildId: string, units: number) {
    for (let unitIndex = 1; unitIndex <= units; unitIndex += 1) {
      const result = await assembleBuildUnit({
        userId: scenario.userId,
        workspaceId: scenario.workspaceId,
        buildId,
        unitIndex
      });
      assert.ok(result.ok, JSON.stringify(result));
    }
  }

  test("parts costing 1.20 per unit put the output into stock at 1.20 and into its average", async () => {
    const scenario = await createScenario(uniqueSuffix(), { stockAtSource: "0" });
    // Three designators of a part at 0.40 net (0.50 gross): 1.20 (1.50) of parts per unit.
    await receiveAt(scenario.workspaceId, scenario.buildLinePartId, "6", scenario.sourceLocationId, "0.40", "0.50");
    // Two units of the output already in stock at 3.00 net (3.60 gross).
    await receiveAt(scenario.workspaceId, scenario.outputPartId, "2", scenario.outputLocationId, "3.00", "3.60");

    const { buildId } = await createAndAllocateBuild(scenario, 2);
    const started = await startBuild({ userId: scenario.userId, workspaceId: scenario.workspaceId, buildId });
    assert.ok(started.ok, JSON.stringify(started));
    await assembleAll(scenario, buildId, 2);

    const output = await prisma.inventoryEntry.findFirstOrThrow({
      where: { workspaceId: scenario.workspaceId, partId: scenario.outputPartId, note: `Build ${buildId} — output` },
      select: { quantity: true, unitCost: true, costCurrency: true, unitCostPrimary: true, unitGrossCostPrimary: true }
    });
    assert.equal(output.quantity.toString(), "2");
    assert.equal(output.unitCost?.toString(), "1.2");
    assert.equal(output.costCurrency, "EUR");
    assert.equal(output.unitCostPrimary?.toString(), "1.2");
    assert.equal(output.unitGrossCostPrimary?.toString(), "1.5");

    // (2 × 3.00 + 2 × 1.20) / 4 = 2.10 net; (2 × 3.60 + 2 × 1.50) / 4 = 2.55 gross.
    const outputPart = await prisma.part.findFirstOrThrow({
      where: { id: scenario.outputPartId },
      select: { avgNetCostPrimary: true, avgGrossCostPrimary: true }
    });
    assert.equal(outputPart.avgNetCostPrimary?.toString(), "2.1");
    assert.equal(outputPart.avgGrossCostPrimary?.toString(), "2.55");

    const detail = await getBuildDetail({
      userId: scenario.userId,
      workspaceId: scenario.workspaceId,
      buildId
    });
    assert.equal(detail?.outputUnitCost, "1.20");

    const [latest] = await getPartInventoryHistory({
      workspaceId: scenario.workspaceId,
      partId: scenario.outputPartId
    });
    assert.equal(latest?.unitCost, "1.20");
    assert.equal(latest?.costFromAverage, false, "a build's cost is its own, not the average");
  });

  test("an output received into stock without a cost sets the output's average (#457)", async () => {
    const scenario = await createScenario(uniqueSuffix(), { stockAtSource: "0" });
    // Three designators of a part at 0.40 net (0.50 gross): 1.20 (1.50) of parts per unit.
    await receiveAt(scenario.workspaceId, scenario.buildLinePartId, "3", scenario.sourceLocationId, "0.40", "0.50");
    // Four units of the output entered by hand: stock without a cost, so no average.
    await createInventoryEntry({
      workspaceId: scenario.workspaceId,
      partId: scenario.outputPartId,
      entryType: "RECEIPT",
      quantity: "4",
      toLocationId: scenario.outputLocationId
    });

    const { buildId } = await createAndAllocateBuild(scenario, 1);
    const started = await startBuild({ userId: scenario.userId, workspaceId: scenario.workspaceId, buildId });
    assert.ok(started.ok, JSON.stringify(started));
    await assembleAll(scenario, buildId, 1);

    // The first known cost prices all 5 units: 1.20 net, 1.50 gross, not 1.20 / 5.
    const outputPart = await prisma.part.findFirstOrThrow({
      where: { id: scenario.outputPartId },
      select: { currentStock: true, avgNetCostPrimary: true, avgGrossCostPrimary: true }
    });
    assert.equal(outputPart.currentStock.toString(), "5");
    assert.equal(outputPart.avgNetCostPrimary?.toString(), "1.2");
    assert.equal(outputPart.avgGrossCostPrimary?.toString(), "1.5");
  });

  test("an output whose parts have no cost brings none and keeps the output's average", async () => {
    const scenario = await createScenario(uniqueSuffix(), { stockAtSource: "3" });
    await receiveAt(scenario.workspaceId, scenario.outputPartId, "1", scenario.outputLocationId, "5.00", "6.00");

    const { buildId } = await createAndAllocateBuild(scenario, 1);
    await startBuild({ userId: scenario.userId, workspaceId: scenario.workspaceId, buildId });
    await assembleAll(scenario, buildId, 1);

    const output = await prisma.inventoryEntry.findFirstOrThrow({
      where: { workspaceId: scenario.workspaceId, partId: scenario.outputPartId, note: `Build ${buildId} — output` },
      select: { unitCost: true, unitCostPrimary: true }
    });
    assert.equal(output.unitCost, null);
    assert.equal(output.unitCostPrimary?.toString(), "5", "valued at the output's average, like any cost-less receipt");

    const outputPart = await prisma.part.findFirstOrThrow({
      where: { id: scenario.outputPartId },
      select: { avgNetCostPrimary: true }
    });
    assert.equal(outputPart.avgNetCostPrimary?.toString(), "5");

    const detail = await getBuildDetail({ userId: scenario.userId, workspaceId: scenario.workspaceId, buildId });
    assert.equal(detail?.outputUnitCost, null);
  });

  /** Net stock value of the given parts: stock × net average, summed. */
  async function stockValue(partIds: string[]) {
    const parts = await prisma.part.findMany({
      where: { id: { in: partIds } },
      select: { currentStock: true, avgNetCostPrimary: true }
    });
    return parts.reduce(
      (sum, part) => sum.plus(part.currentStock.times(part.avgNetCostPrimary ?? 0)),
      new Prisma.Decimal(0)
    );
  }

  async function outputEntries(workspaceId: string, partId: string, buildId: string) {
    return prisma.inventoryEntry.findMany({
      where: { workspaceId, partId, buildId, entryType: "RECEIPT" },
      orderBy: { createdAt: "asc" },
      select: { quantity: true, unitCost: true, unitCostPrimary: true, unitGrossCostPrimary: true }
    });
  }

  test("a unit is valued at what its parts left stock at when assembled, not when received (#525)", async () => {
    const scenario = await createScenario(uniqueSuffix(), { stockAtSource: "0" });
    const parts = [scenario.buildLinePartId, scenario.outputPartId];
    // Three designators of a part at 2.00 net (2.50 gross): 6.00 (7.50) of parts per unit.
    await receiveAt(scenario.workspaceId, scenario.buildLinePartId, "6", scenario.sourceLocationId, "2.00", "2.50");

    const { buildId } = await createAndAllocateBuild(scenario, 2);
    const started = await startBuild({ userId: scenario.userId, workspaceId: scenario.workspaceId, buildId });
    assert.ok(started.ok, JSON.stringify(started));
    const before = await stockValue(parts);
    assert.equal(before.toString(), "12");

    await assembleAll(scenario, buildId, 1);
    // A costed receipt between assembly and receipt raises the part's average:
    // (3 × 2.00 + 6 × 6.00) / 9 = 4.6667 net, (3 × 2.50 + 6 × 7.00) / 9 = 5.50 gross.
    await receiveAt(scenario.workspaceId, scenario.buildLinePartId, "6", scenario.sourceLocationId, "6.00", "7.00");

    const received = await receiveBuildUnits({
      userId: scenario.userId,
      workspaceId: scenario.workspaceId,
      buildId,
      unitIndexes: [1]
    });
    assert.ok(received.ok, JSON.stringify(received));

    const [first] = await outputEntries(scenario.workspaceId, scenario.outputPartId, buildId);
    assert.equal(first.unitCost?.toString(), "6", "the parts' cost at assembly, not 3 × 4.6667");
    assert.equal(first.unitCostPrimary?.toString(), "6");
    assert.equal(first.unitGrossCostPrimary?.toString(), "7.5");

    // Stock value moved only by what the receipt brought (6 × 6.00), up to the averages' rounding.
    const after = await stockValue(parts);
    assert.ok(
      after.minus(before).minus(36).abs().lessThanOrEqualTo("0.001"),
      `stock value went from ${before} to ${after}`
    );

    // The second unit is assembled after the receipt, so at the new average.
    const last = await assembleBuildUnit({
      userId: scenario.userId,
      workspaceId: scenario.workspaceId,
      buildId,
      unitIndex: 2
    });
    assert.ok(last.ok, JSON.stringify(last));
    const [, second] = await outputEntries(scenario.workspaceId, scenario.outputPartId, buildId);
    assert.equal(second.unitCostPrimary?.toString(), "14.0001");
    assert.equal(second.unitGrossCostPrimary?.toString(), "16.5");
  });

  test("a row assembled before #525 is still valued at its part's average when received", async () => {
    const scenario = await createScenario(uniqueSuffix(), { stockAtSource: "0" });
    await receiveAt(scenario.workspaceId, scenario.buildLinePartId, "6", scenario.sourceLocationId, "2.00", "2.50");

    const { buildId } = await createAndAllocateBuild(scenario, 2);
    const started = await startBuild({ userId: scenario.userId, workspaceId: scenario.workspaceId, buildId });
    assert.ok(started.ok, JSON.stringify(started));
    await assembleAll(scenario, buildId, 1);

    const rows = await prisma.buildDesignatorAssignment.findMany({
      where: { buildLineItem: { buildId }, unitIndex: 1 },
      select: { assembledCostRecorded: true, assembledUnitCostPrimary: true, assembledUnitGrossCostPrimary: true }
    });
    assert.deepEqual(
      rows.map((row) => [row.assembledCostRecorded, row.assembledUnitCostPrimary?.toString(), row.assembledUnitGrossCostPrimary?.toString()]),
      [[true, "2", "2.5"], [true, "2", "2.5"], [true, "2", "2.5"]]
    );

    // As the migration leaves a row assembled before it.
    await prisma.buildDesignatorAssignment.updateMany({
      where: { buildLineItem: { buildId }, unitIndex: 1 },
      data: { assembledCostRecorded: false, assembledUnitCostPrimary: null, assembledUnitGrossCostPrimary: null }
    });
    await receiveAt(scenario.workspaceId, scenario.buildLinePartId, "6", scenario.sourceLocationId, "6.00", "7.00");

    const received = await receiveBuildUnits({
      userId: scenario.userId,
      workspaceId: scenario.workspaceId,
      buildId,
      unitIndexes: [1]
    });
    assert.ok(received.ok, JSON.stringify(received));

    const [first] = await outputEntries(scenario.workspaceId, scenario.outputPartId, buildId);
    assert.equal(first.unitCostPrimary?.toString(), "14.0001", "3 × the average when received");
    assert.equal(first.unitGrossCostPrimary?.toString(), "16.5");
  });
});

describe("receiving finished units one by one (#419)", () => {
  async function startedBuild(units: number, stock = String(units * 3)) {
    const scenario = await createScenario(uniqueSuffix(), { stockAtSource: "0" });
    // Three designators of a part at 0.40 net (0.50 gross): 1.20 (1.50) of parts per unit.
    await createInventoryEntry({
      workspaceId: scenario.workspaceId,
      partId: scenario.buildLinePartId,
      entryType: "RECEIPT",
      quantity: stock,
      toLocationId: scenario.sourceLocationId,
      unitCost: new Prisma.Decimal("0.40"),
      costCurrency: "EUR",
      unitCostPrimary: new Prisma.Decimal("0.40"),
      unitGrossCostPrimary: new Prisma.Decimal("0.50")
    });
    const { buildId } = await createAndAllocateBuild(scenario, units);
    const started = await startBuild({ userId: scenario.userId, workspaceId: scenario.workspaceId, buildId });
    assert.ok(started.ok, JSON.stringify(started));
    const scope = { userId: scenario.userId, workspaceId: scenario.workspaceId };
    const assemble = async (unitIndex: number) => {
      const result = await assembleBuildUnit({ ...scope, buildId, unitIndex });
      assert.ok(result.ok, JSON.stringify(result));
      return result.data;
    };
    const state = async () =>
      (await prisma.build.findUniqueOrThrow({ where: { id: buildId }, select: { state: true } })).state;
    return { scenario, buildId, scope, assemble, state };
  }

  test("5 of 10 finished units go into stock at their cost; closing releases the other 5 and completes", async () => {
    const { scenario, buildId, scope, assemble, state } = await startedBuild(10);
    for (let unit = 1; unit <= 5; unit += 1) await assemble(unit);

    const received = await receiveBuildUnits({ ...scope, buildId });
    assert.ok(received.ok, JSON.stringify(received));
    assert.deepEqual(received.data, { received: [1, 2, 3, 4, 5], completed: false });
    assert.equal(await state(), "IN_PROGRESS", "the build stays open");

    const output = await partStock(scenario.workspaceId, scenario.outputPartId);
    assert.equal(output.currentStock, "5");
    assert.equal(output.inProductionQty, "5", "received units are no longer in production");
    const receipts = await prisma.inventoryEntry.findMany({
      where: { workspaceId: scenario.workspaceId, partId: scenario.outputPartId, entryType: "RECEIPT" },
      select: { quantity: true, toLocationId: true, unitCost: true, unitGrossCostPrimary: true }
    });
    assert.deepEqual(
      receipts.map((entry) => [entry.quantity.toString(), entry.toLocationId, entry.unitCost?.toString(), entry.unitGrossCostPrimary?.toString()]),
      [["5", scenario.outputLocationId, "1.2", "1.5"]],
      "each unit at the cost of the parts consumed for it"
    );
    assert.equal((await partStock(scenario.workspaceId, scenario.buildLinePartId)).reservedQty, "15");

    const detail = await getBuildDetail({ ...scope, buildId });
    assert.ok(detail);
    assert.equal(detail.unitsFinished, 5);
    assert.equal(detail.unitsReceived, 5);
    assert.equal(detail.unitsOpen, 5);
    assert.deepEqual(detail.units.map((unit) => unit.received), [true, true, true, true, true, false, false, false, false, false]);
    assert.equal(detail.outputUnitCost, "1.20");

    // Refusals: nothing left to receive, a unit not finished, one already received, one not in the build.
    for (const [unitIndexes, code] of [
      [undefined, "no-units-to-receive"],
      [[6], "build-unit-not-finished"],
      [[1], "build-unit-already-received"],
      [[11], "invalid-unit-index"]
    ] as const) {
      const refused = await receiveBuildUnits({ ...scope, buildId, unitIndexes: unitIndexes ? [...unitIndexes] : undefined });
      assert.deepEqual(refused, { ok: false, error: code });
    }

    const closed = await closeBuild({ ...scope, buildId });
    assert.ok(closed.ok, JSON.stringify(closed));
    assert.deepEqual(closed.data, { received: [] });
    assert.equal(await state(), "COMPLETED");

    const component = await partStock(scenario.workspaceId, scenario.buildLinePartId);
    assert.equal(component.reservedQty, "0", "the reservations of the 5 unfinished units are released");
    assert.equal(component.currentStock, "15", "only what the 5 finished units consumed was issued");
    const afterClose = await partStock(scenario.workspaceId, scenario.outputPartId);
    assert.equal(afterClose.currentStock, "5");
    assert.equal(afterClose.inProductionQty, "0");
  });

  test("receiving the last unit completes the build", async () => {
    const { scenario, buildId, scope, assemble, state } = await startedBuild(2);
    await assemble(1);
    const first = await receiveBuildUnits({ ...scope, buildId, unitIndexes: [1] });
    assert.deepEqual(first, { ok: true, data: { received: [1], completed: false } });
    assert.equal(await state(), "IN_PROGRESS");

    // Assembling the last unit receives it, the last one not received, and completes the build.
    assert.deepEqual(await assemble(2), { completed: true });
    assert.equal(await state(), "COMPLETED");
    const output = await partStock(scenario.workspaceId, scenario.outputPartId);
    assert.equal(output.currentStock, "2");
    assert.equal(output.inProductionQty, "0");
    assert.equal(await prisma.buildUnitReceipt.count({ where: { buildId } }), 2);
  });

  test("closing receives finished units, keeps a partly assembled unit's parts issued; without a finished unit it is refused", async () => {
    const { scenario, buildId, scope, assemble } = await startedBuild(3);
    await assemble(1);
    // Unit 2: one of its three designators.
    const row = await prisma.buildDesignatorAssignment.findFirstOrThrow({
      where: { buildLineItem: { buildId }, unitIndex: 2 },
      orderBy: { designator: "asc" },
      select: { id: true }
    });
    assert.ok((await assembleDesignator({ ...scope, assignmentId: row.id })).ok);

    const closed = await closeBuild({ ...scope, buildId });
    assert.deepEqual(closed, { ok: true, data: { received: [1] } });
    const component = await partStock(scenario.workspaceId, scenario.buildLinePartId);
    assert.equal(component.currentStock, "5", "9 − 3 (unit 1) − 1 (unit 2's designator)");
    assert.equal(component.reservedQty, "0");
    const output = await partStock(scenario.workspaceId, scenario.outputPartId);
    assert.equal(output.currentStock, "1");
    assert.equal(output.inProductionQty, "0");

    const fresh = await startedBuild(2);
    assert.deepEqual(await closeBuild({ ...fresh.scope, buildId: fresh.buildId }), {
      ok: false,
      error: "build-has-no-finished-units"
    });
  });

  test("cancelling after some units were received keeps them and releases only what is still in production", async () => {
    const { scenario, buildId, scope, assemble, state } = await startedBuild(3);
    await assemble(1);
    assert.ok((await receiveBuildUnits({ ...scope, buildId })).ok);

    assert.ok((await cancelBuild({ ...scope, buildId })).ok);
    assert.equal(await state(), "CANCELLED");
    const output = await partStock(scenario.workspaceId, scenario.outputPartId);
    assert.equal(output.currentStock, "1");
    assert.equal(output.inProductionQty, "0");
    assert.equal((await partStock(scenario.workspaceId, scenario.buildLinePartId)).reservedQty, "0");
  });

  test("cancelling receives a finished unit that was not received yet (#459)", async () => {
    const { scenario, buildId, scope, assemble, state } = await startedBuild(2);
    await assemble(1);

    const cancelled = await cancelBuild({ ...scope, buildId });
    assert.ok(cancelled.ok, JSON.stringify(cancelled));
    assert.equal(await state(), "CANCELLED");

    const output = await partStock(scenario.workspaceId, scenario.outputPartId);
    assert.equal(output.currentStock, "1");
    assert.equal(output.inProductionQty, "0");
    const atOutput = await prisma.partLocationStock.findUniqueOrThrow({
      where: { partId_locationId: { partId: scenario.outputPartId, locationId: scenario.outputLocationId } },
      select: { quantity: true }
    });
    assert.equal(atOutput.quantity.toString(), "1");
    const receipts = await prisma.inventoryEntry.findMany({
      where: { partId: scenario.outputPartId, entryType: "RECEIPT" },
      select: { quantity: true, unitCostPrimary: true, toLocationId: true }
    });
    assert.deepEqual(
      receipts.map((entry) => [entry.quantity.toString(), entry.unitCostPrimary?.toString(), entry.toLocationId]),
      [["1", "1.2", scenario.outputLocationId]],
      "one receipt at the unit's cost (3 × 0.40)"
    );
    assert.equal(await prisma.buildUnitReceipt.count({ where: { buildId } }), 1);

    const component = await partStock(scenario.workspaceId, scenario.buildLinePartId);
    assert.equal(component.currentStock, "3", "unit 1's parts stay consumed");
    assert.equal(component.reservedQty, "0", "unit 2's reservation is released");

    const report = await getStockIntegrityReport({ workspaceId: scenario.workspaceId });
    assert.equal(report.consistent, true, JSON.stringify(report));
  });

  test("cancelling is refused when a finished unit cannot be received, and nothing changes (#459)", async () => {
    const { scenario, buildId, scope, assemble, state } = await startedBuild(2);
    await assemble(1);
    await prisma.storageLocation.update({ where: { id: scenario.outputLocationId }, data: { isArchived: true } });
    const before = {
      output: await partStock(scenario.workspaceId, scenario.outputPartId),
      component: await partStock(scenario.workspaceId, scenario.buildLinePartId)
    };

    const cancelled = await cancelBuild({ ...scope, buildId });
    assert.deepEqual(cancelled, { ok: false, error: "location-archived" });

    assert.equal(await state(), "IN_PROGRESS");
    assert.deepEqual(
      {
        output: await partStock(scenario.workspaceId, scenario.outputPartId),
        component: await partStock(scenario.workspaceId, scenario.buildLinePartId)
      },
      before
    );
    assert.equal(await prisma.buildUnitReceipt.count({ where: { buildId } }), 0);
  });

  test("REST and MCP: receive_build_units and close_build", async () => {
    const { scenario, buildId, assemble } = await startedBuild(3);
    const actor = await resolveMemberActor({ userId: scenario.userId, workspace: { id: scenario.workspaceId } });
    assert.ok(actor);
    await assemble(1);
    await assemble(2);

    const received = await executeOperation(actor, receiveBuildUnitsImplementation, { buildId, unitIndexes: [2] });
    assert.deepEqual(received, { ok: true, data: { buildId, state: "IN_PROGRESS", received: [2], completed: false } });

    const refused = await executeOperation(actor, receiveBuildUnitsImplementation, { buildId, unitIndexes: [3] });
    assert.ok(!refused.ok);
    assert.equal(refused.status, 409);
    assert.equal(refused.error.code, "build-unit-not-finished");

    const build = await executeOperation(actor, getBuildImplementation, { buildId });
    assert.ok(build.ok);
    assert.equal(build.data.unitsFinished, 2);
    assert.equal(build.data.unitsReceived, 1);
    assert.equal(build.data.unitsOpen, 1);

    const closed = await executeOperation(actor, closeBuildImplementation, { buildId });
    assert.deepEqual(closed, { ok: true, data: { buildId, state: "COMPLETED", received: [1] } });
  });
});

describe("builds refuse states nothing can be done with (#465)", () => {
  test("a started build's designator cannot be reassigned to no location", async () => {
    const scenario = await createSplitScenario(uniqueSuffix(), {
      designators: "R1, R2",
      stockA: "10",
      stockB: "10"
    });
    const buildId = await createBuildFor(scenario, 1);
    const line = await firstLineId(buildId);
    await setAllocations(scenario, line.id, [
      { partId: scenario.partAId, sourceLocationId: scenario.locationAId, quantity: 2 }
    ]);
    const started = await startBuild({ userId: scenario.userId, workspaceId: scenario.workspaceId, buildId });
    assert.ok(started.ok, JSON.stringify(started));
    const rowsOf = () =>
      prisma.buildDesignatorAssignment.findMany({
        where: { buildLineItem: { buildId } },
        orderBy: [{ unitIndex: "asc" }, { designator: "asc" }],
        select: { id: true, partId: true, sourceLocationId: true, assembled: true }
      });
    const rows = await rowsOf();
    const before = {
      rows,
      partA: await partStock(scenario.workspaceId, scenario.partAId),
      partB: await partStock(scenario.workspaceId, scenario.partBId)
    };

    const refused = await reassignDesignatorAssignment({
      userId: scenario.userId,
      workspaceId: scenario.workspaceId,
      assignmentId: rows[0]!.id,
      partId: scenario.partBId,
      sourceLocationId: null
    });
    assert.deepEqual(refused, { ok: false, error: "source-location-required" });

    // REST and MCP no longer offer "no location": the schema refuses it.
    const actor = await resolveMemberActor({ userId: scenario.userId, workspace: { id: scenario.workspaceId } });
    assert.ok(actor);
    const viaApi = await executeOperation(actor, reassignBuildDesignatorImplementation, {
      buildId,
      assignmentId: rows[0]!.id,
      partId: scenario.partBId,
      sourceLocationId: null
    });
    assert.ok(!viaApi.ok);
    assert.equal(viaApi.status, 400);
    assert.equal(viaApi.error.code, "invalid-input");

    assert.deepEqual(
      {
        rows: await rowsOf(),
        partA: await partStock(scenario.workspaceId, scenario.partAId),
        partB: await partStock(scenario.workspaceId, scenario.partBId)
      },
      before
    );
  });

  test("a revision without designators cannot be built, and such a build cannot start", async () => {
    const suffix = uniqueSuffix();
    const { workspaceId, userId, unitId } = await createWorkspaceWithOwner(suffix);
    const design = await createDesign({
      userId,
      workspaceId,
      workspaceName: `Builds Workspace ${suffix}`,
      name: "Empty board",
      catalogNumber: `EMPTY-${suffix}`,
      unitId
    });
    assert.ok(design.ok, JSON.stringify(design));
    const revision = await prisma.designRevision.findFirstOrThrow({
      where: { workspaceId, designId: design.id },
      select: { id: true, design: { select: { outputPartId: true } } }
    });
    const outputLocation = await createLocation(workspaceId, `Output ${suffix}`, `output-${suffix}`);
    const outputBefore = await partStock(workspaceId, revision.design.outputPartId);

    const created = await createBuild({
      userId,
      workspaceId,
      designRevisionId: revision.id,
      targetQuantity: 2,
      outputLocationId: outputLocation.id
    });
    assert.deepEqual(created, { ok: false, error: "nothing-to-assemble" });
    assert.equal(await prisma.build.count({ where: { workspaceId } }), 0);
    assert.deepEqual(await partStock(workspaceId, revision.design.outputPartId), outputBefore);

    // A build made before the rule (no lines) is refused at start and stays allocating.
    const legacy = await prisma.build.create({
      data: {
        workspaceId,
        designRevisionId: revision.id,
        targetQuantity: 2,
        outputLocationId: outputLocation.id,
        state: "ALLOCATING"
      },
      select: { id: true }
    });
    const started = await startBuild({ userId, workspaceId, buildId: legacy.id });
    assert.deepEqual(started, { ok: false, error: "nothing-to-assemble" });
    const after = await prisma.build.findUniqueOrThrow({ where: { id: legacy.id }, select: { state: true } });
    assert.equal(after.state, "ALLOCATING");
    assert.deepEqual(await partStock(workspaceId, revision.design.outputPartId), outputBefore);
  });

  test("a location any build refers to cannot be deleted, whatever the build's state", async () => {
    const scenario = await createScenario(uniqueSuffix(), { stockAtSource: "6" });
    const { buildId, lineId } = await createAndAllocateBuild(scenario, 1);
    const started = await startBuild({ userId: scenario.userId, workspaceId: scenario.workspaceId, buildId });
    assert.ok(started.ok, JSON.stringify(started));
    const cancelled = await cancelBuild({ userId: scenario.userId, workspaceId: scenario.workspaceId, buildId });
    assert.ok(cancelled.ok, JSON.stringify(cancelled));

    // Point each kind of reference of the cancelled build at its own, otherwise unused location.
    const asAllocationSource = await createLocation(scenario.workspaceId, "Allocation only", "allocation-only");
    const asDesignatorSource = await createLocation(scenario.workspaceId, "Designator only", "designator-only");
    await prisma.buildLineAllocation.create({
      data: {
        workspaceId: scenario.workspaceId,
        buildLineItemId: lineId,
        partId: scenario.buildLinePartId,
        sourceLocationId: asAllocationSource.id,
        quantity: 1
      }
    });
    await prisma.buildDesignatorAssignment.updateMany({
      where: { buildLineItemId: lineId },
      data: { sourceLocationId: asDesignatorSource.id }
    });
    assert.equal(
      await prisma.buildLineAllocation.count({ where: { sourceLocationId: asAllocationSource.id } }) > 0,
      true
    );
    assert.equal(
      await prisma.buildDesignatorAssignment.count({ where: { sourceLocationId: asDesignatorSource.id } }) > 0,
      true
    );

    for (const locationId of [scenario.outputLocationId, asAllocationSource.id, asDesignatorSource.id]) {
      await assert.rejects(
        deleteStorageLocation({ workspaceId: scenario.workspaceId, locationId }),
        { message: "location-in-use" }
      );
      assert.ok(await prisma.storageLocation.findUnique({ where: { id: locationId } }));
    }

    // An unused location still goes.
    const unused = await createLocation(scenario.workspaceId, "Unused", "unused");
    await deleteStorageLocation({ workspaceId: scenario.workspaceId, locationId: unused.id });
    assert.equal(await prisma.storageLocation.findUnique({ where: { id: unused.id } }), null);
  });
});
