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
import { analyzeShortage } from "../../src/server/designs/shortageAnalysis";
import { createInventoryEntry } from "../../src/server/inventory/entryMutations";
import { createBuild, getBuildDetail } from "../../src/server/builds/builds";

/**
 * Opening a build, creating one and analysing a shortage must not send queries per candidate
 * part (#380). Counted, not timed: the same design is set up with few and with many parts
 * matching its unpinned line, and each operation must send exactly as many statements for both.
 */

async function createScenario(matchingParts: number) {
  const suffix = randomBytes(4).toString("hex");
  await ensurePermissions();
  const { workspaceId, userId } = await prisma.$transaction(async (tx) => {
    const user = await tx.user.create({
      data: { email: `query-counts-${suffix}@ohmsweetohm.local`, emailVerified: true, name: "Q" }
    });
    const workspace = await tx.workspace.create({
      data: { name: `Query counts ${suffix}`, slug: `query-counts-${suffix}` }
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
  const resistance = await prisma.attribute.create({
    data: {
      workspaceId,
      name: "Resistance",
      normalizedName: "resistance",
      type: "QUANTITY",
      baseUnitSymbol: "Ω"
    },
    select: { id: true }
  });
  const category = await prisma.partCategory.create({
    data: { workspaceId, name: "Resistors" },
    select: { id: true }
  });
  await prisma.partCategoryClosure.create({
    data: { workspaceId, ancestorId: category.id, descendantId: category.id, depth: 0 }
  });
  const locations = [];
  for (const name of ["A", "B", "C", "Output"]) {
    locations.push(
      await prisma.storageLocation.create({
        data: { workspaceId, name, normalizedName: name.toLowerCase() },
        select: { id: true }
      })
    );
  }

  const partIds: string[] = [];
  for (let index = 0; index < matchingParts + 1; index += 1) {
    const matches = index < matchingParts;
    const part = await prisma.part.create({
      data: {
        workspaceId,
        unitId,
        manufacturerId: manufacturer.id,
        catalogNumber: `R-${String(index).padStart(3, "0")}`,
        primaryCategoryId: category.id,
        attributeValues: {
          create: [
            {
              workspaceId,
              attributeId: resistance.id,
              quantityBaseValue: matches ? "1000" : "2200",
              displayValue: matches ? "1 kΩ" : "2.2 kΩ"
            }
          ]
        }
      },
      select: { id: true }
    });
    partIds.push(part.id);
    // Two movements at two locations per part, so every candidate has location balances.
    for (const location of [locations[index % 3], locations[(index + 1) % 3]]) {
      await createInventoryEntry({
        workspaceId,
        partId: part.id,
        entryType: "RECEIPT",
        quantity: "50",
        toLocationId: location.id
      });
    }
  }

  const design = await createDesign({
    userId,
    workspaceId,
    workspaceName: `Query counts ${suffix}`,
    name: "Board",
    catalogNumber: `BOARD-${suffix}`,
    unitId
  });
  assert.ok(design.ok, JSON.stringify(design));
  const revision = await prisma.designRevision.findFirstOrThrow({
    where: { workspaceId, designId: design.id },
    select: { id: true }
  });
  for (const input of [
    {
      designators: "R1, R2, R3",
      categoryId: category.id,
      matchers: [{ attributeId: resistance.id, operator: "EQ" as const, rawValue: "1kΩ" }]
    },
    { designators: "R4, R5", pinnedPartId: partIds[0], matchers: [] }
  ]) {
    const line = await createBomLineItem({ userId, workspaceId, revisionId: revision.id, input });
    assert.ok(line.ok, JSON.stringify(line));
  }

  return { workspaceId, userId, revisionId: revision.id, outputLocationId: locations[3].id };
}

async function measure(matchingParts: number) {
  const scenario = await createScenario(matchingParts);
  const { workspaceId, userId, revisionId, outputLocationId } = scenario;

  const shortage = await countQueries(() =>
    analyzeShortage({ userId, workspaceId, revisionId, targetQuantity: 2 })
  );
  assert.equal(shortage.result.lines[0]?.matchCount, matchingParts);

  const created = await countQueries(() =>
    createBuild({ userId, workspaceId, designRevisionId: revisionId, targetQuantity: 2, outputLocationId })
  );
  assert.ok(created.result.ok, JSON.stringify(created.result));
  const buildId = created.result.data.id;

  const opened = await countQueries(() => getBuildDetail({ userId, workspaceId, buildId }));
  assert.equal(opened.result?.lines[0]?.matchCandidates.length, matchingParts);
  assert.equal(opened.result?.lines[0]?.partBalances.length, matchingParts);

  return { shortage: shortage.queries, create: created.queries, open: opened.queries };
}

describe("build and shortage query counts (#380)", () => {
  test("the app's Prisma client is the counting one", () => {
    assert.equal(appPrisma, queryCountingPrisma);
  });

  test("opening a build, creating one and analysing a shortage send no queries per candidate part", async () => {
    const few = await measure(2);
    const many = await measure(12);

    assert.ok(few.shortage > 0 && few.create > 0 && few.open > 0, JSON.stringify(few));
    assert.deepEqual(many, few, `queries with 2 candidates ${JSON.stringify(few)}, with 12 ${JSON.stringify(many)}`);
  });
});
