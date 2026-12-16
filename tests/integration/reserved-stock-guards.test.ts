import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { prisma } from "../../src/server/db/prisma";
import { POST as createEntry } from "../../src/app/api/v1/inventory/entries/route";
import { POST as startBuildRoute } from "../../src/app/api/v1/builds/[buildId]/start/route";
import {
  ensureDefaultUnitsForWorkspace,
  getDefaultPartUnitId
} from "../../src/server/units/defaultUnits";
import { createDesign } from "../../src/server/designs/designs";
import { createBomLineItem } from "../../src/server/designs/bomLineItems";
import { createInventoryEntry } from "../../src/server/inventory/entryMutations";
import { StockReservedByBuildError } from "../../src/server/inventory/stockReservedError";
import {
  assembleBuildUnit,
  createBuild,
  getBuildDetail,
  reassignDesignatorAssignment,
  setBuildLineAllocations,
  startBuild
} from "../../src/server/builds/builds";
import { bearer, createApiTestWorkspace, createTestToken, uniqueSuffix } from "./apiFixtures";

/**
 * #409 (audit findings H2 and M2, experiments E6 and E13): manual movements and build starts never
 * take stock another build has reserved, and no movement makes stock negative.
 */

type Workshop = Awaited<ReturnType<typeof createWorkshop>>;

async function createWorkshop(label: string) {
  const { workspace, owner } = await createApiTestWorkspace(label);
  const workspaceId = workspace.id;
  const userId = owner.id;
  const suffix = uniqueSuffix();

  await ensureDefaultUnitsForWorkspace(prisma, workspaceId);
  const unitId = (await getDefaultPartUnitId(prisma, workspaceId)) as string;
  assert.ok(unitId);

  const manufacturer = await prisma.organization.create({
    data: { workspaceId, name: `Maker ${suffix}`, normalizedName: `maker-${suffix}` },
    select: { id: true }
  });
  const part = await prisma.part.create({
    data: { workspaceId, unitId, manufacturerId: manufacturer.id, catalogNumber: `RES-${suffix}` },
    select: { id: true, catalogNumber: true }
  });
  const location = (name: string) =>
    prisma.storageLocation.create({
      data: { workspaceId, name, normalizedName: name.toLowerCase(), isAssignable: true },
      select: { id: true }
    });

  return {
    workspaceId,
    workspaceSlug: workspace.slug,
    userId,
    unitId,
    part,
    a: await location("Drawer A"),
    b: await location("Drawer B"),
    output: await location("Output")
  };
}

/** A design whose one BOM line uses `designators` of the workshop's part, and a build of it. */
async function createBoardBuild(
  workshop: Workshop,
  input: { name: string; designators: string; targetQuantity: number }
) {
  const { workspaceId, userId } = workshop;
  const design = await createDesign({
    userId,
    workspaceId,
    workspaceName: "Reserved stock",
    name: input.name,
    catalogNumber: `${input.name}-${uniqueSuffix()}`,
    unitId: workshop.unitId
  });
  assert.ok(design.ok, JSON.stringify(design));
  const revision = await prisma.designRevision.findFirstOrThrow({
    where: { workspaceId, designId: design.id },
    select: { id: true }
  });
  const line = await createBomLineItem({
    userId,
    workspaceId,
    revisionId: revision.id,
    input: {
      designators: input.designators,
      pinnedPartId: workshop.part.id,
      categoryId: null,
      matchers: []
    }
  });
  assert.ok(line.ok, JSON.stringify(line));

  const build = await createBuild({
    userId,
    workspaceId,
    designRevisionId: revision.id,
    targetQuantity: input.targetQuantity,
    outputLocationId: workshop.output.id
  });
  assert.ok(build.ok, JSON.stringify(build));
  const buildLine = await prisma.buildLineItem.findFirstOrThrow({
    where: { buildId: build.data.id },
    select: { id: true }
  });
  return { buildId: build.data.id, lineId: buildLine.id };
}

async function move(
  workshop: Workshop,
  input: {
    entryType: "RECEIPT" | "ISSUE" | "TRANSFER" | "ADJUSTMENT";
    quantity: string;
    fromLocationId?: string;
    toLocationId?: string;
  }
): Promise<"ok" | string | StockReservedByBuildError> {
  try {
    await createInventoryEntry({
      workspaceId: workshop.workspaceId,
      partId: workshop.part.id,
      ...input
    });
    return "ok";
  } catch (error) {
    if (error instanceof StockReservedByBuildError) return error;
    return (error as Error).message;
  }
}

