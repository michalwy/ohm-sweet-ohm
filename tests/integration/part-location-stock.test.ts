import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";

import { Prisma } from "../../src/generated/prisma/client";
import { prisma } from "../../src/server/db/prisma";
import {
  createInventoryEntry,
  createInventoryEntryWithinTx,
  getPartLocationBalances,
  getPartLocationBalancesWithDb,
  getPartStockBalances
} from "../../src/server/inventory/entryMutations";
import { getLocationStock } from "../../src/server/inventory/locationStock";

/**
 * Per-location stock is stored beside the movement history (#378, ADR 0034). These tests hold the
 * two together: the stored balance always equals the sum of the movements, the migration fills it
 * the same way, and a stock check or an issue no longer reads the history.
 */
describe("stored per-location stock", () => {
  test("equals the sum of the movements after receipts, issues, transfers and adjustments", async () => {
    const { workspaceId, partId, locationIds } = await createFixture(uniqueSuffix("mix"));
    const [a, b, c] = locationIds;

    const movements: Array<Parameters<typeof createInventoryEntry>[0]> = [
      { workspaceId, partId, entryType: "RECEIPT", quantity: "50", toLocationId: a },
      { workspaceId, partId, entryType: "RECEIPT", quantity: "7", toLocationId: b },
      { workspaceId, partId, entryType: "ISSUE", quantity: "3", fromLocationId: a },
      { workspaceId, partId, entryType: "TRANSFER", quantity: "20", fromLocationId: a, toLocationId: c },
      { workspaceId, partId, entryType: "ADJUSTMENT", quantity: "-2", toLocationId: b },
      { workspaceId, partId, entryType: "ADJUSTMENT", quantity: "4", toLocationId: c },
      { workspaceId, partId, entryType: "TRANSFER", quantity: "5", fromLocationId: b, toLocationId: a },
      { workspaceId, partId, entryType: "ISSUE", quantity: "24", fromLocationId: c }
    ];

    for (const movement of movements) {
      await createInventoryEntry(movement);
    }

    const stored = await getPartLocationBalances({ workspaceId, partId });
    const fromHistory = await sumMovements(partId);

    assert.deepEqual(toPlain(stored), toPlain(fromHistory));
    assert.deepEqual(toPlain(stored), { [a]: "32", [b]: "0", [c]: "0" });

    // A location the part has left keeps its zero row, as the part stock breakdown always showed.
    const breakdown = await getPartStockBalances({ workspaceId, partId });
    assert.deepEqual(
      breakdown.map((balance) => [balance.locationId, balance.quantity, balance.availableQuantity]),
      [
        [a, "32", "32"],
        [b, "0", "0"],
        [c, "0", "0"]
      ]
    );

    // What a location holds leaves zero balances out.
    const atA = await getLocationStock({ workspaceId, locationId: a, includeSublocations: false });
    const atB = await getLocationStock({ workspaceId, locationId: b, includeSublocations: false });
    assert.deepEqual(atA.map((item) => [item.partId, item.quantity]), [[partId, "32"]]);
    assert.deepEqual(atB, []);

    // A refused movement changes neither the history nor the stored balance.
    await assert.rejects(
      createInventoryEntry({ workspaceId, partId, entryType: "ISSUE", quantity: "1", fromLocationId: b }),
      /insufficient-stock/
    );
    assert.deepEqual(toPlain(await getPartLocationBalances({ workspaceId, partId })), toPlain(await sumMovements(partId)));
  });

  test("the migration fills the stored balance from a seeded history, equal to the sum of the movements", async () => {
    const { workspaceId, partId, locationIds } = await createFixture(uniqueSuffix("migrate"));
    const [a, b, c] = locationIds;

    // A history as the database held it before the migration: movements only, no stored balance.
    await prisma.inventoryEntry.createMany({
      data: [
        { workspaceId, partId, entryType: "RECEIPT", quantity: 40, toLocationId: a },
        { workspaceId, partId, entryType: "ISSUE", quantity: 6, fromLocationId: a },
        { workspaceId, partId, entryType: "TRANSFER", quantity: 10, fromLocationId: a, toLocationId: b },
        { workspaceId, partId, entryType: "ADJUSTMENT", quantity: -1, toLocationId: b },
        { workspaceId, partId, entryType: "ADJUSTMENT", quantity: 3, toLocationId: c },
        { workspaceId, partId, entryType: "TRANSFER", quantity: 3, fromLocationId: c, toLocationId: a }
      ]
    });
    assert.equal(await prisma.partLocationStock.count({ where: { partId } }), 0);

    const sql = readMigration();
    assert.doesNotMatch(sql, /\bDROP\b/i, "the migration drops nothing");
    assert.doesNotMatch(sql, /^\s*(UPDATE|DELETE|TRUNCATE)\b/im, "the migration changes no existing row");

    await runMigrationFill(partId);

    const stored = await getPartLocationBalances({ workspaceId, partId });
    assert.deepEqual(toPlain(stored), toPlain(await sumMovements(partId)));
    assert.deepEqual(toPlain(stored), { [a]: "27", [b]: "9", [c]: "0" });

    // From there on the application books into it as usual. The seeded history bypassed the part's
    // total, so it is set to match first (the database refuses a total below zero, #381).
    await prisma.part.update({ where: { id: partId }, data: { currentStock: 36 } });
    await createInventoryEntry({ workspaceId, partId, entryType: "ISSUE", quantity: "9", fromLocationId: b });
    assert.deepEqual(toPlain(await getPartLocationBalances({ workspaceId, partId })), toPlain(await sumMovements(partId)));
  });

  test("a stock check and an issue on a part with 20,000 movements do not read its history", async () => {
    const { workspaceId, partId, locationIds } = await createFixture(uniqueSuffix("long-history"));
    const [a, b] = locationIds;
    const movementCount = 20_000;

    // 10,000 receipts of 3 into A and 10,000 issues of 1 from A, then the balance the migration
    // would compute for them.
    await prisma.$executeRaw`
      INSERT INTO "InventoryEntry" ("id", "workspaceId", "partId", "entryType", "quantity", "fromLocationId", "toLocationId", "createdAt")
      SELECT
        ${partId} || '-' || n,
        ${workspaceId},
        ${partId},
        (CASE WHEN n % 2 = 0 THEN 'RECEIPT' ELSE 'ISSUE' END)::"InventoryEntryType",
        CASE WHEN n % 2 = 0 THEN 3 ELSE 1 END,
        CASE WHEN n % 2 = 0 THEN NULL ELSE ${a} END,
        CASE WHEN n % 2 = 0 THEN ${a} ELSE NULL END,
        TIMESTAMP '2026-01-01' + n * INTERVAL '1 second'
      FROM generate_series(0, ${movementCount - 1}) AS n
    `;
    await runMigrationFill(partId);
    await prisma.part.update({ where: { id: partId }, data: { currentStock: 20_000 } });

    assert.equal(await prisma.inventoryEntry.count({ where: { partId } }), movementCount);
    assert.deepEqual(toPlain(await getPartLocationBalances({ workspaceId, partId })), { [a]: "20000" });

    const operations: Array<{ model: string | undefined; operation: string; sql?: string }> = [];
    const counted = prisma.$extends({
      query: {
        async $allOperations({ model, operation, args, query }) {
          operations.push({ model, operation, sql: rawSqlOf(args) });
          return query(args);
        }
      }
    }) as unknown as typeof prisma; // the same client, with every query recorded

    let started = performance.now();
    const balances = await getPartLocationBalancesWithDb(counted, { workspaceId, partId });
    const checkMs = performance.now() - started;

    assert.equal(balances.get(a)?.toString(), "20000");
    assertNoHistoryRead(operations, 0);

    operations.length = 0;
    started = performance.now();
    await counted.$transaction((tx) =>
      createInventoryEntryWithinTx(tx, { workspaceId, partId, entryType: "ISSUE", quantity: "7", fromLocationId: a })
    );
    await counted.$transaction((tx) =>
      createInventoryEntryWithinTx(tx, {
        workspaceId,
        partId,
        entryType: "TRANSFER",
        quantity: "13",
        fromLocationId: a,
        toLocationId: b
      })
    );
    const writeMs = (performance.now() - started) / 2;

    // Each movement writes its own row and reads none of the others.
    assertNoHistoryRead(operations, 2);

    const stored = await getPartLocationBalances({ workspaceId, partId });
    assert.deepEqual(toPlain(stored), { [a]: "19980", [b]: "13" });
    assert.deepEqual(toPlain(stored), toPlain(await sumMovements(partId)));

    // Reported, never asserted: timing depends on the machine.
    console.log(
      `part-location-stock: ${movementCount} movements, stock check ${checkMs.toFixed(1)} ms, movement ${writeMs.toFixed(1)} ms`
    );
  });
});

