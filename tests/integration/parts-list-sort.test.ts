import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { randomBytes } from "node:crypto";

import { prisma } from "./ownerPrisma";
import { ensurePermissions } from "../../src/server/workspaces/createWorkspace";
import {
  ensureDefaultUnitsForWorkspace,
  getDefaultPartUnitId
} from "../../src/server/units/defaultUnits";
import { createPartCategory } from "../../src/server/parts/categories";
import { getPartsListPage } from "../../src/server/parts/getParts";

function uniqueSuffix() {
  return randomBytes(4).toString("hex");
}

async function createTestWorkspace(
  suffix: string,
  rolePermissionKeys: string[] = ["admin"]
) {
  await ensurePermissions();

  const { workspaceId, userId } = await prisma.$transaction(async (tx) => {
    const user = await tx.user.create({
      data: {
        email: `parts-sort-test-${suffix}@ohmsweetohm.local`,
        emailVerified: true,
        name: "Parts Sort Test User"
      }
    });

    const workspace = await tx.workspace.create({
      data: {
        name: `Parts Sort Test Workspace ${suffix}`,
        slug: `parts-sort-test-${suffix}`
      }
    });

    const ownerRole = await tx.role.create({
      data: {
        workspaceId: workspace.id,
        name: "owner",
        isSystem: true,
        permissions: {
          create: rolePermissionKeys.map((permissionKey) => ({ permissionKey }))
        }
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
    data: {
      workspaceId,
      name: `Acme ${suffix}`,
      normalizedName: `acme ${suffix}`
    },
    select: { id: true }
  });

  return {
    workspaceId,
    userId,
    unitId: unitId as string,
    manufacturerId: manufacturer.id
  };
}

async function createPart(input: {
  id: string;
  workspaceId: string;
  unitId: string;
  manufacturerId: string;
  catalogNumber: string;
  description: string | null;
  currentStock?: number;
  reservedQty?: number;
  allocatedQty?: number;
  onOrderQty?: number;
  inProductionQty?: number;
}) {
  await prisma.part.create({
    data: {
      id: input.id,
      workspaceId: input.workspaceId,
      unitId: input.unitId,
      manufacturerId: input.manufacturerId,
      catalogNumber: input.catalogNumber,
      description: input.description,
      currentStock: input.currentStock ?? 0,
      reservedQty: input.reservedQty ?? 0,
      allocatedQty: input.allocatedQty ?? 0,
      onOrderQty: input.onOrderQty ?? 0,
      inProductionQty: input.inProductionQty ?? 0
    }
  });
}

// Walk every page through the cursor and return the flattened catalogNumbers.
async function collectAllPages(
  context: { user: { id: string }; workspace: { id: string; primaryCurrency: string } },
  sortBy: string,
  sortDirection: "asc" | "desc",
  pageSize: number
) {
  const catalogNumbers: string[] = [];
  let cursor: string | null = null;
  let guard = 0;

  do {
    const page = await getPartsListPage(context, {
      sortBy,
      sortDirection,
      pageSize,
      cursor
    });
    catalogNumbers.push(...page.items.map((item) => item.catalogNumber));
    cursor = page.nextCursor;
    guard += 1;
    assert.ok(guard < 100, "pagination did not terminate");
  } while (cursor);

  return catalogNumbers;
}

describe("parts list DB-level string sorting", () => {
  test("sorts by category path page by page; parts without a category come last", async () => {
    const suffix = uniqueSuffix();
    const { workspaceId, userId, unitId, manufacturerId } = await createTestWorkspace(suffix);
    const context = { user: { id: userId }, workspace: { id: workspaceId, primaryCurrency: "USD" } };
    const category = (name: string) =>
      createPartCategory({ workspaceId, parentId: null, name, isAssignable: true });
    const resistors = await category("Resistors");
    const capacitors = await category("Capacitors");
    const parts = [
      ["R-1", resistors.id],
      ["NONE-1", null],
      ["C-1", capacitors.id],
      ["R-2", resistors.id],
      ["NONE-2", null],
      ["C-2", capacitors.id]
    ] as const;

    for (const [catalogNumber, primaryCategoryId] of parts) {
      const id = `${catalogNumber}-${suffix}`;
      await createPart({ id, workspaceId, unitId, manufacturerId, catalogNumber, description: null });
      await prisma.part.update({ where: { id }, data: { primaryCategoryId } });
    }

    for (const pageSize of [1, 2, 4]) {
      assert.deepEqual(await collectAllPages(context, "categories", "asc", pageSize), [
        "C-1", "C-2", "R-1", "R-2", "NONE-1", "NONE-2"
      ]);
      assert.deepEqual(await collectAllPages(context, "categories", "desc", pageSize), [
        "R-1", "R-2", "C-1", "C-2", "NONE-1", "NONE-2"
      ]);
    }
  });

  test("sorts by description with nullable keyset pagination (asc and desc)", async () => {
    const suffix = uniqueSuffix();
    const { workspaceId, userId, unitId, manufacturerId } =
      await createTestWorkspace(suffix);
    const context = {
      user: { id: userId },
      workspace: { id: workspaceId, primaryCurrency: "EUR" }
    };

    // Lowercase, number-free descriptions so the ordering is unambiguous under
    // any DB collation; duplicates ("apple") exercise the id tiebreak and nulls
    // exercise NULLS LAST. Ids are set explicitly so tie ordering is deterministic.
    const parts: Array<{ catalogNumber: string; description: string | null }> = [
      { catalogNumber: "A", description: "banana" },
      { catalogNumber: "B", description: "apple" },
      { catalogNumber: "C", description: null },
      { catalogNumber: "D", description: "apple" },
      { catalogNumber: "E", description: null },
      { catalogNumber: "F", description: "cherry" }
    ];
    for (const part of parts) {
      await createPart({
        id: `${suffix}-${part.catalogNumber}`,
        workspaceId,
        unitId,
        manufacturerId,
        ...part
      });
    }

    // Ascending: apple(B), apple(D), banana(A), cherry(F), then the two nulls.
    const asc = await collectAllPages(context, "description", "asc", 2);
    assert.equal(asc.length, parts.length, "asc returns every part exactly once");
    assert.equal(new Set(asc).size, parts.length, "asc has no duplicates");
    assert.deepEqual(asc.slice(0, 4), ["B", "D", "A", "F"]);
    assert.deepEqual(asc.slice(4).sort(), ["C", "E"], "null descriptions trail");

    // Descending: cherry(F), banana(A), apple, apple, then nulls still last.
    const desc = await collectAllPages(context, "description", "desc", 2);
    assert.equal(desc.length, parts.length, "desc returns every part exactly once");
    assert.equal(new Set(desc).size, parts.length, "desc has no duplicates");
    assert.deepEqual(desc.slice(0, 2), ["F", "A"]);
    assert.deepEqual(desc.slice(2, 4).sort(), ["B", "D"], "apple tie, id asc");
    assert.deepEqual(desc.slice(4).sort(), ["C", "E"], "null descriptions trail");
  });

  test("sorts by catalogNumber at the database level across pages", async () => {
    const suffix = uniqueSuffix();
    const { workspaceId, userId, unitId, manufacturerId } =
      await createTestWorkspace(suffix);
    const context = {
      user: { id: userId },
      workspace: { id: workspaceId, primaryCurrency: "EUR" }
    };

    // Zero-padded so lexical (DB collation) and numeric ordering agree, keeping
    // the assertion independent of the exact collation.
    const catalogNumbers = ["P03", "P01", "P05", "P02", "P04"];
    for (const catalogNumber of catalogNumbers) {
      await createPart({
        id: `${suffix}-${catalogNumber}`,
        workspaceId,
        unitId,
        manufacturerId,
        catalogNumber,
        description: null
      });
    }

    const asc = await collectAllPages(context, "catalogNumber", "asc", 2);
    assert.deepEqual(asc, ["P01", "P02", "P03", "P04", "P05"]);

    const desc = await collectAllPages(context, "catalogNumber", "desc", 2);
    assert.deepEqual(desc, ["P05", "P04", "P03", "P02", "P01"]);
  });
});

describe("parts list by creation date", () => {
  test("sorts by createdAt across pages, parts of the same moment included, and filters by it", async () => {
    const suffix = uniqueSuffix();
    const { workspaceId, userId, unitId, manufacturerId } = await createTestWorkspace(suffix);
    const context = { user: { id: userId }, workspace: { id: workspaceId, primaryCurrency: "EUR" } };
    // C, D and E were created at the same moment, as an import does it.
    const createdAt: Record<string, string> = {
      B: "2026-03-01T10:00:00.001Z",
      D: "2026-05-01T10:00:00.123Z",
      A: "2026-01-01T10:00:00.000Z",
      E: "2026-05-01T10:00:00.123Z",
      C: "2026-05-01T10:00:00.123Z",
      F: "2026-07-01T10:00:00.000Z"
    };

    for (const [catalogNumber, at] of Object.entries(createdAt)) {
      const id = `${suffix}-${catalogNumber}`;
      await createPart({ id, workspaceId, unitId, manufacturerId, catalogNumber, description: null });
      await prisma.part.update({ where: { id }, data: { createdAt: new Date(at) } });
    }

    for (const pageSize of [1, 2, 4]) {
      assert.deepEqual(await collectAllPages(context, "createdAt", "asc", pageSize), ["A", "B", "C", "D", "E", "F"]);
      assert.deepEqual(await collectAllPages(context, "createdAt", "desc", pageSize), ["F", "C", "D", "E", "B", "A"]);
    }

    const filtered = await getPartsListPage(context, {
      sortBy: "createdAt",
      createdAtFilter: "between:2026-03-01:2026-05-01"
    });
    assert.deepEqual(
      filtered.items.map((item) => [item.catalogNumber, item.createdAt]),
      ["B", "C", "D", "E"].map((catalogNumber) => [catalogNumber, createdAt[catalogNumber]])
    );
    assert.equal(filtered.filteredCount, 4);
    assert.equal(filtered.totalCount, 6);
  });
});

describe("parts list DB-level reserved/allocated/available sorting", () => {
  test("sorts by reservedQuantity at the database level across pages", async () => {
    const suffix = uniqueSuffix();
    const { workspaceId, userId, unitId, manufacturerId } =
      await createTestWorkspace(suffix);
    const context = {
      user: { id: userId },
      workspace: { id: workspaceId, primaryCurrency: "EUR" }
    };

    const rows: Array<{ catalogNumber: string; reservedQty: number }> = [
      { catalogNumber: "P03", reservedQty: 30 },
      { catalogNumber: "P01", reservedQty: 10 },
      { catalogNumber: "P05", reservedQty: 50 },
      { catalogNumber: "P02", reservedQty: 20 },
      { catalogNumber: "P04", reservedQty: 40 }
    ];
    for (const row of rows) {
      await createPart({
        id: `${suffix}-${row.catalogNumber}`,
        workspaceId,
        unitId,
        manufacturerId,
        catalogNumber: row.catalogNumber,
        description: null,
        currentStock: row.reservedQty,
        reservedQty: row.reservedQty
      });
    }

    const asc = await collectAllPages(context, "reservedQuantity", "asc", 2);
    assert.deepEqual(asc, ["P01", "P02", "P03", "P04", "P05"]);

    const desc = await collectAllPages(context, "reservedQuantity", "desc", 2);
    assert.deepEqual(desc, ["P05", "P04", "P03", "P02", "P01"]);
  });

  test("sorts by allocatedQuantity at the database level across pages", async () => {
    const suffix = uniqueSuffix();
    const { workspaceId, userId, unitId, manufacturerId } =
      await createTestWorkspace(suffix);
    const context = {
      user: { id: userId },
      workspace: { id: workspaceId, primaryCurrency: "EUR" }
    };

    const rows: Array<{ catalogNumber: string; allocatedQty: number }> = [
      { catalogNumber: "P03", allocatedQty: 30 },
      { catalogNumber: "P01", allocatedQty: 10 },
      { catalogNumber: "P05", allocatedQty: 50 },
      { catalogNumber: "P02", allocatedQty: 20 },
      { catalogNumber: "P04", allocatedQty: 40 }
    ];
    for (const row of rows) {
      await createPart({
        id: `${suffix}-${row.catalogNumber}`,
        workspaceId,
        unitId,
        manufacturerId,
        catalogNumber: row.catalogNumber,
        description: null,
        allocatedQty: row.allocatedQty
      });
    }

    const asc = await collectAllPages(context, "allocatedQuantity", "asc", 2);
    assert.deepEqual(asc, ["P01", "P02", "P03", "P04", "P05"]);

    const desc = await collectAllPages(context, "allocatedQuantity", "desc", 2);
    assert.deepEqual(desc, ["P05", "P04", "P03", "P02", "P01"]);
  });

  test("sorts by availableQuantity (a generated currentStock - reservedQty column) across pages", async () => {
    const suffix = uniqueSuffix();
    const { workspaceId, userId, unitId, manufacturerId } =
      await createTestWorkspace(suffix);
    const context = {
      user: { id: userId },
      workspace: { id: workspaceId, primaryCurrency: "EUR" }
    };

    // availableQty = currentStock - reservedQty: P01..P05 → 10, 20, 30, 40, 50.
    const rows: Array<{
      catalogNumber: string;
      currentStock: number;
      reservedQty: number;
    }> = [
      { catalogNumber: "P03", currentStock: 100, reservedQty: 70 },
      { catalogNumber: "P01", currentStock: 100, reservedQty: 90 },
      { catalogNumber: "P05", currentStock: 100, reservedQty: 50 },
      { catalogNumber: "P02", currentStock: 100, reservedQty: 80 },
      { catalogNumber: "P04", currentStock: 100, reservedQty: 60 }
    ];
    for (const row of rows) {
      await createPart({
        id: `${suffix}-${row.catalogNumber}`,
        workspaceId,
        unitId,
        manufacturerId,
        catalogNumber: row.catalogNumber,
        description: null,
        currentStock: row.currentStock,
        reservedQty: row.reservedQty
      });
    }

    const asc = await collectAllPages(context, "availableQuantity", "asc", 2);
    assert.deepEqual(asc, ["P01", "P02", "P03", "P04", "P05"]);

    const desc = await collectAllPages(context, "availableQuantity", "desc", 2);
    assert.deepEqual(desc, ["P05", "P04", "P03", "P02", "P01"]);
  });

  test("sorts by balanceQuantity (a generated available + onOrder + inProduction - allocated column) across pages", async () => {
    const suffix = uniqueSuffix();
    const { workspaceId, userId, unitId, manufacturerId } =
      await createTestWorkspace(suffix);
    const context = {
      user: { id: userId },
      workspace: { id: workspaceId, primaryCurrency: "EUR" }
    };

    // balanceQty = (currentStock - reservedQty) + onOrderQty + inProductionQty - allocatedQty.
    // Every row nets to a distinct balance (P01..P05 -> 10, 20, 30, 40, 50) via a different
    // combination of inputs so this genuinely exercises all four terms, not just currentStock.
    const rows: Array<{
      catalogNumber: string;
      currentStock: number;
      reservedQty: number;
      onOrderQty: number;
      inProductionQty: number;
      allocatedQty: number;
    }> = [
      { catalogNumber: "P03", currentStock: 100, reservedQty: 70, onOrderQty: 0, inProductionQty: 0, allocatedQty: 0 },
      { catalogNumber: "P01", currentStock: 100, reservedQty: 100, onOrderQty: 20, inProductionQty: 0, allocatedQty: 10 },
      { catalogNumber: "P05", currentStock: 0, reservedQty: 0, onOrderQty: 30, inProductionQty: 20, allocatedQty: 0 },
      { catalogNumber: "P02", currentStock: 50, reservedQty: 50, onOrderQty: 0, inProductionQty: 20, allocatedQty: 0 },
      { catalogNumber: "P04", currentStock: 100, reservedQty: 90, onOrderQty: 0, inProductionQty: 30, allocatedQty: 0 }
    ];
    for (const row of rows) {
      await createPart({
        id: `${suffix}-${row.catalogNumber}`,
        workspaceId,
        unitId,
        manufacturerId,
        catalogNumber: row.catalogNumber,
        description: null,
        currentStock: row.currentStock,
        reservedQty: row.reservedQty,
        onOrderQty: row.onOrderQty,
        inProductionQty: row.inProductionQty,
        allocatedQty: row.allocatedQty
      });
    }

    const asc = await collectAllPages(context, "balanceQuantity", "asc", 2);
    assert.deepEqual(asc, ["P01", "P02", "P03", "P04", "P05"]);

    const desc = await collectAllPages(context, "balanceQuantity", "desc", 2);
    assert.deepEqual(desc, ["P05", "P04", "P03", "P02", "P01"]);
  });
});

describe("parts list quantity columns with only parts:read", () => {
  test("populates and sorts by the core quantity/cost columns without domain-specific permissions", async () => {
    const suffix = uniqueSuffix();
    const { workspaceId, userId, unitId, manufacturerId } = await createTestWorkspace(
      suffix,
      ["parts:read"]
    );
    const context = {
      user: { id: userId },
      workspace: { id: workspaceId, primaryCurrency: "EUR" }
    };

    await createPart({
      id: `${suffix}-P01`,
      workspaceId,
      unitId,
      manufacturerId,
      catalogNumber: "P01",
      description: null,
      currentStock: 10,
      reservedQty: 2,
      allocatedQty: 3,
      onOrderQty: 4,
      inProductionQty: 5
    });

    const page = await getPartsListPage(context, {});
    const [item] = page.items;
    assert.ok(item, "part is returned");
    assert.equal(item.currentStock, "10");
    assert.equal(item.reservedQuantity, "2");
    assert.equal(item.allocatedQuantity, "3");
    assert.equal(item.availableQuantity, "8");
    assert.equal(item.onOrderQuantity, "4");
    assert.equal(item.inProductionQuantity, "5");
    assert.equal(item.plannedQuantity, "0");
    // balanceQty = (currentStock - reservedQty) + onOrderQty + inProductionQty - allocatedQty
    //            = (10 - 2) + 4 + 5 - 3 = 14.
    assert.equal(item.balanceQuantity, "14");

    const asc = await collectAllPages(context, "currentStock", "asc", 5);
    assert.deepEqual(asc, ["P01"], "sorting by currentStock is not blocked");

    const balanceSort = await collectAllPages(context, "balanceQuantity", "asc", 5);
    assert.deepEqual(
      balanceSort,
      ["P01"],
      "sorting by balanceQuantity is not blocked either"
    );

    // The same rule for the average costs and the other figures (#210, #898): the second part comes first by each.
    await createPart({ id: `${suffix}-P02`, workspaceId, unitId, manufacturerId, catalogNumber: "P02", description: null });
    await prisma.part.update({
      where: { id: `${suffix}-P01` },
      data: { avgNetCostPrimary: "0.1", avgGrossCostPrimary: "0.2" }
    });
    await prisma.part.update({
      where: { id: `${suffix}-P02` },
      data: { plannedQty: 7, onOrderQty: 30, inProductionQty: 40, avgNetCostPrimary: "0.5", avgGrossCostPrimary: "0.6" }
    });
    const priced = (await getPartsListPage(context, {})).items.find((part) => part.catalogNumber === "P02");
    assert.deepEqual([priced?.plannedQuantity, priced?.avgNetCost, priced?.avgGrossCost], ["7", "0.50", "0.60"]);
    for (const figure of ["plannedQuantity", "onOrderQuantity", "inProductionQuantity", "balanceQuantity", "avgNetCost", "avgGrossCost"]) {
      assert.deepEqual(await collectAllPages(context, figure, "desc", 5), ["P02", "P01"], figure);
    }
  });
});