async function stockAt(workshop: Workshop, locationId: string) {
  const row = await prisma.partLocationStock.findUnique({
    where: { partId_locationId: { partId: workshop.part.id, locationId } },
    select: { quantity: true }
  });
  return row ? row.quantity.toString() : "0";
}

async function assertNothingNegative(workspaceId: string) {
  const negativeLocations = await prisma.partLocationStock.count({
    where: { workspaceId, quantity: { lt: 0 } }
  });
  const negativeParts = await prisma.part.count({ where: { workspaceId, currentStock: { lt: 0 } } });
  assert.equal(negativeLocations, 0, "a location's stock went negative");
  assert.equal(negativeParts, 0, "a part's total stock went negative");
}

describe("a manual movement cannot take stock a build has reserved (#409, E6)", () => {
  test("issues and negative adjustments are refused with the free quantity and the build", async () => {
    const workshop = await createWorkshop("reserved-e6");
    assert.equal(await move(workshop, { entryType: "RECEIPT", quantity: "6", toLocationId: workshop.a.id }), "ok");

    // A started build reserves all 6 units at Drawer A.
    const { buildId } = await createBoardBuild(workshop, {
      name: "Board",
      designators: "R1, R2, R3",
      targetQuantity: 2
    });
    const started = await startBuild({ userId: workshop.userId, workspaceId: workshop.workspaceId, buildId });
    assert.ok(started.ok, JSON.stringify(started));

    // E6: a manual issue of the 6 reserved units is refused, naming what is free and who holds it.
    const issued = await move(workshop, { entryType: "ISSUE", quantity: "6", fromLocationId: workshop.a.id });
    assert.ok(issued instanceof StockReservedByBuildError, String(issued));
    assert.deepEqual(issued.details, {
      partId: workshop.part.id,
      catalogNumber: workshop.part.catalogNumber,
      locationId: workshop.a.id,
      locationName: "Drawer A",
      requestedQuantity: "6",
      freeQuantity: "0",
      buildIds: buildId,
      builds: "Board r1 ×2 (6)"
    });

    // One unit, or a negative adjustment, is refused the same way.
    assert.ok(
      (await move(workshop, { entryType: "ISSUE", quantity: "1", fromLocationId: workshop.a.id })) instanceof
        StockReservedByBuildError
    );
    const adjusted = await move(workshop, { entryType: "ADJUSTMENT", quantity: "-1", toLocationId: workshop.a.id });
    assert.ok(adjusted instanceof StockReservedByBuildError, String(adjusted));
    assert.equal(adjusted.details.requestedQuantity, "1");

    // More than the location holds at all is still insufficient-stock.
    assert.equal(
      await move(workshop, { entryType: "ISSUE", quantity: "7", fromLocationId: workshop.a.id }),
      "insufficient-stock"
    );
    assert.equal(await stockAt(workshop, workshop.a.id), "6");

    // Stock beyond the reservation is free to take, and only that.
    assert.equal(await move(workshop, { entryType: "RECEIPT", quantity: "2", toLocationId: workshop.a.id }), "ok");
    const tooMuch = await move(workshop, { entryType: "ISSUE", quantity: "3", fromLocationId: workshop.a.id });
    assert.ok(tooMuch instanceof StockReservedByBuildError, String(tooMuch));
    assert.equal(tooMuch.details.freeQuantity, "2");
    assert.equal(await move(workshop, { entryType: "ISSUE", quantity: "1", fromLocationId: workshop.a.id }), "ok");
    assert.equal(await move(workshop, { entryType: "ADJUSTMENT", quantity: "-1", toLocationId: workshop.a.id }), "ok");
    assert.equal(await stockAt(workshop, workshop.a.id), "6");

    // A transfer may move reserved stock: the reservation goes with it, and the build still assembles.
    assert.equal(
      await move(workshop, {
        entryType: "TRANSFER",
        quantity: "4",
        fromLocationId: workshop.a.id,
        toLocationId: workshop.b.id
      }),
      "ok"
    );
    const atB = await prisma.buildDesignatorAssignment.count({
      where: { buildLineItem: { buildId }, sourceLocationId: workshop.b.id, assembled: false }
    });
    assert.equal(atB, 4);
    // Drawer B's 4 units are all reserved now: they cannot be issued either.
    assert.ok(
      (await move(workshop, { entryType: "ISSUE", quantity: "1", fromLocationId: workshop.b.id })) instanceof
        StockReservedByBuildError
    );

    for (const unitIndex of [1, 2]) {
      const assembled = await assembleBuildUnit({
        userId: workshop.userId,
        workspaceId: workshop.workspaceId,
        buildId,
        unitIndex
      });
      assert.ok(assembled.ok, JSON.stringify(assembled));
    }
    assert.equal(await stockAt(workshop, workshop.a.id), "0");
    assert.equal(await stockAt(workshop, workshop.b.id), "0");
    await assertNothingNegative(workshop.workspaceId);
  });

  test("the REST API answers 409 with the details", async () => {
    const workshop = await createWorkshop("reserved-rest");
    assert.equal(await move(workshop, { entryType: "RECEIPT", quantity: "3", toLocationId: workshop.a.id }), "ok");
    const { buildId } = await createBoardBuild(workshop, { name: "Amp", designators: "R1, R2", targetQuantity: 1 });
    const started = await startBuild({ userId: workshop.userId, workspaceId: workshop.workspaceId, buildId });
    assert.ok(started.ok, JSON.stringify(started));

    const token = await createTestToken(workshop.userId, workshop.workspaceId, { access: "read-write" });
    const response = await createEntry(
      new Request("http://localhost/api/v1/inventory/entries", {
        method: "POST",
        headers: { ...bearer(token.value), "content-type": "application/json" },
        body: JSON.stringify({
          partId: workshop.part.id,
          entryType: "ISSUE",
          quantity: "2",
          fromLocationId: workshop.a.id
        })
      })
    );
    const body = (await response.json()) as { error: { code: string; details?: Record<string, string> } };
    assert.equal(response.status, 409, JSON.stringify(body));
    assert.equal(body.error.code, "stock-reserved-by-build");
    assert.equal(body.error.details?.freeQuantity, "1");
    assert.equal(body.error.details?.builds, "Amp r1 ×1 (2)");
    assert.equal(body.error.details?.buildIds, buildId);
  });
});

