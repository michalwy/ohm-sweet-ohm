import "server-only";

import { Prisma } from "@/generated/prisma/client";
import { authorizeWorkspacePermission } from "@/server/access-control/authorize";
import type { EffectivePermissions } from "@/server/access-control/effectivePermissions";
import { readWorkspace, workspaceDb } from "@/server/db/prisma";
import { formatUnitDecimal } from "@/server/currency/unitAmounts";
import { getPartCategories } from "@/server/parts/categories";
import { getValueAttributeIdsByCategoryId } from "@/server/parts/attributes";
import { getStorageLocations } from "@/server/inventory/locationMutations";
import {
  decodeListCursor,
  encodeListCursor,
  getListPageSize,
  type ListPage
} from "@/server/pagination";
import {
  findPartIdsByJoinedOptions,
  hasOptionWhere,
  readShownAttributeValues,
  shownValueSql,
  type ShownAttributeValue
} from "@/server/parts/shownAttributeValues";
import { dateRangeToUtcBounds, deserializeDateRangeFilter } from "@/app/date-range-filter-value";
import { deserializeNumericFilter } from "@/app/numeric-filter-value";
import { getUnreadablePartFigures, withoutPartFigures } from "@/server/parts/partFigurePermissions";
import type { PartArchivedFilter } from "@/server/parts/partArchivedFilters";
import {
  PART_LIFECYCLE_UNKNOWN,
  toPartLifecycleFilters,
  type PartLifecycleStatus
} from "@/lib/partLifecycle";
import { parseNumberValue, parseQuantityValue } from "@/lib/quantityParsing";

/** A part named by another one: its replacement, or a part it replaces (#629). */
export type PartReference = {
  id: string;
  catalogNumber: string;
  manufacturerName: string;
};

export type PartsListItem = {
  id: string;
  unitId: string;
  catalogNumber: string;
  description: string | null;
  manufacturerName: string;
  isAssembled: boolean;
  /** Archived parts are hidden from the list, search and pickers unless asked for (#410). */
  isArchived: boolean;
  /** Takes fractional quantities in BOMs, builds and stock movements (#418). */
  divisible: boolean;
  /** The minimum stock (#415); null when the part has none. */
  minimumStock: string | null;
  /** Whether the manufacturer still makes it (#628); null when unknown. */
  lifecycleStatus: PartLifecycleStatus | null;
  /** The part that replaces this one, as the user recorded it (#629); null when none. */
  replacedBy: PartReference | null;
  /** The parts this one replaces, by catalog number. */
  replaces: PartReference[];
  valueDisplayValue: string | null;
  primaryCategoryId: string | null;
  primaryCategoryPath: string | null;
  secondaryCategoryId: string | null;
  secondaryCategoryPath: string | null;
  defaultLocationId: string | null;
  defaultLocationName: string | null;
  currentStock: string | null;
  reservedQuantity: string | null;
  allocatedQuantity: string | null;
  availableQuantity: string | null;
  balanceQuantity: string | null;
  plannedQuantity: string | null;
  onOrderQuantity: string | null;
  inProductionQuantity: string | null;
  avgNetCost: string | null;
  avgGrossCost: string | null;
  /** ISO 8601. */
  createdAt: string;
  attributeValues: PartAttributeValueListItem[];
};

export type PartAttributeValueListItem = ShownAttributeValue;

export type PartsListResult = {
  page: ListPage<PartsListItem>;
  isDatabaseAvailable: boolean;
};

/** Sentinel used in filter URL params to mean "no value assigned" (IS NULL). */
export const FILTER_NONE_SENTINEL = "__none__";

export type PartsListFilters = {
  searchQuery?: string | null;
  categoryFilterId?: string | null;
  manufacturerFilter?: string | null;
  locationFilterId?: string | null;
  pinnedId?: string | null;
  /** Archived state to show; `active` when unset. A pinned part is returned whatever its state. */
  archivedFilter?: PartArchivedFilter | null;
  /** Serialized NumericFilter for the Part.currentStock field, e.g. "gte:5". */
  stockQuantityFilter?: string | null;
  /**
   * "true": only parts below their minimum stock, counting what is on order (#415); "false": only
   * parts that are not (no minimum, or at or above it); anything else: no filter.
   */
  lowStockFilter?: string | null;
  /**
   * Lifecycle statuses with a comma between them, `PART_LIFECYCLE_UNKNOWN` for parts without one (#628, #881);
   * else no filter.
   */
  lifecycleFilter?: string | null;
  /** Serialized DateRangeFilter for the day the part was created, e.g. "after:2026-12-01". */
  createdAtFilter?: string | null;
  /** Per-attribute filter values keyed by attributeId.
   *  Value format: text string for TEXT, serialized NumericFilter for NUMBER/QUANTITY,
   *  "true"/"false" for BOOLEAN, choiceOptionId or FILTER_NONE_SENTINEL for CHOICE. */
  attributeFilters?: Record<string, string> | null;
};

export type PartsListSortDirection = "asc" | "desc";

export type PartsListPageInput = PartsListFilters & {
  cursor?: string | null;
  pageSize?: number | null;
  sortBy?: string | null;
  sortDirection?: PartsListSortDirection | null;
};

type WorkspaceContext = {
  user: {
    id: string;
  };
  workspace: {
    id: string;
  };
  permissions: EffectivePermissions;
};

export async function getPartsList(
  context: WorkspaceContext
): Promise<PartsListResult> {
  try {
    return {
      page: await getPartsListPage(context, {}),
      isDatabaseAvailable: true
    };
  } catch {
    return {
      page: {
        items: [],
        nextCursor: null,
        totalCount: 0,
        filteredCount: 0
      },
      isDatabaseAvailable: false
    };
  }
}

type PartListCursor = {
  manufacturerName: string;
  catalogNumber: string;
  id: string;
};

type DecimalFieldCursor = {
  value: string | null;
  id: string;
};

/**
 * A page of the parts list. A figure that the reader has no right to is null, and the list is not sorted by it.
 * `only` is for another list of parts that shows and sorts them as this one does, such as those that match a BOM
 * line (#886): the first `limit` of the parts it names.
 */
export async function getPartsListPage(
  context: WorkspaceContext,
  input: PartsListPageInput,
  only?: { partIds: string[]; limit: number }
): Promise<ListPage<PartsListItem>> {
  const unreadable = getUnreadablePartFigures(context);
  const sortBy = input.sortBy?.trim() ?? "";
  const isSortReadable = !unreadable.some((figure) => figure === sortBy);
  const page = await readPartsListPage(context, { ...input, sortBy: isSortReadable ? sortBy : null }, only);

  return { ...page, items: page.items.map((item) => withoutPartFigures(item, unreadable)) };
}

