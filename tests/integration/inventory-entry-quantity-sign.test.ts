import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { randomBytes } from "node:crypto";

import { prisma } from "../../src/server/db/prisma";
import {
  createInventoryEntry,
  getPartLocationBalances
} from "../../src/server/inventory/entryMutations";

function uniqueSuffix(label: string) {
  return `${label}-${randomBytes(4).toString("hex")}`;
}

// Only an adjustment may carry a negative quantity (#372): a receipt, an issue or a transfer with a
// quantity of zero or less is refused before anything is written.
describe("inventory entry quantity sign", () => {
  test("refuses a negative receipt, issue and transfer and leaves stock untouched", async () => {
    const { workspaceId, partId, locationAId, locationBId } = await createFixture(uniqueSuffix("negative"));

    await createInventoryEntry({ workspaceId, partId, entryType: "RECEIPT", quantity: "10", toLocationId: locationAId });

    const refused = [
      { entryType: "RECEIPT" as const, quantity: "-5", toLocationId: locationAId },
      { entryType: "ISSUE" as const, quantity: "-8", fromLocationId: locationAId },
      { entryType: "TRANSFER" as const, quantity: "-100", fromLocationId: locationAId, toLocationId: locationBId },
      { entryType: "RECEIPT" as const, quantity: "0", toLocationId: locationAId },
      { entryType: "ISSUE" as const, quantity: "-0.000", fromLocationId: locationAId }
    ];

    for (const input of refused) {
      await assert.rejects(
        createInventoryEntry({ workspaceId, partId, ...input }),
        { message: "invalid-quantity" },
        `${input.entryType} ${input.quantity}`
      );
    }

    assert.equal(await prisma.inventoryEntry.count({ where: { partId } }), 1);
    const part = await prisma.part.findUniqueOrThrow({ where: { id: partId }, select: { currentStock: true } });
    assert.equal(part.currentStock.toString(), "10");
    const balances = await getPartLocationBalances({ workspaceId, partId });
    assert.equal(balances.get(locationAId)?.toString(), "10");
    assert.equal(balances.get(locationBId), undefined);
  });

  test("positive movements and adjustments of both signs behave as before", async () => {
    const { workspaceId, partId, locationAId, locationBId } = await createFixture(uniqueSuffix("positive"));

    await createInventoryEntry({ workspaceId, partId, entryType: "RECEIPT", quantity: "10", toLocationId: locationAId });
    await createInventoryEntry({ workspaceId, partId, entryType: "ISSUE", quantity: "2", fromLocationId: locationAId });
    await createInventoryEntry({
      workspaceId,
      partId,
      entryType: "TRANSFER",
      quantity: "3",
      fromLocationId: locationAId,
      toLocationId: locationBId
    });
    await createInventoryEntry({ workspaceId, partId, entryType: "ADJUSTMENT", quantity: "4", toLocationId: locationBId });
    await createInventoryEntry({ workspaceId, partId, entryType: "ADJUSTMENT", quantity: "-5", toLocationId: locationAId });

    // A negative adjustment still cannot take a location below zero.
    await assert.rejects(
      createInventoryEntry({ workspaceId, partId, entryType: "ADJUSTMENT", quantity: "-2", toLocationId: locationAId }),
      { message: "insufficient-stock" }
    );

    const balances = await getPartLocationBalances({ workspaceId, partId });
    assert.equal(balances.get(locationAId)?.toString(), "0");
    assert.equal(balances.get(locationBId)?.toString(), "7");
    const part = await prisma.part.findUniqueOrThrow({ where: { id: partId }, select: { currentStock: true } });
    assert.equal(part.currentStock.toString(), "7");
  });
});

async function createFixture(suffix: string) {
  const workspace = await prisma.workspace.findFirst({
    where: { slug: "default" },
    select: { id: true }
  });

  if (!workspace) {
    throw new Error("workspace-not-found");
  }

  const normalizedSuffix = suffix.toLowerCase().replace(/[^a-z0-9]+/g, "-");

  return prisma.$transaction(async (tx) => {
    const unit = await tx.unit.create({
      data: {
        workspaceId: workspace.id,
        name: `Quantity Sign Unit ${suffix}`,
        normalizedName: `quantity-sign-unit-${normalizedSuffix}`,
        symbol: "pcs",
        allowsFraction: false
      }
    });

    const manufacturer = await tx.organization.create({
      data: {
        workspaceId: workspace.id,
        name: `Quantity Sign Manufacturer ${suffix}`,
        normalizedName: `quantity-sign-manufacturer-${normalizedSuffix}`
      }
    });

    const locationA = await tx.storageLocation.create({
      data: {
        workspaceId: workspace.id,
        name: `Quantity Sign A ${suffix}`,
        normalizedName: `quantity-sign-a-${normalizedSuffix}`,
        isAssignable: true
      }
    });

    const locationB = await tx.storageLocation.create({
      data: {
        workspaceId: workspace.id,
        name: `Quantity Sign B ${suffix}`,
        normalizedName: `quantity-sign-b-${normalizedSuffix}`,
        isAssignable: true
      }
    });

    const part = await tx.part.create({
      data: {
        workspaceId: workspace.id,
        unitId: unit.id,
        manufacturerId: manufacturer.id,
        catalogNumber: `QSIGN-${normalizedSuffix}`
      }
    });

    return {
      workspaceId: workspace.id,
      partId: part.id,
      locationAId: locationA.id,
      locationBId: locationB.id
    };
  });
}
