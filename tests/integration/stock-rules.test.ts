import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { prisma } from "../../src/server/db/prisma";
import { toOperationFailure } from "../../src/server/api/execute";
import { STOCK_QUANTITY_BELOW_ZERO, STOCK_RESERVED_ABOVE_STOCK } from "../../src/server/db/stockRules";
import { createApiTestWorkspace, uniqueSuffix } from "./apiFixtures";

/**
 * The database's stock rules (#381): a write that would leave a part's quantities or a location's
 * stock below zero, or reserved above stock, fails with a fixed error code, wherever it is made.
 */

async function fixture(label: string) {
  const { workspace } = await createApiTestWorkspace(label);
  const suffix = uniqueSuffix();
  const unit = await prisma.unit.create({
    data: { workspaceId: workspace.id, name: `pcs-${suffix}`, normalizedName: `pcs-${suffix}`, symbol: "pcs", allowsFraction: false }
  });
  const maker = await prisma.organization.create({
    data: { workspaceId: workspace.id, name: `Maker ${suffix}`, normalizedName: `maker ${suffix}` }
  });
  const part = await prisma.part.create({
    data: {
      workspaceId: workspace.id,
      unitId: unit.id,
      manufacturerId: maker.id,
      catalogNumber: `RULE-${suffix}`,
      currentStock: "10",
      reservedQty: "4"
    }
  });
  const location = await prisma.storageLocation.create({
    data: { workspaceId: workspace.id, name: `Shelf ${suffix}`, normalizedName: `shelf ${suffix}` }
  });
  await prisma.partLocationStock.create({
    data: { workspaceId: workspace.id, partId: part.id, locationId: location.id, quantity: "10" }
  });

  return { workspace, part, location };
}

async function refusedWith(code: string, write: () => Promise<unknown>) {
  await assert.rejects(write, (error: unknown) => {
    assert.ok(error instanceof Error);
    assert.equal(error.message, code);
    return true;
  });
}

describe("database stock rules (#381)", () => {
  test("no part quantity may go below zero", async () => {
    const { part } = await fixture("rules-part");

    for (const field of ["currentStock", "plannedQty", "onOrderQty", "reservedQty", "allocatedQty", "inProductionQty"]) {
      await refusedWith(STOCK_QUANTITY_BELOW_ZERO, () =>
        prisma.part.update({ where: { id: part.id }, data: { [field]: "-1" } })
      );
    }

    // Decrements and bulk updates are refused the same way.
    await refusedWith(STOCK_QUANTITY_BELOW_ZERO, () =>
      prisma.part.update({ where: { id: part.id }, data: { onOrderQty: { decrement: 1 } } })
    );
    await refusedWith(STOCK_QUANTITY_BELOW_ZERO, () =>
      prisma.part.updateMany({ where: { id: part.id }, data: { plannedQty: "-0.5" } })
    );

    const unchanged = await prisma.part.findUniqueOrThrow({ where: { id: part.id } });
    assert.equal(unchanged.currentStock.toString(), "10");
    assert.equal(unchanged.onOrderQty.toString(), "0");
  });

  test("the stock at a location may not go below zero", async () => {
    const { part, location } = await fixture("rules-location");

    await refusedWith(STOCK_QUANTITY_BELOW_ZERO, () =>
      prisma.partLocationStock.update({
        where: { partId_locationId: { partId: part.id, locationId: location.id } },
        data: { quantity: { decrement: 11 } }
      })
    );
  });

  test("reserved may not exceed stock, from either side", async () => {
    const { part } = await fixture("rules-reserved");

    await refusedWith(STOCK_RESERVED_ABOVE_STOCK, () =>
      prisma.part.update({ where: { id: part.id }, data: { reservedQty: "11" } })
    );
    await refusedWith(STOCK_RESERVED_ABOVE_STOCK, () =>
      prisma.part.update({ where: { id: part.id }, data: { currentStock: "3" } })
    );

    // Up to the stock is fine.
    await prisma.part.update({ where: { id: part.id }, data: { reservedQty: "10" } });
  });

  test("inside a transaction and in raw SQL the code is the same, and the transaction is undone", async () => {
    const { part, location } = await fixture("rules-transaction");

    await refusedWith(STOCK_QUANTITY_BELOW_ZERO, () =>
      prisma.$transaction(async (tx) => {
        await tx.part.update({ where: { id: part.id }, data: { plannedQty: "5" } });
        await tx.partLocationStock.update({
          where: { partId_locationId: { partId: part.id, locationId: location.id } },
          data: { quantity: "-2" }
        });
      })
    );

    const after = await prisma.part.findUniqueOrThrow({ where: { id: part.id }, select: { plannedQty: true } });
    assert.equal(after.plannedQty.toString(), "0", "the transaction's earlier write was undone");

    await refusedWith(STOCK_RESERVED_ABOVE_STOCK, () =>
      prisma.$executeRaw`UPDATE "Part" SET "reservedQty" = "currentStock" + 1 WHERE "id" = ${part.id}`
    );
  });

  test("REST and MCP answer the code with 409, never the database's text", async () => {
    const { part } = await fixture("rules-api");

    try {
      await prisma.part.update({ where: { id: part.id }, data: { currentStock: "-1" } });
      assert.fail("expected the write to be refused");
    } catch (error) {
      const failure = toOperationFailure(error);
      assert.equal(failure.status, 409);
      assert.equal(failure.error.code, STOCK_QUANTITY_BELOW_ZERO);
      assert.ok(!failure.error.message.includes("constraint"));
    }
  });
});