async function readPartsListPage(
  context: Pick<WorkspaceContext, "user" | "workspace">,
  input: PartsListPageInput,
  only?: { partIds: string[]; limit: number }
): Promise<ListPage<PartsListItem>> {
  const pageSize = only?.limit ?? getListPageSize(input.pageSize);
  const { categories, totalCount } = await readWorkspace(context.workspace.id, async (db) => {
    await authorizeWorkspacePermission({
      userId: context.user.id,
      workspaceId: context.workspace.id,
      permission: "parts:read",
      db
    });

    return {
      categories: await getPartCategories(context.workspace.id, db),
      totalCount: await db.part.count({
        where: {
          workspaceId: context.workspace.id,
          ...getArchivedWhere(input.archivedFilter)
        }
      })
    };
  });
  const categoryPathsById = new Map(
    categories.map((category) => [category.id, category.path])
  );

  const { pinnedId } = input;

  if (pinnedId) {
    const { parts, valueAttributeIdsByCategoryId, replacementsByPartId } = await readWorkspace(context.workspace.id, async (db) => {
      const parts = await readListParts(db, {
        where: { id: pinnedId, workspaceId: context.workspace.id },
        take: 1
      });

      return {
        parts,
        valueAttributeIdsByCategoryId: await getValueAttributeIdsOfParts({
          workspaceId: context.workspace.id,
          parts,
          db
        }),
        replacementsByPartId: await getPartReplacements({ workspaceId: context.workspace.id, parts, db })
      };
    });
    const [part] = parts;
    if (!part) {
      return { items: [], nextCursor: null, totalCount, filteredCount: 0 };
    }
    return {
      items: [mapPartListItem({ part, categoryPathsById, valueAttributeIdsByCategoryId, replacementsByPartId })],
      nextCursor: null,
      totalCount,
      filteredCount: 1
    };
  }

  const locations =
    input.locationFilterId
      ? await getStorageLocations(context.workspace.id)
      : [];

  const filterCategoryIds = getCategoryFilterIds({
    categories,
    categoryId: input.categoryFilterId
  });
  const filterLocationIds = getLocationFilterIds({
    locations,
    locationId: input.locationFilterId
  });
  const searchCategoryIds = getSearchCategoryIds({
    categories,
    searchQuery: input.searchQuery
  });
  const baseWhereBase = getPartsListWhere({
    workspaceId: context.workspace.id,
    filters: input,
    filterCategoryIds,
    filterLocationIds,
    searchCategoryIds,
    searchPartIds: await findPartIdsByJoinedOptions(
      workspaceDb(context.workspace.id),
      context.workspace.id,
      normalizeSearchText(input.searchQuery)
    )
  });
  const attributeFilterConditions = await buildAttributeFilterConditions({
    workspaceId: context.workspace.id,
    attributeFilters: input.attributeFilters ?? {}
  });
  const baseWhere: Prisma.PartWhereInput =
    attributeFilterConditions.length > 0 || only
      ? { AND: [baseWhereBase, ...attributeFilterConditions, ...(only ? [{ id: { in: only.partIds } }] : [])] }
      : baseWhereBase;
  const activeSortBy = input.sortBy?.trim() ?? "";
  const activeSortDirection: PartsListSortDirection =
    input.sortDirection === "desc" ? "desc" : "asc";

  let page: ListPage<PartsListItem>;

  if (activeSortBy === "currentStock") {
    page = await getDecimalFieldSortedPartsListPage({
      field: "currentStock",
      baseWhere,
      categoryPathsById,
      cursor: input.cursor,
      pageSize,
      sortDirection: activeSortDirection,
      totalCount,
      workspaceId: context.workspace.id,
    });
  } else if (activeSortBy === "reservedQuantity") {
    page = await getDecimalFieldSortedPartsListPage({
      field: "reservedQty",
      baseWhere,
      categoryPathsById,
      cursor: input.cursor,
      pageSize,
      sortDirection: activeSortDirection,
      totalCount,
      workspaceId: context.workspace.id,
    });
  } else if (activeSortBy === "allocatedQuantity") {
    page = await getDecimalFieldSortedPartsListPage({
      field: "allocatedQty",
      baseWhere,
      categoryPathsById,
      cursor: input.cursor,
      pageSize,
      sortDirection: activeSortDirection,
      totalCount,
      workspaceId: context.workspace.id,
    });
  } else if (activeSortBy === "availableQuantity") {
    page = await getDecimalFieldSortedPartsListPage({
      field: "availableQty",
      baseWhere,
      categoryPathsById,
      cursor: input.cursor,
      pageSize,
      sortDirection: activeSortDirection,
      totalCount,
      workspaceId: context.workspace.id,
    });
  } else if (activeSortBy === "balanceQuantity") {
    page = await getDecimalFieldSortedPartsListPage({
      field: "balanceQty",
      baseWhere,
      categoryPathsById,
      cursor: input.cursor,
      pageSize,
      sortDirection: activeSortDirection,
      totalCount,
      workspaceId: context.workspace.id,
    });
  } else if (activeSortBy === "plannedQuantity") {
    page = await getDecimalFieldSortedPartsListPage({
      field: "plannedQty",
      baseWhere,
      categoryPathsById,
      cursor: input.cursor,
      pageSize,
      sortDirection: activeSortDirection,
      totalCount,
      workspaceId: context.workspace.id,
    });
  } else if (activeSortBy === "onOrderQuantity") {
    page = await getDecimalFieldSortedPartsListPage({
      field: "onOrderQty",
      baseWhere,
      categoryPathsById,
      cursor: input.cursor,
      pageSize,
      sortDirection: activeSortDirection,
      totalCount,
      workspaceId: context.workspace.id,
    });
  } else if (activeSortBy === "inProductionQuantity") {
    page = await getDecimalFieldSortedPartsListPage({
      field: "inProductionQty",
      baseWhere,
      categoryPathsById,
      cursor: input.cursor,
      pageSize,
      sortDirection: activeSortDirection,
      totalCount,
      workspaceId: context.workspace.id,
    });
  } else if (activeSortBy === "avgNetCost") {
    page = await getDecimalFieldSortedPartsListPage({
      field: "avgNetCostPrimary",
      baseWhere,
      categoryPathsById,
      cursor: input.cursor,
      pageSize,
      sortDirection: activeSortDirection,
      totalCount,
      workspaceId: context.workspace.id,
    });
  } else if (activeSortBy === "avgGrossCost") {
    page = await getDecimalFieldSortedPartsListPage({
      field: "avgGrossCostPrimary",
      baseWhere,
      categoryPathsById,
      cursor: input.cursor,
      pageSize,
      sortDirection: activeSortDirection,
      totalCount,
      workspaceId: context.workspace.id,
    });
  } else if (
    activeSortBy === "manufacturerName" ||
    activeSortBy === "catalogNumber" ||
    activeSortBy === "description" ||
    activeSortBy === "createdAt"
  ) {
    page = await getStringFieldSortedPartsListPage({
      field: activeSortBy,
      baseWhere,
      categoryPathsById,
      cursor: input.cursor,
      pageSize,
      sortDirection: activeSortDirection,
      totalCount,
      workspaceId: context.workspace.id,
    });
  } else if (activeSortBy === "categories") {
    page = await getStringFieldSortedPartsListPage({
      field: "categories",
      baseWhere,
      categoryPathsById,
      cursor: input.cursor,
      pageSize,
      sortDirection: activeSortDirection,
      totalCount,
      workspaceId: context.workspace.id,
    });
  } else if (activeSortBy === "valueDisplayValue") {
    page = await getDecimalFieldSortedPartsListPage({
      field: "valueSortNumber",
      baseWhere,
      categoryPathsById,
      cursor: input.cursor,
      pageSize,
      sortDirection: activeSortDirection,
      totalCount,
      workspaceId: context.workspace.id,
    });
  } else if (activeSortBy.startsWith("attribute:")) {
    const attributeId = activeSortBy.slice("attribute:".length);
    page = await getAttributeFieldSortedPartsListPage({
      attributeId,
      baseWhere,
      categoryPathsById,
      cursor: input.cursor,
      pageSize,
      sortDirection: activeSortDirection,
      totalCount,
      workspaceId: context.workspace.id,
    });
  } else {
    const cursor = decodeListCursor<PartListCursor>(input.cursor);
    const where = cursor
      ? { AND: [baseWhere, getPartsCursorWhere(cursor)] }
      : baseWhere;
    const { parts, valueAttributeIdsByCategoryId, replacementsByPartId, filteredCount } = await readPageParts({
      workspaceId: context.workspace.id,
      where,
      baseWhere,
      orderBy: [
        { manufacturer: { name: "asc" } },
        { catalogNumber: "asc" },
        { id: "asc" }
      ],
      pageSize
    });
    const pageParts = parts.slice(0, pageSize);
    const lastPart = pageParts.at(-1);
    page = {
      items: pageParts.map((part) =>
        mapPartListItem({
          part,
          categoryPathsById,
          valueAttributeIdsByCategoryId,
          replacementsByPartId
        })
      ),
      nextCursor:
        parts.length > pageSize && lastPart
          ? encodeListCursor<PartListCursor>({
              manufacturerName: lastPart.manufacturer.name,
              catalogNumber: lastPart.catalogNumber,
              id: lastPart.id
            })
          : null,
      totalCount,
      filteredCount
    };
  }

  return page;
}