describe("a build cannot start on stock another build has reserved (#409, E13)", () => {
  test("the second build is refused at start, not at assembly", async () => {
    const workshop = await createWorkshop("reserved-e13");
    const { workspaceId, userId } = workshop;
    assert.equal(await move(workshop, { entryType: "RECEIPT", quantity: "3", toLocationId: workshop.a.id }), "ok");
    assert.equal(await move(workshop, { entryType: "RECEIPT", quantity: "3", toLocationId: workshop.b.id }), "ok");

    // E13: two builds each allocate 3 from Drawer A (3 more sit at Drawer B).
    const first = await createBoardBuild(workshop, { name: "First", designators: "R1, R2, R3", targetQuantity: 1 });
    const second = await createBoardBuild(workshop, { name: "Second", designators: "R1, R2, R3", targetQuantity: 1 });
    for (const build of [first, second]) {
      const allocated = await setBuildLineAllocations({
        userId,
        workspaceId,
        buildLineItemId: build.lineId,
        entries: [{ partId: workshop.part.id, sourceLocationId: workshop.a.id, quantity: 3 }]
      });
      assert.ok(allocated.ok, JSON.stringify(allocated));
    }

    const firstStarted = await startBuild({ userId, workspaceId, buildId: first.buildId });
    assert.ok(firstStarted.ok, JSON.stringify(firstStarted));

    // The waiting build's allocation now shows a warning, matching what Start will check.
    const detail = await getBuildDetail({ userId, workspaceId, buildId: second.buildId });
    assert.ok(detail);
    assert.deepEqual(
      detail.allocationWarnings.map((warning) => warning.reason),
      ["insufficient-location-stock"]
    );

    const secondStarted = await startBuild({ userId, workspaceId, buildId: second.buildId });
    assert.equal(secondStarted.ok, false);
    assert.ok(!secondStarted.ok);
    assert.equal(secondStarted.error, "stock-reserved-by-build");
    assert.deepEqual(secondStarted.details, {
      partId: workshop.part.id,
      catalogNumber: workshop.part.catalogNumber,
      locationId: workshop.a.id,
      locationName: "Drawer A",
      requestedQuantity: "3",
      freeQuantity: "0",
      buildIds: first.buildId,
      builds: "First r1 ×1 (3)"
    });
    assert.equal(
      (await prisma.build.findUniqueOrThrow({ where: { id: second.buildId } })).state,
      "ALLOCATING"
    );

    // The REST API refuses it the same way, with the details.
    const token = await createTestToken(userId, workspaceId, { access: "read-write" });
    const response = await startBuildRoute(
      new Request(`http://localhost/api/v1/builds/${second.buildId}/start`, {
        method: "POST",
        headers: bearer(token.value)
      }),
      { params: Promise.resolve({ buildId: second.buildId }) }
    );
    const body = (await response.json()) as { error: { code: string; details?: Record<string, string> } };
    assert.equal(response.status, 409, JSON.stringify(body));
    assert.equal(body.error.code, "stock-reserved-by-build");
    assert.equal(body.error.details?.builds, "First r1 ×1 (3)");

    // Allocated from Drawer B instead, it starts.
    const reallocated = await setBuildLineAllocations({
      userId,
      workspaceId,
      buildLineItemId: second.lineId,
      entries: [{ partId: workshop.part.id, sourceLocationId: workshop.b.id, quantity: 3 }]
    });
    assert.ok(reallocated.ok, JSON.stringify(reallocated));
    const restarted = await startBuild({ userId, workspaceId, buildId: second.buildId });
    assert.ok(restarted.ok, JSON.stringify(restarted));

    // A designator cannot be moved onto a location whose stock another build holds…
    const assignment = await prisma.buildDesignatorAssignment.findFirstOrThrow({
      where: { buildLineItem: { buildId: second.buildId }, assembled: false },
      select: { id: true }
    });
    const reassigned = await reassignDesignatorAssignment({
      userId,
      workspaceId,
      assignmentId: assignment.id,
      partId: workshop.part.id,
      sourceLocationId: workshop.a.id
    });
    assert.ok(!reassigned.ok);
    assert.equal(reassigned.error, "stock-reserved-by-build");
    // …but naming its own source again is fine.
    const kept = await reassignDesignatorAssignment({
      userId,
      workspaceId,
      assignmentId: assignment.id,
      partId: workshop.part.id,
      sourceLocationId: workshop.b.id
    });
    assert.ok(kept.ok, JSON.stringify(kept));

    // Both builds assemble in full.
    for (const build of [first, second]) {
      const assembled = await assembleBuildUnit({ userId, workspaceId, buildId: build.buildId, unitIndex: 1 });
      assert.ok(assembled.ok, JSON.stringify(assembled));
    }
    await assertNothingNegative(workspaceId);
  });
});