function assertNoHistoryRead(
  operations: Array<{ model: string | undefined; operation: string; sql?: string }>,
  expectedCreates: number
) {
  const onHistory = operations.filter((entry) => entry.model === "InventoryEntry");

  assert.ok(operations.length > 0, "the counting client saw the queries");
  assert.deepEqual(
    onHistory.map((entry) => entry.operation),
    Array.from({ length: expectedCreates }, () => "create"),
    "the movement history is only ever written, one row per movement"
  );
  assert.deepEqual(
    operations.filter((entry) => entry.sql?.includes("InventoryEntry")).map((entry) => entry.sql),
    [],
    "no raw query touches the movement history"
  );
}

function rawSqlOf(args: unknown) {
  if (args && typeof args === "object" && "strings" in args) {
    return (args as { strings: string[] }).strings.join("?");
  }
  if (Array.isArray(args) && typeof args[0] === "string") {
    return args[0];
  }
  return undefined;
}

/** The migration that adds the stored balance. */
function readMigration() {
  const migrationsDir = join(process.cwd(), "prisma", "migrations");
  const migration = readdirSync(migrationsDir).find((name) => name.endsWith("_part_location_stock"));
  assert.ok(migration, "the migration exists");
  return readFileSync(join(migrationsDir, migration, "migration.sql"), "utf8");
}

