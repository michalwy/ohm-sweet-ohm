import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { Prisma } from "../../src/generated/prisma/client";
import { prisma } from "../../src/server/db/prisma";
import {
  ensureDefaultUnitsForWorkspace,
  getDefaultPartUnitId
} from "../../src/server/units/defaultUnits";
import { createDesign } from "../../src/server/designs/designs";
import { createBomLineItem } from "../../src/server/designs/bomLineItems";
import { createInventoryEntry } from "../../src/server/inventory/entryMutations";
import { StockReservedByBuildError } from "../../src/server/inventory/stockReservedError";
import { assembleBuildUnit, createBuild, startBuild } from "../../src/server/builds/builds";
import { createApiTestWorkspace, uniqueSuffix } from "./apiFixtures";

/**
 * A transfer never leaves a build reservation without stock at its location (#460, ADR 0036): a
 * reservation follows whole designators, so a transfer that would leave either location holding less
 * than is reserved there is refused with `stock-reserved-by-build` and nothing moves.
 *
 * The cases of the issue run twice: for a whole-number part in units of 1 (10 at A, two designators
 * of 4), and for a divisible part in units of 0.125 (1.25 at A, two designators of 0.5).
 */

type Workshop = Awaited<ReturnType<typeof createWorkshop>>;

async function createWorkshop(label: string, step: Prisma.Decimal) {
  const { workspace, owner } = await createApiTestWorkspace(label);
  const workspaceId = workspace.id;
  const suffix = uniqueSuffix();
  const divisible = !step.isInteger();

  await ensureDefaultUnitsForWorkspace(prisma, workspaceId);
  const unitId = (await getDefaultPartUnitId(prisma, workspaceId)) as string;
  const manufacturer = await prisma.organization.create({
    data: { workspaceId, name: `Maker ${suffix}`, normalizedName: `maker-${suffix}` },
    select: { id: true }
  });
  const part = await prisma.part.create({
    data: { workspaceId, unitId, manufacturerId: manufacturer.id, catalogNumber: `SCR-${suffix}`, divisible },
    select: { id: true }
  });
  const location = (name: string) =>
    prisma.storageLocation.create({
      data: { workspaceId, name, normalizedName: name.toLowerCase(), isAssignable: true },
      select: { id: true }
    });

  const workshop = {
    workspaceId,
    userId: owner.id,
    unitId,
    partId: part.id,
    step,
    a: (await location("Drawer A")).id,
    b: (await location("Drawer B")).id,
    output: (await location("Output")).id
  };

  return workshop;
}

/** `units` steps of the workshop's part, as a decimal string. */
function q(workshop: Workshop, units: number) {
  return workshop.step.times(units).toFixed();
}

async function move(
  workshop: Workshop,
  input: { entryType: "RECEIPT" | "TRANSFER"; units: number; fromLocationId?: string; toLocationId?: string }
): Promise<"ok" | string | StockReservedByBuildError> {
  const { units, ...rest } = input;
  try {
    await createInventoryEntry({
      workspaceId: workshop.workspaceId,
      partId: workshop.partId,
      quantity: q(workshop, units),
      ...rest
    });
    return "ok";
  } catch (error) {
    if (error instanceof StockReservedByBuildError) return error;
    return (error as Error).message;
  }
}

/** A started build of one board whose two designators take 4 steps each, reserved at Drawer A. */
async function startBoardBuild(workshop: Workshop) {
  const { workspaceId, userId } = workshop;
  const design = await createDesign({
    userId,
    workspaceId,
    workspaceName: "Transfers",
    name: "Board",
    catalogNumber: `Board-${uniqueSuffix()}`,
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
      designators: "S1, S2",
      pinnedPartId: workshop.partId,
      categoryId: null,
      matchers: [],
      quantityPerDesignator: q(workshop, 4)
    }
  });
  assert.ok(line.ok, JSON.stringify(line));
  const build = await createBuild({
    userId,
    workspaceId,
    designRevisionId: revision.id,
    targetQuantity: 1,
    outputLocationId: workshop.output
  });
  assert.ok(build.ok, JSON.stringify(build));
  const started = await startBuild({ userId, workspaceId, buildId: build.data.id });
  assert.ok(started.ok, JSON.stringify(started));
  return build.data.id;
}

