import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { Prisma } from "../../src/generated/prisma/client";
import { STOCK_CONDITIONS, type StockCondition } from "../../src/lib/stockConditions";
import { createBuild, setBuildLineAllocations, startBuild, assembleBuildUnit, getBuildDetail } from "../../src/server/builds/builds";
import { createBomLineItem } from "../../src/server/designs/bomLineItems";
import { createDesign } from "../../src/server/designs/designs";
import {
  createInventoryEntry,
  getPartInventoryHistory,
  getPartStockBreakdown,
  type CreateInventoryEntryInput
} from "../../src/server/inventory/entryMutations";
import { getStockIntegrityReport } from "../../src/server/inventory/stockIntegrity";
import { postStockTake, previewStockTake } from "../../src/server/inventory/stockTake";
import { getStockValueReport } from "../../src/server/inventory/stockValue";
import {
  addOrderItem,
  createPurchaseOrder,
  markOrdered,
  receiveItems
} from "../../src/server/purchase-orders/purchaseOrderMutations";
import { POST as createEntryRoute } from "../../src/app/api/v1/inventory/entries/route";
import { bearer, createApiTestWorkspace, createTestToken, uniqueSuffix } from "./apiFixtures";
import { prisma } from "./ownerPrisma";

/**
 * Stock by condition, and what each condition costs (#627, ADR 0049): the split always adds up,
 * each condition keeps its own average, and stock nobody gives a condition behaves and costs
 * exactly as it did before conditions existed.
 */

type Scope = Awaited<ReturnType<typeof setup>>;

async function setup(label: string) {
  const { workspace, owner } = await createApiTestWorkspace(label);
  const workspaceId = workspace.id;
  const suffix = uniqueSuffix();
  const unit = await prisma.unit.create({
    data: { workspaceId, name: `pcs-${suffix}`, normalizedName: `pcs-${suffix}`, symbol: "pcs", allowsFraction: true }
  });
  const organization = (role: "manufacturer" | "supplier") =>
    prisma.organization.create({
      data: {
        workspaceId,
        name: `${role} ${suffix}`,
        normalizedName: `${role} ${suffix}`,
        roles: { create: [{ role }] }
      }
    });
  const [maker, supplier] = [await organization("manufacturer"), await organization("supplier")];
  const location = (name: string) =>
    prisma.storageLocation.create({
      data: { workspaceId, name: `${name} ${suffix}`, normalizedName: `${name.toLowerCase()} ${suffix}`, isAssignable: true }
    });
  const [a, b] = [await location("Bin A"), await location("Bin B")];
  const part = await prisma.part.create({
    data: { workspaceId, unitId: unit.id, manufacturerId: maker.id, catalogNumber: `COND-${suffix}`, divisible: true }
  });
  return {
    workspaceId,
    workspaceName: workspace.name,
    userId: owner.id,
    unitId: unit.id,
    supplierId: supplier.id,
    partId: part.id,
    a: a.id,
    b: b.id
  };
}

function move(scope: Scope, movement: Omit<CreateInventoryEntryInput, "workspaceId" | "partId">) {
  return createInventoryEntry({ workspaceId: scope.workspaceId, partId: scope.partId, ...movement });
}

/** An order of `quantity` at `unitPrice` net, without tax, received at A. */
async function buy(scope: Scope, quantity: string, unitPrice: string, condition?: StockCondition, locationId = scope.a) {
  const order = await createPurchaseOrder({ workspaceId: scope.workspaceId, supplierId: scope.supplierId, currency: "EUR", taxRate: "0" });
  const item = await addOrderItem({ workspaceId: scope.workspaceId, orderId: order.id, partId: scope.partId, quantity, unitPrice });
  await markOrdered({ workspaceId: scope.workspaceId, orderId: order.id });
  await receiveItems({
    workspaceId: scope.workspaceId,
    orderId: order.id,
    createdByUserId: scope.userId,
    items: [{ itemId: item.id, quantity, locationId, condition }]
  });
}

