import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { randomBytes } from "node:crypto";

import { prisma } from "./ownerPrisma";
import { ensurePermissions } from "../../src/server/workspaces/createWorkspace";
import {
  ensureDefaultUnitsForWorkspace,
  getDefaultPartUnitId
} from "../../src/server/units/defaultUnits";
import { createDesign } from "../../src/server/designs/designs";
import { analyzeShortage } from "../../src/server/designs/shortageAnalysis";
import { getBomLineItems } from "../../src/server/designs/bomLineItems";

function uniqueSuffix() {
  return randomBytes(4).toString("hex");
}

type TestWorkspace = {
  workspaceId: string;
  workspaceName: string;
  userId: string;
  unitId: string;
  manufacturerId: string;
};

async function createTestWorkspace(suffix: string): Promise<TestWorkspace> {
  await ensurePermissions();

  const workspaceName = `Shortage Test Workspace ${suffix}`;
  const { workspaceId, userId } = await prisma.$transaction(async (tx) => {
    const user = await tx.user.create({
      data: {
        email: `shortage-test-${suffix}@ohmsweetohm.local`,
        emailVerified: true,
        name: "Shortage Test User"
      }
    });

    const workspace = await tx.workspace.create({
      data: { name: workspaceName, slug: `shortage-test-${suffix}` }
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

  const manufacturer = await prisma.organization.create({
    data: { workspaceId, name: "ACME", normalizedName: "acme" },
    select: { id: true }
  });

  return {
    workspaceId,
    workspaceName,
    userId,
    unitId: unitId as string,
    manufacturerId: manufacturer.id
  };
}

async function createLeafPart(
  ws: TestWorkspace,
  catalogNumber: string,
  currentStock: number,
  reservedQty = 0,
  extra?: { categoryId?: string; attributeId?: string; quantityBaseValue?: string }
) {
  return prisma.part.create({
    data: {
      workspaceId: ws.workspaceId,
      unitId: ws.unitId,
      manufacturerId: ws.manufacturerId,
      catalogNumber,
      currentStock,
      reservedQty,
      primaryCategoryId: extra?.categoryId ?? null,
      attributeValues:
        extra?.attributeId && extra.quantityBaseValue
          ? {
              create: [
                {
                  workspaceId: ws.workspaceId,
                  attributeId: extra.attributeId,
                  quantityBaseValue: extra.quantityBaseValue,
                  displayValue: `${extra.quantityBaseValue}`
                }
              ]
            }
          : undefined
    },
    select: { id: true, catalogNumber: true }
  });
}

/** Create a design via the domain helper and return its output part + latest revision ids. */
async function createDesignWithRevision(ws: TestWorkspace, name: string, catalogNumber: string) {
  const result = await createDesign({
    userId: ws.userId,
    workspaceId: ws.workspaceId,
    workspaceName: ws.workspaceName,
    name,
    catalogNumber,
    unitId: ws.unitId
  });
  assert.ok(result.ok, `design ${name} created`);
  const design = await prisma.design.findUniqueOrThrow({
    where: { id: result.ok ? result.id : "" },
    select: {
      id: true,
      outputPartId: true,
      revisions: { orderBy: { revisionNumber: "desc" }, take: 1, select: { id: true } }
    }
  });
  return {
    designId: design.id,
    outputPartId: design.outputPartId,
    revisionId: design.revisions[0]!.id
  };
}

async function addPinnedLine(
  ws: TestWorkspace,
  revisionId: string,
  designators: string,
  quantity: number,
  pinnedPartId: string
) {
  await prisma.bomLineItem.create({
    data: {
      workspaceId: ws.workspaceId,
      revisionId,
      designators,
      quantity,
      pinnedPartId
    }
  });
}

describe("shortage analysis", () => {
  test("sufficient stock yields no shortage and empty procurement", async () => {
    const ws = await createTestWorkspace(uniqueSuffix());
    const design = await createDesignWithRevision(ws, "Widget", "WIDGET-1");
    const partA = await createLeafPart(ws, "PART-A", 10);
    await addPinnedLine(ws, design.revisionId, "R1-R5", 5, partA.id);

    const result = await analyzeShortage({
      userId: ws.userId,
      workspaceId: ws.workspaceId,
      revisionId: design.revisionId,
      targetQuantity: 1
    });

    assert.equal(result.lines.length, 1);
    assert.equal(result.lines[0]!.requiredQty, 5);
    assert.equal(result.lines[0]!.availableQty, 5);
    assert.equal(result.lines[0]!.gapQty, 0);
    assert.equal(result.procurement.length, 0);
    assert.equal(result.cycles.length, 0);
  });

  test("on-order stock is not available now but covers the shortage after delivery (#364)", async () => {
    const ws = await createTestWorkspace(uniqueSuffix());
    const design = await createDesignWithRevision(ws, "Widget", "WIDGET-1");
    const partA = await createLeafPart(ws, "PART-A", 2);
    await prisma.part.update({ where: { id: partA.id }, data: { onOrderQty: 4 } });
    await addPinnedLine(ws, design.revisionId, "R1-R8", 8, partA.id);

    // required 8: 2 on hand, 4 on order → short 6 now, 2 after delivery; buy only 2.
    const result = await analyzeShortage({
      userId: ws.userId,
      workspaceId: ws.workspaceId,
      revisionId: design.revisionId,
      targetQuantity: 1
    });

    const line = result.lines[0]!;
    assert.equal(line.requiredQty, 8);
    assert.equal(line.availableQty, 2);
    assert.equal(line.incomingQty, 4);
    assert.equal(line.gapQty, 6);
    assert.equal(line.gapAfterIncomingQty, 2);
    assert.equal(result.procurement.length, 1);
    assert.equal(result.procurement[0]!.shortageQty, 2);
    assert.equal(result.requiresIncoming, true);
  });

  test("a line covered only after delivery buys nothing and flags incoming (#364)", async () => {
    const ws = await createTestWorkspace(uniqueSuffix());
    const design = await createDesignWithRevision(ws, "Widget", "WIDGET-1");
    // One line covered from stock on hand, one only by stock on order.
    const partA = await createLeafPart(ws, "PART-A", 0);
    const partB = await createLeafPart(ws, "PART-B", 3);
    await prisma.part.update({ where: { id: partA.id }, data: { onOrderQty: 5 } });
    await addPinnedLine(ws, design.revisionId, "R1-R3", 3, partB.id);
    await addPinnedLine(ws, design.revisionId, "R4-R7", 4, partA.id);

    const result = await analyzeShortage({
      userId: ws.userId,
      workspaceId: ws.workspaceId,
      revisionId: design.revisionId,
      targetQuantity: 1
    });

    const [first, second] = result.lines;
    assert.equal(first!.availableQty, 3);
    assert.equal(first!.incomingQty, 0);
    assert.equal(first!.gapQty, 0);
    assert.equal(second!.availableQty, 0);
    assert.equal(second!.incomingQty, 4);
    assert.equal(second!.gapQty, 4);
    assert.equal(second!.gapAfterIncomingQty, 0);
    assert.equal(result.procurement.length, 0);
    assert.equal(result.requiresIncoming, true);
  });

  test("simple shortage reports required/available/gap and procurement", async () => {
    const ws = await createTestWorkspace(uniqueSuffix());
    const design = await createDesignWithRevision(ws, "Widget", "WIDGET-1");
    const partA = await createLeafPart(ws, "PART-A", 2);
    await addPinnedLine(ws, design.revisionId, "R1-R5", 5, partA.id);

    // target 1 → required 5, available 2, gap 3
    const result = await analyzeShortage({
      userId: ws.userId,
      workspaceId: ws.workspaceId,
      revisionId: design.revisionId,
      targetQuantity: 1
    });

    assert.equal(result.lines[0]!.requiredQty, 5);
    assert.equal(result.lines[0]!.availableQty, 2);
    assert.equal(result.lines[0]!.gapQty, 3);
    assert.equal(result.procurement.length, 1);
    assert.equal(result.procurement[0]!.partId, partA.id);
    assert.equal(result.procurement[0]!.shortageQty, 3);
    assert.equal(result.procurement[0]!.candidates.length, 1);
    assert.equal(result.procurement[0]!.candidates[0]!.partId, partA.id);
  });

  test("reserved stock reduces availability", async () => {
    const ws = await createTestWorkspace(uniqueSuffix());
    const design = await createDesignWithRevision(ws, "Widget", "WIDGET-1");
    const partA = await createLeafPart(ws, "PART-A", 10, 8); // available = 2
    await addPinnedLine(ws, design.revisionId, "R1-R5", 5, partA.id);

    const result = await analyzeShortage({
      userId: ws.userId,
      workspaceId: ws.workspaceId,
      revisionId: design.revisionId,
      targetQuantity: 1
    });

    assert.equal(result.lines[0]!.availableQty, 2);
    assert.equal(result.lines[0]!.gapQty, 3);
  });

  test("target quantity multiplies the requirement", async () => {
    const ws = await createTestWorkspace(uniqueSuffix());
    const design = await createDesignWithRevision(ws, "Widget", "WIDGET-1");
    const partA = await createLeafPart(ws, "PART-A", 6);
    await addPinnedLine(ws, design.revisionId, "R1-R2", 2, partA.id);

    // target 5 → required 10, available 6, gap 4
    const result = await analyzeShortage({
      userId: ws.userId,
      workspaceId: ws.workspaceId,
      revisionId: design.revisionId,
      targetQuantity: 5
    });

    assert.equal(result.lines[0]!.requiredQty, 10);
    assert.equal(result.lines[0]!.gapQty, 4);
    assert.equal(result.procurement[0]!.shortageQty, 4);
  });

  test("availability aggregates across all matching parts", async () => {
    const ws = await createTestWorkspace(uniqueSuffix());
    const design = await createDesignWithRevision(ws, "Widget", "WIDGET-1");

    const resistance = await prisma.attribute.create({
      data: {
        workspaceId: ws.workspaceId,
        name: "Resistance",
        normalizedName: "resistance",
        type: "QUANTITY",
        baseUnitSymbol: "Ω"
      },
      select: { id: true }
    });
    const category = await prisma.partCategory.create({
      data: { workspaceId: ws.workspaceId, name: "Resistors" },
      select: { id: true }
    });
    await prisma.partCategoryClosure.create({
      data: {
        workspaceId: ws.workspaceId,
        ancestorId: category.id,
        descendantId: category.id,
        depth: 0
      }
    });

    // Two matching parts, 3 in stock each = 6 available combined.
    await createLeafPart(ws, "R-1k-A", 3, 0, {
      categoryId: category.id,
      attributeId: resistance.id,
      quantityBaseValue: "1000"
    });
    await createLeafPart(ws, "R-1k-B", 3, 0, {
      categoryId: category.id,
      attributeId: resistance.id,
      quantityBaseValue: "1000"
    });

    const line = await prisma.bomLineItem.create({
      data: {
        workspaceId: ws.workspaceId,
        revisionId: design.revisionId,
        designators: "R1-R5",
        quantity: 5,
        categoryId: category.id,
        matchers: {
          create: [
            {
              workspaceId: ws.workspaceId,
              attributeId: resistance.id,
              operator: "GTE",
              quantityBaseValue: "1000",
              displayValue: "1000 Ω"
            }
          ]
        }
      },
      select: { id: true }
    });

    const result = await analyzeShortage({
      userId: ws.userId,
      workspaceId: ws.workspaceId,
      revisionId: design.revisionId,
      targetQuantity: 1
    });

    const lineResult = result.lines.find((l) => l.lineItemId === line.id)!;
    assert.equal(lineResult.matchCount, 2);
    assert.equal(lineResult.requiredQty, 5);
    assert.equal(lineResult.availableQty, 5); // covered by the 6-unit combined pool
    assert.equal(lineResult.gapQty, 0);
    assert.equal(result.procurement.length, 0);
  });

  test("archived parts are left out: their stock is not counted, a pinned line is flagged (#431)", async () => {
    const ws = await createTestWorkspace(uniqueSuffix());
    const design = await createDesignWithRevision(ws, "Widget", "WIDGET-1");

    const resistance = await prisma.attribute.create({
      data: {
        workspaceId: ws.workspaceId,
        name: "Resistance",
        normalizedName: "resistance",
        type: "QUANTITY",
        baseUnitSymbol: "Ω"
      },
      select: { id: true }
    });
    const active = await createLeafPart(ws, "R-1k-ACTIVE", 2, 0, {
      attributeId: resistance.id,
      quantityBaseValue: "1000"
    });
    const archived = await createLeafPart(ws, "R-1k-ARCHIVED", 10, 0, {
      attributeId: resistance.id,
      quantityBaseValue: "1000"
    });
    await prisma.part.update({ where: { id: archived.id }, data: { isArchived: true } });

    const matched = await prisma.bomLineItem.create({
      data: {
        workspaceId: ws.workspaceId,
        revisionId: design.revisionId,
        designators: "R1-R5",
        quantity: 5,
        matchers: {
          create: [
            {
              workspaceId: ws.workspaceId,
              attributeId: resistance.id,
              operator: "EQ",
              quantityBaseValue: "1000",
              displayValue: "1000 Ω"
            }
          ]
        }
      },
      select: { id: true }
    });
    await addPinnedLine(ws, design.revisionId, "R6", 1, archived.id);

    const result = await analyzeShortage({
      userId: ws.userId,
      workspaceId: ws.workspaceId,
      revisionId: design.revisionId,
      targetQuantity: 1
    });

    const matchedLine = result.lines.find((l) => l.lineItemId === matched.id)!;
    assert.equal(matchedLine.matchCount, 1);
    assert.equal(matchedLine.availableQty, 2);
    assert.equal(matchedLine.gapQty, 3);
    assert.equal(matchedLine.pinnedPartArchived, false);
    // What the app names a line by (#863).
    assert.equal(matchedLine.pinnedPartCatalogNumber, null);
    assert.equal(matchedLine.matchers[0]!.attributeName, "Resistance");

    const pinnedLine = result.lines.find((l) => l.designators === "R6")!;
    assert.equal(pinnedLine.matchCount, 0);
    assert.equal(pinnedLine.availableQty, 0);
    assert.equal(pinnedLine.gapQty, 1);
    assert.equal(pinnedLine.pinnedPartArchived, true);
    assert.equal(pinnedLine.pinnedPartCatalogNumber, archived.catalogNumber);

    assert.deepEqual(
      result.procurement.map((item) => item.partId),
      [active.id]
    );
    assert.deepEqual(
      result.procurement[0]!.candidates.map((candidate) => candidate.partId),
      [active.id]
    );

    const lines = await getBomLineItems({
      userId: ws.userId,
      workspaceId: ws.workspaceId,
      revisionId: design.revisionId
    });
    const summary = lines.find((l) => l.designators === "R6")!;
    assert.equal(summary.matchCount, 0);
    assert.equal(summary.pinnedPart?.isArchived, true);
  });

  test("shared stock pool is netted once across multiple lines", async () => {
    const ws = await createTestWorkspace(uniqueSuffix());
    const design = await createDesignWithRevision(ws, "Widget", "WIDGET-1");
    const partA = await createLeafPart(ws, "PART-A", 5);
    // Both lines require the same part; combined demand 8 vs 5 available.
    await addPinnedLine(ws, design.revisionId, "R1-R4", 4, partA.id);
    await addPinnedLine(ws, design.revisionId, "C1-C4", 4, partA.id);

    const result = await analyzeShortage({
      userId: ws.userId,
      workspaceId: ws.workspaceId,
      revisionId: design.revisionId,
      targetQuantity: 1
    });

    const [first, second] = result.lines;
    assert.equal(first!.availableQty, 4);
    assert.equal(first!.gapQty, 0);
    assert.equal(second!.availableQty, 1); // only 1 unit left in the shared pool
    assert.equal(second!.gapQty, 3);
    assert.equal(result.procurement.length, 1);
    assert.equal(result.procurement[0]!.shortageQty, 3);
  });

  test("recurses into sub-design output parts, netting sub-assembly stock", async () => {
    const ws = await createTestWorkspace(uniqueSuffix());
    const sub = await createDesignWithRevision(ws, "Sub", "SUB-1");
    const main = await createDesignWithRevision(ws, "Main", "MAIN-1");

    const leafX = await createLeafPart(ws, "LEAF-X", 0);
    // Sub build consumes 2 leafX per unit.
    await addPinnedLine(ws, sub.revisionId, "U1-U2", 2, leafX.id);

    // Give the sub-assembly output part 1 unit of stock (to be netted first).
    await prisma.part.update({
      where: { id: sub.outputPartId },
      data: { currentStock: 1 }
    });

    // Main needs 3 of the sub-assembly.
    await addPinnedLine(ws, main.revisionId, "A1-A3", 3, sub.outputPartId);

    const result = await analyzeShortage({
      userId: ws.userId,
      workspaceId: ws.workspaceId,
      revisionId: main.revisionId,
      targetQuantity: 1
    });

    // Main line: required 3 sub-assemblies, 1 available, gap 2.
    assert.equal(result.lines[0]!.requiredQty, 3);
    assert.equal(result.lines[0]!.availableQty, 1);
    assert.equal(result.lines[0]!.gapQty, 2);

    // Building 2 sub-assemblies needs 2 × 2 = 4 leafX; none in stock → procurement 4.
    assert.equal(result.procurement.length, 1);
    assert.equal(result.procurement[0]!.partId, leafX.id);
    assert.equal(result.procurement[0]!.shortageQty, 4);

    // The sub-assembly output part must NOT appear in the leaf procurement list.
    assert.ok(!result.procurement.some((p) => p.partId === sub.outputPartId));
  });

  test("procurement candidates include all matching leaf parts, sorted by catalog number", async () => {
    const ws = await createTestWorkspace(uniqueSuffix());
    const design = await createDesignWithRevision(ws, "Widget", "WIDGET-1");

    const resistance = await prisma.attribute.create({
      data: {
        workspaceId: ws.workspaceId,
        name: "Resistance",
        normalizedName: "resistance",
        type: "QUANTITY",
        baseUnitSymbol: "Ω"
      },
      select: { id: true }
    });
    const category = await prisma.partCategory.create({
      data: { workspaceId: ws.workspaceId, name: "Resistors" },
      select: { id: true }
    });
    await prisma.partCategoryClosure.create({
      data: { workspaceId: ws.workspaceId, ancestorId: category.id, descendantId: category.id, depth: 0 }
    });

    // Both parts match but neither has stock, so the line is fully short.
    const partB = await createLeafPart(ws, "R-1k-B", 0, 0, {
      categoryId: category.id,
      attributeId: resistance.id,
      quantityBaseValue: "1000"
    });
    const partA = await createLeafPart(ws, "R-1k-A", 0, 0, {
      categoryId: category.id,
      attributeId: resistance.id,
      quantityBaseValue: "1000"
    });

    await prisma.bomLineItem.create({
      data: {
        workspaceId: ws.workspaceId,
        revisionId: design.revisionId,
        designators: "R1-R5",
        quantity: 5,
        categoryId: category.id,
        matchers: {
          create: [
            {
              workspaceId: ws.workspaceId,
              attributeId: resistance.id,
              operator: "GTE",
              quantityBaseValue: "1000",
              displayValue: "1000 Ω"
            }
          ]
        }
      }
    });

    const result = await analyzeShortage({
      userId: ws.userId,
      workspaceId: ws.workspaceId,
      revisionId: design.revisionId,
      targetQuantity: 1
    });

    assert.equal(result.procurement.length, 1);
    // Sourced deterministically from the first candidate by catalog number ascending.
    assert.equal(result.procurement[0]!.partId, partA.id);
    assert.equal(result.procurement[0]!.shortageQty, 5);
    assert.deepEqual(
      result.procurement[0]!.candidates.map((c) => c.partId),
      [partA.id, partB.id]
    );
  });

  test("a part is listed once per set of substitutes that fit its quantity (#750)", async () => {
    const ws = await createTestWorkspace(uniqueSuffix());
    const design = await createDesignWithRevision(ws, "Widget", "WIDGET-1");

    const resistance = await prisma.attribute.create({
      data: {
        workspaceId: ws.workspaceId,
        name: "Resistance",
        normalizedName: "resistance",
        type: "QUANTITY",
        baseUnitSymbol: "Ω"
      },
      select: { id: true }
    });
    const category = await prisma.partCategory.create({
      data: { workspaceId: ws.workspaceId, name: "Resistors" },
      select: { id: true }
    });
    await prisma.partCategoryClosure.create({
      data: { workspaceId: ws.workspaceId, ancestorId: category.id, descendantId: category.id, depth: 0 }
    });

    const partA = await createLeafPart(ws, "R-1k-A", 0, 0, {
      categoryId: category.id,
      attributeId: resistance.id,
      quantityBaseValue: "1000"
    });
    const partB = await createLeafPart(ws, "R-1k-B", 0, 0, {
      categoryId: category.id,
      attributeId: resistance.id,
      quantityBaseValue: "1000"
    });

    // Line 1 matches both A and B via the attribute spec; sources from A (catalog asc).
    await prisma.bomLineItem.create({
      data: {
        workspaceId: ws.workspaceId,
        revisionId: design.revisionId,
        designators: "R1-R2",
        quantity: 2,
        categoryId: category.id,
        matchers: {
          create: [
            {
              workspaceId: ws.workspaceId,
              attributeId: resistance.id,
              operator: "GTE",
              quantityBaseValue: "1000",
              displayValue: "1000 Ω"
            }
          ]
        }
      }
    });
    // Line 2 is pinned directly to A — a narrower spec with only one candidate.
    await addPinnedLine(ws, design.revisionId, "R3", 1, partA.id);

    const result = await analyzeShortage({
      userId: ws.userId,
      workspaceId: ws.workspaceId,
      revisionId: design.revisionId,
      targetQuantity: 1
    });

    // R3 takes A only, R1-R2 take either: B is offered for the 2 it fits, not for all 3.
    assert.deepEqual(
      result.procurement.map((item) => [
        item.partId,
        item.shortageQty,
        item.candidates.map((candidate) => candidate.partId)
      ]),
      [
        [partA.id, 1, [partA.id]],
        [partA.id, 2, [partA.id, partB.id]]
      ]
    );
    assert.notEqual(result.procurement[0]!.id, result.procurement[1]!.id);
  });

  test("sub-assembly output parts are excluded from procurement candidates", async () => {
    const ws = await createTestWorkspace(uniqueSuffix());
    const sub = await createDesignWithRevision(ws, "Sub", "SUB-1");
    const main = await createDesignWithRevision(ws, "Main", "MAIN-1");

    const resistance = await prisma.attribute.create({
      data: {
        workspaceId: ws.workspaceId,
        name: "Resistance",
        normalizedName: "resistance",
        type: "QUANTITY",
        baseUnitSymbol: "Ω"
      },
      select: { id: true }
    });
    const category = await prisma.partCategory.create({
      data: { workspaceId: ws.workspaceId, name: "Resistors" },
      select: { id: true }
    });
    await prisma.partCategoryClosure.create({
      data: { workspaceId: ws.workspaceId, ancestorId: category.id, descendantId: category.id, depth: 0 }
    });

    // A leaf part that sorts first by catalog number, so it is the deterministic sourcing choice.
    const leafFirst = await createLeafPart(ws, "A-LEAF", 0, 0, {
      categoryId: category.id,
      attributeId: resistance.id,
      quantityBaseValue: "1000"
    });

    // The sub-assembly's output part also matches the spec, but sorts after the leaf part.
    await prisma.part.update({
      where: { id: sub.outputPartId },
      data: { primaryCategoryId: category.id, catalogNumber: "B-SUB" }
    });
    await prisma.partAttributeValue.create({
      data: {
        workspaceId: ws.workspaceId,
        partId: sub.outputPartId,
        attributeId: resistance.id,
        quantityBaseValue: "1000",
        displayValue: "1000 Ω"
      }
    });

    await prisma.bomLineItem.create({
      data: {
        workspaceId: ws.workspaceId,
        revisionId: main.revisionId,
        designators: "R1-R3",
        quantity: 3,
        categoryId: category.id,
        matchers: {
          create: [
            {
              workspaceId: ws.workspaceId,
              attributeId: resistance.id,
              operator: "GTE",
              quantityBaseValue: "1000",
              displayValue: "1000 Ω"
            }
          ]
        }
      }
    });

    const result = await analyzeShortage({
      userId: ws.userId,
      workspaceId: ws.workspaceId,
      revisionId: main.revisionId,
      targetQuantity: 1
    });

    assert.equal(result.procurement.length, 1);
    assert.equal(result.procurement[0]!.partId, leafFirst.id);
    assert.deepEqual(
      result.procurement[0]!.candidates.map((c) => c.partId),
      [leafFirst.id]
    );
    assert.ok(!result.procurement[0]!.candidates.some((c) => c.partId === sub.outputPartId));
  });

  test("detects and reports design cycles without looping", async () => {
    const ws = await createTestWorkspace(uniqueSuffix());
    const a = await createDesignWithRevision(ws, "A", "A-1");
    const b = await createDesignWithRevision(ws, "B", "B-1");

    // A requires B's output, B requires A's output → cycle.
    await addPinnedLine(ws, a.revisionId, "X1", 1, b.outputPartId);
    await addPinnedLine(ws, b.revisionId, "Y1", 1, a.outputPartId);

    const result = await analyzeShortage({
      userId: ws.userId,
      workspaceId: ws.workspaceId,
      revisionId: a.revisionId,
      targetQuantity: 1
    });

    assert.equal(result.cycles.length, 1);
    assert.deepEqual(result.cycles[0]!.path, ["A", "B", "A"]);
  });
});