type PartReplacement = Pick<PartsListItem, "replacedBy" | "replaces">;

/**
 * Both sides of the parts' recorded replacements (#629), by part id. One query for all of them, so
 * the parts list goes to the database once for it however many parts it shows (#579).
 */
export async function getPartReplacements({
  workspaceId,
  parts,
  db = workspaceDb(workspaceId)
}: {
  workspaceId: string;
  parts: Array<{ id: string; replacedById: string | null }>;
  db?: Pick<Prisma.TransactionClient, "$queryRaw">;
}): Promise<Map<string, PartReplacement>> {
  if (parts.length === 0) {
    return new Map();
  }

  const partIds = parts.map((part) => part.id);
  const replacementIds = parts.flatMap((part) => part.replacedById ?? []);
  const rows = await db.$queryRaw<Array<PartReference & { replacedById: string | null }>>`
    SELECT p."id", p."catalogNumber", o."name" AS "manufacturerName", p."replacedById"
    FROM "Part" p
    JOIN "Organization" o ON o."id" = p."manufacturerId"
    WHERE p."workspaceId" = ${workspaceId}
      AND (p."id" = ANY(${replacementIds}) OR p."replacedById" = ANY(${partIds}))
    ORDER BY p."catalogNumber" ASC, p."id" ASC
  `;
  const references = rows.map(({ replacedById, ...reference }) => ({ replacedById, reference }));

  return new Map(
    parts.map((part) => [
      part.id,
      {
        replacedBy: references.find(({ reference }) => reference.id === part.replacedById)?.reference ?? null,
        replaces: references
          .filter(({ replacedById }) => replacedById === part.id)
          .map(({ reference }) => reference)
      }
    ])
  );
}

const partListSelect = {
  id: true,
  unitId: true,
  catalogNumber: true,
  description: true,
  currentStock: true,
  reservedQty: true,
  allocatedQty: true,
  availableQty: true,
  balanceQty: true,
  plannedQty: true,
  onOrderQty: true,
  inProductionQty: true,
  avgNetCostPrimary: true,
  avgGrossCostPrimary: true,
  valueSortNumber: true,
  isArchived: true,
  divisible: true,
  minimumStock: true,
  lifecycleStatus: true,
  replacedById: true,
  createdAt: true,
  manufacturer: {
    select: {
      name: true,
      isInternal: true
    }
  },
  primaryCategoryId: true,
  secondaryCategoryId: true,
  defaultLocation: {
    select: {
      id: true,
      name: true
    }
  }
} satisfies Prisma.PartSelect;

type SelectedPartListItem = Prisma.PartGetPayload<{
  select: typeof partListSelect;
}> & { attributeValues: PartAttributeValueListItem[]; isAssembled: boolean };

/** Those of the parts that a design makes, its variants' parts included (#827): one query for both (#579). */
async function readAssembledPartIds(db: Prisma.TransactionClient, partIds: string[]): Promise<Set<string>> {
  if (partIds.length === 0) return new Set();
  const rows = await db.$queryRaw<Array<{ outputPartId: string }>>`
    SELECT "outputPartId" FROM "Design" WHERE "outputPartId" = ANY(${partIds})
    UNION
    SELECT "outputPartId" FROM "DesignVariant" WHERE "outputPartId" = ANY(${partIds})
  `;
  return new Set(rows.map(({ outputPartId }) => outputPartId));
}

/** The parts of a list with their attribute values as they are shown. */
async function readListParts(
  db: Prisma.TransactionClient,
  args: Pick<Prisma.PartFindManyArgs, "where" | "orderBy" | "take">
): Promise<SelectedPartListItem[]> {
  const parts = await db.part.findMany({ ...args, select: partListSelect });
  const partIds = parts.map((part) => part.id);
  const valuesByPartId = await readShownAttributeValues(db, partIds);
  const assembledPartIds = await readAssembledPartIds(db, partIds);

  return parts.map((part) => ({
    ...part,
    attributeValues: valuesByPartId.get(part.id) ?? [],
    isAssembled: assembledPartIds.has(part.id)
  }));
}

