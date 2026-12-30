import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { prisma } from "./ownerPrisma";
import { createApiTestWorkspace, uniqueSuffix } from "./apiFixtures";
import { ensureDefaultUnitsForWorkspace, getDefaultPartUnitId } from "../../src/server/units/defaultUnits";
import { createDesign } from "../../src/server/designs/designs";
import { analyzeShortage } from "../../src/server/designs/shortageAnalysis";
import { createInventoryEntry } from "../../src/server/inventory/entryMutations";
import { createBuild, getBuildDetail, startBuild } from "../../src/server/builds/builds";

/**
 * #735: a BOM line several parts fit leaves the part another line needs to that line, in the
 * shortage analysis and in the pre-fill of a new build alike. Parts are taken in catalog-number
 * order, so without that the flexible line, coming first, would use up A-100.
 */

async function setup(label: string) {
  const { workspace, owner } = await createApiTestWorkspace(label);
  const workspaceId = workspace.id;
  const userId = owner.id;
  await ensureDefaultUnitsForWorkspace(prisma, workspaceId);
  const unitId = (await getDefaultPartUnitId(prisma, workspaceId)) as string;
  const manufacturer = await prisma.organization.create({
    data: { workspaceId, name: "ACME", normalizedName: "acme" },
    select: { id: true }
  });
  const resistance = await prisma.attribute.create({
    data: { workspaceId, name: "Resistance", normalizedName: "resistance", type: "QUANTITY", baseUnitSymbol: "Ω" },
    select: { id: true }
  });
  const category = await prisma.partCategory.create({
    data: { workspaceId, name: "Resistors" },
    select: { id: true }
  });
  await prisma.partCategoryClosure.create({
    data: { workspaceId, ancestorId: category.id, descendantId: category.id, depth: 0 }
  });
  const location = await prisma.storageLocation.create({
    data: { workspaceId, name: "Drawer", normalizedName: "drawer", isAssignable: true },
    select: { id: true }
  });
  const catalogNumberById = new Map<string, string>();

  /** A resistor of the category with stock on hand in the drawer, and on order. */
  async function resistor(catalogNumber: string, ohms: number, onHand: number, onOrder = 0) {
    const part = await prisma.part.create({
      data: {
        workspaceId,
        unitId,
        manufacturerId: manufacturer.id,
        catalogNumber,
        onOrderQty: onOrder,
        primaryCategoryId: category.id,
        attributeValues: {
          create: [
            { workspaceId, attributeId: resistance.id, quantityBaseValue: String(ohms), displayValue: `${ohms} Ω` }
          ]
        }
      },
      select: { id: true }
    });
    catalogNumberById.set(part.id, catalogNumber);
    if (onHand > 0) {
      await createInventoryEntry({
        workspaceId,
        partId: part.id,
        entryType: "RECEIPT",
        quantity: String(onHand),
        toLocationId: location.id
      });
    }
    return part.id;
  }

  async function design(name: string) {
    const created = await createDesign({
      userId,
      workspaceId,
      workspaceName: workspace.name,
      name,
      catalogNumber: `${name}-${uniqueSuffix()}`,
      unitId
    });
    assert.ok(created.ok, JSON.stringify(created));
    const row = await prisma.design.findUniqueOrThrow({
      where: { id: created.id },
      select: { outputPartId: true, revisions: { select: { id: true } } }
    });
    return { revisionId: row.revisions[0]!.id, outputPartId: row.outputPartId };
  }

  /** One designator: pinned to a part, or any resistor, or one from/up to a resistance. */
  async function line(
    revisionId: string,
    sortOrder: number,
    designator: string,
    fits: { pinnedPartId: string } | { operator?: "GTE" | "LTE"; ohms?: number }
  ) {
    await prisma.bomLineItem.create({
      data: {
        workspaceId,
        revisionId,
        sortOrder,
        designators: designator,
        quantity: 1,
        ...("pinnedPartId" in fits
          ? { pinnedPartId: fits.pinnedPartId }
          : {
              categoryId: category.id,
              matchers: fits.operator
                ? {
                    create: [
                      {
                        workspaceId,
                        attributeId: resistance.id,
                        operator: fits.operator,
                        quantityBaseValue: String(fits.ohms),
                        displayValue: `${fits.ohms} Ω`
                      }
                    ]
                  }
                : undefined
            })
      }
    });
  }

  function analyze(revisionId: string, targetQuantity: number) {
    return analyzeShortage({ userId, workspaceId, revisionId, targetQuantity });
  }

  /** A new build, and what each of its lines is pre-filled with: `[part, on hand or incoming, quantity]`. */
  async function build(revisionId: string, targetQuantity: number) {
    const created = await createBuild({
      userId,
      workspaceId,
      designRevisionId: revisionId,
      targetQuantity,
      outputLocationId: location.id
    });
    assert.ok(created.ok, JSON.stringify(created));
    const detail = await getBuildDetail({ userId, workspaceId, buildId: created.data.id });
    const prefilled = Object.fromEntries(
      detail!.lines.map((buildLine) => [
        buildLine.designators,
        buildLine.allocations.map((entry) => [
          catalogNumberById.get(entry.part.id),
          entry.sourceLocation ? "on hand" : "incoming",
          entry.quantity
        ])
      ])
    );
    return { buildId: created.data.id, prefilled };
  }

  return { workspaceId, userId, resistor, design, line, analyze, build };
}

type Analysis = Awaited<ReturnType<typeof analyzeShortage>>;

