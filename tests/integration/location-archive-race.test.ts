import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { prisma } from "../../src/server/db/prisma";
import { createInventoryEntryWithinTx } from "../../src/server/inventory/entryMutations";
import {
  deleteStorageLocation,
  updateStorageLocation
} from "../../src/server/inventory/locationMutations";
import { createApiTestWorkspace, uniqueSuffix } from "./apiFixtures";

/**
 * A location cannot be archived, made organizational or deleted while a movement into it is in
 * flight (#499): the movement holds the location until it commits, and the change then sees its
 * stock. Exactly one of the two succeeds, and no archived or organizational location holds stock.
 */

async function setup(label: string) {
  const { workspace } = await createApiTestWorkspace(label);
  const suffix = uniqueSuffix();
  const unit = await prisma.unit.create({
    data: { workspaceId: workspace.id, name: `pcs-${suffix}`, normalizedName: `pcs-${suffix}`, symbol: "pcs", allowsFraction: false }
  });
  const maker = await prisma.organization.create({
    data: {
      workspaceId: workspace.id,
      name: `Maker ${suffix}`,
      normalizedName: `maker ${suffix}`,
      roles: { create: [{ role: "manufacturer" }] }
    }
  });
  const part = await prisma.part.create({
    data: { workspaceId: workspace.id, unitId: unit.id, manufacturerId: maker.id, catalogNumber: `P-${suffix}` },
    select: { id: true }
  });
  const location = await prisma.storageLocation.create({
    data: { workspaceId: workspace.id, name: `Bin ${suffix}`, normalizedName: `bin ${suffix}`, isAssignable: true },
    select: { id: true, name: true }
  });
  return { workspaceId: workspace.id, partId: part.id, location };
}

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Starts a receipt into the location and keeps its transaction open until `release` is called;
 * `booked` resolves once the receipt has been written inside it.
 */
function receiptInFlight(scope: Awaited<ReturnType<typeof setup>>) {
  let release!: () => void;
  let booked!: () => void;
  const gate = new Promise<void>((resolve) => (release = resolve));
  const written = new Promise<void>((resolve) => (booked = resolve));
  const done = prisma.$transaction(
    async (tx) => {
      await createInventoryEntryWithinTx(tx, {
        workspaceId: scope.workspaceId,
        partId: scope.partId,
        entryType: "RECEIPT",
        quantity: "3",
        toLocationId: scope.location.id
      });
      booked();
      await gate;
    },
    { timeout: 20_000 }
  );
  return { done, written, release };
}

async function race(scope: Awaited<ReturnType<typeof setup>>, change: () => Promise<unknown>) {
  const receipt = receiptInFlight(scope);
  await receipt.written;
  const changed = change();
  // Long enough for the change to reach the location and wait for the receipt.
  await pause(300);
  receipt.release();
  return Promise.allSettled([receipt.done, changed]);
}

async function assertNoStockInUnusableLocation(locationId: string) {
  const location = await prisma.storageLocation.findUnique({
    where: { id: locationId },
    select: { isArchived: true, isAssignable: true }
  });
  const stock = await prisma.partLocationStock.aggregate({
    where: { locationId },
    _sum: { quantity: true }
  });
  const held = stock._sum.quantity?.toString() ?? "0";
  if (location && (location.isArchived || !location.isAssignable)) {
    assert.equal(held, "0", "an archived or organizational location holds stock");
  }
}

function outcome(results: PromiseSettledResult<unknown>[]) {
  return results.map((result) =>
    result.status === "fulfilled" ? "ok" : (result.reason as Error).message
  );
}

describe("archiving a location against a movement into it (#499)", () => {
  test("archiving while a receipt is in flight: exactly one succeeds", async () => {
    const scope = await setup("loc-race-archive");
    const results = await race(scope, () =>
      updateStorageLocation({
        workspaceId: scope.workspaceId,
        locationId: scope.location.id,
        name: scope.location.name,
        isAssignable: true,
        isArchived: true
      })
    );
    assert.deepEqual(outcome(results), ["ok", "location-has-stock"]);
    await assertNoStockInUnusableLocation(scope.location.id);
  });

  test("making it organizational while a receipt is in flight: exactly one succeeds", async () => {
    const scope = await setup("loc-race-organizational");
    const results = await race(scope, () =>
      updateStorageLocation({
        workspaceId: scope.workspaceId,
        locationId: scope.location.id,
        name: scope.location.name,
        isAssignable: false,
        isArchived: false
      })
    );
    assert.deepEqual(outcome(results), ["ok", "location-has-stock"]);
    await assertNoStockInUnusableLocation(scope.location.id);
  });

  test("deleting it while a receipt is in flight is refused as in use", async () => {
    const scope = await setup("loc-race-delete");
    const results = await race(scope, () =>
      deleteStorageLocation({ workspaceId: scope.workspaceId, locationId: scope.location.id })
    );
    assert.deepEqual(outcome(results), ["ok", "location-in-use"]);
  });

  test("a receipt after the location was archived is refused", async () => {
    const scope = await setup("loc-race-after");
    await updateStorageLocation({
      workspaceId: scope.workspaceId,
      locationId: scope.location.id,
      name: scope.location.name,
      isAssignable: true,
      isArchived: true
    });
    await assert.rejects(
      () =>
        prisma.$transaction((tx) =>
          createInventoryEntryWithinTx(tx, {
            workspaceId: scope.workspaceId,
            partId: scope.partId,
            entryType: "RECEIPT",
            quantity: "3",
            toLocationId: scope.location.id
          })
        ),
      /location-archived/
    );
  });
});