describe("no movement makes stock negative (#409, Q11)", () => {
  test("issues, transfers and negative adjustments beyond the location's stock are refused", async () => {
    const workshop = await createWorkshop("never-negative");
    assert.equal(await move(workshop, { entryType: "RECEIPT", quantity: "2", toLocationId: workshop.a.id }), "ok");

    assert.equal(
      await move(workshop, { entryType: "ISSUE", quantity: "3", fromLocationId: workshop.a.id }),
      "insufficient-stock"
    );
    assert.equal(
      await move(workshop, {
        entryType: "TRANSFER",
        quantity: "3",
        fromLocationId: workshop.a.id,
        toLocationId: workshop.b.id
      }),
      "insufficient-stock"
    );
    assert.equal(
      await move(workshop, { entryType: "ADJUSTMENT", quantity: "-3", toLocationId: workshop.a.id }),
      "insufficient-stock"
    );
    // A location that never held the part has nothing to take.
    assert.equal(
      await move(workshop, { entryType: "ISSUE", quantity: "1", fromLocationId: workshop.b.id }),
      "insufficient-stock"
    );
    assert.equal(
      await move(workshop, { entryType: "ADJUSTMENT", quantity: "-1", toLocationId: workshop.b.id }),
      "insufficient-stock"
    );

    // Exactly what is there may go, down to zero and no further.
    assert.equal(await move(workshop, { entryType: "ADJUSTMENT", quantity: "-2", toLocationId: workshop.a.id }), "ok");
    assert.equal(await stockAt(workshop, workshop.a.id), "0");
    assert.equal(
      await move(workshop, { entryType: "ISSUE", quantity: "1", fromLocationId: workshop.a.id }),
      "insufficient-stock"
    );
    assert.equal(
      (await prisma.part.findUniqueOrThrow({ where: { id: workshop.part.id } })).currentStock.toString(),
      "0"
    );
    await assertNothingNegative(workshop.workspaceId);
  });
});