/** `{ location: { CONDITION: quantity } }`, checked to add up to each location's and the part's total. */
async function split(scope: Scope) {
  const { balances, conditions } = await getPartStockBreakdown({ workspaceId: scope.workspaceId, partId: scope.partId });
  const part = await prisma.part.findUniqueOrThrow({ where: { id: scope.partId }, select: { currentStock: true } });
  const sum = (rows: Array<{ quantity: string }>) =>
    rows.reduce((total, row) => total.plus(row.quantity), new Prisma.Decimal(0)).toString();
  for (const balance of balances) assert.equal(sum(balance.conditions), balance.quantity);
  assert.equal(sum(conditions), part.currentStock.toString());
  assert.equal(sum(balances), part.currentStock.toString());
  const names = { [scope.a]: "A", [scope.b]: "B" };
  return Object.fromEntries(
    balances.map((balance) => [
      names[balance.locationId],
      Object.fromEntries(balance.conditions.map((held) => [held.condition, held.quantity]))
    ])
  );
}

/** What a piece of each condition costs, and the part's own average. */
async function costs(scope: Scope) {
  const { conditions } = await getPartStockBreakdown({ workspaceId: scope.workspaceId, partId: scope.partId });
  const part = await prisma.part.findUniqueOrThrow({ where: { id: scope.partId }, select: { avgNetCostPrimary: true } });
  return {
    ...Object.fromEntries(conditions.map((held) => [held.condition, held.avgNetCost === null ? null : Number(held.avgNetCost)])),
    part: part.avgNetCostPrimary === null ? null : Number(part.avgNetCostPrimary)
  };
}

async function totalValue(scope: Scope) {
  return (await getStockValueReport({ workspaceId: scope.workspaceId, includeParts: false })).totalValue;
}

async function assertConsistent(scope: Scope, context = "") {
  const report = await getStockIntegrityReport({ workspaceId: scope.workspaceId });
  assert.equal(report.consistent, true, `${context} ${JSON.stringify(report)}`);
}