async function getDecimalFieldSortedPartsListPage({
  field,
  baseWhere,
  categoryPathsById,
  cursor,
  pageSize,
  sortDirection,
  totalCount,
  workspaceId,
}: {
  field:
    | "currentStock"
    | "reservedQty"
    | "allocatedQty"
    | "availableQty"
    | "balanceQty"
    | "plannedQty"
    | "onOrderQty"
    | "inProductionQty"
    | "avgNetCostPrimary"
    | "avgGrossCostPrimary"
    | "valueSortNumber";
  baseWhere: Prisma.PartWhereInput;
  categoryPathsById: Map<string, string>;
  cursor?: string | null;
  pageSize: number;
  sortDirection: PartsListSortDirection;
  totalCount: number;
  workspaceId: string;
}): Promise<ListPage<PartsListItem>> {
  const decodedCursor = decodeListCursor<DecimalFieldCursor>(cursor);
  const cursorWhere = decodedCursor
    ? getDecimalFieldCursorWhere({ field, cursor: decodedCursor, sortDirection })
    : null;
  const where = cursorWhere ? { AND: [baseWhere, cursorWhere] } : baseWhere;
  const { parts, valueAttributeIdsByCategoryId, replacementsByPartId, filteredCount } = await readPageParts({
    workspaceId,
    where,
    baseWhere,
    orderBy: [{ [field]: sortDirection }, { id: "asc" }],
    pageSize
  });
  const pageParts = parts.slice(0, pageSize);
  const lastPart = pageParts.at(-1);

  return {
    items: pageParts.map((part) =>
      mapPartListItem({
        part,
        categoryPathsById,
        valueAttributeIdsByCategoryId,
        replacementsByPartId
      })
    ),
    nextCursor:
      parts.length > pageSize && lastPart
        ? encodeListCursor<DecimalFieldCursor>({
            // Non-nullable fields always produce a string here. Nullable fields
            // (avgNetCostPrimary, avgGrossCostPrimary, valueSortNumber) may produce
            // null when the last page part has no value, which getDecimalFieldCursorWhere
            // handles via the isNullable path (NULLS LAST tail).
            value: lastPart[field]?.toString() ?? null,
            id: lastPart.id
          })
        : null,
    totalCount,
    filteredCount
  };
}

/** The fields whose place in the list a cursor keeps as text; `createdAt` as ISO 8601. */
type StringSortField = "manufacturerName" | "catalogNumber" | "description" | "categories" | "createdAt";

type StringFieldCursor = {
  value: string | null;
  id: string;
};

async function getStringFieldSortedPartsListPage({
  field,
  baseWhere,
  categoryPathsById,
  cursor,
  pageSize,
  sortDirection,
  totalCount,
  workspaceId,
}: {
  field: StringSortField;
  baseWhere: Prisma.PartWhereInput;
  categoryPathsById: Map<string, string>;
  cursor?: string | null;
  pageSize: number;
  sortDirection: PartsListSortDirection;
  totalCount: number;
  workspaceId: string;
}): Promise<ListPage<PartsListItem>> {
  const decodedCursor = decodeListCursor<StringFieldCursor>(cursor);
  const cursorWhere = decodedCursor
    ? getStringFieldCursorWhere({ field, cursor: decodedCursor, sortDirection })
    : null;
  const where = cursorWhere ? { AND: [baseWhere, cursorWhere] } : baseWhere;
  const { parts, valueAttributeIdsByCategoryId, replacementsByPartId, filteredCount } = await readPageParts({
    workspaceId,
    where,
    baseWhere,
    orderBy: getStringFieldOrderBy({ field, sortDirection }),
    pageSize
  });
  const pageParts = parts.slice(0, pageSize);
  const lastPart = pageParts.at(-1);

  return {
    items: pageParts.map((part) =>
      mapPartListItem({
        part,
        categoryPathsById,
        valueAttributeIdsByCategoryId,
        replacementsByPartId
      })
    ),
    nextCursor:
      parts.length > pageSize && lastPart
        ? encodeListCursor<StringFieldCursor>({
            value: await getStringFieldValue(workspaceId, lastPart, field),
            id: lastPart.id
          })
        : null,
    totalCount,
    filteredCount
  };
}

function getStringFieldOrderBy({
  field,
  sortDirection
}: {
  field: StringSortField;
  sortDirection: PartsListSortDirection;
}): Prisma.PartOrderByWithRelationInput[] {
  const tiebreak: Prisma.PartOrderByWithRelationInput = { id: "asc" };

  switch (field) {
    case "manufacturerName":
      return [{ manufacturer: { name: sortDirection } }, tiebreak];
    case "catalogNumber":
      return [{ catalogNumber: sortDirection }, tiebreak];
    case "createdAt":
      return [{ createdAt: sortDirection }, tiebreak];
    // Nullable column: keep parts without a description grouped at the end
    // regardless of direction so keyset pagination stays consistent.
    case "description":
      return [{ description: { sort: sortDirection, nulls: "last" } }, tiebreak];
    // Nullable via optional relation: parts with no primary category or null sortPath sort last.
    case "categories":
      return [
        { primaryCategory: { sortPath: { sort: sortDirection, nulls: "last" } } },
        tiebreak
      ];
  }
}

async function getStringFieldValue(workspaceId: string, part: SelectedPartListItem, field: StringSortField) {
  switch (field) {
    case "manufacturerName":
      return part.manufacturer.name;
    case "catalogNumber":
      return part.catalogNumber;
    case "description":
      return part.description;
    case "createdAt":
      return part.createdAt.toISOString();
    case "categories":
      return part.primaryCategoryId ? getCategorySortPath(workspaceId, part.primaryCategoryId) : null;
  }
}

/** Read for the cursor of a list sorted by category only, not with the rows of every list (#579). */
async function getCategorySortPath(workspaceId: string, categoryId: string) {
  const category = await workspaceDb(workspaceId).partCategory.findFirst({
    where: { id: categoryId, workspaceId },
    select: { sortPath: true }
  });

  return category?.sortPath ?? null;
}

function getStringFieldCursorWhere({
  field,
  cursor,
  sortDirection
}: {
  field: StringSortField;
  cursor: StringFieldCursor;
  sortDirection: PartsListSortDirection;
}): Prisma.PartWhereInput {
  const op = sortDirection === "desc" ? "lt" : "gt";

  if (field === "manufacturerName") {
    const value = cursor.value ?? "";
    return {
      OR: [
        { manufacturer: { name: { [op]: value } } },
        { manufacturer: { name: value }, id: { gt: cursor.id } }
      ]
    };
  }

  if (field === "catalogNumber") {
    const value = cursor.value ?? "";
    return {
      OR: [
        { catalogNumber: { [op]: value } },
        { catalogNumber: value, id: { gt: cursor.id } }
      ]
    };
  }

  if (field === "createdAt") {
    const value = new Date(cursor.value ?? "");
    return {
      OR: [
        { createdAt: { [op]: value } },
        { createdAt: value, id: { gt: cursor.id } }
      ]
    };
  }

  // description is nullable and ordered NULLS LAST in both directions.
  if (field === "description") {
    if (cursor.value === null) {
      // Already inside the trailing block of null descriptions: page by id only.
      return { description: null, id: { gt: cursor.id } };
    }

    return {
      OR: [
        { description: { [op]: cursor.value } },
        { description: cursor.value, id: { gt: cursor.id } },
        // All null-description rows sort after any non-null value.
        { description: null }
      ]
    };
  }

  // categories sorts by primaryCategory.sortPath NULLS LAST.
  // Parts with no primary category, or a primary category with null sortPath, sort last.
  if (cursor.value === null) {
    // Already in the null-sortPath tail; page by id only.
    return {
      OR: [
        { primaryCategoryId: null, id: { gt: cursor.id } },
        { primaryCategory: { sortPath: null }, id: { gt: cursor.id } }
      ]
    };
  }

  return {
    OR: [
      { primaryCategory: { sortPath: { [op]: cursor.value } } },
      { primaryCategory: { sortPath: cursor.value }, id: { gt: cursor.id } },
      { primaryCategoryId: null },
      { primaryCategory: { sortPath: null } }
    ]
  };
}

