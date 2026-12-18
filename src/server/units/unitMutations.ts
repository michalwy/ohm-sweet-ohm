import "server-only";

import { Prisma } from "@/generated/prisma/client";
import { workspaceDb } from "@/server/db/prisma";
import {
  decodeListCursor,
  encodeListCursor,
  getListPageSize,
  type ListPage
} from "@/server/pagination";

export type UnitListItem = {
  id: string;
  name: string;
  symbol: string;
  allowsFraction: boolean;
};

const unitListSelect = {
  id: true,
  name: true,
  symbol: true,
  allowsFraction: true
} satisfies Prisma.UnitSelect;

export async function getWorkspaceUnits(workspaceId: string) {
  return workspaceDb(workspaceId).unit.findMany({
    where: {
      workspaceId
    },
    orderBy: [{ name: "asc" }, { id: "asc" }],
    select: unitListSelect
  });
}

export type UnitListSortField = "name" | "symbol" | "allowsFraction";

type UnitsOffsetCursor = {
  offset: number;
};

export async function getUnitsPageForWorkspace({
  workspaceId,
  cursor,
  pageSize,
  sortBy = "name",
  sortDir = "asc"
}: {
  workspaceId: string;
  cursor?: string | null;
  pageSize?: number | null;
  sortBy?: UnitListSortField;
  sortDir?: "asc" | "desc";
}): Promise<ListPage<UnitListItem>> {
  const resolvedPageSize = getListPageSize(pageSize);
  const dir: Prisma.SortOrder = sortDir === "desc" ? "desc" : "asc";
  const offset = decodeListCursor<UnitsOffsetCursor>(cursor)?.offset ?? 0;
  const where: Prisma.UnitWhereInput = { workspaceId };

  const [items, totalCount] = await Promise.all([
    workspaceDb(workspaceId).unit.findMany({
      where,
      orderBy: [{ [sortBy]: dir }, { id: dir }],
      skip: offset,
      take: resolvedPageSize,
      select: unitListSelect
    }),
    workspaceDb(workspaceId).unit.count({ where })
  ]);
  const nextOffset = offset + items.length;

  return {
    items,
    nextCursor:
      nextOffset < totalCount
        ? encodeListCursor<UnitsOffsetCursor>({ offset: nextOffset })
        : null,
    totalCount,
    filteredCount: totalCount
  };
}

export async function createUnit(input: {
  workspaceId: string;
  name: string;
  symbol: string;
  allowsFraction: boolean;
}) {
  assertUnitFields(input);

  return workspaceDb(input.workspaceId).unit.create({
    data: {
      workspaceId: input.workspaceId,
      name: input.name.trim(),
      normalizedName: normalizeUnitName(input.name),
      symbol: input.symbol.trim(),
      allowsFraction: input.allowsFraction
    },
    select: unitListSelect
  });
}

export async function updateUnit(input: {
  workspaceId: string;
  unitId: string;
  name: string;
  symbol: string;
  allowsFraction: boolean;
}) {
  assertUnitFields(input);

  const updated = await workspaceDb(input.workspaceId).unit.updateMany({
    where: {
      id: input.unitId,
      workspaceId: input.workspaceId
    },
    data: {
      name: input.name.trim(),
      normalizedName: normalizeUnitName(input.name),
      symbol: input.symbol.trim(),
      allowsFraction: input.allowsFraction
    }
  });

  if (updated.count === 0) {
    throw new Error("unit-not-found");
  }

  return workspaceDb(input.workspaceId).unit.findUniqueOrThrow({
    where: {
      id: input.unitId
    },
    select: unitListSelect
  });
}

export async function deleteUnit(input: {
  workspaceId: string;
  unitId: string;
}) {
  const tx = workspaceDb(input.workspaceId);
  const deleted = await tx.unit.deleteMany({
    where: {
      id: input.unitId,
      workspaceId: input.workspaceId
    }
  });

  if (deleted.count === 0) {
    throw new Error("unit-not-found");
  }
}

function assertUnitFields(input: { name: string; symbol: string }) {
  if (!input.name.trim()) {
    throw new Error("unit-name-required");
  }

  if (!input.symbol.trim()) {
    throw new Error("unit-symbol-required");
  }
}

function normalizeUnitName(value: string) {
  return value.trim().toLocaleLowerCase("en").replace(/\s+/g, " ");
}