describe("stock from before conditions (#627)", () => {
  test("rows written without a condition read as not stated, with the part's own average and value", async () => {
    const scope = await setup("cond-existing");
    // As the previous release writes them: no statement names a condition column.
    await prisma.$executeRaw`
      INSERT INTO "PartLocationStock" ("workspaceId", "partId", "locationId", "quantity", "updatedAt")
      VALUES (${scope.workspaceId}, ${scope.partId}, ${scope.a}, 7.25, NOW()), (${scope.workspaceId}, ${scope.partId}, ${scope.b}, 4, NOW())`;
    await prisma.$executeRaw`
      INSERT INTO "InventoryEntry" ("id", "workspaceId", "partId", "entryType", "quantity", "toLocationId")
      VALUES (${`old-1-${scope.partId}`}, ${scope.workspaceId}, ${scope.partId}, 'RECEIPT', 7.25, ${scope.a}),
             (${`old-2-${scope.partId}`}, ${scope.workspaceId}, ${scope.partId}, 'RECEIPT', 4, ${scope.b})`;
    await prisma.$executeRaw`
      UPDATE "Part" SET "currentStock" = 11.25, "avgNetCostPrimary" = 0.1237, "avgGrossCostPrimary" = 0.1522
      WHERE id = ${scope.partId}`;

    assert.deepEqual(await split(scope), { A: { NOT_STATED: "7.25" }, B: { NOT_STATED: "4" } });
    assert.deepEqual(await costs(scope), { NOT_STATED: 0.1237, part: 0.1237 });
    // 11.25 × 0.1237 = 1.391625.
    assert.equal(await totalValue(scope), "1.39");
    assert.deepEqual(
      (await getPartInventoryHistory({ workspaceId: scope.workspaceId, partId: scope.partId })).map((entry) => [
        entry.condition,
        entry.toCondition
      ]),
      [
        ["NOT_STATED", null],
        ["NOT_STATED", null]
      ]
    );
    await assertConsistent(scope);

    // The first pieces with a condition change neither what the others cost nor the total of both.
    await buy(scope, "4", "2.00");
    assert.deepEqual(await split(scope), { A: { NEW: "4", NOT_STATED: "7.25" }, B: { NOT_STATED: "4" } });
    assert.deepEqual(await costs(scope), { NEW: 2, NOT_STATED: 0.1237, part: 0.6158 });
    // 1.391625 + 8.
    assert.equal(await totalValue(scope), "9.39");
    await assertConsistent(scope);
  });

  test("without a stated condition every movement costs what one average per part gave", async () => {
    const scope = await setup("cond-model");
    // The rule before conditions, kept here on its own: one moving average over the whole stock.
    let stock = new Prisma.Decimal(0);
    let average: Prisma.Decimal | null = null;
    const steps: Array<["RECEIPT" | "ISSUE" | "ADJUSTMENT" | "TRANSFER", string, string | null]> = [
      ["RECEIPT", "100", null],
      ["RECEIPT", "3", "1.3333"],
      ["ISSUE", "41.5", null],
      ["RECEIPT", "7", "0.0719"],
      ["ADJUSTMENT", "2", null],
      ["TRANSFER", "11", null],
      ["RECEIPT", "5", null],
      ["ADJUSTMENT", "-6.5", null],
      ["RECEIPT", "0.3", "12.9999"],
      ["ISSUE", "1", null]
    ];
    for (const [entryType, quantity, cost] of steps) {
      await move(scope, {
        entryType,
        quantity,
        fromLocationId: entryType === "ISSUE" || entryType === "TRANSFER" ? scope.a : null,
        toLocationId: entryType === "TRANSFER" ? scope.b : entryType === "ISSUE" ? null : scope.a,
        ...(cost && { unitCost: new Prisma.Decimal(cost), unitCostPrimary: new Prisma.Decimal(cost), costCurrency: "EUR" })
      });
      if (cost) {
        const old: Prisma.Decimal = average ?? new Prisma.Decimal(cost);
        average = old
          .mul(stock)
          .plus(new Prisma.Decimal(cost).mul(quantity))
          .div(stock.plus(quantity))
          .toDecimalPlaces(4);
      }
      if (entryType !== "TRANSFER") stock = entryType === "ISSUE" ? stock.minus(quantity) : stock.plus(quantity);

      const part = await prisma.part.findUniqueOrThrow({ where: { id: scope.partId } });
      assert.equal(part.currentStock.toString(), stock.toString(), `${entryType} ${quantity}`);
      assert.equal(part.avgNetCostPrimary?.toString(), average?.toString(), `${entryType} ${quantity}`);
      assert.equal(await totalValue(scope), stock.mul(average ?? 0).toFixed(2), `${entryType} ${quantity}`);
    }
    // No condition was ever stated, so nothing about conditions was written either.
    assert.equal(await prisma.partConditionCost.count({ where: { partId: scope.partId } }), 0);
    await assertConsistent(scope);
  });

  test("the previous release's movements keep the split right, and one it cannot is reported and repaired", async () => {
    const scope = await setup("cond-old-release");
    await buy(scope, "5", "1.00");
    // It adds to and takes from the total alone, and records no condition.
    const oldRelease = async (delta: number) => {
      await prisma.$executeRaw`
        UPDATE "PartLocationStock" SET "quantity" = "quantity" + ${delta} WHERE "partId" = ${scope.partId} AND "locationId" = ${scope.a}`;
      await prisma.$executeRaw`UPDATE "Part" SET "currentStock" = "currentStock" + ${delta} WHERE id = ${scope.partId}`;
      await prisma.$executeRaw`
        INSERT INTO "InventoryEntry" ("id", "workspaceId", "partId", "entryType", "quantity", "toLocationId")
        VALUES (${`old-${uniqueSuffix()}`}, ${scope.workspaceId}, ${scope.partId}, 'ADJUSTMENT', ${delta}, ${scope.a})`;
    };
    await oldRelease(3);
    assert.deepEqual(await split(scope), { A: { NEW: "5", NOT_STATED: "3" } });
    await assertConsistent(scope);

    await oldRelease(-4);
    const report = await getStockIntegrityReport({ workspaceId: scope.workspaceId });
    assert.deepEqual(
      report.conditionStock.rows.map((row) => [row.condition, row.stored]),
      [["NOT_STATED", "-1"]]
    );
    assert.equal(report.consistent, false);

    await move(scope, { entryType: "TRANSFER", quantity: "1", fromLocationId: scope.a, condition: "NEW", toCondition: "NOT_STATED" });
    assert.deepEqual(await split(scope), { A: { NEW: "4" } });
    await assertConsistent(scope);
  });
});

