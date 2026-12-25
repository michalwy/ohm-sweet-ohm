import "server-only";

import { Prisma } from "@/generated/prisma/client";
import { compareStockConditions, type StockCondition } from "@/lib/stockConditions";
import { workspaceDb } from "@/server/db/prisma";
import { formatUnitDecimal } from "@/server/currency/unitAmounts";
import {
  buildStorageLocationPaths,
  getStorageLocations
} from "@/server/inventory/locationMutations";
import {
  addConditionQuantities,
  conditionQuantitySelect,
  emptyConditionQuantities,
  getConditionCost,
  getConditionCostsForParts,
  getHeldConditions,
  toConditionQuantities,
  type ConditionQuantities
} from "@/server/inventory/stockConditions";
import { getPartCategories } from "@/server/parts/categories";

/**
 * The stock value report (#413): what on-hand stock is worth, in total, per primary category and
 * per storage location. Values are net, in the workspace's primary currency. Each condition of a part
 * has its own moving average net cost (#627, ADR 0049), so a part's value is the sum over its
 * conditions of on-hand quantity × that average, and the report has a line per part and condition.
 * Pieces of a condition without an average cost are listed apart, never counted as zero. Read-only.
 *
 * Unit costs are given with 2 to 4 decimal places and values with 2 (the owner, 2026-12-16, audit Q17);
 * every total is summed from unrounded values and rounded once.
 */

export type StockValuePart = {
  partId: string;
  catalogNumber: string;
  manufacturerName: string;
  description: string | null;
  condition: StockCondition;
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
  condition: StockCondition;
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

/** A part's pieces in one condition. */
type ReportPart = {
  id: string;
  condition: StockCondition;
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

  const [workspace, partRows, locationRows, costsByPart, categories, locations] = await Promise.all([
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
        avgGrossCostPrimary: true,
        manufacturer: { select: { name: true } }
      }
    }),
    workspaceDb(workspaceId).partLocationStock.findMany({
      where: { workspaceId, quantity: { gt: 0 } },
      select: { partId: true, locationId: true, ...conditionQuantitySelect }
    }),
    getConditionCostsForParts(workspaceDb(workspaceId), { workspaceId }),
    getPartCategories(workspaceId),
    getStorageLocations(workspaceId)
  ]);

  const stockByLocation = locationRows.map((row) => ({ ...row, quantities: toConditionQuantities(row) }));
  // The pieces of each stated condition over all locations; the rest of a part's stock is not stated.
  const statedByPart = new Map<string, ConditionQuantities>();
  for (const { partId, quantities } of stockByLocation) {
    statedByPart.set(
      partId,
      addConditionQuantities(statedByPart.get(partId) ?? emptyConditionQuantities(), quantities)
    );
  }

  const parts: ReportPart[] = partRows.flatMap((row) => {
    const quantities = statedByPart.get(row.id) ?? emptyConditionQuantities();
    const stated = quantities.NEW.plus(quantities.NOS).plus(quantities.USED).plus(quantities.SALVAGED);
    const onHand = { ...quantities, NOT_STATED: new Prisma.Decimal(row.currentStock).minus(stated) };

    return getHeldConditions(onHand).map((condition) => ({
      id: row.id,
      condition,
      catalogNumber: row.catalogNumber,
      description: row.description,
      manufacturerName: row.manufacturer.name,
      primaryCategoryId: row.primaryCategoryId,
      quantity: onHand[condition],
      unitCost: getConditionCost(row, costsByPart.get(row.id), condition).net
    }));
  });
  const costedParts = parts.filter((part) => part.unitCost !== null);
  const costedByKey = new Map(costedParts.map((part) => [getLineKey(part.id, part.condition), part]));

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
    stockByLocation.flatMap((row) =>
      getHeldConditions(row.quantities).flatMap((condition) => {
        const part = costedByKey.get(getLineKey(row.partId, condition));
        return part ? [{ key: row.locationId, line: lineOf(part, row.quantities[condition]) }] : [];
      })
    )
  );

  const total = sum(costedParts.map((part) => part.quantity.times(part.unitCost ?? 0)));

  return {
    currency: workspace.primaryCurrency,
    totalValue: formatValue(total),
    partCount: new Set(costedParts.map((part) => part.id)).size,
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
          compareText(left.catalogNumber, right.catalogNumber) ||
          left.id.localeCompare(right.id) ||
          compareStockConditions(left.condition, right.condition)
      )
      .map((part) => ({
        partId: part.id,
        catalogNumber: part.catalogNumber,
        manufacturerName: part.manufacturerName,
        description: part.description,
        condition: part.condition,
        quantity: part.quantity.toString()
      }))
  };
}

function getLineKey(partId: string, condition: StockCondition) {
  return `${partId}:${condition}`;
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
        compareText(left.part.catalogNumber, right.part.catalogNumber) ||
        compareStockConditions(left.part.condition, right.part.condition)
    )
    .map((line) => ({
      partId: line.part.id,
      catalogNumber: line.part.catalogNumber,
      manufacturerName: line.part.manufacturerName,
      description: line.part.description,
      condition: line.part.condition,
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