function figures(analysis: Analysis) {
  return analysis.lines.map((line) => [line.designators, line.availableQty, line.incomingQty, line.gapAfterIncomingQty]);
}

function toAcquire(analysis: Analysis) {
  return analysis.procurement.map((item) => [item.catalogNumber, item.shortageQty]);
}

describe("a flexible BOM line leaves the stock another line needs (#735)", () => {
  test("a line two parts fit and a line pinned to the first of them are both covered", async () => {
    const fx = await setup("flexible-pinned");
    const a = await fx.resistor("A-100", 1000, 5);
    await fx.resistor("B-200", 1000, 5);
    const { revisionId } = await fx.design("Board");
    await fx.line(revisionId, 0, "R1", {});
    await fx.line(revisionId, 1, "R2", { pinnedPartId: a });

    const analysis = await fx.analyze(revisionId, 5);
    assert.deepEqual(figures(analysis), [
      ["R1", 5, 0, 0],
      ["R2", 5, 0, 0]
    ]);
    assert.deepEqual(toAcquire(analysis), []);
    assert.equal(analysis.requiresIncoming, false);

    const { buildId, prefilled } = await fx.build(revisionId, 5);
    assert.deepEqual(prefilled, {
      R1: [["B-200", "on hand", 5]],
      R2: [["A-100", "on hand", 5]]
    });
    const started = await startBuild({ userId: fx.userId, workspaceId: fx.workspaceId, buildId });
    assert.ok(started.ok, JSON.stringify(started));
  });

  test("two unpinned lines whose parts overlap get the one assignment that covers both", async () => {
    const fx = await setup("flexible-overlap");
    await fx.resistor("A-100", 2000, 5);
    await fx.resistor("B-200", 3000, 5);
    await fx.resistor("C-300", 1000, 0);
    const { revisionId } = await fx.design("Board");
    // R1 fits A-100 and B-200, R2 fits A-100 and C-300, of which there is none.
    await fx.line(revisionId, 0, "R1", { operator: "GTE", ohms: 2000 });
    await fx.line(revisionId, 1, "R2", { operator: "LTE", ohms: 2000 });

    const analysis = await fx.analyze(revisionId, 5);
    assert.deepEqual(
      analysis.lines.map((line) => line.matchCount),
      [2, 2]
    );
    assert.deepEqual(figures(analysis), [
      ["R1", 5, 0, 0],
      ["R2", 5, 0, 0]
    ]);
    assert.deepEqual(toAcquire(analysis), []);
    assert.deepEqual((await fx.build(revisionId, 5)).prefilled, {
      R1: [["B-200", "on hand", 5]],
      R2: [["A-100", "on hand", 5]]
    });
  });

  test("a real shortage stays: the earlier line is covered, only what is missing is to be acquired", async () => {
    const fx = await setup("flexible-short");
    const a = await fx.resistor("A-100", 1000, 5);
    await fx.resistor("B-200", 1000, 2);
    const { revisionId } = await fx.design("Board");
    await fx.line(revisionId, 0, "R1", {});
    await fx.line(revisionId, 1, "R2", { pinnedPartId: a });

    const analysis = await fx.analyze(revisionId, 5);
    assert.deepEqual(figures(analysis), [
      ["R1", 5, 0, 0],
      ["R2", 2, 0, 3]
    ]);
    assert.deepEqual(toAcquire(analysis), [["A-100", 3]]);
    assert.deepEqual((await fx.build(revisionId, 5)).prefilled, {
      R1: [
        ["A-100", "on hand", 3],
        ["B-200", "on hand", 2]
      ],
      R2: [["A-100", "on hand", 2]]
    });
  });

  test("the line that can wait for incoming stock waits, whichever of its parts is on order", async () => {
    const fx = await setup("flexible-incoming");
    const a = await fx.resistor("A-100", 1000, 5);
    await fx.resistor("B-200", 1000, 0, 5);
    const { revisionId } = await fx.design("Board");
    await fx.line(revisionId, 0, "R1", {});
    await fx.line(revisionId, 1, "R2", { pinnedPartId: a });

    const analysis = await fx.analyze(revisionId, 5);
    assert.deepEqual(figures(analysis), [
      ["R1", 0, 5, 0],
      ["R2", 5, 0, 0]
    ]);
    assert.deepEqual(toAcquire(analysis), []);
    assert.equal(analysis.requiresIncoming, true);
    assert.deepEqual((await fx.build(revisionId, 5)).prefilled, {
      R1: [["B-200", "incoming", 5]],
      R2: [["A-100", "on hand", 5]]
    });
  });

  test("a sub-assembly that has to be built shares the stock with the design's own lines the same way", async () => {
    const fx = await setup("flexible-sub");
    const a = await fx.resistor("A-100", 1000, 5);
    await fx.resistor("B-200", 1000, 5);
    const sub = await fx.design("Module");
    await fx.line(sub.revisionId, 0, "R9", { pinnedPartId: a });
    const board = await fx.design("Board");
    await fx.line(board.revisionId, 0, "R1", {});
    await fx.line(board.revisionId, 1, "U1", { pinnedPartId: sub.outputPartId });

    // The module is not in stock and its R9 needs A-100, so R1, served before it, takes B-200.
    const analysis = await fx.analyze(board.revisionId, 5);
    assert.deepEqual(figures(analysis), [
      ["R1", 5, 0, 0],
      ["U1", 0, 0, 5]
    ]);
    assert.deepEqual(toAcquire(analysis), []);
  });
});