describe("the split by condition (#627)", () => {
  test("adds up through receipts, issues, transfers, adjustments, changes of condition and stock-takes", async () => {
    const scope = await setup("cond-moves");
    await buy(scope, "10", "1.00");
    await buy(scope, "4", "0.80", "NOS");
    await move(scope, { entryType: "RECEIPT", quantity: "6", toLocationId: scope.a });
    await move(scope, { entryType: "RECEIPT", quantity: "3", toLocationId: scope.a, condition: "SALVAGED" });
    assert.deepEqual(await split(scope), { A: { NEW: "10", NOS: "4", NOT_STATED: "6", SALVAGED: "3" } });

    await move(scope, { entryType: "ISSUE", quantity: "2", fromLocationId: scope.a, condition: "SALVAGED" });
    await move(scope, { entryType: "TRANSFER", quantity: "4", fromLocationId: scope.a, toLocationId: scope.b, condition: "NEW" });
    await move(scope, { entryType: "ADJUSTMENT", quantity: "-1", toLocationId: scope.a, condition: "NOS" });
    await move(scope, { entryType: "ADJUSTMENT", quantity: "2.5", toLocationId: scope.b, condition: "USED" });
    await move(scope, { entryType: "TRANSFER", quantity: "5", fromLocationId: scope.a, condition: "NOT_STATED", toCondition: "USED" });
    assert.deepEqual(await split(scope), {
      A: { NEW: "6", NOS: "3", NOT_STATED: "1", USED: "5", SALVAGED: "1" },
      B: { NEW: "4", USED: "2.5" }
    });
    await assertConsistent(scope);

    // Each condition is counted on its own; one not counted stays as it is.
    const result = await postStockTake({
      workspaceId: scope.workspaceId,
      locationId: scope.a,
      createdByUserId: scope.userId,
      counts: [
        { partId: scope.partId, condition: "NEW", countedQuantity: "4" },
        { partId: scope.partId, condition: "USED", countedQuantity: "7" },
        { partId: scope.partId, condition: "SALVAGED", countedQuantity: "1" }
      ]
    });
    assert.equal(result.adjustmentCount, 2);
    assert.deepEqual((await split(scope)).A, { NEW: "4", NOS: "3", NOT_STATED: "1", USED: "7", SALVAGED: "1" });
    await assertConsistent(scope);

    const [change] = await prisma.inventoryEntry.findMany({ where: { partId: scope.partId, toCondition: { not: null } } });
    assert.deepEqual(
      [change?.entryType, change?.fromLocationId, change?.toLocationId, change?.condition, change?.toCondition],
      ["TRANSFER", scope.a, scope.a, "NOT_STATED", "USED"]
    );
  });

  test("adds up when movements of several conditions overlap", async () => {
    const scope = await setup("cond-overlap");
    for (const condition of STOCK_CONDITIONS) {
      await move(scope, { entryType: "RECEIPT", quantity: "20", toLocationId: scope.a, condition });
    }
    const movements = Array.from({ length: 40 }, (_, index) => {
      const condition = STOCK_CONDITIONS[index % 5]!;
      const other = STOCK_CONDITIONS[(index + 1 + (index % 4)) % 5]!;
      const kind = Math.floor(index / 5) % 4;
      if (kind === 0) return move(scope, { entryType: "ISSUE", quantity: "3", fromLocationId: scope.a, condition });
      if (kind === 1) return move(scope, { entryType: "TRANSFER", quantity: "4", fromLocationId: scope.a, toLocationId: scope.b, condition });
      if (kind === 2) return move(scope, { entryType: "RECEIPT", quantity: "2", toLocationId: scope.b, condition });
      return other === condition
        ? move(scope, { entryType: "ADJUSTMENT", quantity: "1", toLocationId: scope.a, condition })
        : move(scope, { entryType: "TRANSFER", quantity: "1", fromLocationId: scope.a, condition, toCondition: other });
    });
    const outcomes = await Promise.allSettled(movements);
    assert.deepEqual(outcomes.filter((outcome) => outcome.status === "rejected"), []);
    await split(scope);
    await assertConsistent(scope);
  });

  test("a movement must say which pieces only where there are several, and never takes more than there are", async () => {
    const scope = await setup("cond-ask");
    await move(scope, { entryType: "RECEIPT", quantity: "5", toLocationId: scope.a, condition: "USED" });
    // Only used pieces there: nothing is asked.
    await move(scope, { entryType: "ISSUE", quantity: "1", fromLocationId: scope.a });
    assert.deepEqual(await split(scope), { A: { USED: "4" } });

    await buy(scope, "3", "1.00");
    const unclear = [
      { entryType: "ISSUE", quantity: "1", fromLocationId: scope.a },
      { entryType: "TRANSFER", quantity: "1", fromLocationId: scope.a, toLocationId: scope.b },
      { entryType: "ADJUSTMENT", quantity: "-1", toLocationId: scope.a },
      { entryType: "ADJUSTMENT", quantity: "1", toLocationId: scope.a }
    ] as const;
    for (const movement of unclear) {
      await assert.rejects(move(scope, movement), (error: Error & { details?: Record<string, string> }) => {
        assert.equal(error.message, "stock-condition-required");
        assert.deepEqual(error.details, { conditions: "NEW (3), USED (4)" });
        return true;
      });
    }
    await assert.rejects(
      move(scope, { entryType: "ISSUE", quantity: "4", fromLocationId: scope.a, condition: "NEW" }),
      /insufficient-stock/
    );
    await assert.rejects(
      move(scope, { entryType: "TRANSFER", quantity: "5", fromLocationId: scope.a, condition: "USED", toCondition: "NEW" }),
      /insufficient-stock/
    );

    const blocked = await previewStockTake({
      workspaceId: scope.workspaceId,
      locationId: scope.a,
      counts: [{ partId: scope.partId, countedQuantity: "6" }]
    });
    assert.deepEqual(blocked.lines.map((line) => line.problem), ["stock-condition-required"]);

    assert.deepEqual(await split(scope), { A: { NEW: "3", USED: "4" } });
  });

  test("a change of condition is a transfer to the same place and to another condition only", async () => {
    const scope = await setup("cond-shape");
    await move(scope, { entryType: "RECEIPT", quantity: "5", toLocationId: scope.a });
    const wrong: Array<Omit<CreateInventoryEntryInput, "workspaceId" | "partId">> = [
      { entryType: "TRANSFER", quantity: "1", fromLocationId: scope.a, toLocationId: scope.b, toCondition: "USED" },
      { entryType: "TRANSFER", quantity: "1", fromLocationId: scope.a, toCondition: "NOT_STATED" },
      { entryType: "RECEIPT", quantity: "1", toLocationId: scope.a, toCondition: "USED" },
      { entryType: "ISSUE", quantity: "1", fromLocationId: scope.a, toCondition: "USED" }
    ];
    for (const movement of wrong) await assert.rejects(move(scope, movement), /invalid-condition-change/);
    await assert.rejects(
      move(scope, { entryType: "RECEIPT", quantity: "1", toLocationId: scope.a, condition: "BROKEN" as StockCondition }),
      /invalid-stock-condition/
    );
    assert.deepEqual(await split(scope), { A: { NOT_STATED: "5" } });
  });
});