type AttributeSortCursor = {
  value: string | null;
  id: string;
};

async function getAttributeFieldSortedPartsListPage({
  attributeId,
  baseWhere,
  categoryPathsById,
  cursor,
  pageSize,
  sortDirection,
  totalCount,
  workspaceId,
}: {
  attributeId: string;
  baseWhere: Prisma.PartWhereInput;
  categoryPathsById: Map<string, string>;
  cursor?: string | null;
  pageSize: number;
  sortDirection: PartsListSortDirection;
  totalCount: number;
  workspaceId: string;
}): Promise<ListPage<PartsListItem>> {
  const attribute = await workspaceDb(workspaceId).attribute.findFirst({
    where: { id: attributeId, workspaceId },
    select: { type: true }
  });

  if (!attribute) {
    return {
      items: [],
      nextCursor: null,
      totalCount,
      filteredCount: 0
    };
  }

  const sortCol =
    attribute.type === "QUANTITY"
      ? "quantityBaseValue"
      : attribute.type === "NUMBER"
        ? "numberValue"
        : "displayValue";

  const [filteredIds, filteredCount] = await Promise.all([
    workspaceDb(workspaceId).part.findMany({ where: baseWhere, select: { id: true }, orderBy: [{ id: "asc" }] }),
    workspaceDb(workspaceId).part.count({ where: baseWhere })
  ]);

  const ids = filteredIds.map((p) => p.id);

  const decodedCursor = decodeListCursor<AttributeSortCursor>(cursor);

  type RawRow = { id: string; sort_val: string | null };

  let rows: RawRow[];

  if (ids.length === 0) {
    rows = [];
  } else if (sortCol === "quantityBaseValue" || sortCol === "numberValue") {
    const colSql = Prisma.raw(`pav."${sortCol}"`);
    const dirSql = Prisma.raw(sortDirection === "desc" ? "DESC" : "ASC");

    if (!decodedCursor) {
      rows = await workspaceDb(workspaceId).$queryRaw<RawRow[]>`
        SELECT p.id, ${colSql}::text AS sort_val
        FROM "Part" p
        LEFT JOIN "PartAttributeValue" pav
          ON pav."partId" = p.id AND pav."attributeId" = ${attributeId}
        WHERE p.id = ANY(${ids})
        ORDER BY ${colSql} ${dirSql} NULLS LAST, p.id ASC
        LIMIT ${pageSize + 1}
      `;
    } else if (decodedCursor.value === null) {
      rows = await workspaceDb(workspaceId).$queryRaw<RawRow[]>`
        SELECT p.id, ${colSql}::text AS sort_val
        FROM "Part" p
        LEFT JOIN "PartAttributeValue" pav
          ON pav."partId" = p.id AND pav."attributeId" = ${attributeId}
        WHERE p.id = ANY(${ids})
          AND ${colSql} IS NULL
          AND p.id > ${decodedCursor.id}
        ORDER BY p.id ASC
        LIMIT ${pageSize + 1}
      `;
    } else {
      const cursorVal = new Prisma.Decimal(decodedCursor.value);
      if (sortDirection === "asc") {
        rows = await workspaceDb(workspaceId).$queryRaw<RawRow[]>`
          SELECT p.id, ${colSql}::text AS sort_val
          FROM "Part" p
          LEFT JOIN "PartAttributeValue" pav
            ON pav."partId" = p.id AND pav."attributeId" = ${attributeId}
          WHERE p.id = ANY(${ids})
            AND (
              ${colSql} > ${cursorVal}
              OR (${colSql} = ${cursorVal} AND p.id > ${decodedCursor.id})
              OR ${colSql} IS NULL
            )
          ORDER BY ${colSql} ASC NULLS LAST, p.id ASC
          LIMIT ${pageSize + 1}
        `;
      } else {
        rows = await workspaceDb(workspaceId).$queryRaw<RawRow[]>`
          SELECT p.id, ${colSql}::text AS sort_val
          FROM "Part" p
          LEFT JOIN "PartAttributeValue" pav
            ON pav."partId" = p.id AND pav."attributeId" = ${attributeId}
          WHERE p.id = ANY(${ids})
            AND (
              ${colSql} < ${cursorVal}
              OR (${colSql} = ${cursorVal} AND p.id > ${decodedCursor.id})
              OR ${colSql} IS NULL
            )
          ORDER BY ${colSql} DESC NULLS LAST, p.id ASC
          LIMIT ${pageSize + 1}
        `;
      }
    }
  } else {
    // TEXT / CHOICE / BOOLEAN: sort by the shown value as text (a choice's is its option's label, or those of its options)
    const colSql = shownValueSql;
    const dirSql = Prisma.raw(sortDirection === "desc" ? "DESC" : "ASC");

    if (!decodedCursor) {
      rows = await workspaceDb(workspaceId).$queryRaw<RawRow[]>`
        SELECT p.id, ${colSql} AS sort_val
        FROM "Part" p
        LEFT JOIN "PartAttributeValue" pav
          ON pav."partId" = p.id AND pav."attributeId" = ${attributeId}
        LEFT JOIN "AttributeChoiceOption" aco ON aco.id = pav."choiceOptionId"
        WHERE p.id = ANY(${ids})
        ORDER BY ${colSql} ${dirSql} NULLS LAST, p.id ASC
        LIMIT ${pageSize + 1}
      `;
    } else if (decodedCursor.value === null) {
      rows = await workspaceDb(workspaceId).$queryRaw<RawRow[]>`
        SELECT p.id, ${colSql} AS sort_val
        FROM "Part" p
        LEFT JOIN "PartAttributeValue" pav
          ON pav."partId" = p.id AND pav."attributeId" = ${attributeId}
        LEFT JOIN "AttributeChoiceOption" aco ON aco.id = pav."choiceOptionId"
        WHERE p.id = ANY(${ids})
          AND ${colSql} IS NULL
          AND p.id > ${decodedCursor.id}
        ORDER BY p.id ASC
        LIMIT ${pageSize + 1}
      `;
    } else {
      const cv = decodedCursor.value;
      if (sortDirection === "asc") {
        rows = await workspaceDb(workspaceId).$queryRaw<RawRow[]>`
          SELECT p.id, ${colSql} AS sort_val
          FROM "Part" p
          LEFT JOIN "PartAttributeValue" pav
            ON pav."partId" = p.id AND pav."attributeId" = ${attributeId}
          LEFT JOIN "AttributeChoiceOption" aco ON aco.id = pav."choiceOptionId"
          WHERE p.id = ANY(${ids})
            AND (
              ${colSql} > ${cv}
              OR (${colSql} = ${cv} AND p.id > ${decodedCursor.id})
              OR ${colSql} IS NULL
            )
          ORDER BY ${colSql} ASC NULLS LAST, p.id ASC
          LIMIT ${pageSize + 1}
        `;
      } else {
        rows = await workspaceDb(workspaceId).$queryRaw<RawRow[]>`
          SELECT p.id, ${colSql} AS sort_val
          FROM "Part" p
          LEFT JOIN "PartAttributeValue" pav
            ON pav."partId" = p.id AND pav."attributeId" = ${attributeId}
          LEFT JOIN "AttributeChoiceOption" aco ON aco.id = pav."choiceOptionId"
          WHERE p.id = ANY(${ids})
            AND (
              ${colSql} < ${cv}
              OR (${colSql} = ${cv} AND p.id > ${decodedCursor.id})
              OR ${colSql} IS NULL
            )
          ORDER BY ${colSql} DESC NULLS LAST, p.id ASC
          LIMIT ${pageSize + 1}
        `;
      }
    }
  }

  const pageRows = rows.slice(0, pageSize);
  const pageIds = pageRows.map((r) => r.id);

  const { pageParts, valueAttributeIdsByCategoryId, replacementsByPartId } = await readWorkspace(workspaceId, async (db) => {
    const pageParts = await readListParts(db, { where: { id: { in: pageIds } } });

    return {
      pageParts,
      valueAttributeIdsByCategoryId: await getValueAttributeIdsOfParts({ workspaceId, parts: pageParts, db }),
      replacementsByPartId: await getPartReplacements({ workspaceId, parts: pageParts, db })
    };
  });

  // Restore the sort order returned by raw SQL (Prisma IN doesn't preserve order)
  const orderMap = new Map(pageIds.map((id, i) => [id, i]));
  const orderedParts = [...pageParts].sort(
    (a, b) => (orderMap.get(a.id) ?? 0) - (orderMap.get(b.id) ?? 0)
  );

  const lastRow = pageRows.at(-1);

  return {
    items: orderedParts.map((part) =>
      mapPartListItem({ part, categoryPathsById, valueAttributeIdsByCategoryId, replacementsByPartId })
    ),
    nextCursor:
      rows.length > pageSize && lastRow
        ? encodeListCursor<AttributeSortCursor>({
            value: lastRow.sort_val,
            id: lastRow.id
          })
        : null,
    totalCount,
    filteredCount
  };
}

