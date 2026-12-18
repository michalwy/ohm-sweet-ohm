import "server-only";

import { Prisma } from "@/generated/prisma/client";
import { workspaceDb } from "@/server/db/prisma";
import { formatUnitDecimal } from "@/server/currency/unitAmounts";
import {
  buildStorageLocationPaths,
  getStorageLocations
} from "@/server/inventory/locationMutations";
import { getPartCategories } from "@/server/parts/categories";

/**
 * The stock value report (#413): what on-hand stock is worth, in total, per primary category and
 * per storage location. Values are net, in the workspace's primary currency: on-hand quantity × the
 * part's moving average net cost (`avgNetCostPrimary`). A part with stock but no average cost is
 * listed apart, never counted as zero. Read-only.
 *
 * Unit costs are given with 2 to 4 decimal places and values with 2 (the owner, 2026-12-16, audit Q17);
 * every total is summed from unrounded values and rounded once.
 */

export type StockValuePart = {
  partId: string;
  catalogNumber: string;
  manufacturerName: string;
  description: string | null;
  quantity: string;
  unitCost: string;
  value: string;
};

type StockValueGroup = {
  value: string;
  partCount: number;
  parts?: StockValuePart[];
};

export type StockValueCategory = StockValueGroup & {
  categoryId: string | null;
  categoryPath: string | null;
};

export type StockValueLocation = StockValueGroup & {
  locationId: string;
  locationPath: string;
};

export type StockValuePartWithoutCost = {
  partId: string;
  catalogNumber: string;
  manufacturerName: string;
  description: string | null;
  quantity: string;
};

export type StockValueReport = {
  currency: string;
  totalValue: string;
  partCount: number;
  categories: StockValueCategory[];
  locations: StockValueLocation[];
  partsWithoutCost: StockValuePartWithoutCost[];
};

type Decimal = Prisma.Decimal;

type GroupLine = { part: ReportPart; quantity: Decimal; value: Decimal };

type ReportPart = {
  id: string;
  catalogNumber: string;
  description: string | null;
  manufacturerName: string;
  primaryCategoryId: string | null;
  quantity: Decimal;
  unitCost: Decimal | null;
};

export async function getStockValueReport(input: {
  workspaceId: string;
  includeParts: boolean;
}): Promise<StockValueReport> {
  const { workspaceId } = input;

  const [workspace, partRows, locationRows, categories, locations] = await Promise.all([
    workspaceDb(workspaceId).workspace.findUniqueOrThrow({
      where: { id: workspaceId },
      select: { primaryCurrency: true }
    }),
    workspaceDb(workspaceId).part.findMany({
      where: { workspaceId, currentStock: { gt: 0 } },
      select: {
        id: true,
        catalogNumber: true,
        description: true,
        primaryCategoryId: true,
        currentStock: true,
        avgNetCostPrimary: true,
        manufacturer: { select: { name: true } }
      }
    }),
    workspaceDb(workspaceId).partLocationStock.findMany({
      where: { workspaceId, quantity: { gt: 0 } },
      select: { partId: true, locationId: true, quantity: true }
    }),
    getPartCategories(workspaceId),
    getStorageLocations(workspaceId)
  ]);

  const parts: ReportPart[] = partRows.map((row) => ({
    id: row.id,
    catalogNumber: row.catalogNumber,
    description: row.description,
    manufacturerName: row.manufacturer.name,
    primaryCategoryId: row.primaryCategoryId,
    quantity: new Prisma.Decimal(row.currentStock),
    unitCost: row.avgNetCostPrimary === null ? null : new Prisma.Decimal(row.avgNetCostPrimary)
  }));
  const costedParts = parts.filter((part) => part.unitCost !== null);
  const costedById = new Map(costedParts.map((part) => [part.id, part]));

  const categoryPaths = new Map(categories.map((category) => [category.id, category.path]));
  const locationPaths = buildStorageLocationPaths(locations);

  const lineOf = (part: ReportPart, quantity: Decimal): GroupLine => ({
    part,
    quantity,
    value: quantity.times(part.unitCost ?? 0)
  });

  const byCategory = groupLines(
    costedParts.map((part) => ({ key: part.primaryCategoryId, line: lineOf(part, part.quantity) }))
  );
  const byLocation = groupLines(
    locationRows.flatMap((row) => {
      const part = costedById.get(row.partId);
      return part ? [{ key: row.locationId, line: lineOf(part, new Prisma.Decimal(row.quantity)) }] : [];
    })
  );

  const total = sum(costedParts.map((part) => part.quantity.times(part.unitCost ?? 0)));

  return {
    currency: workspace.primaryCurrency,
    totalValue: formatValue(total),
    partCount: costedParts.length,
    categories: sortGroups(
      [...byCategory].map(([categoryId, lines]) => ({
        categoryId,
        categoryPath: categoryId === null ? null : (categoryPaths.get(categoryId) ?? ""),
        ...toGroup(lines, input.includeParts)
      })),
      (group) => group.categoryPath ?? "￿"
    ),
    locations: sortGroups(
      [...byLocation].flatMap(([locationId, lines]) =>
        locationId === null
          ? []
          : [
              {
                locationId,
                locationPath: locationPaths.get(locationId) ?? "",
                ...toGroup(lines, input.includeParts)
              }
            ]
      ),
      (group) => group.locationPath
    ),
    partsWithoutCost: parts
      .filter((part) => part.unitCost === null)
      .sort(
        (left, right) =>
          compareText(left.manufacturerName, right.manufacturerName) ||
          compareText(left.catalogNumber, right.catalogNumber)
      )
      .map((part) => ({
        partId: part.id,
        catalogNumber: part.catalogNumber,
        manufacturerName: part.manufacturerName,
        description: part.description,
        quantity: part.quantity.toString()
      }))
  };
}