describe("what each condition costs (#627)", () => {
  test("salvaged pieces at zero leave the price of new ones alone, and the value is the sum", async () => {
    const scope = await setup("cond-cost");
    await buy(scope, "10", "2.00");
    await move(scope, { entryType: "RECEIPT", quantity: "30", toLocationId: scope.a, condition: "SALVAGED" });
    assert.deepEqual(await costs(scope), { NEW: 2, SALVAGED: 0, part: 0.5 });
    assert.equal(await totalValue(scope), "20.00");
    // Zero is what they cost, not a missing cost.
    const report = await getStockValueReport({ workspaceId: scope.workspaceId, includeParts: false });
    assert.deepEqual(report.partsWithoutCost, []);

    await buy(scope, "10", "4.00");
    assert.deepEqual(await costs(scope), { NEW: 3, SALVAGED: 0, part: 1.2 });

    // A cost entered on receipt counts for salvaged pieces: (30 × 0 + 10 × 0.4) / 40.
    await move(scope, {
      entryType: "RECEIPT",
      quantity: "10",
      toLocationId: scope.a,
      condition: "SALVAGED",
      salvagedUnitCost: "0.4"
    });
    assert.deepEqual(await costs(scope), { NEW: 3, SALVAGED: 0.1, part: 1.0667 });
    assert.equal(await totalValue(scope), "64.00");

    const wrong = [
      { condition: "USED", salvagedUnitCost: "1", error: /unit-cost-not-allowed/ },
      { condition: "SALVAGED", salvagedUnitCost: "-1", error: /invalid-unit-cost/ },
      { condition: "SALVAGED", salvagedUnitCost: "0,4", error: /invalid-unit-cost/ }
    ] as const;
    for (const { error, ...movement } of wrong) {
      await assert.rejects(move(scope, { entryType: "RECEIPT", quantity: "1", toLocationId: scope.a, ...movement }), error);
    }
    assert.equal(await totalValue(scope), "64.00");
  });

  test("a change of condition carries the cost with the pieces, so the value stays the same", async () => {
    const scope = await setup("cond-change-cost");
    await buy(scope, "10", "2.00");
    await buy(scope, "10", "0.50", "USED");
    assert.equal(await totalValue(scope), "25.00");

    await move(scope, { entryType: "TRANSFER", quantity: "5", fromLocationId: scope.a, condition: "NEW", toCondition: "USED" });
    // Used: (10 × 0.5 + 5 × 2) / 15.
    assert.deepEqual(await costs(scope), { NEW: 2, USED: 1, part: 1.25 });
    assert.equal(await totalValue(scope), "25.00");

    await move(scope, { entryType: "TRANSFER", quantity: "5", fromLocationId: scope.a, condition: "NEW", toCondition: "SALVAGED" });
    assert.deepEqual(await costs(scope), { USED: 1, SALVAGED: 2, part: 1.25 });
    assert.equal(await totalValue(scope), "25.00");
  });

  test("new and not stated pieces lend each other a cost only where one has none; the others never do", async () => {
    const scope = await setup("cond-stand-in");
    await move(scope, { entryType: "RECEIPT", quantity: "10", toLocationId: scope.a });
    await move(scope, { entryType: "RECEIPT", quantity: "10", toLocationId: scope.a, condition: "USED" });
    await buy(scope, "10", "3.00");
    assert.deepEqual(await costs(scope), { NEW: 3, NOT_STATED: 3, USED: null, part: 3 });
    assert.equal(await totalValue(scope), "60.00");
    const report = await getStockValueReport({ workspaceId: scope.workspaceId, includeParts: false });
    assert.deepEqual(report.partsWithoutCost.map((row) => [row.condition, row.quantity]), [["USED", "10"]]);

    // Both have their own by now.
    await buy(scope, "10", "5.00");
    assert.deepEqual(await costs(scope), { NEW: 4, NOT_STATED: 3, USED: null, part: 3.6667 });
  });

  test("a build takes new pieces first and salvaged last, and costs the pieces it took", async () => {
    const scope = await setup("cond-build");
    await move(scope, { entryType: "RECEIPT", quantity: "4", toLocationId: scope.a, condition: "SALVAGED" });
    await buy(scope, "1", "0.60", "USED");
    await buy(scope, "2", "3.00");

    const design = await createDesign({
      userId: scope.userId,
      workspaceId: scope.workspaceId,
      workspaceName: scope.workspaceName,
      name: "Board",
      catalogNumber: `BOARD-${uniqueSuffix()}`,
      unitId: scope.unitId
    });
    assert.ok(design.ok, JSON.stringify(design));
    const revision = await prisma.designRevision.findFirstOrThrow({
      where: { designId: design.id },
      select: { id: true, design: { select: { outputPartId: true } } }
    });
    const line = await createBomLineItem({
      userId: scope.userId,
      workspaceId: scope.workspaceId,
      revisionId: revision.id,
      input: { designators: "R1, R2", pinnedPartId: scope.partId, categoryId: null, matchers: [] }
    });
    assert.ok(line.ok, JSON.stringify(line));
    const created = await createBuild({
      userId: scope.userId,
      workspaceId: scope.workspaceId,
      designRevisionId: revision.id,
      targetQuantity: 2,
      outputLocationId: scope.b
    });
    assert.ok(created.ok, JSON.stringify(created));
    const buildId = created.data.id;
    const buildLine = await prisma.buildLineItem.findFirstOrThrow({ where: { buildId }, select: { id: true } });
    const allocated = await setBuildLineAllocations({
      userId: scope.userId,
      workspaceId: scope.workspaceId,
      buildLineItemId: buildLine.id,
      entries: [{ partId: scope.partId, sourceLocationId: scope.a, quantity: 4 }]
    });
    assert.ok(allocated.ok, JSON.stringify(allocated));
    assert.ok((await startBuild({ userId: scope.userId, workspaceId: scope.workspaceId, buildId })).ok);

    // Reserved whatever their condition: 7 held, 4 reserved, 3 free.
    await assert.rejects(
      move(scope, { entryType: "ISSUE", quantity: "4", fromLocationId: scope.a, condition: "SALVAGED" }),
      /stock-reserved-by-build/
    );
    // A change of condition moves nothing, so reserved pieces can be changed too, and back.
    for (const [condition, toCondition] of [["SALVAGED", "NOS"], ["NOS", "SALVAGED"]] as const) {
      await move(scope, { entryType: "TRANSFER", quantity: "4", fromLocationId: scope.a, condition, toCondition });
    }

    for (const unitIndex of [1, 2]) {
      const assembled = await assembleBuildUnit({ userId: scope.userId, workspaceId: scope.workspaceId, buildId, unitIndex });
      assert.ok(assembled.ok, JSON.stringify(assembled));
      assert.deepEqual(await split(scope), unitIndex === 1 ? { A: { USED: "1", SALVAGED: "4" } } : { A: { SALVAGED: "3" } });
    }
    // 2 × 3.00 for the first unit, 0.60 + 0 for the second: 6.60 for two boards.
    const detail = await getBuildDetail({ userId: scope.userId, workspaceId: scope.workspaceId, buildId });
    assert.equal(detail?.outputUnitCost, "3.30");
    const output = await getPartStockBreakdown({ workspaceId: scope.workspaceId, partId: revision.design.outputPartId });
    assert.deepEqual(output.conditions.map((held) => [held.condition, held.quantity]), [["NEW", "2"]]);
    await assertConsistent(scope);
  });
});