function mapPartListItem({
  part,
  categoryPathsById,
  valueAttributeIdsByCategoryId,
  replacementsByPartId
}: {
  part: SelectedPartListItem;
  categoryPathsById: Map<string, string>;
  valueAttributeIdsByCategoryId: Map<string, string | null>;
  replacementsByPartId: Map<string, PartReplacement>;
}): PartsListItem {
  const { attributeValues } = part;
  const valueAttributeId = part.primaryCategoryId
    ? valueAttributeIdsByCategoryId.get(part.primaryCategoryId) ?? null
    : null;

  return {
    id: part.id,
    unitId: part.unitId,
    catalogNumber: part.catalogNumber,
    description: part.description,
    manufacturerName: part.manufacturer.name,
    isAssembled: part.isAssembled,
    isArchived: part.isArchived,
    divisible: part.divisible,
    minimumStock: part.minimumStock?.toString() ?? null,
    lifecycleStatus: part.lifecycleStatus,
    ...(replacementsByPartId.get(part.id) ?? { replacedBy: null, replaces: [] }),
    valueDisplayValue: valueAttributeId
      ? attributeValues.find(
          (attributeValue) => attributeValue.attributeId === valueAttributeId
        )?.displayValue ?? null
      : null,
    primaryCategoryId: part.primaryCategoryId,
    primaryCategoryPath: part.primaryCategoryId
      ? categoryPathsById.get(part.primaryCategoryId) ?? null
      : null,
    secondaryCategoryId: part.secondaryCategoryId,
    secondaryCategoryPath: part.secondaryCategoryId
      ? categoryPathsById.get(part.secondaryCategoryId) ?? null
      : null,
    defaultLocationId: part.defaultLocation?.id ?? null,
    defaultLocationName: part.defaultLocation?.name ?? null,
    currentStock: part.currentStock.toString(),
    reservedQuantity: part.reservedQty.toString(),
    allocatedQuantity: part.allocatedQty.toString(),
    availableQuantity: part.availableQty.toString(),
    balanceQuantity: part.balanceQty.toString(),
    plannedQuantity: part.plannedQty.toString(),
    onOrderQuantity: part.onOrderQty.toString(),
    inProductionQuantity: part.inProductionQty.toString(),
    // 2 to 4 decimals, as many as the cost needs (#414): 0.0042, not 0.00.
    avgNetCost: part.avgNetCostPrimary ? formatUnitDecimal(part.avgNetCostPrimary) : null,
    avgGrossCost: part.avgGrossCostPrimary ? formatUnitDecimal(part.avgGrossCostPrimary) : null,
    createdAt: part.createdAt.toISOString(),
    attributeValues
  };
}

/**
 * Build a Prisma WHERE condition for a direct Decimal field on Part using a
 * serialized NumericFilter string (e.g. "gte:5", "between:0:10").
 * Returns null when the filter string is absent or unparseable (no-op).
 */
function applyDirectDecimalFilter(
  field: "currentStock",
  serializedFilter: string | null | undefined
): Prisma.PartWhereInput | null {
  if (!serializedFilter?.trim()) return null;

  const parsed = deserializeNumericFilter(serializedFilter);
  if (!parsed) return null;

  function parseDecimal(raw: string): Prisma.Decimal | null {
    const result = parseNumberValue({ rawValue: raw });
    return result.ok ? new Prisma.Decimal(result.value) : null;
  }

  if ("rawMin" in parsed) {
    const min = parseDecimal(parsed.rawMin);
    const max = parseDecimal(parsed.rawMax);
    if (!min || !max) return null;

    if (parsed.op === "between") {
      return { [field]: { gte: min, lte: max } };
    }
    // not-between
    return { NOT: { [field]: { gte: min, lte: max } } };
  }

  const val = parseDecimal(parsed.rawValue);
  if (!val) return null;

  const { op } = parsed;
  if (op === "eq") return { [field]: val };
  if (op === "neq") return { NOT: { [field]: val } };
  if (op === "gt") return { [field]: { gt: val } };
  if (op === "gte") return { [field]: { gte: val } };
  if (op === "lt") return { [field]: { lt: val } };
  if (op === "lte") return { [field]: { lte: val } };

  return null;
}