function groupLines(entries: Array<{ key: string | null; line: GroupLine }>) {
  const groups = new Map<string | null, GroupLine[]>();
  for (const { key, line } of entries) {
    const lines = groups.get(key);
    if (lines) lines.push(line);
    else groups.set(key, [line]);
  }
  return groups;
}

function toGroup(lines: GroupLine[], includeParts: boolean) {
  const value = sum(lines.map((line) => line.value));
  const partCount = new Set(lines.map((line) => line.part.id)).size;

  if (!includeParts) {
    return { value: formatValue(value), partCount, rawValue: value };
  }

  const parts = [...lines]
    .sort(
      (left, right) =>
        right.value.comparedTo(left.value) ||
        compareText(left.part.manufacturerName, right.part.manufacturerName) ||
        compareText(left.part.catalogNumber, right.part.catalogNumber)
    )
    .map((line) => ({
      partId: line.part.id,
      catalogNumber: line.part.catalogNumber,
      manufacturerName: line.part.manufacturerName,
      description: line.part.description,
      quantity: line.quantity.toString(),
      unitCost: formatUnitDecimal(line.part.unitCost ?? new Prisma.Decimal(0)),
      value: formatValue(line.value)
    }));

  return { value: formatValue(value), partCount, rawValue: value, parts };
}

/** Highest value first, then by path; drops the unrounded value used for sorting. */
function sortGroups<T extends { rawValue: Decimal }>(
  groups: T[],
  pathOf: (group: T) => string
): Array<Omit<T, "rawValue">> {
  return groups
    .sort(
      (left, right) =>
        right.rawValue.comparedTo(left.rawValue) || compareText(pathOf(left), pathOf(right))
    )
    .map((group) => {
      const { rawValue, ...rest } = group;
      void rawValue;
      return rest;
    });
}

function sum(values: Decimal[]) {
  return values.reduce((total, value) => total.plus(value), new Prisma.Decimal(0));
}

function formatValue(value: Decimal) {
  return value.toDecimalPlaces(2, Prisma.Decimal.ROUND_HALF_UP).toFixed(2);
}

function compareText(left: string, right: string) {
  return left.localeCompare(right, "en", { numeric: true });
}
