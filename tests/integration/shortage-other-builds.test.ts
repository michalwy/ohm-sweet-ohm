import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { randomBytes } from "node:crypto";

import { prisma } from "../../src/server/db/prisma";
import { ensurePermissions } from "../../src/server/workspaces/createWorkspace";
import {
  ensureDefaultUnitsForWorkspace,
  getDefaultPartUnitId
} from "../../src/server/units/defaultUnits";
import { createDesign } from "../../src/server/designs/designs";
import { analyzeShortage } from "../../src/server/designs/shortageAnalysis";
import { createInventoryEntry } from "../../src/server/inventory/entryMutations";
import { createBuild, getBuildDetail, startBuild } from "../../src/server/builds/builds";

/**
 * #420 (the owner, 2026-12-16, audit Q14): shortage analysis and the allocation pre-fill treat what
 * other builds hold — allocations of builds still being allocated, reservations of started ones —
 * as not available, and the analysis names the builds holding it.
 */

function uniqueSuffix() {
  return randomBytes(4).toString("hex");
}

type Scenario = {
  workspaceId: string;
  userId: string;
  revisionId: string;
  partId: string;
  locationId: string;
  designName: string;
};

/** A workspace with one part (10 on hand unless told otherwise) and a design whose one BOM line needs it once per unit. */
async function createScenario(options: { onHand?: number; onOrder?: number } = {}): Promise<Scenario> {
  const suffix = uniqueSuffix();
  await ensurePermissions();
  const { workspaceId, userId } = await prisma.$transaction(async (tx) => {
    const user = await tx.user.create({
      data: { email: `holders-${suffix}@ohmsweetohm.local`, emailVerified: true, name: "Holders User" }
    });
    const workspace = await tx.workspace.create({
      data: { name: `Holders Workspace ${suffix}`, slug: `holders-${suffix}` }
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
  const manufacturer = await prisma.organization.create({
    data: { workspaceId, name: "ACME", normalizedName: "acme" },
    select: { id: true }
  });
  const part = await prisma.part.create({
    data: { workspaceId, unitId, manufacturerId: manufacturer.id, catalogNumber: `CAP-${suffix}` },
    select: { id: true }
  });
  const location = await prisma.storageLocation.create({
    data: { workspaceId, name: `Drawer ${suffix}`, normalizedName: `drawer-${suffix}`, isAssignable: true },
    select: { id: true }
  });
  const onHand = options.onHand ?? 10;
  if (onHand > 0) {
    await createInventoryEntry({
      workspaceId,
      partId: part.id,
      entryType: "RECEIPT",
      quantity: String(onHand),
      toLocationId: location.id
    });
  }
  if (options.onOrder) {
    await prisma.part.update({ where: { id: part.id }, data: { onOrderQty: options.onOrder } });
  }

  const designName = `Widget ${suffix}`;
  const created = await createDesign({
    userId,
    workspaceId,
    workspaceName: `Holders Workspace ${suffix}`,
    name: designName,
    catalogNumber: `WIDGET-${suffix}`,
    unitId
  });
  assert.ok(created.ok);
  const revision = await prisma.designRevision.findFirstOrThrow({
    where: { designId: created.ok ? created.id : "" },
    select: { id: true }
  });
  await prisma.bomLineItem.create({
    data: { workspaceId, revisionId: revision.id, designators: "C1", quantity: 1, pinnedPartId: part.id }
  });

  return { workspaceId, userId, revisionId: revision.id, partId: part.id, locationId: location.id, designName };
}

async function newBuild(s: Scenario, targetQuantity: number): Promise<string> {
  const result = await createBuild({
    userId: s.userId,
    workspaceId: s.workspaceId,
    designRevisionId: s.revisionId,
    targetQuantity,
    outputLocationId: s.locationId
  });
  assert.ok(result.ok, JSON.stringify(result));
  return result.ok ? result.data.id : "";
}

async function allocatedEntries(s: Scenario, buildId: string) {
  const detail = await getBuildDetail({ userId: s.userId, workspaceId: s.workspaceId, buildId });
  assert.ok(detail);
  return detail!.lines.flatMap((line) =>
    line.allocations.map((allocation) => ({
      partId: allocation.part.id,
      sourceLocationId: allocation.sourceLocation?.id ?? null,
      quantity: allocation.quantity
    }))
  );
}

function analyze(s: Scenario, targetQuantity: number, extra: { buildId?: string; canReadBuilds?: boolean } = {}) {
  return analyzeShortage({
    userId: s.userId,
    workspaceId: s.workspaceId,
    revisionId: s.revisionId,
    targetQuantity,
    ...extra
  });
}

describe("shortage analysis counts what other builds hold (#420)", () => {
  test("with 10 on hand and two builds allocating 10 each, the second is short 10 and names the first", async () => {
    const s = await createScenario();
    const first = await newBuild(s, 10);
    assert.deepEqual(await allocatedEntries(s, first), [
      { partId: s.partId, sourceLocationId: s.locationId, quantity: 10 }
    ]);

    // The second build is pre-filled from what is left: nothing.
    const second = await newBuild(s, 10);
    assert.deepEqual(await allocatedEntries(s, second), []);

    const forSecond = await analyze(s, 10, { buildId: second });
    const line = forSecond.lines[0]!;
    assert.equal(line.requiredQty, 10);
    assert.equal(line.availableQty, 0);
    assert.equal(line.gapQty, 10);
    assert.equal(line.gapAfterIncomingQty, 10);
    assert.deepEqual(line.heldByOtherBuilds, [
      { buildId: first, designName: s.designName, revisionNumber: 1, state: "ALLOCATING", heldQty: 10 }
    ]);
    assert.deepEqual(
      forSecond.procurement.map((item) => [item.partId, item.shortageQty]),
      [[s.partId, 10]]
    );

    // The first build's own allocation stays available to it.
    const forFirst = await analyze(s, 10, { buildId: first });
    assert.equal(forFirst.lines[0]!.availableQty, 10);
    assert.equal(forFirst.lines[0]!.gapQty, 0);
    assert.deepEqual(forFirst.lines[0]!.heldByOtherBuilds, []);
    assert.equal(forFirst.procurement.length, 0);

    // Without a build (a design's panel, a build not created yet) every holding is another build's.
    const planned = await analyze(s, 10);
    assert.equal(planned.lines[0]!.availableQty, 0);
    assert.deepEqual(
      planned.lines[0]!.heldByOtherBuilds.map((holder) => holder.buildId),
      [first]
    );
  });

  test("a started build's reservation is held from the others and stays available to itself", async () => {
    const s = await createScenario();
    const first = await newBuild(s, 6);
    const started = await startBuild({ userId: s.userId, workspaceId: s.workspaceId, buildId: first });
    assert.ok(started.ok, JSON.stringify(started));
    const second = await newBuild(s, 6);
    assert.deepEqual(await allocatedEntries(s, second), [
      { partId: s.partId, sourceLocationId: s.locationId, quantity: 4 }
    ]);

    // A third build sees 10 − 6 reserved − 4 allocated = 0, and both holders, most held first.
    const planned = await analyze(s, 5);
    assert.equal(planned.lines[0]!.availableQty, 0);
    assert.equal(planned.lines[0]!.gapQty, 5);
    assert.deepEqual(
      planned.lines[0]!.heldByOtherBuilds.map((holder) => [holder.buildId, holder.state, holder.heldQty]),
      [
        [first, "STARTED", 6],
        [second, "ALLOCATING", 4]
      ]
    );

    const forFirst = await analyze(s, 6, { buildId: first });
    assert.equal(forFirst.lines[0]!.availableQty, 6);
    assert.equal(forFirst.lines[0]!.gapQty, 0);
    assert.deepEqual(
      forFirst.lines[0]!.heldByOtherBuilds.map((holder) => holder.buildId),
      [second]
    );
  });

  test("allocations against incoming stock reduce what is incoming for the others", async () => {
    const s = await createScenario({ onHand: 0, onOrder: 10 });
    const first = await newBuild(s, 8);
    assert.deepEqual(await allocatedEntries(s, first), [
      { partId: s.partId, sourceLocationId: null, quantity: 8 }
    ]);
    const second = await newBuild(s, 5);
    assert.deepEqual(await allocatedEntries(s, second), [
      { partId: s.partId, sourceLocationId: null, quantity: 2 }
    ]);

    const forSecond = await analyze(s, 5, { buildId: second });
    const line = forSecond.lines[0]!;
    assert.equal(line.availableQty, 0);
    assert.equal(line.incomingQty, 2);
    assert.equal(line.gapAfterIncomingQty, 3);
    assert.deepEqual(
      line.heldByOtherBuilds.map((holder) => [holder.buildId, holder.heldQty]),
      [[first, 8]]
    );
  });

  test("a caller who may not read builds gets the same numbers without the holders", async () => {
    const s = await createScenario();
    const first = await newBuild(s, 10);
    const result = await analyze(s, 10, { canReadBuilds: false });
    assert.equal(result.lines[0]!.availableQty, 0);
    assert.equal(result.lines[0]!.gapQty, 10);
    assert.deepEqual(result.lines[0]!.heldByOtherBuilds, []);

    await assert.rejects(
      analyze(s, 10, { buildId: first, canReadBuilds: false }),
      /workspace-permission-denied/
    );
    await assert.rejects(analyze(s, 10, { buildId: "no-such-build" }), /build-not-found/);
  });

  test("a cancelled build holds nothing", async () => {
    const s = await createScenario();
    const first = await newBuild(s, 10);
    await prisma.build.update({ where: { id: first }, data: { state: "CANCELLED" } });
    // A cancelled build's rows may linger; only builds in a holding state count.
    await prisma.part.update({ where: { id: s.partId }, data: { allocatedQty: 0 } });
    const result = await analyze(s, 10);
    assert.equal(result.lines[0]!.availableQty, 10);
    assert.deepEqual(result.lines[0]!.heldByOtherBuilds, []);
  });
});