/** Stock and reserved quantity at a location, in steps. */
async function at(workshop: Workshop, locationId: string) {
  const [stock, reserved] = await Promise.all([
    prisma.partLocationStock.findUnique({
      where: { partId_locationId: { partId: workshop.partId, locationId } },
      select: { quantity: true }
    }),
    prisma.buildDesignatorAssignment.aggregate({
      where: { partId: workshop.partId, sourceLocationId: locationId, assembled: false },
      _sum: { quantity: true }
    })
  ]);
  const steps = (value: Prisma.Decimal | null | undefined) =>
    new Prisma.Decimal(value ?? 0).div(workshop.step).toNumber();
  return { stock: steps(stock?.quantity), reserved: steps(reserved._sum.quantity) };
}

/** 10 steps at A and a started build holding two designators of 4 steps there (2 free). */
async function scenario(label: string, step: Prisma.Decimal) {
  const workshop = await createWorkshop(label, step);
  assert.equal(await move(workshop, { entryType: "RECEIPT", units: 10, toLocationId: workshop.a }), "ok");
  const buildId = await startBoardBuild(workshop);
  assert.deepEqual(await at(workshop, workshop.a), { stock: 10, reserved: 8 });
  return { workshop, buildId };
}

for (const [kind, step] of [
  ["whole-number part, designators of 4", new Prisma.Decimal(1)],
  ["divisible part, designators of 0.5", new Prisma.Decimal("0.125")]
] as const) {
  describe(`a transfer never leaves a reservation without stock (#460), ${kind}`, () => {
    test("a transfer that would leave the destination short is refused and changes nothing", async () => {
      const { workshop, buildId } = await scenario("xfer-short", step);

      const refused = await move(workshop, {
        entryType: "TRANSFER",
        units: 3,
        fromLocationId: workshop.a,
        toLocationId: workshop.b
      });
      assert.ok(refused instanceof StockReservedByBuildError, String(refused));
      assert.equal(refused.details.locationId, workshop.a);
      assert.equal(refused.details.requestedQuantity, q(workshop, 3));
      assert.equal(refused.details.freeQuantity, q(workshop, 2));
      assert.equal(refused.details.buildIds, buildId);

      assert.deepEqual(await at(workshop, workshop.a), { stock: 10, reserved: 8 });
      assert.deepEqual(await at(workshop, workshop.b), { stock: 0, reserved: 0 });
      assert.equal(
        await prisma.inventoryEntry.count({ where: { partId: workshop.partId, entryType: "TRANSFER" } }),
        0
      );
    });

    test("a transfer of the free stock moves only free stock", async () => {
      const { workshop } = await scenario("xfer-free", step);

      assert.equal(
        await move(workshop, { entryType: "TRANSFER", units: 2, fromLocationId: workshop.a, toLocationId: workshop.b }),
        "ok"
      );
      assert.deepEqual(await at(workshop, workshop.a), { stock: 8, reserved: 8 });
      assert.deepEqual(await at(workshop, workshop.b), { stock: 2, reserved: 0 });
    });

    test("a transfer that covers a whole designator carries its reservation, and the build assembles", async () => {
      const { workshop, buildId } = await scenario("xfer-whole", step);

      assert.equal(
        await move(workshop, { entryType: "TRANSFER", units: 6, fromLocationId: workshop.a, toLocationId: workshop.b }),
        "ok"
      );
      assert.deepEqual(await at(workshop, workshop.a), { stock: 4, reserved: 4 });
      assert.deepEqual(await at(workshop, workshop.b), { stock: 6, reserved: 4 });

      const assembled = await assembleBuildUnit({
        userId: workshop.userId,
        workspaceId: workshop.workspaceId,
        buildId,
        unitIndex: 1
      });
      assert.ok(assembled.ok, JSON.stringify(assembled));
      assert.deepEqual(await at(workshop, workshop.a), { stock: 0, reserved: 0 });
      assert.deepEqual(await at(workshop, workshop.b), { stock: 2, reserved: 0 });
    });

    test("a transfer to a location with enough free stock carries the reservation along", async () => {
      const { workshop } = await scenario("xfer-room", step);
      assert.equal(await move(workshop, { entryType: "RECEIPT", units: 5, toLocationId: workshop.b }), "ok");

      assert.equal(
        await move(workshop, { entryType: "TRANSFER", units: 3, fromLocationId: workshop.a, toLocationId: workshop.b }),
        "ok"
      );
      // One designator (4) follows: A 7 holding 4 reserved, B 8 holding 4 reserved.
      assert.deepEqual(await at(workshop, workshop.a), { stock: 7, reserved: 4 });
      assert.deepEqual(await at(workshop, workshop.b), { stock: 8, reserved: 4 });
    });
  });
}