async function buildAttributeFilterConditions({
  workspaceId,
  attributeFilters
}: {
  workspaceId: string;
  attributeFilters: Record<string, string>;
}): Promise<Prisma.PartWhereInput[]> {
  const entries = Object.entries(attributeFilters).filter(([, v]) => v?.trim());
  if (!entries.length) return [];

  const attributes = await workspaceDb(workspaceId).attribute.findMany({
    where: { id: { in: entries.map(([id]) => id) }, workspaceId },
    select: { id: true, type: true, baseUnitSymbol: true }
  });
  const attrById = new Map(attributes.map((a) => [a.id, a]));

  const conditions: (Prisma.PartWhereInput | null)[] = entries.map(([attributeId, value]) => {
    const attr = attrById.get(attributeId);
    if (!attr || !value.trim()) return null;

    switch (attr.type) {
      case "TEXT":
        return {
          attributeValues: {
            some: { attributeId, displayValue: { contains: value.trim(), mode: "insensitive" } }
          }
        };

      case "NUMBER":
      case "QUANTITY":
        return buildNumericAttributeCondition({ attributeId, attr, serializedFilter: value });

      case "BOOLEAN":
        if (value === "true") return { attributeValues: { some: { attributeId, booleanValue: true } } };
        if (value === "false") return { attributeValues: { some: { attributeId, booleanValue: false } } };
        return null;

      case "CHOICE":
        if (value === FILTER_NONE_SENTINEL) {
          return { NOT: { attributeValues: { some: { attributeId } } } };
        }
        if (value) {
          return hasOptionWhere(attributeId, value);
        }
        return null;

      default:
        return null;
    }
  });

  return conditions.filter((c): c is Prisma.PartWhereInput => c !== null);
}

function buildNumericAttributeCondition({
  attributeId,
  attr,
  serializedFilter
}: {
  attributeId: string;
  attr: { type: string; baseUnitSymbol: string | null };
  serializedFilter: string;
}): Prisma.PartWhereInput | null {
  if (!serializedFilter?.trim()) return null;
  const parsed = deserializeNumericFilter(serializedFilter);
  if (!parsed) return null;

  const col = attr.type === "QUANTITY" ? "quantityBaseValue" : "numberValue";

  function parseDecimal(raw: string): Prisma.Decimal | null {
    const result =
      attr.type === "QUANTITY" && attr.baseUnitSymbol
        ? parseQuantityValue({ rawValue: raw, baseUnitSymbol: attr.baseUnitSymbol })
        : parseNumberValue({ rawValue: raw });
    if (!result.ok) return null;
    const value = "baseValue" in result ? result.baseValue : result.value;
    return new Prisma.Decimal(value);
  }

  if ("rawMin" in parsed) {
    const min = parseDecimal(parsed.rawMin);
    const max = parseDecimal(parsed.rawMax);
    if (!min || !max) return null;
    if (parsed.op === "between") {
      return { attributeValues: { some: { attributeId, [col]: { gte: min, lte: max } } } };
    }
    return { NOT: { attributeValues: { some: { attributeId, [col]: { gte: min, lte: max } } } } };
  }

  const val = parseDecimal(parsed.rawValue);
  if (!val) return null;
  const { op } = parsed;

  if (op === "eq") return { attributeValues: { some: { attributeId, [col]: val } } };
  if (op === "neq") return { NOT: { attributeValues: { some: { attributeId, [col]: val } } } };
  if (op === "gt") return { attributeValues: { some: { attributeId, [col]: { gt: val } } } };
  if (op === "gte") return { attributeValues: { some: { attributeId, [col]: { gte: val } } } };
  if (op === "lt") return { attributeValues: { some: { attributeId, [col]: { lt: val } } } };
  if (op === "lte") return { attributeValues: { some: { attributeId, [col]: { lte: val } } } };

  return null;
}

function getArchivedWhere(filter: PartArchivedFilter | null | undefined): Prisma.PartWhereInput {
  if (filter === "all") {
    return {};
  }

  return { isArchived: filter === "archived" };
}

function getPartsListWhere({
  workspaceId,
  filters,
  filterCategoryIds,
  filterLocationIds,
  searchCategoryIds,
  searchPartIds
}: {
  workspaceId: string;
  filters: PartsListFilters;
  filterCategoryIds: string[];
  filterLocationIds: string[];
  searchCategoryIds: string[];
  /** Parts the search finds by the joined text of several options (`findPartIdsByJoinedOptions`). */
  searchPartIds: string[];
}): Prisma.PartWhereInput {
  const conditions: Prisma.PartWhereInput[] = [
    { workspaceId, ...getArchivedWhere(filters.archivedFilter) }
  ];
  const manufacturerFilter = normalizeSearchText(filters.manufacturerFilter);
  const searchQuery = normalizeSearchText(filters.searchQuery);

  if (filters.categoryFilterId === FILTER_NONE_SENTINEL) {
    conditions.push({ primaryCategoryId: null });
  } else if (filterCategoryIds.length > 0) {
    conditions.push({
      OR: [
        { primaryCategoryId: { in: filterCategoryIds } },
        { secondaryCategoryId: { in: filterCategoryIds } }
      ]
    });
  }

  if (filters.locationFilterId === FILTER_NONE_SENTINEL) {
    conditions.push({ defaultLocationId: null });
  } else if (filterLocationIds.length > 0) {
    conditions.push({ defaultLocationId: { in: filterLocationIds } });
  }

  if (manufacturerFilter) {
    conditions.push({
      manufacturer: {
        name: {
          contains: manufacturerFilter,
          mode: "insensitive"
        }
      }
    });
  }

  if (searchQuery) {
    conditions.push({
      OR: [
        {
          catalogNumber: {
            contains: searchQuery,
            mode: "insensitive"
          }
        },
        {
          description: {
            contains: searchQuery,
            mode: "insensitive"
          }
        },
        {
          manufacturer: {
            name: {
              contains: searchQuery,
              mode: "insensitive"
            }
          }
        },
        {
          // The shown value: a choice's is its options' labels, not the text stored with it.
          attributeValues: {
            some: {
              OR: [
                { choiceOptionId: null, displayValue: { contains: searchQuery, mode: "insensitive" } },
                { choiceOption: { label: { contains: searchQuery, mode: "insensitive" } } },
                {
                  furtherOptions: {
                    some: { choiceOption: { label: { contains: searchQuery, mode: "insensitive" } } }
                  }
                }
              ]
            }
          }
        },
        ...(searchPartIds.length > 0 ? [{ id: { in: searchPartIds } }] : []),
        ...(searchCategoryIds.length > 0
          ? [
              {
                OR: [
                  { primaryCategoryId: { in: searchCategoryIds } },
                  { secondaryCategoryId: { in: searchCategoryIds } }
                ]
              }
            ]
          : [])
      ]
    });
  }

  const stockQtyCondition = applyDirectDecimalFilter(
    "currentStock",
    filters.stockQuantityFilter
  );
  if (stockQtyCondition) {
    conditions.push(stockQtyCondition);
  }

  if (filters.lowStockFilter === "true") {
    conditions.push({ lowStockGapQty: { gt: 0 } });
  } else if (filters.lowStockFilter === "false") {
    conditions.push({ OR: [{ lowStockGapQty: null }, { lowStockGapQty: { lte: 0 } }] });
  }

  const lifecycleFilters = toPartLifecycleFilters(filters.lifecycleFilter);
  if (lifecycleFilters.length > 0) {
    conditions.push({
      OR: [
        { lifecycleStatus: { in: lifecycleFilters.filter((filter) => filter !== PART_LIFECYCLE_UNKNOWN) } },
        ...(lifecycleFilters.includes(PART_LIFECYCLE_UNKNOWN) ? [{ lifecycleStatus: null }] : [])
      ]
    });
  }

  const createdAtFilter = filters.createdAtFilter
    ? deserializeDateRangeFilter(filters.createdAtFilter)
    : null;
  if (createdAtFilter) {
    conditions.push({ createdAt: dateRangeToUtcBounds(createdAtFilter) });
  }

  return {
    AND: conditions
  };
}

