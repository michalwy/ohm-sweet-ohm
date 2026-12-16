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
import { createBomLineItem } from "../../src/server/designs/bomLineItems";
import { createInventoryEntry } from "../../src/server/inventory/entryMutations";
import { patchStorageLocation } from "../../src/server/inventory/locationMutations";
import {
  assembleBuildUnit,
  cancelBuild,
  createBuild,
  startBuild
} from "../../src/server/builds/builds";

/**
 * #376: a location that a build which is not completed or cancelled will still issue from or
 * assemble into cannot be archived, because archived locations take no new movements (ADR 0013).
 * #390: the same holds for making such a location organizational.
 */

async function createScenario() {
  const suffix = randomBytes(4).toString("hex");
  await ensurePermissions();
  const { workspaceId, userId } = await prisma.$transaction(async (tx) => {
    const user = await tx.user.create({
      data: { email: `loc-guard-${suffix}@ohmsweetohm.local`, emailVerified: true, name: "Guard" }
    });
    const workspace = await tx.workspace.create({
      data: { name: `Location Guards ${suffix}`, slug: `loc-guard-${suffix}` }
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
  assert.ok(unitId);

  const manufacturer = await prisma.organization.create({
    data: { workspaceId, name: `Maker ${suffix}`, normalizedName: `maker-${suffix}` },
    select: { id: true }
  });
  const component = await prisma.part.create({
    data: { workspaceId, unitId, manufacturerId: manufacturer.id, catalogNumber: `RES-${suffix}` },
    select: { id: true }
  });

  const location = (name: string) =>
    prisma.storageLocation.create({
      data: { workspaceId, name, normalizedName: name.toLowerCase(), isAssignable: true },
      select: { id: true }
    });
  const source = await location("Source");
  const output = await location("Output");
  const spare = await location("Spare");

  await createInventoryEntry({
    workspaceId,
    partId: component.id,
    entryType: "RECEIPT",
    quantity: "4",
    toLocationId: source.id
  });

  const design = await createDesign({
    userId,
    workspaceId,
    workspaceName: `Location Guards ${suffix}`,
    name: "Board",
    catalogNumber: `BOARD-${suffix}`,
    unitId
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
    input: { designators: "R1, R2", pinnedPartId: component.id, categoryId: null, matchers: [] }
  });
  assert.ok(line.ok, JSON.stringify(line));

  const build = await createBuild({
    userId,
    workspaceId,
    designRevisionId: revision.id,
    targetQuantity: 2,
    outputLocationId: output.id
  });
  assert.ok(build.ok, JSON.stringify(build));

  return {
    workspaceId,
    userId,
    buildId: build.data.id,
    sourceId: source.id,
    outputId: output.id,
    spareId: spare.id
  };
}

async function archive(workspaceId: string, id: string) {
  try {
    await patchStorageLocation({ workspaceId, id, isArchived: true });
    return "archived";
  } catch (error) {
    return (error as Error).message;
  }
}

async function makeOrganizational(workspaceId: string, id: string) {
  try {
    await patchStorageLocation({ workspaceId, id, isAssignable: false });
    return "organizational";
  } catch (error) {
    return (error as Error).message;
  }
}

describe("making a location a build uses organizational (#390)", () => {
  test("refused while the build is not completed or cancelled, allowed after cancelling", async () => {
    const scenario = await createScenario();
    const { workspaceId, userId, buildId } = scenario;

    // Output location while allocating, and again once started.
    assert.equal(
      await makeOrganizational(workspaceId, scenario.outputId),
      "location-used-by-active-build"
    );
    const started = await startBuild({ userId, workspaceId, buildId });
    assert.ok(started.ok, JSON.stringify(started));
    assert.equal(
      await makeOrganizational(workspaceId, scenario.outputId),
      "location-used-by-active-build"
    );
    // A location no build uses is unaffected.
    assert.equal(await makeOrganizational(workspaceId, scenario.spareId), "organizational");

    // The source still holds stock, so the stock rule answers first.
    assert.equal(await makeOrganizational(workspaceId, scenario.sourceId), "location-has-stock");

    const cancelled = await cancelBuild({ userId, workspaceId, buildId });
    assert.ok(cancelled.ok, JSON.stringify(cancelled));
    assert.equal(await makeOrganizational(workspaceId, scenario.outputId), "organizational");
  });
});

describe("archiving a location a build uses (#376)", () => {
  test("refused while the build allocates, is started or in progress; allowed once completed", async () => {
    const scenario = await createScenario();
    const { workspaceId, userId, buildId } = scenario;

    // Allocating: the output location and the allocation's source.
    assert.equal(await archive(workspaceId, scenario.outputId), "location-used-by-active-build");
    const allocation = await prisma.buildLineAllocation.findFirstOrThrow({
      where: { buildLineItem: { buildId } },
      select: { sourceLocationId: true }
    });
    assert.equal(allocation.sourceLocationId, scenario.sourceId);
    // The source still holds stock, so the stock rule answers first (the next test empties it).
    assert.equal(await archive(workspaceId, scenario.sourceId), "location-has-stock");
    assert.equal(await archive(workspaceId, scenario.spareId), "archived");

    const started = await startBuild({ userId, workspaceId, buildId });
    assert.ok(started.ok, JSON.stringify(started));
    assert.equal(await archive(workspaceId, scenario.outputId), "location-used-by-active-build");

    const unit1 = await assembleBuildUnit({ userId, workspaceId, buildId, unitIndex: 1 });
    assert.ok(unit1.ok, JSON.stringify(unit1));
    assert.equal(
      (await prisma.build.findUniqueOrThrow({ where: { id: buildId } })).state,
      "IN_PROGRESS"
    );
    assert.equal(await archive(workspaceId, scenario.outputId), "location-used-by-active-build");

    const unit2 = await assembleBuildUnit({ userId, workspaceId, buildId, unitIndex: 2 });
    assert.ok(unit2.ok, JSON.stringify(unit2));
    assert.equal(
      (await prisma.build.findUniqueOrThrow({ where: { id: buildId } })).state,
      "COMPLETED"
    );

    // The build consumed all four parts from the source, which is now empty and free.
    assert.equal(await archive(workspaceId, scenario.sourceId), "archived");
    // The output holds the two assembled boards, so only the stock rule still applies.
    assert.equal(await archive(workspaceId, scenario.outputId), "location-has-stock");
  });

  test("a source with no stock left is refused while the build uses it, and freed by cancelling", async () => {
    const scenario = await createScenario();
    const { workspaceId, userId, buildId } = scenario;

    // Move the stock away: the allocation still names the source, which now holds nothing.
    await createInventoryEntry({
      workspaceId,
      partId: (await prisma.buildLineAllocation.findFirstOrThrow({
        where: { buildLineItem: { buildId } },
        select: { partId: true }
      })).partId,
      entryType: "TRANSFER",
      quantity: "4",
      fromLocationId: scenario.sourceId,
      toLocationId: scenario.spareId
    });

    assert.equal(await archive(workspaceId, scenario.sourceId), "location-used-by-active-build");
    assert.equal(await archive(workspaceId, scenario.outputId), "location-used-by-active-build");

    const cancelled = await cancelBuild({ userId, workspaceId, buildId });
    assert.ok(cancelled.ok, JSON.stringify(cancelled));

    assert.equal(await archive(workspaceId, scenario.sourceId), "archived");
    assert.equal(await archive(workspaceId, scenario.outputId), "archived");
  });
});