/**
 * Runs the migration's own fill statement, verbatim, for one part only: other tests' parts share the
 * database. Inside one transaction a temporary view named `InventoryEntry` (temporary relations come
 * first on the search path) shows the statement that part's movements and nothing else.
 */
async function runMigrationFill(partId: string) {
  const fill = /INSERT INTO "PartLocationStock"[^;]*/.exec(readMigration())?.[0];
  assert.ok(fill, "the migration fills the new table from the movement history");
  assert.match(fill, /FROM "InventoryEntry"/);

  await prisma.$transaction(async (tx) => {
    await tx.$executeRawUnsafe(
      `CREATE TEMPORARY VIEW "InventoryEntry" AS SELECT * FROM public."InventoryEntry" WHERE "partId" = '${partId.replace(/'/g, "''")}'`
    );
    await tx.$executeRawUnsafe(fill);
    await tx.$executeRawUnsafe(`DROP VIEW pg_temp."InventoryEntry"`);
  });
}

/** The balance per location as the movement history gives it: the record the stored rows must match. */
async function sumMovements(partId: string) {
  const entries = await prisma.inventoryEntry.findMany({
    where: { partId },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    select: { entryType: true, quantity: true, fromLocationId: true, toLocationId: true }
  });
  const balances = new Map<string, Prisma.Decimal>();
  const add = (locationId: string, delta: Prisma.Decimal) =>
    balances.set(locationId, (balances.get(locationId) ?? new Prisma.Decimal(0)).plus(delta));

  for (const entry of entries) {
    const quantity = new Prisma.Decimal(entry.quantity);
    if (entry.entryType === "ISSUE" && entry.fromLocationId) {
      add(entry.fromLocationId, quantity.negated());
    } else if (entry.entryType === "TRANSFER" && entry.fromLocationId && entry.toLocationId) {
      add(entry.fromLocationId, quantity.negated());
      add(entry.toLocationId, quantity);
    } else if ((entry.entryType === "RECEIPT" || entry.entryType === "ADJUSTMENT") && entry.toLocationId) {
      add(entry.toLocationId, quantity);
    }
  }
  return balances;
}

function toPlain(balances: Map<string, Prisma.Decimal>) {
  return Object.fromEntries([...balances].map(([locationId, quantity]) => [locationId, quantity.toString()]));
}

function uniqueSuffix(label: string) {
  return `${label}-${randomBytes(4).toString("hex")}`;
}

async function createFixture(suffix: string) {
  const workspace = await prisma.workspace.findFirst({ where: { slug: "default" }, select: { id: true } });
  if (!workspace) {
    throw new Error("workspace-not-found");
  }
  const workspaceId = workspace.id;
  const slug = suffix.toLowerCase().replace(/[^a-z0-9]+/g, "-");

  return prisma.$transaction(async (tx) => {
    const unit = await tx.unit.create({
      data: { workspaceId, name: `Stock Unit ${suffix}`, normalizedName: `stock-unit-${slug}`, symbol: "pcs", allowsFraction: false }
    });
    const manufacturer = await tx.organization.create({
      data: { workspaceId, name: `Stock Maker ${suffix}`, normalizedName: `stock-maker-${slug}` }
    });
    const locationIds: string[] = [];
    for (const name of ["A", "B", "C"]) {
      const location = await tx.storageLocation.create({
        data: {
          workspaceId,
          name: `Stock ${name} ${suffix}`,
          normalizedName: `stock-${name.toLowerCase()}-${slug}`,
          isAssignable: true
        }
      });
      locationIds.push(location.id);
    }
    const part = await tx.part.create({
      data: { workspaceId, unitId: unit.id, manufacturerId: manufacturer.id, catalogNumber: `STOCK-${slug}` }
    });
    return { workspaceId, partId: part.id, locationIds };
  });
}