function getPartsCursorWhere(cursor: PartListCursor): Prisma.PartWhereInput {
  return {
    OR: [
      {
        manufacturer: {
          name: {
            gt: cursor.manufacturerName
          }
        }
      },
      {
        manufacturer: {
          name: cursor.manufacturerName
        },
        catalogNumber: {
          gt: cursor.catalogNumber
        }
      },
      {
        manufacturer: {
          name: cursor.manufacturerName
        },
        catalogNumber: cursor.catalogNumber,
        id: {
          gt: cursor.id
        }
      }
    ]
  };
}

function getDecimalFieldCursorWhere({
  field,
  cursor,
  sortDirection
}: {
  field:
    | "currentStock"
    | "reservedQty"
    | "allocatedQty"
    | "availableQty"
    | "balanceQty"
    | "plannedQty"
    | "onOrderQty"
    | "inProductionQty"
    | "avgNetCostPrimary"
    | "avgGrossCostPrimary"
    | "valueSortNumber";
  cursor: DecimalFieldCursor;
  sortDirection: PartsListSortDirection;
}): Prisma.PartWhereInput {
  // Only these fields are nullable Decimals; others have NOT NULL constraints.
  const isNullable =
    field === "avgNetCostPrimary" ||
    field === "avgGrossCostPrimary" ||
    field === "valueSortNumber";

  // Null values sort last in both directions (nullable fields only).
  if (cursor.value === null && isNullable) {
    // Already in the null-value tail; page by id only.
    return { [field]: null, id: { gt: cursor.id } };
  }

  const decimalValue = new Prisma.Decimal(cursor.value ?? "0");

  if (sortDirection === "desc") {
    return {
      OR: [
        { [field]: { lt: decimalValue } },
        { [field]: decimalValue, id: { gt: cursor.id } },
        // Null values always sort after any non-null value (nullable fields only)
        ...(isNullable ? [{ [field]: null } as Prisma.PartWhereInput] : [])
      ]
    };
  }

  return {
    OR: [
      { [field]: { gt: decimalValue } },
      { [field]: decimalValue, id: { gt: cursor.id } },
      // Null values always sort after any non-null value (nullable fields only)
      ...(isNullable ? [{ [field]: null } as Prisma.PartWhereInput] : [])
    ]
  };
}

function getCategoryFilterIds({
  categories,
  categoryId
}: {
  categories: Array<{ id: string; parentId: string | null }>;
  categoryId?: string | null;
}) {
  if (!categoryId || categoryId === FILTER_NONE_SENTINEL) {
    return [];
  }

  const filterIds = new Set([categoryId]);
  let changed = true;

  while (changed) {
    changed = false;

    for (const category of categories) {
      if (
        category.parentId &&
        filterIds.has(category.parentId) &&
        !filterIds.has(category.id)
      ) {
        filterIds.add(category.id);
        changed = true;
      }
    }
  }

  return [...filterIds];
}

function getLocationFilterIds({
  locations,
  locationId
}: {
  locations: Array<{ id: string; parentId: string | null }>;
  locationId?: string | null;
}) {
  if (!locationId || locationId === FILTER_NONE_SENTINEL) {
    return [];
  }

  const filterIds = new Set([locationId]);
  let changed = true;

  while (changed) {
    changed = false;

    for (const location of locations) {
      if (
        location.parentId &&
        filterIds.has(location.parentId) &&
        !filterIds.has(location.id)
      ) {
        filterIds.add(location.id);
        changed = true;
      }
    }
  }

  return [...filterIds];
}

function getSearchCategoryIds({
  categories,
  searchQuery
}: {
  categories: Array<{ id: string; path: string }>;
  searchQuery?: string | null;
}) {
  const normalizedQuery = normalizeSearchText(searchQuery);

  if (!normalizedQuery) {
    return [];
  }

  return categories
    .filter((category) => normalizeSearchText(category.path).includes(normalizedQuery))
    .map((category) => category.id);
}

function normalizeSearchText(value?: string | null) {
  return value?.trim().replace(/\s+/g, " ").toLocaleLowerCase("en") ?? "";
}

/**
 * One page of parts with what their rows show, and how many parts the filters leave: the count needs
 * nothing from the rows, so the two run side by side.
 */
async function readPageParts({
  workspaceId,
  where,
  baseWhere,
  orderBy,
  pageSize
}: {
  workspaceId: string;
  where: Prisma.PartWhereInput;
  baseWhere: Prisma.PartWhereInput;
  orderBy: Prisma.PartOrderByWithRelationInput[];
  pageSize: number;
}) {
  const [page, filteredCount] = await Promise.all([
    readWorkspace(workspaceId, async (db) => {
      const parts = await readListParts(db, { where, orderBy, take: pageSize + 1 });
      const valueAttributeIdsByCategoryId = await getValueAttributeIdsOfParts({ workspaceId, parts, db });
      const replacementsByPartId = await getPartReplacements({ workspaceId, parts, db });

      return { parts, valueAttributeIdsByCategoryId, replacementsByPartId };
    }),
    workspaceDb(workspaceId).part.count({ where: baseWhere })
  ]);

  return { ...page, filteredCount };
}

function getValueAttributeIdsOfParts({
  workspaceId,
  parts,
  db
}: {
  workspaceId: string;
  parts: Array<{ primaryCategoryId: string | null }>;
  db: Prisma.TransactionClient;
}) {
  return getValueAttributeIdsByCategoryId({
    workspaceId,
    categoryIds: parts.flatMap((part) => part.primaryCategoryId ?? []),
    db
  });
}