describe("conditions over the REST API (#627)", () => {
  test("a receipt with a cost, a refusal that names what is there, and a change of condition", async () => {
    const scope = await setup("cond-rest");
    const token = await createTestToken(scope.userId, scope.workspaceId, { access: "read-write" });
    const post = async (body: Record<string, unknown>) => {
      const response = await createEntryRoute(
        new Request("http://localhost/api/v1/inventory/entries", {
          method: "POST",
          headers: { ...bearer(token.value), "content-type": "application/json" },
          body: JSON.stringify({ partId: scope.partId, ...body })
        })
      );
      return { status: response.status, body: await response.json() };
    };

    const received = await post({ entryType: "RECEIPT", quantity: "4", toLocationId: scope.a, condition: "SALVAGED", unitCost: "0.25" });
    assert.equal(received.status, 200, JSON.stringify(received.body));
    assert.equal(received.body.condition, "SALVAGED");
    assert.equal((await post({ entryType: "RECEIPT", quantity: "2", toLocationId: scope.a })).body.condition, "NOT_STATED");

    const unclear = await post({ entryType: "ISSUE", quantity: "1", fromLocationId: scope.a });
    assert.equal(unclear.status, 400);
    assert.equal(unclear.body.error.code, "stock-condition-required");
    assert.deepEqual(unclear.body.error.details, { conditions: "NOT_STATED (2), SALVAGED (4)" });

    const changed = await post({ entryType: "TRANSFER", quantity: "2", fromLocationId: scope.a, condition: "NOT_STATED", toCondition: "NOS" });
    assert.equal(changed.status, 200, JSON.stringify(changed.body));
    assert.equal(changed.body.toCondition, "NOS");
    assert.deepEqual(await split(scope), { A: { NOS: "2", SALVAGED: "4" } });
  });
});
