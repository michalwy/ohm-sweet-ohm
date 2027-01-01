import "server-only";

import { Prisma } from "@/generated/prisma/client";
import { authorizeWorkspacePermission } from "@/server/access-control/authorize";
import { toActionErrorCode } from "@/server/actionErrors";
import { groupByAmount } from "@/server/db/groupByAmount";
import { trimUnitAmount, UNIT_AMOUNT_DECIMALS } from "@/lib/unitAmount";
import { createAscendingIds } from "@/server/db/ascendingIds";
import { LARGE_TRANSACTION_OPTIONS, readWorkspace, workspaceDb } from "@/server/db/prisma";
import { deserializeDateRangeFilter, dateRangeToUtcBounds } from "@/app/date-range-filter-value";
import { isBuildTooLarge } from "@/lib/buildSize";
import { toFilterList } from "@/lib/filterChoices";
import { parseDesignatorRange } from "@/lib/designators";
import { lockPartsInIdOrder, lockStillDivisible } from "@/server/inventory/partLocks";
import { distributeAllocations } from "@/lib/buildAllocation";
import { createStockMatching, fromStockAmount, toStockAmount } from "@/lib/stockMatching";
import {
  decodeListCursor,
  encodeListCursor,
  getListPageSize,
  type ListPage
} from "@/server/pagination";
import {
  findMatchingPartsForSpecs,
  type MatchSpec
} from "@/server/designs/matching";
import { type MatcherOperator } from "@/server/designs/bomMatcherEvaluation";
import {
  createInventoryEntryWithinTx,
  createStockReservedError,
  getLocationAvailableBalancesForParts,
  getLocationBalancesForParts,
  getPartLocationAvailableBalancesWithDb,
  getPartLocationBalancesWithDb,
  issueQuantitiesWithinTx
} from "@/server/inventory/entryMutations";
import {
  buildStorageLocationPaths,
  getStorageLocations,
  type StorageLocationListItem
} from "@/server/inventory/locationMutations";
import { getShownValue, shownValueSelect } from "@/server/parts/attributeValues";
import { getPartCategories } from "@/server/parts/categories";
import {
  buildOutputSelect,
  getOutputPartId,
  makesPart,
  outputJoinsSql,
  outputPartSql,
  type BuildOutput
} from "@/server/builds/buildOutput";
import { withBuildHeads } from "@/server/builds/buildHeads";
import {
  designParameterOrder,
  designParameterSelect,
  formulaValues,
  resolveParameterValues,
  toParameterSummary,
  type DesignParameterSummary,
  type GivenParameterValues,
  type ParameterValues
} from "@/server/designs/designParameters";
import { findOrCreateVariant, variantValues, variantValuesSelect } from "@/server/designs/designVariants";
import { matcherParameterSelect, withParameterValues } from "@/server/designs/parameterMatchers";
import { getLineQuantity, lineQuantitySelect } from "@/server/designs/lineQuantities";
import { isCancellable } from "@/server/builds/buildTransitions";
import { StockReservedByBuildError } from "@/server/inventory/stockReservedError";
import { countUse } from "@/server/telemetry/usage";

export type BuildState = "ALLOCATING" | "STARTED" | "IN_PROGRESS" | "COMPLETED" | "CANCELLED";

export type BuildSummary = {
  id: string;
  designName: string;
  revisionNumber: number;
  /** The values it is built with, `SYMBOL=value` (#827); none for a design without parameters. */
  parameterValues: string[];
  outputPartCatalogNumber: string;
  targetQuantity: number;
  state: BuildState;
  unitsTotal: number;
  unitsAllocated: number;
  unitsAssembled: number;
  createdAt: Date;
  updatedAt: Date;
};

export type BuildMatchCandidate = {
  id: string;
  catalogNumber: string;
  description: string | null;
  manufacturerName: string;
  /** Physically on hand and unreserved (`currentStock − reservedQty`). */
  onHandAvailableQuantity: string;
  /** Incoming (`onOrderQty + inProductionQty`) — can be planned against, but not started against. */
  incomingAvailableQuantity: string;
};

export type BuildSourceLocationBalance = {
  locationId: string;
  balance: string;
};

/** Non-zero source-location balances for one part, so the entry's location picker can be narrowed. */
export type BuildPartBalances = {
  partId: string;
  balances: BuildSourceLocationBalance[];
};

/** A storage location reference with its full ancestor path (e.g. "Warehouse / Shelf A / Drawer 5"). */
export type BuildLocationRef = { id: string; name: string; path: string };

export type BuildAllocationDetail = {
  id: string;
  part: {
    id: string;
    catalogNumber: string;
    onHandAvailableQuantity: string;
    incomingAvailableQuantity: string;
  };
  sourceLocation: BuildLocationRef | null;
  /** In the part's unit; a whole number of designator rows of the line (#418). */
  quantity: number;
};

export type BuildAssignmentDetail = {
  id: string;
  designator: string;
  unitIndex: number;
  /** How much of the part the row takes: the line's quantity per designator (#418). */
  quantity: number;
  part: { id: string; catalogNumber: string } | null;
  sourceLocation: BuildLocationRef | null;
  assembled: boolean;
};

export type BuildLineMatchSpecMatcher = {
  attributeId: string;
  attributeName: string;
  operator: MatcherOperator;
  displayValue: string | null;
};

export type BuildLineMatchSpec = {
  /** `isArchived`: the pinned part is archived, so the line has no candidates (#431). */
  pinnedPart: { id: string; catalogNumber: string; isArchived: boolean } | null;
  matchers: BuildLineMatchSpecMatcher[];
};

export type BuildLineDetail = {
  id: string;
  sourceBomLineItemId: string | null;
  designators: string;
  designatorCount: number;
  /** How much of the part each designator takes (#418), a decimal string. */
  quantityPerDesignator: string;
  categoryName: string | null;
  /** Parts the line needs: designators × quantity per designator × target quantity. */
  requiredUnits: number;
  allocations: BuildAllocationDetail[];
  assignments: BuildAssignmentDetail[];
  matchCandidates: BuildMatchCandidate[];
  partBalances: BuildPartBalances[];
  /** Match spec for read-only display; populated only when pickers are shown (ALLOCATING/STARTED/IN_PROGRESS). */
  matchSpec: BuildLineMatchSpec | null;
};

/** One designator's row within a single physical unit — the per-unit assembly grain. */
export type BuildUnitDesignatorDetail = {
  assignmentId: string;
  lineItemId: string;
  designator: string;
  categoryName: string | null;
  part: { id: string; catalogNumber: string } | null;
  sourceLocation: BuildLocationRef | null;
  assembled: boolean;
};

export type BuildUnitStatus = "not_started" | "in_progress" | "complete";

export type BuildUnitDetail = {
  unitIndex: number;
  status: BuildUnitStatus;
  /** Whether the finished unit was received into stock (#419). */
  received: boolean;
  designators: BuildUnitDesignatorDetail[];
};

/**
 * One allocation entry that no longer clears the stock guards `startBuild` will enforce, because
 * stock moved after the build was allocated (e.g. another build reserved the same part/location).
 */
export type BuildAllocationWarning = {
  lineItemId: string;
  partId: string;
  partCatalogNumber: string;
  sourceLocation: BuildLocationRef | null;
  requiredQuantity: number;
  reason: "insufficient-available-stock" | "insufficient-location-stock";
};

export type BuildDetail = {
  id: string;
  designName: string;
  revisionId: string;
  revisionNumber: number;
  /** The values it is built with, `SYMBOL=value` (#827). */
  parameterValues: string[];
  targetQuantity: number;
  state: BuildState;
  outputPart: { id: string; catalogNumber: string };
  outputLocation: { id: string; name: string } | null;
  startedAt: Date | null;
  completedAt: Date | null;
  cancelledAt: Date | null;
  createdAt: Date;
  locations: StorageLocationListItem[];
  lines: BuildLineDetail[];
  units: BuildUnitDetail[];
  /** Units whose every designator is assembled (#419). */
  unitsFinished: number;
  /** Units received into stock (#419). */
  unitsReceived: number;
  /** Units not finished yet: the target quantity minus the finished ones. */
  unitsOpen: number;
  /** Only populated while `state === "ALLOCATING"`; see {@link getAllocationWarnings}. */
  allocationWarnings: BuildAllocationWarning[];
  /**
   * What one unit of the output went into stock at (#412): net, in the primary currency, with 2 to 4
   * decimals (#414); the average over the units received with a cost (#419). Null before a unit is
   * received, or when no received unit brought a cost.
   */
  outputUnitCost: string | null;
};

/** One part entry to pick from a single source location, aggregated across the build's lines. */
export type BuildPickListEntry = {
  partId: string;
  catalogNumber: string;
  manufacturerName: string;
  /** The BOM line's frozen full category path (e.g. "Passives » Resistors"), from the first line contributing this entry. */
  categoryName: string | null;
  totalQuantity: number;
  /** Units already assembled from this (part, location) pair; always 0 while `state === "ALLOCATING"`. */
  assembledQuantity: number;
};

export type BuildPickListGroup = {
  locationId: string | null;
  locationPath: string;
  entries: BuildPickListEntry[];
};

export type BuildPickList = {
  id: string;
  designName: string;
  revisionNumber: number;
  parameterValues: string[];
  targetQuantity: number;
  state: BuildState;
  groups: BuildPickListGroup[];
};

/** One designator's assignment within a printable assembly list unit. */
export type BuildAssemblyListEntry = {
  assignmentId: string;
  designator: string;
  categoryName: string | null;
  part: { id: string; catalogNumber: string; manufacturerName: string } | null;
  sourceLocation: BuildLocationRef | null;
  assembled: boolean;
};

export type BuildAssemblyListUnit = {
  unitIndex: number;
  status: BuildUnitStatus;
  entries: BuildAssemblyListEntry[];
};

export type BuildAssemblyList = {
  id: string;
  designName: string;
  revisionNumber: number;
  parameterValues: string[];
  targetQuantity: number;
  state: BuildState;
  units: BuildAssemblyListUnit[];
};

/**
 * `details` comes with a refusal that says more than its code: `stock-reserved-by-build` (#409)
 * names the free quantity and the builds that hold the rest.
 */
type ActionResult<T> =
  | { ok: true; data: T }
  | { ok: false; error: string; details?: Record<string, string> };

export type BuildSortBy = "design" | "revision" | "targetQuantity" | "state" | "createdAt";

type BuildCursor = { key: string; id: string };

// --- List query ---

const buildSummarySelect = {
  id: true,
  targetQuantity: true,
  state: true,
  createdAt: true,
  updatedAt: true,
  lineItems: {
    select: {
      designatorCount: true,
      quantityPerDesignator: true,
      allocations: { select: { quantity: true } },
      // Counted in the database: a build has one assignment row per designator per unit (#380).
      _count: { select: { assignments: { where: { assembled: true } } } }
    }
  }
} satisfies Prisma.BuildSelect;

type BuildSummaryRow = Prisma.BuildGetPayload<{ select: typeof buildSummarySelect }>;

async function toBuildSummaries(db: Prisma.TransactionClient, rows: BuildSummaryRow[]): Promise<BuildSummary[]> {
  return (await withBuildHeads(db, rows)).map((row) => ({
    ...row.head,
    outputPartCatalogNumber: row.outputPart.catalogNumber,
    ...summarizeProgress(row)
  }));
}

function summarizeProgress(row: BuildSummaryRow) {
  let unitsTotal = 0;
  let unitsAllocated = 0;
  let unitsAssembled = 0;
  for (const line of row.lineItems) {
    // Total is derived from the frozen BOM (designators × target qty) so it is known before the
    // build is started and the per-designator assignment rows exist.
    unitsTotal += line.designatorCount * row.targetQuantity;
    // Counted in designator rows, as the total is: an allocation of a fractional line covers its
    // quantity ÷ the line's quantity per designator rows (#418).
    for (const allocation of line.allocations) {
      unitsAllocated += allocation.quantity.div(line.quantityPerDesignator).toNumber();
    }
    unitsAssembled += line._count.assignments;
  }
  return {
    id: row.id,
    targetQuantity: row.targetQuantity,
    state: row.state as BuildState,
    unitsTotal,
    unitsAllocated,
    unitsAssembled,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt
  };
}

export async function getBuildsForWorkspace(
  input: Parameters<typeof readBuilds>[1]
): Promise<ListPage<BuildSummary>> {
  return readWorkspace(input.workspaceId, (db) => readBuilds(db, input));
}

async function readBuilds(
  db: Prisma.TransactionClient,
  {
    userId,
    workspaceId,
    cursor,
    pageSize,
    pinnedId,
    sortBy = "createdAt",
    sortDir = "desc",
    searchQuery,
    stateFilter,
    createdAtFilter,
    designIdFilter
  }: {
    userId: string;
    workspaceId: string;
    cursor?: string | null;
    pageSize?: number | null;
    /** When set, ignore cursor/pagination and return only this build (navigated here via an entity link). */
    pinnedId?: string | null;
    sortBy?: BuildSortBy;
    sortDir?: "asc" | "desc";
    searchQuery?: string | null;
    /** Builds in any of these states (#881); none means all. */
    stateFilter?: BuildState | BuildState[] | null;
    createdAtFilter?: string | null;
    designIdFilter?: string | null;
  }
): Promise<ListPage<BuildSummary>> {
  await authorizeWorkspacePermission({ userId, workspaceId, permission: "builds:read", db });

  const baseWhere: Prisma.BuildWhereInput = { workspaceId };
  const totalCount = await db.build.count({ where: baseWhere });

  if (pinnedId) {
    const row = await db.build.findFirst({
      where: { id: pinnedId, workspaceId },
      select: buildSummarySelect
    });
    if (!row) {
      return { items: [], nextCursor: null, totalCount, filteredCount: 0 };
    }
    return { items: await toBuildSummaries(db, [row]), nextCursor: null, totalCount, filteredCount: 1 };
  }

  const whereClauses: Prisma.BuildWhereInput[] = [baseWhere];
  if (searchQuery) {
    whereClauses.push({ designRevision: { design: { name: { contains: searchQuery, mode: "insensitive" } } } });
  }
  const states = toFilterList(stateFilter);
  if (states.length > 0) {
    whereClauses.push({ state: { in: states } });
  }
  if (createdAtFilter) {
    const parsed = deserializeDateRangeFilter(createdAtFilter);
    if (parsed) whereClauses.push({ createdAt: dateRangeToUtcBounds(parsed) });
  }
  if (designIdFilter) {
    whereClauses.push({ designRevision: { design: { id: designIdFilter } } });
  }
  const filteredWhere: Prisma.BuildWhereInput =
    whereClauses.length > 1 ? { AND: whereClauses } : baseWhere;
  const hasFilters = whereClauses.length > 1;

  const filteredCount = hasFilters
    ? await db.build.count({ where: filteredWhere })
    : totalCount;

  const limit = getListPageSize(pageSize);
  const decoded = decodeListCursor<BuildCursor>(cursor);
  const dir = sortDir === "asc" ? "asc" : "desc";
  const asc = dir === "asc";

  const orderBy: Prisma.BuildOrderByWithRelationInput[] =
    sortBy === "design"
      ? [{ designRevision: { design: { name: dir } } }, { id: dir }]
      : sortBy === "revision"
        ? [{ designRevision: { revisionNumber: dir } }, { id: dir }]
        : sortBy === "targetQuantity"
          ? [{ targetQuantity: dir }, { id: dir }]
          : sortBy === "state"
            ? [{ state: dir }, { id: dir }]
            : [{ createdAt: dir }, { id: dir }];

  function cursorWhere(c: BuildCursor): Prisma.BuildWhereInput {
    if (sortBy === "design") {
      return {
        OR: [
          { designRevision: { design: { name: asc ? { gt: c.key } : { lt: c.key } } } },
          { designRevision: { design: { name: c.key } }, id: asc ? { gt: c.id } : { lt: c.id } }
        ]
      };
    }
    if (sortBy === "revision") {
      const rev = parseInt(c.key, 10);
      return {
        OR: [
          { designRevision: { revisionNumber: asc ? { gt: rev } : { lt: rev } } },
          { designRevision: { revisionNumber: rev }, id: asc ? { gt: c.id } : { lt: c.id } }
        ]
      };
    }
    if (sortBy === "targetQuantity") {
      const qty = parseInt(c.key, 10);
      return {
        OR: [
          { targetQuantity: asc ? { gt: qty } : { lt: qty } },
          { targetQuantity: qty, id: asc ? { gt: c.id } : { lt: c.id } }
        ]
      };
    }
    if (sortBy === "state") {
      // Prisma enum filters don't support gt/lt, so simulate keyset pagination with `in`.
      // Alphabetical order of states: ALLOCATING < CANCELLED < COMPLETED < IN_PROGRESS < STARTED.
      const stateOrder: BuildState[] = ["ALLOCATING", "CANCELLED", "COMPLETED", "IN_PROGRESS", "STARTED"];
      const idx = stateOrder.indexOf(c.key as BuildState);
      const statesBeyond = asc ? stateOrder.slice(idx + 1) : stateOrder.slice(0, idx);
      return {
        OR: [
          ...(statesBeyond.length > 0 ? [{ state: { in: statesBeyond } }] : []),
          { state: c.key as BuildState, id: asc ? { gt: c.id } : { lt: c.id } }
        ]
      };
    }
    // createdAt (default)
    const at = new Date(c.key);
    return {
      OR: [
        { createdAt: asc ? { gt: at } : { lt: at } },
        { createdAt: at, id: asc ? { gt: c.id } : { lt: c.id } }
      ]
    };
  }

  function cursorKey(item: BuildSummary): string {
    if (sortBy === "design") return item.designName;
    if (sortBy === "revision") return String(item.revisionNumber);
    if (sortBy === "targetQuantity") return String(item.targetQuantity);
    if (sortBy === "state") return item.state;
    return item.createdAt.toISOString();
  }

  const rows = await db.build.findMany({
    where: decoded ? { AND: [filteredWhere, cursorWhere(decoded)] } : filteredWhere,
    orderBy,
    take: limit + 1,
    select: buildSummarySelect
  });

  const hasMore = rows.length > limit;
  const items = await toBuildSummaries(db, rows.slice(0, limit));

  const last = items[items.length - 1];
  const nextCursor =
    hasMore && last
      ? encodeListCursor<BuildCursor>({ key: cursorKey(last), id: last.id })
      : null;

  return { items, nextCursor, totalCount, filteredCount };
}

// --- Part detail: builds allocating/reserving a part ---

export type PartBuildAllocationItem = {
  buildId: string;
  designName: string;
  revisionNumber: number;
  parameterValues: string[];
  targetQuantity: number;
  state: BuildState;
  allocatedQty: number;
  reservedQty: number;
};

const partBuildAllocationSelect = {
  id: true,
  targetQuantity: true,
  state: true,
  createdAt: true
} satisfies Prisma.BuildSelect;

/**
 * Builds currently holding a live allocation or reservation for a part (ADR 0021/0023/0025): a
 * build in ALLOCATING state holds soft `allocatedQty` via BuildLineAllocation rows (live from the
 * moment entries are saved), while STARTED/IN_PROGRESS builds hold hard `reservedQty` via
 * unassembled (not yet assembled) BuildDesignatorAssignment rows. A build is in exactly one state,
 * so it can only ever contribute to one of the two buckets.
 */
export async function getPartBuildAllocations({
  userId,
  workspaceId,
  partId
}: {
  userId: string;
  workspaceId: string;
  partId: string;
}): Promise<PartBuildAllocationItem[]> {
  await authorizeWorkspacePermission({ userId, workspaceId, permission: "builds:read" });

  const db = workspaceDb(workspaceId);
  const [allocatedRows, reservedRows] = await Promise.all([
    db.build.findMany({
      where: {
        workspaceId,
        state: "ALLOCATING",
        lineItems: { some: { allocations: { some: { partId } } } }
      },
      select: {
        ...partBuildAllocationSelect,
        lineItems: {
          select: { allocations: { where: { partId }, select: { quantity: true } } }
        }
      },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }]
    }),
    db.build.findMany({
      where: {
        workspaceId,
        state: { in: ["STARTED", "IN_PROGRESS"] },
        lineItems: { some: { assignments: { some: { partId, assembled: false } } } }
      },
      select: {
        ...partBuildAllocationSelect,
        lineItems: {
          select: { assignments: { where: { partId, assembled: false }, select: { quantity: true } } }
        }
      },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }]
    })
  ]);

  const allocatedItems = (await withBuildHeads(db, allocatedRows)).map((row) => ({
    createdAt: row.createdAt,
    item: {
      buildId: row.id,
      ...row.head,
      targetQuantity: row.targetQuantity,
      state: row.state as BuildState,
      allocatedQty: row.lineItems
        .reduce(
          (sum, line) => line.allocations.reduce((s, a) => s.plus(a.quantity), sum),
          new Prisma.Decimal(0)
        )
        .toNumber(),
      reservedQty: 0
    } satisfies PartBuildAllocationItem
  }));

  const reservedItems = (await withBuildHeads(db, reservedRows)).map((row) => ({
    createdAt: row.createdAt,
    item: {
      buildId: row.id,
      ...row.head,
      targetQuantity: row.targetQuantity,
      state: row.state as BuildState,
      allocatedQty: 0,
      reservedQty: row.lineItems
        .reduce(
          (sum, line) => line.assignments.reduce((s, a) => s.plus(a.quantity), sum),
          new Prisma.Decimal(0)
        )
        .toNumber()
    } satisfies PartBuildAllocationItem
  }));

  return [...allocatedItems, ...reservedItems]
    .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
    .map((entry) => entry.item);
}

// --- Part detail: builds currently producing a part as output ---

export type PartProductionBuildItem = {
  buildId: string;
  designName: string;
  revisionNumber: number;
  parameterValues: string[];
  targetQuantity: number;
  state: BuildState;
  inProductionQty: number;
};

export async function getPartProductionBuilds({
  partId,
  ...scope
}: {
  userId: string;
  workspaceId: string;
  partId: string;
}): Promise<PartProductionBuildItem[]> {
  return readProductionBuilds(scope, makesPart([partId]));
}

/** The builds in production of any variant of a design (#828). */
export async function getDesignProductionBuilds({
  designId,
  ...scope
}: {
  userId: string;
  workspaceId: string;
  designId: string;
}): Promise<PartProductionBuildItem[]> {
  return readProductionBuilds(scope, { designRevision: { designId } });
}

async function readProductionBuilds(
  { userId, workspaceId }: { userId: string; workspaceId: string },
  which: Prisma.BuildWhereInput
): Promise<PartProductionBuildItem[]> {
  await authorizeWorkspacePermission({ userId, workspaceId, permission: "builds:read" });

  const rows = await workspaceDb(workspaceId).build.findMany({
    where: {
      workspaceId,
      state: { in: ["STARTED", "IN_PROGRESS"] },
      ...which
    },
    select: {
      id: true,
      targetQuantity: true,
      state: true,
      createdAt: true,
      _count: { select: { unitReceipts: true } }
    },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }]
  });

  return (await withBuildHeads(workspaceDb(workspaceId), rows)).map((row) => ({
    buildId: row.id,
    ...row.head,
    targetQuantity: row.targetQuantity,
    state: row.state as BuildState,
    // Units already received (#419) are in stock, no longer in production.
    inProductionQty: row.targetQuantity - row._count.unitReceipts
  }));
}

// --- Detail query ---

export async function getBuildDetail({
  userId,
  workspaceId,
  buildId
}: {
  userId: string;
  workspaceId: string;
  buildId: string;
}): Promise<BuildDetail | null> {
  await authorizeWorkspacePermission({ userId, workspaceId, permission: "builds:read" });

  const build = await workspaceDb(workspaceId).build.findFirst({
    where: { id: buildId, workspaceId },
    select: {
      id: true,
      targetQuantity: true,
      state: true,
      startedAt: true,
      completedAt: true,
      cancelledAt: true,
      createdAt: true,
      outputLocation: { select: { id: true, name: true } },
      unitReceipts: { select: { unitIndex: true } },
      designRevisionId: true,
      lineItems: {
        orderBy: { createdAt: "asc" },
        select: {
          id: true,
          sourceBomLineItemId: true,
          designators: true,
          designatorCount: true,
          quantityPerDesignator: true,
          categoryName: true,
          allocations: {
            orderBy: { createdAt: "asc" },
            select: {
              id: true,
              quantity: true,
              part: {
                select: {
                  id: true,
                  catalogNumber: true,
                  currentStock: true,
                  reservedQty: true,
                  onOrderQty: true,
                  inProductionQty: true
                }
              },
              sourceLocation: { select: { id: true, name: true } }
            }
          },
          assignments: {
            orderBy: [{ designator: "asc" }, { unitIndex: "asc" }],
            select: {
              id: true,
              designator: true,
              unitIndex: true,
              quantity: true,
              assembled: true,
              part: { select: { id: true, catalogNumber: true } },
              sourceLocation: { select: { id: true, name: true } }
            }
          }
        }
      }
    }
  });

  const [headed] = await withBuildHeads(workspaceDb(workspaceId), build ? [build] : []);
  if (!build || !headed) return null;
  const { head, outputPart } = headed;

  // Candidate parts + per-location balances are needed both while allocating (ALLOCATING) and
  // while assembling (STARTED/IN_PROGRESS), where a designator may be re-assigned to any matching
  // part.
  const showPickers =
    build.state === "ALLOCATING" || build.state === "STARTED" || build.state === "IN_PROGRESS";
  const sourceBomLineItemIds = build.lineItems
    .map((line) => line.sourceBomLineItemId)
    .filter((id): id is string => Boolean(id));
  const candidatesByLine = showPickers
    ? await getMatchCandidatesForLines(
        workspaceId,
        build.lineItems.flatMap(({ sourceBomLineItemId: bomLineItemId, quantityPerDesignator }) =>
          bomLineItemId ? [{ bomLineItemId, quantityPerDesignator }] : []
        ),
        readBuildValues(workspaceId, build.id)
      )
    : new Map<string, BuildMatchCandidate[]>();
  const matchSpecsByLine = showPickers
    ? await loadLineMatchSpecDisplays(workspaceId, sourceBomLineItemIds, readBuildValues(workspaceId, build.id))
    : new Map<string, BuildLineMatchSpec>();

  // Per-part non-zero location balances, so a source-location picker can be narrowed to locations
  // that actually hold usable stock of the chosen part. Reservation-aware (refs #172): a location
  // another build already holds a hard reservation against at is excluded, since it isn't really
  // available for this build to plan against.
  const balancesByPart = new Map<string, BuildSourceLocationBalance[]>();
  if (showPickers) {
    const partIds = new Set<string>();
    for (const line of build.lineItems) {
      for (const allocation of line.allocations) partIds.add(allocation.part.id);
      for (const candidate of candidatesByLine.get(line.sourceBomLineItemId ?? "") ?? []) {
        partIds.add(candidate.id);
      }
    }
    const availableByPart = await getLocationAvailableBalancesForParts(workspaceDb(workspaceId), {
      workspaceId,
      partIds: [...partIds]
    });
    for (const partId of partIds) {
      const balances = availableByPart.get(partId) ?? new Map<string, Prisma.Decimal>();
      balancesByPart.set(
        partId,
        [...balances.entries()]
          .filter(([, balance]) => balance.greaterThan(0))
          .map(([locationId, balance]) => ({ locationId, balance: balance.toString() }))
      );
    }
  }

  // Always fetched (not just while pickers are shown): needed to render each already-chosen
  // location's full ancestor path in the read-only allocation/assembly views.
  const rawLocations = await getStorageLocations(workspaceId);
  const locations = showPickers ? rawLocations : [];
  const locationPathsById = buildStorageLocationPaths(rawLocations);
  const withPath = (location: { id: string; name: string } | null): BuildLocationRef | null =>
    location ? { ...location, path: locationPathsById.get(location.id) ?? location.name } : null;

  // Group assignment rows by unitIndex across all lines for the per-unit assembly view.
  const unitsByIndex = new Map<number, BuildUnitDesignatorDetail[]>();
  for (const line of build.lineItems) {
    for (const a of line.assignments) {
      const list = unitsByIndex.get(a.unitIndex) ?? [];
      list.push({
        assignmentId: a.id,
        lineItemId: line.id,
        designator: a.designator,
        categoryName: line.categoryName,
        part: a.part,
        sourceLocation: withPath(a.sourceLocation),
        assembled: a.assembled
      });
      unitsByIndex.set(a.unitIndex, list);
    }
  }
  const receivedUnits = new Set(build.unitReceipts.map((receipt) => receipt.unitIndex));
  const units: BuildUnitDetail[] = [...unitsByIndex.entries()]
    .sort(([a], [b]) => a - b)
    .map(([unitIndex, designators]) => {
      const assembledCount = designators.filter((d) => d.assembled).length;
      const status: BuildUnitStatus =
        assembledCount === 0
          ? "not_started"
          : assembledCount === designators.length
            ? "complete"
            : "in_progress";
      return { unitIndex, status, received: receivedUnits.has(unitIndex), designators };
    });
  const unitsFinished = units.filter((unit) => unit.status === "complete").length;

  const allocationWarnings =
    build.state === "ALLOCATING"
      ? await getAllocationWarnings(workspaceId, build.lineItems, withPath)
      : [];

  // The output's receipts name the build (#468; #412, #419); those with the build's own cost give
  // the average a unit went into stock at. Receipts booked before #468 name none and are not read.
  const outputEntries =
    receivedUnits.size > 0
      ? await workspaceDb(workspaceId).inventoryEntry.findMany({
          where: {
            workspaceId,
            buildId: build.id,
            partId: outputPart.id,
            entryType: "RECEIPT",
            unitCost: { not: null }
          },
          select: { quantity: true, unitCostPrimary: true }
        })
      : [];
  const costedQuantity = outputEntries.reduce(
    (sum, entry) => sum.plus(entry.quantity),
    new Prisma.Decimal(0)
  );
  const outputUnitCost = costedQuantity.isZero()
    ? null
    : trimUnitAmount(
        outputEntries
          .reduce(
            (sum, entry) => sum.plus(new Prisma.Decimal(entry.unitCostPrimary ?? 0).times(entry.quantity)),
            new Prisma.Decimal(0)
          )
          .div(costedQuantity)
          .toFixed(UNIT_AMOUNT_DECIMALS)
      );

  return {
    id: build.id,
    ...head,
    revisionId: build.designRevisionId,
    targetQuantity: build.targetQuantity,
    state: build.state as BuildState,
    outputPart,
    outputLocation: build.outputLocation,
    startedAt: build.startedAt,
    completedAt: build.completedAt,
    cancelledAt: build.cancelledAt,
    createdAt: build.createdAt,
    locations,
    units,
    unitsFinished,
    unitsReceived: receivedUnits.size,
    unitsOpen: build.targetQuantity - unitsFinished,
    outputUnitCost,
    lines: build.lineItems.map((line) => {
      const candidates = line.sourceBomLineItemId
        ? (candidatesByLine.get(line.sourceBomLineItemId) ?? [])
        : [];
      const partIdsForLine = new Set<string>([
        ...line.allocations.map((a) => a.part.id),
        ...candidates.map((c) => c.id)
      ]);

      return {
        id: line.id,
        sourceBomLineItemId: line.sourceBomLineItemId,
        designators: line.designators,
        designatorCount: line.designatorCount,
        quantityPerDesignator: line.quantityPerDesignator.toString(),
        categoryName: line.categoryName,
        requiredUnits: lineRequirement(line, build.targetQuantity).toNumber(),
        allocations: line.allocations.map((a) => ({
          id: a.id,
          part: {
            id: a.part.id,
            catalogNumber: a.part.catalogNumber,
            onHandAvailableQuantity: a.part.currentStock.minus(a.part.reservedQty).toString(),
            incomingAvailableQuantity: a.part.onOrderQty.plus(a.part.inProductionQty).toString()
          },
          sourceLocation: withPath(a.sourceLocation),
          quantity: a.quantity.toNumber()
        })),
        assignments: line.assignments.map((a) => ({
          id: a.id,
          designator: a.designator,
          unitIndex: a.unitIndex,
          quantity: a.quantity.toNumber(),
          part: a.part,
          sourceLocation: withPath(a.sourceLocation),
          assembled: a.assembled
        })),
        matchCandidates: candidates,
        partBalances: [...partIdsForLine].map((partId) => ({
          partId,
          balances: balancesByPart.get(partId) ?? []
        })),
        matchSpec: line.sourceBomLineItemId
          ? (matchSpecsByLine.get(line.sourceBomLineItemId) ?? null)
          : null
      };
    }),
    allocationWarnings
  };
}

// --- Pick list ---

/**
 * A printable, location-grouped pick list for a build: how much of each part to physically gather
 * from each source location. Only available once the build is at least `ALLOCATING`; returns
 * `null` if the build doesn't exist / isn't in this workspace.
 *
 * - `ALLOCATING`: aggregates the current (possibly partial, possibly incoming-backed) allocation
 *   plan (`BuildLineAllocation`) — nothing has been assembled yet.
 * - `STARTED` / `IN_PROGRESS`: aggregates *all* per-unit assignment rows (`BuildDesignatorAssignment`),
 *   not just the unassembled ones, so the list keeps showing the full original need while flagging
 *   how much of it has already been picked/assembled (`assembledQuantity`).
 */
export async function getBuildPickList(
  input: Parameters<typeof readBuildPickList>[1]
): Promise<BuildPickList | null> {
  return readWorkspace(input.workspaceId, (db) => readBuildPickList(db, input));
}

async function readBuildPickList(
  db: Prisma.TransactionClient,
  {
    userId,
    workspaceId,
    buildId
  }: {
    userId: string;
    workspaceId: string;
    buildId: string;
  }
): Promise<BuildPickList | null> {
  await authorizeWorkspacePermission({ userId, workspaceId, permission: "builds:read", db });

  const build = await db.build.findFirst({
    where: { id: buildId, workspaceId },
    select: {
      id: true,
      targetQuantity: true,
      state: true,
      lineItems: {
        select: {
          categoryName: true,
          allocations: {
            select: {
              quantity: true,
              part: {
                select: {
                  id: true,
                  catalogNumber: true,
                  manufacturer: { select: { name: true } }
                }
              },
              sourceLocation: { select: { id: true, name: true } }
            }
          },
          assignments: {
            select: {
              assembled: true,
              quantity: true,
              part: {
                select: {
                  id: true,
                  catalogNumber: true,
                  manufacturer: { select: { name: true } }
                }
              },
              sourceLocation: { select: { id: true, name: true } }
            }
          }
        }
      }
    }
  });

  if (!build) return null;
  if (build.state !== "ALLOCATING" && build.state !== "STARTED" && build.state !== "IN_PROGRESS") {
    return null;
  }
  const [headed] = await withBuildHeads(db, [build]);
  if (!headed) return null;

  const rawLocations = await getStorageLocations(workspaceId, db);
  const locationPathsById = buildStorageLocationPaths(rawLocations);
  const pathFor = (location: { id: string; name: string } | null) =>
    location ? (locationPathsById.get(location.id) ?? location.name) : null;

  type Bucket = {
    locationId: string | null;
    locationPath: string;
    entriesByPart: Map<
      string,
      {
        partId: string;
        catalogNumber: string;
        manufacturerName: string;
        categoryName: string | null;
        totalQuantity: Prisma.Decimal;
        assembledQuantity: Prisma.Decimal;
      }
    >;
  };

  const buckets = new Map<string, Bucket>();
  const noLocationKey = "__no-location__";

  const addEntry = (
    part: { id: string; catalogNumber: string; manufacturer: { name: string } },
    location: { id: string; name: string } | null,
    quantity: Prisma.Decimal,
    assembled: boolean,
    categoryName: string | null
  ) => {
    const locationKey = location?.id ?? noLocationKey;
    let bucket = buckets.get(locationKey);
    if (!bucket) {
      bucket = {
        locationId: location?.id ?? null,
        locationPath: location ? (pathFor(location) ?? location.name) : "No location assigned",
        entriesByPart: new Map()
      };
      buckets.set(locationKey, bucket);
    }
    const existing = bucket.entriesByPart.get(part.id);
    if (existing) {
      existing.totalQuantity = existing.totalQuantity.plus(quantity);
      if (assembled) existing.assembledQuantity = existing.assembledQuantity.plus(quantity);
    } else {
      bucket.entriesByPart.set(part.id, {
        partId: part.id,
        catalogNumber: part.catalogNumber,
        manufacturerName: part.manufacturer.name,
        categoryName,
        totalQuantity: quantity,
        assembledQuantity: assembled ? quantity : new Prisma.Decimal(0)
      });
    }
  };

  if (build.state === "ALLOCATING") {
    for (const line of build.lineItems) {
      for (const allocation of line.allocations) {
        addEntry(allocation.part, allocation.sourceLocation, allocation.quantity, false, line.categoryName);
      }
    }
  } else {
    for (const line of build.lineItems) {
      for (const assignment of line.assignments) {
        if (!assignment.part) continue;
        addEntry(
          assignment.part,
          assignment.sourceLocation,
          assignment.quantity,
          assignment.assembled,
          line.categoryName
        );
      }
    }
  }

  const groups: BuildPickListGroup[] = [...buckets.values()]
    .sort((a, b) => a.locationPath.localeCompare(b.locationPath))
    .map((bucket) => ({
      locationId: bucket.locationId,
      locationPath: bucket.locationPath,
      entries: [...bucket.entriesByPart.values()]
        .sort((a, b) => a.catalogNumber.localeCompare(b.catalogNumber))
        .map((entry) => ({
          ...entry,
          totalQuantity: entry.totalQuantity.toNumber(),
          assembledQuantity: entry.assembledQuantity.toNumber()
        }))
    }));

  return {
    id: build.id,
    ...headed.head,
    targetQuantity: build.targetQuantity,
    state: build.state as BuildState,
    groups
  };
}

// --- Assembly list ---

/**
 * A printable, unit-grouped assembly list for a build: for each physical unit, every designator's
 * assigned part and source location, in designator order — a print-friendly mirror of the build
 * detail view's unit grid. Only available once assignments exist (`STARTED`/`IN_PROGRESS`/
 * `COMPLETED`); returns `null` otherwise (or if the build doesn't exist / isn't in this workspace).
 * Already-assembled entries are kept (not dropped) and flagged, so the printed list always shows
 * the whole unit while reflecting current progress.
 */
export async function getBuildAssemblyList(
  input: Parameters<typeof readBuildAssemblyList>[1]
): Promise<BuildAssemblyList | null> {
  return readWorkspace(input.workspaceId, (db) => readBuildAssemblyList(db, input));
}

async function readBuildAssemblyList(
  db: Prisma.TransactionClient,
  {
    userId,
    workspaceId,
    buildId
  }: {
    userId: string;
    workspaceId: string;
    buildId: string;
  }
): Promise<BuildAssemblyList | null> {
  await authorizeWorkspacePermission({ userId, workspaceId, permission: "builds:read", db });

  const build = await db.build.findFirst({
    where: { id: buildId, workspaceId },
    select: {
      id: true,
      targetQuantity: true,
      state: true,
      lineItems: {
        select: {
          categoryName: true,
          assignments: {
            select: {
              id: true,
              designator: true,
              unitIndex: true,
              assembled: true,
              part: {
                select: {
                  id: true,
                  catalogNumber: true,
                  manufacturer: { select: { name: true } }
                }
              },
              sourceLocation: { select: { id: true, name: true } }
            }
          }
        }
      }
    }
  });

  if (!build) return null;
  if (build.state !== "STARTED" && build.state !== "IN_PROGRESS" && build.state !== "COMPLETED") {
    return null;
  }
  const [headed] = await withBuildHeads(db, [build]);
  if (!headed) return null;

  const rawLocations = await getStorageLocations(workspaceId, db);
  const locationPathsById = buildStorageLocationPaths(rawLocations);
  const withPath = (location: { id: string; name: string } | null): BuildLocationRef | null =>
    location ? { ...location, path: locationPathsById.get(location.id) ?? location.name } : null;

  const entriesByUnit = new Map<number, BuildAssemblyListEntry[]>();
  for (const line of build.lineItems) {
    for (const assignment of line.assignments) {
      const list = entriesByUnit.get(assignment.unitIndex) ?? [];
      list.push({
        assignmentId: assignment.id,
        designator: assignment.designator,
        categoryName: line.categoryName,
        part: assignment.part
          ? {
              id: assignment.part.id,
              catalogNumber: assignment.part.catalogNumber,
              manufacturerName: assignment.part.manufacturer.name
            }
          : null,
        sourceLocation: withPath(assignment.sourceLocation),
        assembled: assignment.assembled
      });
      entriesByUnit.set(assignment.unitIndex, list);
    }
  }

  const units: BuildAssemblyListUnit[] = [...entriesByUnit.entries()]
    .sort(([a], [b]) => a - b)
    .map(([unitIndex, entries]) => {
      const sortedEntries = [...entries].sort((a, b) =>
        a.designator.localeCompare(b.designator, "en", { numeric: true })
      );
      const assembledCount = sortedEntries.filter((e) => e.assembled).length;
      const status: BuildUnitStatus =
        assembledCount === 0
          ? "not_started"
          : assembledCount === sortedEntries.length
            ? "complete"
            : "in_progress";
      return { unitIndex, status, entries: sortedEntries };
    });

  return {
    id: build.id,
    ...headed.head,
    targetQuantity: build.targetQuantity,
    state: build.state as BuildState,
    units
  };
}

/**
 * Re-check an `ALLOCATING` build's on-hand-backed allocation entries against *current* stock,
 * mirroring `startBuild`'s hard guards (ADR 0021/0023) but read-only: part-level availability
 * (`currentStock − reservedQty`, aggregated across the build's own on-hand entries for that part)
 * and per-(part, source location) physical balance. Stock can move between allocation and start
 * (e.g. another build reserves the same part), so this surfaces the mismatch on the detail view
 * instead of only failing at `startBuild`. Incoming-backed entries (`sourceLocationId: null`,
 * ADR 0025/#185) are excluded from this check entirely: they were never expected to be covered by
 * `currentStock` in the first place, so falling short of it is normal, not drift.
 */
async function getAllocationWarnings(
  workspaceId: string,
  lineItems: {
    id: string;
    allocations: {
      quantity: Prisma.Decimal;
      part: { id: string; catalogNumber: string; currentStock: Prisma.Decimal; reservedQty: Prisma.Decimal };
      sourceLocation: { id: string; name: string } | null;
    }[];
  }[],
  withPath: (location: { id: string; name: string } | null) => BuildLocationRef | null
): Promise<BuildAllocationWarning[]> {
  // Only on-hand-backed entries (a real sourceLocation) are checked against currentStock/location
  // balances here: an incoming-backed entry (#185) never drew from currentStock in the first place,
  // so it never "drifts" the way an on-hand entry can — it's expected to fall short of currentStock
  // until the incoming stock actually lands, and that is not itself a warning-worthy condition.
  const transitionLines = lineItems.map((line) => ({
    id: line.id,
    designators: "",
    designatorCount: 0,
    quantityPerDesignator: new Prisma.Decimal(1),
    allocations: line.allocations
      .filter((a) => a.sourceLocation)
      .map((a) => ({
        partId: a.part.id,
        sourceLocationId: a.sourceLocation?.id ?? null,
        quantity: a.quantity
      }))
  }));
  const requiredByPart = buildRequirements({ lines: transitionLines });
  const requiredByPartLocation = requirementsByPartLocation({ lines: transitionLines });

  const partById = new Map(lineItems.flatMap((line) => line.allocations.map((a) => [a.part.id, a.part])));

  const shortPartIds = new Set<string>();
  for (const [partId, required] of requiredByPart) {
    const part = partById.get(partId);
    if (!part) continue;
    const available = new Prisma.Decimal(part.currentStock).minus(part.reservedQty);
    if (available.lessThan(required)) shortPartIds.add(partId);
  }

  // Net of what started builds hold at each location, as `startBuild` checks it (#409).
  const shortLocationKeys = new Set<string>();
  const balancesByPart = await getLocationAvailableBalancesForParts(workspaceDb(workspaceId), {
    workspaceId,
    partIds: [...requiredByPartLocation.keys()].map((key) => splitPartLocationKey(key).partId)
  });
  for (const [key, required] of requiredByPartLocation) {
    const { partId, locationId } = splitPartLocationKey(key);
    const balance = balancesByPart.get(partId)?.get(locationId) ?? new Prisma.Decimal(0);
    if (balance.lessThan(required)) shortLocationKeys.add(key);
  }

  const warnings: BuildAllocationWarning[] = [];
  for (const line of lineItems) {
    for (const allocation of line.allocations) {
      const insufficientPart = shortPartIds.has(allocation.part.id);
      const insufficientLocation = allocation.sourceLocation
        ? shortLocationKeys.has(partLocationKey(allocation.part.id, allocation.sourceLocation.id))
        : false;
      if (!insufficientPart && !insufficientLocation) continue;
      warnings.push({
        lineItemId: line.id,
        partId: allocation.part.id,
        partCatalogNumber: allocation.part.catalogNumber,
        sourceLocation: withPath(allocation.sourceLocation),
        requiredQuantity: allocation.quantity.toNumber(),
        reason: insufficientPart ? "insufficient-available-stock" : "insufficient-location-stock"
      });
    }
  }
  return warnings;
}

/**
 * Load each source BOM line's live match spec, so the allocation picker can offer candidate parts
 * and the creation-time suggestion can pre-fill. Returns a spec per BOM line item id.
 */
async function loadLineMatchSpecDisplays(
  workspaceId: string,
  bomLineItemIds: string[],
  readValues: ReadParameterValues
): Promise<Map<string, BuildLineMatchSpec>> {
  const result = new Map<string, BuildLineMatchSpec>();
  if (bomLineItemIds.length === 0) return result;

  const bomLines = await workspaceDb(workspaceId).bomLineItem.findMany({
    where: { id: { in: bomLineItemIds }, workspaceId },
    select: {
      id: true,
      pinnedPart: { select: { id: true, catalogNumber: true, isArchived: true } },
      matchers: {
        select: {
          attributeId: true,
          operator: true,
          ...shownValueSelect,
          ...matcherParameterSelect,
          attribute: { select: { name: true, type: true } }
        }
      }
    }
  });

  for (const line of await withBuildValues(bomLines, readValues)) {
    result.set(line.id, {
      pinnedPart: line.pinnedPart,
      matchers: line.matchers.map((m) => ({
        attributeId: m.attributeId,
        attributeName: m.attribute.name,
        operator: m.operator as MatcherOperator,
        displayValue: getShownValue(m)
      }))
    });
  }

  return result;
}

/** A BOM line as a build takes it: how much each designator needs is the build's, not the BOM's of now (#827). */
type BuiltLine = { bomLineItemId: string; quantityPerDesignator: Prisma.Decimal };

/** The parameter values a build is made with; asked for only when a line's matcher compares with one (#829). */
type ReadParameterValues = () => ParameterValues | Promise<ParameterValues>;

/** The values of a build: its variant's, or those of the design's own part for a build that names none. */
const readBuildValues =
  (workspaceId: string, buildId: string): ReadParameterValues =>
  async () => {
    const build = await workspaceDb(workspaceId).build.findFirstOrThrow({
      where: { id: buildId, workspaceId },
      select: {
        variant: { select: variantValuesSelect },
        designRevision: { select: { design: { select: { outputPart: { select: { variantOfDesign: { select: variantValuesSelect } } } } } } }
      }
    });
    const variant = build.variant ?? build.designRevision.design.outputPart.variantOfDesign;
    return variant ? variantValues(variant) : new Map();
  };

/** BOM lines whose matchers compare with a parameter take the build's value of it. */
async function withBuildValues<Line extends { matchers: Parameters<typeof withParameterValues>[0] }>(
  bomLines: Line[],
  readValues: ReadParameterValues
): Promise<Line[]> {
  if (!bomLines.some(({ matchers }) => matchers.some(({ parameter }) => parameter))) return bomLines;
  const values = await readValues();
  return bomLines.map((line) => ({ ...line, matchers: withParameterValues(line.matchers, values) }));
}

async function loadLineSpecs(
  workspaceId: string,
  lines: BuiltLine[],
  readValues: ReadParameterValues
): Promise<Map<string, MatchSpec>> {
  const result = new Map<string, MatchSpec>();
  if (lines.length === 0) return result;
  const quantities = new Map(lines.map(({ bomLineItemId, quantityPerDesignator }) => [bomLineItemId, quantityPerDesignator]));

  const bomLines = await workspaceDb(workspaceId).bomLineItem.findMany({
    where: { id: { in: [...quantities.keys()] }, workspaceId },
    select: {
      id: true,
      pinnedPartId: true,
      categoryId: true,
      matchers: {
        select: {
          attributeId: true,
          operator: true,
          textValue: true,
          numberValue: true,
          quantityBaseValue: true,
          booleanValue: true,
          choiceOptionId: true,
          ...matcherParameterSelect,
          attribute: { select: { type: true } }
        }
      }
    }
  });

  for (const line of await withBuildValues(bomLines, readValues)) {
    result.set(line.id, {
      pinnedPartId: line.pinnedPartId,
      categoryId: line.categoryId,
      // A line used in fractions matches only divisible parts (#418).
      requiresDivisible: !quantities.get(line.id)!.isInteger(),
      matchers: line.matchers.map((m) => ({
        attributeId: m.attributeId,
        type: m.attribute.type,
        operator: m.operator,
        textValue: m.textValue,
        numberValue: m.numberValue?.toString() ?? null,
        quantityBaseValue: m.quantityBaseValue?.toString() ?? null,
        booleanValue: m.booleanValue,
        choiceOptionId: m.choiceOptionId
      }))
    });
  }

  return result;
}

/**
 * Resolve the live match candidates for a set of source BOM lines, so the allocation picker can
 * offer parts. Each candidate carries its available quantity (across all locations).
 */
async function getMatchCandidatesForLines(
  workspaceId: string,
  lines: BuiltLine[],
  readValues: ReadParameterValues
): Promise<Map<string, BuildMatchCandidate[]>> {
  const result = new Map<string, BuildMatchCandidate[]>();
  const specs = [...(await loadLineSpecs(workspaceId, lines, readValues)).entries()];
  const matchesBySpec = await findMatchingPartsForSpecs({
    workspaceId,
    specs: specs.map(([, spec]) => spec)
  });

  const availability = await workspaceDb(workspaceId).part.findMany({
    where: { id: { in: [...new Set(matchesBySpec.flat().map((m) => m.id))] }, workspaceId },
    select: {
      id: true,
      currentStock: true,
      reservedQty: true,
      onOrderQty: true,
      inProductionQty: true
    }
  });
  const onHandById = new Map(
    availability.map((p) => [p.id, p.currentStock.minus(p.reservedQty).toString()])
  );
  const incomingById = new Map(
    availability.map((p) => [p.id, p.onOrderQty.plus(p.inProductionQty).toString()])
  );

  for (const [index, [lineId]] of specs.entries()) {
    const matches = matchesBySpec[index] ?? [];
    result.set(
      lineId,
      matches.map((m) => ({
        id: m.id,
        catalogNumber: m.catalogNumber,
        description: m.description,
        manufacturerName: m.manufacturerName,
        onHandAvailableQuantity: onHandById.get(m.id) ?? "0",
        incomingAvailableQuantity: incomingById.get(m.id) ?? "0"
      }))
    );
  }

  return result;
}

/** A pre-filled allocation entry, in the part's unit (#418). */
type SuggestedEntry = { partId: string; sourceLocationId: string | null; quantity: Prisma.Decimal };

/** Stock every line's pre-fill may draw from, loaded once for the whole build (#380). */
type SuggestionStock = {
  /** Per part, the available (reservation-aware) balance at each location. */
  availableByPart: Map<string, Map<string, Prisma.Decimal>>;
  /** Per part in the workspace, incoming stock: onOrderQty + inProductionQty (#185). */
  incomingByPart: Map<string, Prisma.Decimal>;
};

/**
 * The stock the pre-fill of a new build may draw from, for every part its lines match, in a fixed
 * number of queries. Read inside the creating transaction, under {@link lockBuildCreation}.
 */
async function loadSuggestionStock(
  tx: Prisma.TransactionClient,
  workspaceId: string,
  partIds: string[]
): Promise<SuggestionStock> {
  const [availableByPart, incomingParts, otherAllocations] = await Promise.all([
    getLocationAvailableBalancesForParts(tx, { workspaceId, partIds }),
    tx.part.findMany({
      where: { workspaceId, id: { in: partIds } },
      select: { id: true, onOrderQty: true, inProductionQty: true }
    }),
    // What builds still being allocated hold (#420): the new build has no allocations yet, so
    // every allocation is another build's.
    partIds.length === 0
      ? []
      : tx.buildLineAllocation.groupBy({
          by: ["partId", "sourceLocationId"],
          where: { workspaceId, partId: { in: partIds }, buildLineItem: { build: { state: "ALLOCATING" } } },
          _sum: { quantity: true }
        })
  ]);
  const incomingByPart = new Map(
    incomingParts.map((part) => [part.id, part.onOrderQty.plus(part.inProductionQty)])
  );

  // Other builds' allocations are not available to this one: an allocation from a location comes
  // off that location's balance, one against incoming stock off the incoming pool, and whatever
  // other builds allocated beyond what a location holds off the incoming pool too.
  for (const row of otherAllocations) {
    const quantity = row._sum.quantity ?? new Prisma.Decimal(0);
    if (quantity.lessThanOrEqualTo(0)) continue;
    let fromIncoming = quantity;
    const balances = row.sourceLocationId ? availableByPart.get(row.partId) : undefined;
    const balance = row.sourceLocationId ? balances?.get(row.sourceLocationId) : undefined;
    if (balances && row.sourceLocationId && balance) {
      const atLocation = Prisma.Decimal.max(balance, 0);
      const taken = Prisma.Decimal.min(atLocation, quantity);
      balances.set(row.sourceLocationId, atLocation.minus(taken));
      fromIncoming = quantity.minus(taken);
    }
    if (fromIncoming.greaterThan(0)) {
      const incoming = incomingByPart.get(row.partId);
      if (incoming) incomingByPart.set(row.partId, Prisma.Decimal.max(incoming.minus(fromIncoming), 0));
    }
  }
  return { availableByPart, incomingByPart };
}

/**
 * Pre-fill the allocation of a new build's lines from stock, one suggestion per line. A pinned line
 * draws only from its pinned part, an unpinned one from its matching parts in order; on-hand stock
 * comes first, the best-stocked location before the others, split across locations and parts as
 * needed, and what is still short becomes a location-less entry against incoming stock (#185). A
 * line several parts fit leaves the part another line needs to that line (#735): the lines are
 * matched to the stock by the same function as in the shortage analysis
 * (`src/lib/stockMatching.ts`), so the two agree. Every entry covers whole designators, each the
 * line's quantity per designator (#418). When stock is short the suggestion is partial, and the
 * earlier line keeps what it has.
 */
function suggestAllocations(
  lines: { requiredRows: number; quantityPerDesignator: Prisma.Decimal; matchIds: string[] }[],
  stock: SuggestionStock
): SuggestedEntry[][] {
  const pool = createStockMatching();
  for (const [partId, balances] of stock.availableByPart) {
    for (const [locationId, balance] of balances) {
      pool.addSource({
        partId,
        sourceLocationId: locationId,
        incoming: false,
        amount: toStockAmount(balance.toFixed())
      });
    }
  }
  for (const [partId, incoming] of stock.incomingByPart) {
    pool.addSource({ partId, sourceLocationId: null, incoming: true, amount: toStockAmount(incoming.toFixed()) });
  }

  const served = lines.map(({ requiredRows, quantityPerDesignator, matchIds }) =>
    pool.serve({
      required: toStockAmount(quantityPerDesignator.mul(requiredRows).toFixed()),
      step: toStockAmount(quantityPerDesignator.toFixed()),
      partIds: matchIds
    })
  );
  return served.map((takes) =>
    takes().map(({ partId, sourceLocationId, amount }) => ({
      partId,
      sourceLocationId,
      quantity: new Prisma.Decimal(fromStockAmount(amount))
    }))
  );
}

// --- Create-dialog options ---

export type BuildCreateOptions = {
  designs: {
    id: string;
    name: string;
    outputPartCatalogNumber: string;
    defaultLocationId: string | null;
    /** What it is built with (#827): `createBuild` takes a value for each, or its default. */
    parameters: DesignParameterSummary[];
    revisions: { id: string; revisionNumber: number }[];
  }[];
  locations: StorageLocationListItem[];
  /** The workspace's default location (#39), preselected when the output part has none. */
  workspaceDefaultLocationId: string | null;
};

export async function getBuildCreateOptions({
  userId,
  workspaceId
}: {
  userId: string;
  workspaceId: string;
}): Promise<BuildCreateOptions> {
  await authorizeWorkspacePermission({ userId, workspaceId, permission: "builds:write" });

  const [designs, locations, workspace] = await Promise.all([
    workspaceDb(workspaceId).design.findMany({
      where: { workspaceId },
      orderBy: [{ name: "asc" }, { id: "asc" }],
      select: {
        id: true,
        name: true,
        outputPart: { select: { catalogNumber: true, defaultLocationId: true } },
        parameters: { orderBy: [...designParameterOrder], select: designParameterSelect },
        revisions: {
          orderBy: { revisionNumber: "desc" },
          select: { id: true, revisionNumber: true }
        }
      }
    }),
    getStorageLocations(workspaceId),
    workspaceDb(workspaceId).workspace.findUniqueOrThrow({
      where: { id: workspaceId },
      select: { defaultLocationId: true }
    })
  ]);

  return {
    designs: designs.map((design) => ({
      id: design.id,
      name: design.name,
      outputPartCatalogNumber: design.outputPart.catalogNumber,
      defaultLocationId: design.outputPart.defaultLocationId,
      parameters: design.parameters.map(toParameterSummary),
      revisions: design.revisions
    })),
    locations,
    workspaceDefaultLocationId: workspace.defaultLocationId
  };
}

// --- Mutations: creation ---

export async function createBuild({
  userId,
  workspaceId,
  designRevisionId,
  targetQuantity,
  parameterValues,
  outputLocationId,
  createdByUserId
}: {
  userId: string;
  workspaceId: string;
  designRevisionId: string;
  targetQuantity: number;
  /** Values of the design's parameters, by symbol; the default for each one left out (#827). */
  parameterValues?: GivenParameterValues;
  outputLocationId?: string | null;
  createdByUserId?: string | null;
}): Promise<ActionResult<{ id: string }>> {
  await authorizeWorkspacePermission({ userId, workspaceId, permission: "builds:write" });

  if (!Number.isInteger(targetQuantity) || targetQuantity < 1) {
    return { ok: false, error: "invalid-target-quantity" };
  }

  if (!outputLocationId) {
    return { ok: false, error: "output-location-required" };
  }

  const revision = await workspaceDb(workspaceId).designRevision.findFirst({
    where: { id: designRevisionId, workspaceId },
    select: {
      id: true,
      design: {
        select: {
          id: true,
          outputPartId: true,
          parameters: { orderBy: [...designParameterOrder], select: designParameterSelect }
        }
      },
      lineItems: {
        orderBy: [{ sortOrder: "asc" }, { createdAt: "asc" }],
        select: {
          id: true,
          quantity: true,
          designators: true,
          ...lineQuantitySelect,
          pinnedPart: { select: { divisible: true } },
          category: { select: { id: true, name: true } }
        }
      }
    }
  });
  if (!revision) return { ok: false, error: "revision-not-found" };
  const { design } = revision;

  // How much each line takes for these values, frozen in the build. One that comes to 0 is not built (#827).
  const values = resolveParameterValues(design.parameters, parameterValues);
  const lines = revision.lineItems.flatMap((line) => {
    const quantityPerDesignator = getLineQuantity(line, formulaValues(values));
    return quantityPerDesignator === null ? [] : [{ ...line, quantityPerDesignator }];
  });
  // A revision without designators gives a build that can only be cancelled (#465).
  if (lines.every((line) => parseDesignatorRange(line.designators).quantity === 0)) {
    return { ok: false, error: "nothing-to-assemble" };
  }

  // A line's stored quantity is the number of its designators.
  if (isBuildTooLarge(lines.map((line) => line.quantity), targetQuantity)) {
    return { ok: false, error: "build-too-large" };
  }

  // Full ancestor path (e.g. "Passives » Resistors"), so the frozen snapshot doesn't lose context
  // if the category is later moved or renamed.
  const categoryPathById = new Map(
    (await getPartCategories(workspaceId)).map((category) => [category.id, category.path])
  );

  if (outputLocationId) {
    const error = await assertUsableLocation(workspaceId, outputLocationId);
    if (error) return { ok: false, error };
  }

  // The parts each line's pre-fill may draw from, in order: a pinned line its pinned part (nothing
  // when that part is archived, #431), an unpinned line its matching parts.
  const specs = await loadLineSpecs(
    workspaceId,
    lines.map(({ id: bomLineItemId, quantityPerDesignator }) => ({ bomLineItemId, quantityPerDesignator })),
    () => values
  );
  const linesWithSpec = lines.filter((line) => specs.has(line.id));
  const matches = await findMatchingPartsForSpecs({
    workspaceId,
    specs: linesWithSpec.map((line) => specs.get(line.id) as MatchSpec)
  });
  const matchIdsByLine = new Map(
    linesWithSpec.map((line, index) => [line.id, (matches[index] ?? []).map((match) => match.id)])
  );

  let build: { id: string };
  try {
    build = await workspaceDb(workspaceId).$transaction(async (tx) => {
      // Builds are created one after the other, so each pre-fill sees what the previous build
      // allocated and leaves it out (#420, #596).
      await lockBuildCreation(tx, workspaceId);

      // An allocation suggestion per line, made for all lines together: they share the stock.
      const stock = await loadSuggestionStock(tx, workspaceId, [
        ...new Set([...matchIdsByLine.values()].flat())
      ]);
      const designatorCounts = lines.map((line) => parseDesignatorRange(line.designators).quantity);
      const suggestions = suggestAllocations(
        lines.map((line, index) => ({
          requiredRows: designatorCounts[index]! * targetQuantity,
          quantityPerDesignator: line.quantityPerDesignator,
          matchIds: matchIdsByLine.get(line.id) ?? []
        })),
        stock
      );
      const plan = lines.map((line, index) => ({
        line,
        designatorCount: designatorCounts[index]!,
        suggestion: suggestions[index]!
      }));

      // The variant of these values, made with its part when this is its first build. The design's row it
      // locks comes before every part's.
      const variant =
        design.parameters.length > 0 || parameterValues
          ? await findOrCreateVariant(tx, workspaceId, design.id, parameterValues, values)
          : null;
      const outputPartId = variant?.outputPartId ?? design.outputPartId;

      // The build is live from creation: its output part immediately counts the run toward
      // `plannedQty`, and any pre-filled entries immediately count toward `Part.allocatedQty`
      // (ADR 0025) — there is no separate "allocate" step to defer this to anymore.
      const allocatedByPart = new Map<string, Prisma.Decimal>();
      for (const { suggestion } of plan) {
        for (const entry of suggestion) {
          addAmount(allocatedByPart, entry.partId, entry.quantity);
        }
      }

      const created = await tx.build.create({
        data: {
          workspaceId,
          designRevisionId,
          variantId: variant?.id ?? null,
          targetQuantity,
          outputLocationId: outputLocationId ?? null,
          createdByUserId: createdByUserId ?? null,
          state: "ALLOCATING"
        },
        select: { id: true }
      });

      // Every part it touches in one statement, in id order (#463), and before the first allocation
      // is written: an allocation's foreign key takes a share of its part's lock, and two requests
      // that each hold a share of a part can neither take the whole lock (#596).
      await lockParts(tx, workspaceId, [...allocatedByPart.keys(), outputPartId]);
      // The lines' parts were matched before this transaction (#744).
      await assertFractionsStillFit(
        tx,
        workspaceId,
        plan.flatMap(({ line, suggestion }) =>
          line.quantityPerDesignator.isInteger() ? [] : suggestion.map((entry) => entry.partId)
        )
      );

      for (const { line, designatorCount, suggestion } of plan) {
        const lineItem = await tx.buildLineItem.create({
          data: {
            workspaceId,
            buildId: created.id,
            sourceBomLineItemId: line.id,
            designators: line.designators,
            designatorCount,
            quantityPerDesignator: line.quantityPerDesignator,
            categoryName: line.category ? (categoryPathById.get(line.category.id) ?? line.category.name) : null
          },
          select: { id: true }
        });

        if (suggestion.length > 0) {
          await tx.buildLineAllocation.createMany({
            data: suggestion.map((entry) => ({
              workspaceId,
              buildLineItemId: lineItem.id,
              partId: entry.partId,
              sourceLocationId: entry.sourceLocationId,
              quantity: entry.quantity
            }))
          });
        }
      }

      for (const [partId, quantity] of allocatedByPart) {
        await tx.part.update({ where: { id: partId }, data: { allocatedQty: { increment: quantity } } });
      }
      await tx.part.update({
        where: { id: outputPartId },
        data: { plannedQty: { increment: targetQuantity } }
      });

      return created;
    }, LARGE_TRANSACTION_OPTIONS);
  } catch (error) {
    if (error instanceof BuildActionError) return { ok: false, error: error.code };
    throw error;
  }

  return { ok: true, data: { id: build.id } };
}

export async function deleteBuild({
  userId,
  workspaceId,
  buildId
}: {
  userId: string;
  workspaceId: string;
  buildId: string;
}): Promise<ActionResult<null>> {
  await authorizeWorkspacePermission({ userId, workspaceId, permission: "builds:write" });

  return runBuildTransaction(workspaceId, async (tx) => {
    await lockBuildOrThrow(tx, workspaceId, buildId);
    await lockBuildParts(tx, workspaceId, buildId);
    const build = await tx.build.findFirstOrThrow({
      where: { id: buildId, workspaceId },
      select: {
        id: true,
        state: true,
        targetQuantity: true,
        ...buildOutputSelect,
        lineItems: { select: { allocations: { select: { partId: true, quantity: true } } } }
      }
    });

    if (build.state !== "ALLOCATING" && build.state !== "CANCELLED") {
      throw new BuildActionError("build-not-deletable");
    }

    // An ALLOCATING build holds live allocatedQty/plannedQty (ADR 0025) from the moment it's created,
    // so deleting it must release those the same way cancelling would. A CANCELLED build already
    // released its holds when it was cancelled.
    if (build.state === "ALLOCATING") {
      const requiredByPart = new Map<string, Prisma.Decimal>();
      for (const line of build.lineItems) {
        for (const a of line.allocations) addAmount(requiredByPart, a.partId, a.quantity);
      }
      if (requiredByPart.size > 0) {
        await lockParts(tx, workspaceId, [...requiredByPart.keys()]);
        for (const [partId, amount] of requiredByPart) {
          await tx.part.update({ where: { id: partId }, data: { allocatedQty: { decrement: amount } } });
        }
      }
      await lockParts(tx, workspaceId, [getOutputPartId(build)]);
      await tx.part.update({
        where: { id: getOutputPartId(build) },
        data: { plannedQty: { decrement: build.targetQuantity } }
      });
    }
    await tx.build.delete({ where: { id: buildId } });
    return null;
  }, { fallbackError: "delete-failed" });
}

// --- Mutations: allocation ---

/**
 * Replace the split allocation of one build line: a set of {part, source location, quantity}
 * entries. Only permitted while the build is `ALLOCATING`; edits apply immediately (ADR 0025) —
 * there is no separate "allocate"/"reopen" step. Partial totals are allowed while editing — the
 * "fully allocated" guard is enforced at `startBuild`. An entry with no `sourceLocationId` is a
 * plan against incoming stock (`onOrderQty`/`inProductionQty`), which has no location yet; such an
 * entry always keeps the line (and therefore the build) from being start-ready. Every part must
 * match the line's BOM line (`part-does-not-match-spec`, #599).
 */
export async function setBuildLineAllocations({
  userId,
  workspaceId,
  buildLineItemId,
  entries
}: {
  userId: string;
  workspaceId: string;
  buildLineItemId: string;
  entries: AllocationEntryInput[];
}): Promise<ActionResult<null>> {
  await authorizeWorkspacePermission({ userId, workspaceId, permission: "builds:write" });

  const line = await workspaceDb(workspaceId).buildLineItem.findFirst({
    where: { id: buildLineItemId, workspaceId },
    select: {
      id: true,
      buildId: true,
      sourceBomLineItemId: true,
      quantityPerDesignator: true,
      build: { select: { state: true } }
    }
  });
  if (!line) return { ok: false, error: "build-line-not-found" };
  // Fast refusal; the state is checked again under the build lock below.
  if (line.build.state !== "ALLOCATING") return { ok: false, error: "build-not-editable" };

  const validated = await validateAllocationEntries(workspaceId, entries, line.quantityPerDesignator);
  if ("error" in validated) return { ok: false, error: validated.error };
  const normalizedEntries = validated.entries;
  const matchError = await assertPartsMatchLines(workspaceId, line.buildId, [
    {
      bomLineItemId: line.sourceBomLineItemId,
      quantityPerDesignator: line.quantityPerDesignator,
      partIds: normalizedEntries.map((entry) => entry.partId)
    }
  ]);
  if (matchError) return { ok: false, error: matchError };

  const { perPart, perPartLocation } = sumAllocationEntries(normalizedEntries);

  // Everything that depends on the build's state or on its saved allocations is read after the
  // build row is locked, so a repeated or overlapping save sees the previous one's result (#371).
  return runBuildTransaction(workspaceId, async (tx) => {
    await lockBuildOrThrow(tx, workspaceId, line.buildId);
    const build = await tx.build.findFirstOrThrow({
      where: { id: line.buildId, workspaceId },
      select: { state: true }
    });
    if (build.state !== "ALLOCATING") throw new BuildActionError("build-not-editable");

    // Stock claimed by the build's other lines must be reserved for them, so it is netted out of
    // what this line may draw (parts are shared workspace stock).
    const otherAllocations = await tx.buildLineAllocation.findMany({
      where: { workspaceId, buildLineItem: { buildId: line.buildId }, buildLineItemId: { not: buildLineItemId } },
      select: { partId: true, sourceLocationId: true, quantity: true }
    });
    const otherByPart = new Map<string, Prisma.Decimal>();
    const otherByPartLocation = new Map<string, Prisma.Decimal>();
    for (const a of otherAllocations) {
      addAmount(otherByPart, a.partId, a.quantity);
      if (a.sourceLocationId) {
        addAmount(otherByPartLocation, partLocationKey(a.partId, a.sourceLocationId), a.quantity);
      }
    }

    // Live allocatedQty maintenance (ADR 0025): diff this line's previously-persisted entries
    // against the new ones and apply the per-part delta, instead of deferring to a bulk "allocate".
    const oldEntries = await tx.buildLineAllocation.findMany({
      where: { buildLineItemId },
      select: { partId: true, quantity: true }
    });
    const oldPerPart = new Map<string, Prisma.Decimal>();
    for (const e of oldEntries) addAmount(oldPerPart, e.partId, e.quantity);

    await lockParts(tx, workspaceId, [...new Set([...perPart.keys(), ...oldPerPart.keys()])]);
    if (!line.quantityPerDesignator.isInteger()) {
      await assertFractionsStillFit(tx, workspaceId, perPart.keys());
    }

    // Stock guard: never allocate more of a part than is available — on hand (currentStock −
    // reservedQty) plus incoming (onOrderQty + inProductionQty, #185) — nor more at a (part,
    // location) than that location physically holds (incoming stock has no location, so it never
    // enters the per-location check below). The build holds no hard reservation of its own yet —
    // availability is otherwise-committed/incoming stock.
    await assertAllocationStock(tx, {
      workspaceId,
      perPart,
      perPartLocation,
      otherByPart,
      otherByPartLocation
    });

    for (const [partId, delta] of allocationDeltas(perPart, oldPerPart)) {
      await tx.part.update({ where: { id: partId }, data: { allocatedQty: { increment: delta } } });
    }
    await tx.buildLineAllocation.deleteMany({ where: { buildLineItemId } });
    if (normalizedEntries.length > 0) {
      await tx.buildLineAllocation.createMany({
        data: normalizedEntries.map((entry) => ({
          workspaceId,
          buildLineItemId,
          partId: entry.partId,
          sourceLocationId: entry.sourceLocationId,
          quantity: entry.quantity
        }))
      });
    }
    return null;
  }, { fallbackError: "allocation-failed" });
}

/**
 * Replace the split allocation of **every** line of a build in one transaction. This is the
 * authoritative save for the allocation editor: the whole draft is validated against stock together
 * and written atomically, so partial per-line saves can never leave the build over-allocated.
 * Partial totals per line are allowed (completeness is enforced later at `startBuild`); only the
 * aggregate stock guards apply. Only permitted while the build is `ALLOCATING`; edits apply
 * immediately (ADR 0025) — there is no separate "allocate"/"reopen" step. Every part must match its
 * line's BOM line (`part-does-not-match-spec`, #599).
 */
export async function setBuildAllocations({
  userId,
  workspaceId,
  buildId,
  lines
}: {
  userId: string;
  workspaceId: string;
  buildId: string;
  lines: {
    buildLineItemId: string;
    entries: AllocationEntryInput[];
  }[];
}): Promise<ActionResult<null>> {
  await authorizeWorkspacePermission({ userId, workspaceId, permission: "builds:write" });

  const build = await workspaceDb(workspaceId).build.findFirst({
    where: { id: buildId, workspaceId },
    select: {
      id: true,
      state: true,
      lineItems: { select: { id: true, sourceBomLineItemId: true, quantityPerDesignator: true } }
    }
  });
  if (!build) return { ok: false, error: "build-not-found" };
  // Fast refusal; the state is checked again under the build lock below.
  if (build.state !== "ALLOCATING") return { ok: false, error: "build-not-editable" };

  const buildLineById = new Map(build.lineItems.map((l) => [l.id, l]));
  const normalizedLines: { buildLineItemId: string; entries: NormalizedAllocationEntry[] }[] = [];
  for (const line of lines) {
    const buildLine = buildLineById.get(line.buildLineItemId);
    if (!buildLine) return { ok: false, error: "build-line-not-found" };
    const validated = await validateAllocationEntries(
      workspaceId,
      line.entries,
      buildLine.quantityPerDesignator
    );
    if ("error" in validated) return { ok: false, error: validated.error };
    normalizedLines.push({ buildLineItemId: line.buildLineItemId, entries: validated.entries });
  }
  const matchError = await assertPartsMatchLines(
    workspaceId,
    buildId,
    normalizedLines.map((line) => {
      const { sourceBomLineItemId, quantityPerDesignator } = buildLineById.get(line.buildLineItemId)!;
      return {
        bomLineItemId: sourceBomLineItemId,
        quantityPerDesignator,
        partIds: line.entries.map((entry) => entry.partId)
      };
    })
  );
  if (matchError) return { ok: false, error: matchError };

  const { perPart, perPartLocation } = sumAllocationEntries(
    normalizedLines.flatMap((line) => line.entries)
  );

  // The state and the previously saved rows are read after the build row is locked, so a repeated
  // or overlapping save diffs against the previous one's result instead of applying twice (#371).
  return runBuildTransaction(workspaceId, async (tx) => {
    await lockBuildOrThrow(tx, workspaceId, buildId);
    const locked = await tx.build.findFirstOrThrow({
      where: { id: buildId, workspaceId },
      select: {
        state: true,
        lineItems: { select: { allocations: { select: { partId: true, quantity: true } } } }
      }
    });
    if (locked.state !== "ALLOCATING") throw new BuildActionError("build-not-editable");

    // Live allocatedQty maintenance (ADR 0025): diff the build's previously-persisted entries
    // (across all lines) against the new aggregate and apply the per-part delta.
    const oldPerPart = new Map<string, Prisma.Decimal>();
    for (const l of locked.lineItems) {
      for (const a of l.allocations) addAmount(oldPerPart, a.partId, a.quantity);
    }

    await lockParts(tx, workspaceId, [...new Set([...perPart.keys(), ...oldPerPart.keys()])]);
    await assertFractionsStillFit(
      tx,
      workspaceId,
      normalizedLines.flatMap((line) =>
        buildLineById.get(line.buildLineItemId)!.quantityPerDesignator.isInteger()
          ? []
          : line.entries.map((entry) => entry.partId)
      )
    );

    // Aggregate stock guard across the whole build at once — this is what makes per-line saves safe.
    await assertAllocationStock(tx, { workspaceId, perPart, perPartLocation });

    for (const [partId, delta] of allocationDeltas(perPart, oldPerPart)) {
      await tx.part.update({ where: { id: partId }, data: { allocatedQty: { increment: delta } } });
    }
    await tx.buildLineAllocation.deleteMany({ where: { buildLineItem: { buildId } } });
    const data = normalizedLines.flatMap((line) =>
      line.entries.map((entry) => ({
        workspaceId,
        buildLineItemId: line.buildLineItemId,
        partId: entry.partId,
        sourceLocationId: entry.sourceLocationId,
        quantity: entry.quantity
      }))
    );
    if (data.length > 0) await tx.buildLineAllocation.createMany({ data });
    return null;
  }, { fallbackError: "allocation-failed" });
}

/**
 * Stock guard shared by the allocation saves: a part's requested total may not exceed what is
 * available — on hand (currentStock − reservedQty) plus incoming (onOrderQty + inProductionQty,
 * #185) — and a (part, location) total may not exceed what that location holds. Quantities claimed
 * by the build's other lines (`otherBy…`) are netted out first. Runs inside the save's transaction
 * with the parts locked; throws {@link BuildActionError}.
 */
async function assertAllocationStock(
  tx: Prisma.TransactionClient,
  {
    workspaceId,
    perPart,
    perPartLocation,
    otherByPart = new Map(),
    otherByPartLocation = new Map()
  }: {
    workspaceId: string;
    perPart: Map<string, Prisma.Decimal>;
    perPartLocation: Map<string, { partId: string; locationId: string; qty: Prisma.Decimal }>;
    otherByPart?: Map<string, Prisma.Decimal>;
    otherByPartLocation?: Map<string, Prisma.Decimal>;
  }
): Promise<void> {
  const parts = await tx.part.findMany({
    where: { id: { in: [...perPart.keys()] }, workspaceId },
    select: {
      id: true,
      currentStock: true,
      reservedQty: true,
      onOrderQty: true,
      inProductionQty: true
    }
  });
  const availableById = new Map(
    parts.map((p) => [
      p.id,
      p.currentStock.minus(p.reservedQty).plus(p.onOrderQty).plus(p.inProductionQty)
    ])
  );
  for (const [partId, qty] of perPart) {
    const available = (availableById.get(partId) ?? new Prisma.Decimal(0)).minus(
      otherByPart.get(partId) ?? 0
    );
    if (available.lessThan(qty)) throw new BuildActionError("insufficient-available-stock");
  }

  const balancesByPart = await getLocationBalancesForParts(tx, {
    workspaceId,
    partIds: [...perPartLocation.values()].map(({ partId }) => partId)
  });
  for (const { partId, locationId, qty } of perPartLocation.values()) {
    const balance = (balancesByPart.get(partId)?.get(locationId) ?? new Prisma.Decimal(0)).minus(
      otherByPartLocation.get(partLocationKey(partId, locationId)) ?? 0
    );
    if (balance.lessThan(qty)) throw new BuildActionError("insufficient-location-stock");
  }
}

// --- Mutations: state transitions ---

/**
 * `ALLOCATING → STARTED`: hard-reserve stock and distribute the allocation down to per-designator,
 * per-part assignment rows. Guards part-level availability (`currentStock − reservedQty` — real
 * on-hand stock only, incoming stock does not count here) and each (part, source-location)
 * balance, then moves the soft allocation into a hard reservation.
 */
export async function startBuild({
  userId,
  workspaceId,
  buildId
}: {
  userId: string;
  workspaceId: string;
  buildId: string;
}): Promise<ActionResult<null>> {
  await authorizeWorkspacePermission({ userId, workspaceId, permission: "builds:write" });

  const result = await runBuildTransaction(workspaceId, 
    async (tx) => {
      // The build row is locked before its state is read, so of two overlapping starts the second
      // sees STARTED and is refused instead of reserving twice (#371).
      await lockBuildOrThrow(tx, workspaceId, buildId);
      await lockBuildParts(tx, workspaceId, buildId);
      const build = await loadBuildForTransition(tx, workspaceId, buildId);
      if (!build) throw new BuildActionError("build-not-found");
      if (build.state !== "ALLOCATING") throw new BuildActionError("invalid-build-transition");
      // Nothing to assemble: started, it could never be received or closed, only cancelled (#465).
      if (build.lines.every((line) => line.designatorCount === 0)) {
        throw new BuildActionError("nothing-to-assemble");
      }
      // Created before there was a limit.
      if (isBuildTooLarge(build.lines.map((line) => line.designatorCount), build.targetQuantity)) {
        throw new BuildActionError("build-too-large");
      }
      if (!isFullyAllocated(build)) throw new BuildActionError("build-not-fully-allocated");

      const requiredByPart = buildRequirements(build);
      const requiredByPartLocation = requirementsByPartLocation(build);

      await lockParts(tx, workspaceId, [...requiredByPart.keys()]);

      // Part-level availability: currentStock − reservedQty must cover the new reservation.
      const parts = await tx.part.findMany({
        where: { id: { in: [...requiredByPart.keys()] }, workspaceId },
        select: { id: true, currentStock: true, reservedQty: true }
      });
      for (const part of parts) {
        const required = requiredByPart.get(part.id) ?? new Prisma.Decimal(0);
        const available = new Prisma.Decimal(part.currentStock).minus(part.reservedQty);
        if (available.lessThan(required)) {
          throw new BuildActionError("insufficient-available-stock");
        }
      }

      // Each (part, source location) balance must physically cover its aggregated requirement,
      // and so must what is left there once other started builds' reservations are set aside
      // (#409): otherwise two builds start on the same stock and the second fails at assembly.
      // This build reserves nothing until it starts, so every reservation there is another's.
      const partIds = [...requiredByPart.keys()];
      const [balancesByPart, availableByPart] = await Promise.all([
        getLocationBalancesForParts(tx, { workspaceId, partIds }),
        getLocationAvailableBalancesForParts(tx, { workspaceId, partIds })
      ]);
      for (const [key, required] of requiredByPartLocation) {
        const { partId, locationId } = splitPartLocationKey(key);
        const balance = balancesByPart.get(partId)?.get(locationId) ?? new Prisma.Decimal(0);
        if (balance.lessThan(required)) {
          throw new BuildActionError("insufficient-location-stock");
        }
      }
      for (const [key, required] of requiredByPartLocation) {
        const { partId, locationId } = splitPartLocationKey(key);
        const free = availableByPart.get(partId)?.get(locationId) ?? new Prisma.Decimal(0);
        if (free.lessThan(required)) {
          throw await createStockReservedError(tx, {
            workspaceId,
            partId,
            locationId,
            requestedQuantity: required,
            freeQuantity: free
          });
        }
      }

      // One statement per distinct quantity, not per part (#379).
      for (const { amount, keys } of groupByAmount(requiredByPart)) {
        await tx.part.updateMany({
          where: { workspaceId, id: { in: keys } },
          data: {
            allocatedQty: { decrement: amount },
            reservedQty: { increment: amount }
          }
        });
      }

      // The output part isn't necessarily among the consumed parts above, so lock/update it
      // separately: its targetQuantity moves from planned (soft, since ALLOCATED) to in-production.
      await lockParts(tx, workspaceId, [build.outputPartId]);
      await tx.part.update({
        where: { id: build.outputPartId },
        data: {
          plannedQty: { decrement: build.targetQuantity },
          inProductionQty: { increment: build.targetQuantity }
        }
      });

      // Distribute each line's allocation into per-designator, per-part assignment rows, written
      // for the whole build at once (#379). Each row takes the line's quantity per designator from
      // one source, so an allocation covers a whole number of rows (#418).
      const assignmentRows = build.lines.flatMap((line) =>
        distributeAllocations(
          parseDesignatorRange(line.designators).designators,
          build.targetQuantity,
          line.allocations.map((a) => ({
            partId: a.partId,
            sourceLocationId: a.sourceLocationId,
            quantity: a.quantity.div(line.quantityPerDesignator).toNumber()
          }))
        ).map((row) => ({
          buildLineItemId: line.id,
          designator: row.designator,
          unitIndex: row.unitIndex,
          partId: row.partId,
          sourceLocationId: row.sourceLocationId,
          quantity: line.quantityPerDesignator
        }))
      );
      await writeAssignments(tx, workspaceId, assignmentRows);

      await tx.build.update({
        where: { id: buildId },
        data: { state: "STARTED", startedAt: new Date() }
      });
      return null;
    },
    { fallbackError: "start-failed" }
  );

  if (result.ok) countUse("build_started", { workspaceId, work: buildId });

  return result;
}

/**
 * Writes a build's assignment rows in one statement whose values are a few arrays, not a value for each
 * column of each row as in `createMany`: there can be tens of thousands of them.
 */
async function writeAssignments(
  tx: Prisma.TransactionClient,
  workspaceId: string,
  rows: Array<{
    buildLineItemId: string;
    designator: string;
    unitIndex: number;
    partId: string;
    sourceLocationId: string | null;
    quantity: Prisma.Decimal;
  }>
) {
  const now = new Date();

  await tx.$executeRaw`
    INSERT INTO "BuildDesignatorAssignment"
      ("id", "workspaceId", "buildLineItemId", "designator", "unitIndex", "partId", "sourceLocationId", "quantity", "createdAt", "updatedAt")
    SELECT id, ${workspaceId}, "buildLineItemId", designator, "unitIndex", "partId", "sourceLocationId", quantity, ${now}, ${now}
    FROM UNNEST(
      ${createAscendingIds(rows.length)}::text[],
      ${rows.map((row) => row.buildLineItemId)}::text[],
      ${rows.map((row) => row.designator)}::text[],
      ${rows.map((row) => row.unitIndex)}::int[],
      ${rows.map((row) => row.partId)}::text[],
      ${rows.map((row) => row.sourceLocationId)}::text[],
      ${rows.map((row) => row.quantity.toFixed())}::numeric[]
    ) AS assignment(id, "buildLineItemId", designator, "unitIndex", "partId", "sourceLocationId", quantity)
  `;
}

type AssignmentForAssembly = {
  id: string;
  designator: string;
  unitIndex: number;
  quantity: Prisma.Decimal;
  assembled: boolean;
  partId: string | null;
  sourceLocationId: string | null;
};

type BuildForAssembly = {
  id: string;
  state: BuildState;
  targetQuantity: number;
  outputLocationId: string | null;
} & BuildOutput;

/**
 * Assemble assignment rows: issue each row's quantity (one piece, or the line's fraction, #418)
 * from its source location, release its reservation and mark it assembled. Shared by {@link assembleDesignator} and
 * {@link assembleBuildUnit}; does not check build completion — callers run that once after.
 *
 * Every row is still its own `ISSUE` of one with its own note (ADR 0024), but the rows are written
 * together: the number of statements does not grow with the number of rows or of parts (#379), so
 * a board of hundreds of designators assembles in about the time of one.
 */
async function assembleAssignmentsWithinTx(
  tx: Prisma.TransactionClient,
  {
    workspaceId,
    userId,
    build,
    assignments
  }: {
    workspaceId: string;
    userId: string;
    build: Pick<BuildForAssembly, "id">;
    assignments: AssignmentForAssembly[];
  }
): Promise<void> {
  // Conditional on the rows still being unassembled: a row is issued once, whatever else races it.
  const marked = await tx.buildDesignatorAssignment.updateMany({
    where: { id: { in: assignments.map((assignment) => assignment.id) }, assembled: false },
    data: { assembled: true, assembledAt: new Date() }
  });
  if (marked.count !== assignments.length) throw new BuildActionError("designator-already-assembled");

  // The issue releases the reservation it consumes in the same statement (#381), and says what the
  // pieces it took for each row cost.
  const costs = await issueQuantitiesWithinTx(tx, {
    workspaceId,
    createdByUserId: userId,
    releaseReserved: true,
    buildId: build.id,
    issues: assignments.map((assignment) => ({
      partId: assignment.partId as string,
      fromLocationId: assignment.sourceLocationId as string,
      quantity: assignment.quantity,
      note: `Build ${build.id} — designator ${assignment.designator} (unit ${assignment.unitIndex})`
    }))
  });

  // What each row's pieces left stock at (#525): the averages of the conditions they were in (#627),
  // read under the part's lock that the issue took. The unit's output is valued at these whenever it
  // is received. One statement, whatever the number of rows.
  await tx.$executeRaw`
    UPDATE "BuildDesignatorAssignment" a
    SET "assembledUnitCostPrimary" = cost.net,
        "assembledUnitGrossCostPrimary" = cost.gross,
        "assembledCostRecorded" = true
    FROM UNNEST(
      ${assignments.map((assignment) => assignment.id)}::text[],
      ${costs.map((cost) => cost.net?.toFixed() ?? null)}::numeric[],
      ${costs.map((cost) => cost.gross?.toFixed() ?? null)}::numeric[]
    ) AS cost(id, net, gross)
    WHERE a.id = cost.id
      AND a."workspaceId" = ${workspaceId}
  `;
}

/**
 * What each unit of a build's output costs (#412, the owner's decision Q6; per unit since #419,
 * Q13): the cost of the parts consumed for that unit. Each consumed row is valued at what its part
 * left stock at, the average recorded when the row was assembled (#525, the owner, 2026-12-17), so
 * the value of stock is conserved across a build even when a costed receipt of the part comes in
 * between. A row assembled before #525 has no recorded cost and is valued at its part's average
 * when the unit is received, as it was then. A part without an average cost adds nothing; when no
 * consumed part of a unit has one, the unit brings no cost and is valued like any cost-less
 * receipt. The cost is recorded in the primary currency, both as the entry's own cost and as its
 * primary cost, so the history does not show it as taken from the average. One statement, whatever
 * the size of the build.
 */
async function getBuildUnitCostsWithinTx(
  tx: Prisma.TransactionClient,
  { workspaceId, buildId, unitIndexes }: { workspaceId: string; buildId: string; unitIndexes: number[] }
): Promise<{
  currency: string | null;
  byUnit: Map<number, { net: Prisma.Decimal | null; gross: Prisma.Decimal | null }>;
}> {
  const rows = await tx.$queryRaw<
    Array<{ unitIndex: number; net: Prisma.Decimal | null; gross: Prisma.Decimal | null; currency: string }>
  >`
    SELECT
      a."unitIndex" AS "unitIndex",
      SUM(a."quantity" * CASE WHEN a."assembledCostRecorded" THEN a."assembledUnitCostPrimary" ELSE p."avgNetCostPrimary" END) AS "net",
      SUM(a."quantity" * CASE WHEN a."assembledCostRecorded" THEN a."assembledUnitGrossCostPrimary" ELSE p."avgGrossCostPrimary" END) AS "gross",
      (SELECT w."primaryCurrency" FROM "Workspace" w WHERE w.id = ${workspaceId}) AS "currency"
    FROM "BuildDesignatorAssignment" a
    JOIN "BuildLineItem" l ON l.id = a."buildLineItemId"
    JOIN "Part" p ON p.id = a."partId"
    WHERE a."workspaceId" = ${workspaceId}
      AND l."buildId" = ${buildId}
      AND a."unitIndex" IN (${Prisma.join(unitIndexes)})
    GROUP BY a."unitIndex"
  `;
  const rounded = (value: Prisma.Decimal | null) =>
    value == null ? null : new Prisma.Decimal(value).toDecimalPlaces(UNIT_AMOUNT_DECIMALS);

  return {
    currency: rows[0]?.currency ?? null,
    byUnit: new Map(rows.map((row) => [Number(row.unitIndex), { net: rounded(row.net), gross: rounded(row.gross) }]))
  };
}

/**
 * The units of a build that are finished (every designator row assembled) and not received yet,
 * in order.
 */
async function getFinishedUnreceivedUnitsWithinTx(
  tx: Prisma.TransactionClient,
  buildId: string
): Promise<number[]> {
  const rows = await tx.$queryRaw<Array<{ unitIndex: number }>>`
    SELECT a."unitIndex" AS "unitIndex"
    FROM "BuildDesignatorAssignment" a
    JOIN "BuildLineItem" l ON l.id = a."buildLineItemId"
    WHERE l."buildId" = ${buildId}
      AND NOT EXISTS (
        SELECT 1 FROM "BuildUnitReceipt" r WHERE r."buildId" = ${buildId} AND r."unitIndex" = a."unitIndex"
      )
    GROUP BY a."unitIndex"
    HAVING bool_and(a."assembled")
    ORDER BY a."unitIndex"
  `;
  return rows.map((row) => Number(row.unitIndex));
}

/**
 * Receive finished units of a build into stock at its output location (#419): each unit at its own
 * cost (units of equal cost share one receipt), recorded as received, and no longer counted as in
 * production. The caller has locked the build and checked that the units are finished and not
 * received.
 */
async function receiveBuildUnitsWithinTx(
  tx: Prisma.TransactionClient,
  { userId, workspaceId, build, unitIndexes }: {
    userId: string;
    workspaceId: string;
    build: BuildForAssembly;
    unitIndexes: number[];
  }
): Promise<void> {
  if (unitIndexes.length === 0) return;

  const outputPartId = getOutputPartId(build);
  const { currency, byUnit } = await getBuildUnitCostsWithinTx(tx, {
    workspaceId,
    buildId: build.id,
    unitIndexes
  });
  const groups = new Map<string, { net: Prisma.Decimal | null; gross: Prisma.Decimal | null; units: number[] }>();
  for (const unitIndex of unitIndexes) {
    const cost = byUnit.get(unitIndex) ?? { net: null, gross: null };
    const key = `${cost.net?.toString() ?? "-"}|${cost.gross?.toString() ?? "-"}`;
    const group = groups.get(key) ?? { ...cost, units: [] };
    group.units.push(unitIndex);
    groups.set(key, group);
  }

  for (const group of groups.values()) {
    await createInventoryEntryWithinTx(tx, {
      workspaceId,
      partId: outputPartId,
      entryType: "RECEIPT",
      quantity: String(group.units.length),
      toLocationId: build.outputLocationId as string,
      // What a build produces is new (the owner, 2026-12-25, #627).
      condition: "NEW",
      note: `Build ${build.id} — output`,
      createdByUserId: userId,
      buildId: build.id,
      ...(group.net === null
        ? { unitCost: null, costCurrency: null, unitCostPrimary: null, unitGrossCostPrimary: null }
        : {
            unitCost: group.net,
            costCurrency: currency,
            unitCostPrimary: group.net,
            unitGrossCostPrimary: group.gross
          })
    });
  }

  await tx.buildUnitReceipt.createMany({
    data: unitIndexes.map((unitIndex) => ({ buildId: build.id, unitIndex, workspaceId }))
  });
  // The output part's row is locked by the receipt above; received units are no longer in
  // production.
  await tx.part.update({
    where: { id: outputPartId },
    data: { inProductionQty: { decrement: unitIndexes.length } }
  });
}

/**
 * Check whether every assignment row of a build is assembled and, if so, receive the units not
 * received yet and complete the build; otherwise move `STARTED` to `IN_PROGRESS`. Returns whether
 * the build completed as a result of this call.
 */
async function checkBuildCompletionWithinTx(
  tx: Prisma.TransactionClient,
  { userId, workspaceId, build }: { userId: string; workspaceId: string; build: BuildForAssembly }
): Promise<boolean> {
  const unassembledRows = await tx.buildDesignatorAssignment.count({
    where: { buildLineItem: { buildId: build.id }, assembled: false }
  });

  if (unassembledRows > 0) {
    if (build.state === "STARTED") {
      await tx.build.update({ where: { id: build.id }, data: { state: "IN_PROGRESS" } });
    }
    return false;
  }

  // Last unit assembled: receive every unit not received yet, each at the cost of what it
  // consumed, and complete the build.
  await receiveBuildUnitsWithinTx(tx, {
    userId,
    workspaceId,
    build,
    unitIndexes: await getFinishedUnreceivedUnitsWithinTx(tx, build.id)
  });
  await tx.build.update({
    where: { id: build.id },
    data: { state: "COMPLETED", completedAt: new Date() }
  });
  return true;
}

/**
 * Receive finished units of a started build into stock before the build completes (#419, the
 * owner's decision Q13): `unitIndexes`, or every finished unit not received yet. A unit is finished
 * when all its designators are assembled. Refused for a unit that is not finished
 * (`build-unit-not-finished`), already received (`build-unit-already-received`) or not in the build
 * (`invalid-unit-index`), and when there is nothing to receive (`no-units-to-receive`). The build
 * completes when its last unit is received.
 */
export async function receiveBuildUnits({
  userId,
  workspaceId,
  buildId,
  unitIndexes
}: {
  userId: string;
  workspaceId: string;
  buildId: string;
  unitIndexes?: number[];
}): Promise<ActionResult<{ received: number[]; completed: boolean }>> {
  await authorizeWorkspacePermission({ userId, workspaceId, permission: "builds:write" });

  const result = await runBuildTransaction(workspaceId, 
    async (tx) => {
      await lockBuildOrThrow(tx, workspaceId, buildId);
      const build = await loadBuildForAssembly(tx, workspaceId, buildId);
      if (build.state !== "STARTED" && build.state !== "IN_PROGRESS") {
        throw new BuildActionError("invalid-build-transition");
      }
      if (!build.outputLocationId) {
        throw new BuildActionError("output-location-required");
      }

      const finished = await getFinishedUnreceivedUnitsWithinTx(tx, buildId);
      let units = finished;
      if (unitIndexes !== undefined) {
        units = [...new Set(unitIndexes)].sort((a, b) => a - b);
        if (units.some((unit) => !Number.isInteger(unit) || unit < 1 || unit > build.targetQuantity)) {
          throw new BuildActionError("invalid-unit-index");
        }
        const finishedSet = new Set(finished);
        const notReady = units.filter((unit) => !finishedSet.has(unit));
        if (notReady.length > 0) {
          const received = await tx.buildUnitReceipt.count({
            where: { buildId, unitIndex: { in: notReady } }
          });
          throw new BuildActionError(received > 0 ? "build-unit-already-received" : "build-unit-not-finished");
        }
      }
      if (units.length === 0) throw new BuildActionError("no-units-to-receive");

      await receiveBuildUnitsWithinTx(tx, { userId, workspaceId, build, unitIndexes: units });

      const receivedTotal = await tx.buildUnitReceipt.count({ where: { buildId } });
      const completed = receivedTotal >= build.targetQuantity;
      await tx.build.update({
        where: { id: buildId },
        data: completed
          ? { state: "COMPLETED", completedAt: new Date() }
          : { state: "IN_PROGRESS" }
      });
      return { received: units, completed };
    },
    { fallbackError: "receive-failed" }
  );

  return countClosed(workspaceId, buildId, result);
}

/**
 * Close a started build by hand (#419, the owner's decision Q13): finished units not received yet
 * are received, the reservations of designators not assembled are released, the units never
 * finished stop counting as in production, and the build completes. Parts already assembled into an
 * unfinished unit stay issued, as on cancel. A build with no finished unit is refused
 * (`build-has-no-finished-units`): cancel it instead.
 */
export async function closeBuild({
  userId,
  workspaceId,
  buildId
}: {
  userId: string;
  workspaceId: string;
  buildId: string;
}): Promise<ActionResult<{ received: number[] }>> {
  await authorizeWorkspacePermission({ userId, workspaceId, permission: "builds:write" });

  const result = await runBuildTransaction(workspaceId, 
    async (tx) => {
      await lockBuildOrThrow(tx, workspaceId, buildId);
      await lockBuildParts(tx, workspaceId, buildId);
      const build = await loadBuildForAssembly(tx, workspaceId, buildId);
      if (build.state !== "STARTED" && build.state !== "IN_PROGRESS") {
        throw new BuildActionError("invalid-build-transition");
      }
      if (!build.outputLocationId) {
        throw new BuildActionError("output-location-required");
      }

      const finished = await getFinishedUnreceivedUnitsWithinTx(tx, buildId);
      const alreadyReceived = await tx.buildUnitReceipt.count({ where: { buildId } });
      if (finished.length === 0 && alreadyReceived === 0) {
        throw new BuildActionError("build-has-no-finished-units");
      }

      // Release what the designators not assembled still hold.
      const unassembled = await tx.buildDesignatorAssignment.findMany({
        where: { buildLineItem: { buildId }, assembled: false, partId: { not: null } },
        select: { partId: true, quantity: true }
      });
      const remainingByPart = new Map<string, Prisma.Decimal>();
      for (const row of unassembled) addAmount(remainingByPart, row.partId as string, row.quantity);
      await lockParts(tx, workspaceId, [...remainingByPart.keys()]);
      for (const { amount, keys } of groupByAmount(remainingByPart)) {
        await tx.part.updateMany({
          where: { workspaceId, id: { in: keys } },
          data: { reservedQty: { decrement: amount } }
        });
      }

      await receiveBuildUnitsWithinTx(tx, { userId, workspaceId, build, unitIndexes: finished });

      const neverFinished = build.targetQuantity - alreadyReceived - finished.length;
      if (neverFinished > 0) {
        await lockParts(tx, workspaceId, [getOutputPartId(build)]);
        await tx.part.update({
          where: { id: getOutputPartId(build) },
          data: { inProductionQty: { decrement: neverFinished } }
        });
      }
      await tx.build.update({
        where: { id: buildId },
        data: { state: "COMPLETED", completedAt: new Date() }
      });
      return { received: finished };
    },
    { fallbackError: "close-failed" }
  );

  if (result.ok) countUse("build_closed", { workspaceId, work: buildId });

  return result;
}

/**
 * Assemble a single (designator × unit) row: issue that one unit from the row's source location,
 * release its reservation, mark it assembled, and — when the whole build is fully assembled —
 * auto-complete it by receiving the output part. `STARTED → IN_PROGRESS → COMPLETED`.
 */
export async function assembleDesignator({
  userId,
  workspaceId,
  assignmentId
}: {
  userId: string;
  workspaceId: string;
  assignmentId: string;
}): Promise<ActionResult<{ completed: boolean }>> {
  await authorizeWorkspacePermission({ userId, workspaceId, permission: "builds:write" });

  const target = await workspaceDb(workspaceId).buildDesignatorAssignment.findFirst({
    where: { id: assignmentId, workspaceId },
    select: { buildLineItem: { select: { buildId: true } } }
  });
  if (!target) return { ok: false, error: "assignment-not-found" };
  const buildId = target.buildLineItem.buildId;

  const result = await runBuildTransaction(workspaceId, 
    async (tx) => {
      // Lock the build, then read the row and the build state: of two overlapping requests for the
      // same row the second sees it assembled, and completion is decided by one request at a time
      // (#371).
      await lockBuildOrThrow(tx, workspaceId, buildId);
      await lockBuildParts(tx, workspaceId, buildId);
      const assignment = await tx.buildDesignatorAssignment.findFirstOrThrow({
        where: { id: assignmentId, workspaceId },
        select: {
          id: true,
          designator: true,
          unitIndex: true,
          quantity: true,
          assembled: true,
          partId: true,
          sourceLocationId: true
        }
      });
      if (assignment.assembled) throw new BuildActionError("designator-already-assembled");

      const build = await loadBuildForAssembly(tx, workspaceId, buildId);
      if (build.state !== "STARTED" && build.state !== "IN_PROGRESS") {
        throw new BuildActionError("invalid-build-transition");
      }
      if (!assignment.partId || !assignment.sourceLocationId) {
        throw new BuildActionError("build-not-fully-allocated");
      }
      if (!build.outputLocationId) {
        throw new BuildActionError("output-location-required");
      }

      await assembleAssignmentsWithinTx(tx, { workspaceId, userId, build, assignments: [assignment] });
      const completed = await checkBuildCompletionWithinTx(tx, { userId, workspaceId, build });
      return { completed };
    },
    { fallbackError: "assemble-failed" }
  );

  return countClosed(workspaceId, buildId, result);
}

/**
 * Assemble every not-yet-assembled row for one physical unit (across all of the build's lines) in
 * a single transaction — the "assemble this whole board" convenience. Rows already assembled are
 * skipped rather than erroring; auto-completes the build the same way as {@link assembleDesignator}.
 */
export async function assembleBuildUnit({
  userId,
  workspaceId,
  buildId,
  unitIndex
}: {
  userId: string;
  workspaceId: string;
  buildId: string;
  unitIndex: number;
}): Promise<ActionResult<{ completed: boolean }>> {
  await authorizeWorkspacePermission({ userId, workspaceId, permission: "builds:write" });

  const result = await runBuildTransaction(workspaceId, 
    async (tx) => {
      // Lock the build before reading which rows are still unassembled, so an overlapping request
      // for the same unit finds none left instead of issuing them again (#371).
      await lockBuildOrThrow(tx, workspaceId, buildId);
      await lockBuildParts(tx, workspaceId, buildId);
      const build = await loadBuildForAssembly(tx, workspaceId, buildId);
      if (build.state !== "STARTED" && build.state !== "IN_PROGRESS") {
        throw new BuildActionError("invalid-build-transition");
      }
      if (!build.outputLocationId) {
        throw new BuildActionError("output-location-required");
      }

      const assignments = await tx.buildDesignatorAssignment.findMany({
        where: { workspaceId, unitIndex, assembled: false, buildLineItem: { buildId } },
        select: {
          id: true,
          designator: true,
          unitIndex: true,
          quantity: true,
          assembled: true,
          partId: true,
          sourceLocationId: true
        }
      });
      if (assignments.length === 0) throw new BuildActionError("unit-already-assembled");
      if (assignments.some((a) => !a.partId || !a.sourceLocationId)) {
        throw new BuildActionError("build-not-fully-allocated");
      }

      await assembleAssignmentsWithinTx(tx, { workspaceId, userId, build, assignments });
      const completed = await checkBuildCompletionWithinTx(tx, { userId, workspaceId, build });
      return { completed };
    },
    { fallbackError: "assemble-failed" }
  );

  return countClosed(workspaceId, buildId, result);
}

async function loadBuildForAssembly(
  tx: Prisma.TransactionClient,
  workspaceId: string,
  buildId: string
): Promise<BuildForAssembly> {
  const build = await tx.build.findFirstOrThrow({
    where: { id: buildId, workspaceId },
    select: {
      id: true,
      state: true,
      targetQuantity: true,
      outputLocationId: true,
      ...buildOutputSelect
    }
  });
  return { ...build, state: build.state as BuildState };
}

/**
 * Assembly-time override: switch a designator's not-yet-assembled part row to any inventory part
 * that satisfies the line's BOM spec (e.g. the wrong part was grabbed from the bench). Moves the
 * hard reservation from the old part to the new one. `STARTED`/`IN_PROGRESS` only.
 */
export async function reassignDesignatorAssignment({
  userId,
  workspaceId,
  assignmentId,
  partId,
  sourceLocationId
}: {
  userId: string;
  workspaceId: string;
  assignmentId: string;
  partId: string;
  sourceLocationId: string | null;
}): Promise<ActionResult<null>> {
  await authorizeWorkspacePermission({ userId, workspaceId, permission: "builds:write" });

  const assignment = await workspaceDb(workspaceId).buildDesignatorAssignment.findFirst({
    where: { id: assignmentId, workspaceId },
    select: {
      id: true,
      assembled: true,
      partId: true,
      quantity: true,
      buildLineItem: {
        select: {
          buildId: true,
          sourceBomLineItemId: true,
          build: { select: { state: true } }
        }
      }
    }
  });
  if (!assignment) return { ok: false, error: "assignment-not-found" };

  const state = assignment.buildLineItem.build.state;
  if (state !== "STARTED" && state !== "IN_PROGRESS") {
    return { ok: false, error: "invalid-build-transition" };
  }
  if (assignment.assembled) {
    return { ok: false, error: "designator-already-assembled" };
  }
  // A reservation of a started build needs a place to be taken from; "no location" exists only
  // while a build is allocating (ADR 0025, #465).
  if (!sourceLocationId) {
    return { ok: false, error: "source-location-required" };
  }

  const newPart = await workspaceDb(workspaceId).part.findFirst({
    where: { id: partId, workspaceId },
    select: { id: true, divisible: true }
  });
  if (!newPart) return { ok: false, error: "part-not-found" };
  // A row that takes a fraction needs a divisible part (#418).
  if (!newPart.divisible && !assignment.quantity.isInteger()) {
    return { ok: false, error: "fractional-quantity-not-allowed" };
  }

  const matchError = await assertPartsMatchLines(workspaceId, assignment.buildLineItem.buildId, [
    {
      bomLineItemId: assignment.buildLineItem.sourceBomLineItemId,
      quantityPerDesignator: assignment.quantity,
      partIds: [partId]
    }
  ]);
  if (matchError) return { ok: false, error: matchError };

  const locationError = await assertUsableLocation(workspaceId, sourceLocationId);
  if (locationError) return { ok: false, error: locationError };

  // What the row takes: one piece, or the line's fraction (#418).
  const amount = assignment.quantity;
  const buildId = assignment.buildLineItem.buildId;

  return runBuildTransaction(workspaceId, 
    async (tx) => {
      // Re-read the row under the build lock: an assembly or another reassignment that ran in
      // between must not have its reservation moved a second time (#371).
      await lockBuildOrThrow(tx, workspaceId, buildId);
      const locked = await tx.buildDesignatorAssignment.findFirstOrThrow({
        where: { id: assignmentId, workspaceId },
        select: {
          assembled: true,
          partId: true,
          sourceLocationId: true,
          buildLineItem: { select: { build: { select: { state: true } } } }
        }
      });
      const lockedState = locked.buildLineItem.build.state;
      if (lockedState !== "STARTED" && lockedState !== "IN_PROGRESS") {
        throw new BuildActionError("invalid-build-transition");
      }
      if (locked.assembled) throw new BuildActionError("designator-already-assembled");
      const oldPartId = locked.partId;

      const lockIds = [...new Set([partId, ...(oldPartId ? [oldPartId] : [])])];
      await lockParts(tx, workspaceId, lockIds);
      if (!amount.isInteger()) await assertFractionsStillFit(tx, workspaceId, [partId]);

      // New part must have enough available (excluding what this row already reserves on the old part).
      const newPartRow = await tx.part.findFirstOrThrow({
        where: { id: partId, workspaceId },
        select: { currentStock: true, reservedQty: true }
      });
      const available = new Prisma.Decimal(newPartRow.currentStock).minus(newPartRow.reservedQty);
      const alreadyReservedHere = oldPartId === partId ? amount : new Prisma.Decimal(0);
      if (available.plus(alreadyReservedHere).lessThan(amount)) {
        throw new BuildActionError("insufficient-available-stock");
      }

      if (sourceLocationId) {
        const balances = await getPartLocationBalancesWithDb(tx, { workspaceId, partId });
        const balance = balances.get(sourceLocationId) ?? new Prisma.Decimal(0);
        if (balance.lessThan(amount)) {
          throw new BuildActionError("insufficient-location-stock");
        }
        // The new source must have a unit no build holds there (#409); this row's own unit counts
        // as free when it already reserves this part at this location.
        const available = await getPartLocationAvailableBalancesWithDb(tx, { workspaceId, partId });
        const ownHere =
          oldPartId === partId && locked.sourceLocationId === sourceLocationId
            ? amount
            : new Prisma.Decimal(0);
        const free = (available.get(sourceLocationId) ?? new Prisma.Decimal(0)).plus(ownHere);
        if (free.lessThan(amount)) {
          throw await createStockReservedError(tx, {
            workspaceId,
            partId,
            locationId: sourceLocationId,
            requestedQuantity: amount,
            freeQuantity: free
          });
        }
      }

      if (oldPartId && oldPartId !== partId) {
        await tx.part.update({
          where: { id: oldPartId },
          data: { reservedQty: { decrement: amount } }
        });
        await tx.part.update({
          where: { id: partId },
          data: { reservedQty: { increment: amount } }
        });
      }

      await tx.buildDesignatorAssignment.update({
        where: { id: assignmentId },
        data: { partId, sourceLocationId }
      });
      return null;
    },
    { fallbackError: "reassign-failed" }
  );
}

/**
 * Cancel a build, releasing the un-consumed soft/hard reservation. Assembled designators are
 * intentionally **not** reversed — those parts are physically used.
 */
export async function cancelBuild({
  userId,
  workspaceId,
  buildId
}: {
  userId: string;
  workspaceId: string;
  buildId: string;
}): Promise<ActionResult<null>> {
  await authorizeWorkspacePermission({ userId, workspaceId, permission: "builds:write" });

  return runBuildTransaction(workspaceId, async (tx) => {
    // The state and what remains held are read after the build row is locked, so of two
    // overlapping cancels the second sees CANCELLED and is refused instead of releasing twice (#371).
    await lockBuildOrThrow(tx, workspaceId, buildId);
    await lockBuildParts(tx, workspaceId, buildId);
    const build = await tx.build.findFirstOrThrow({
      where: { id: buildId, workspaceId },
      select: {
        id: true,
        state: true,
        targetQuantity: true,
        ...buildOutputSelect,
        lineItems: {
          select: {
            allocations: { select: { partId: true, quantity: true } },
            assignments: { select: { partId: true, assembled: true, quantity: true } }
          }
        }
      }
    });
    if (!isCancellable(build.state as BuildState)) {
      throw new BuildActionError("invalid-build-transition");
    }

    const releasesInProduction = build.state === "STARTED" || build.state === "IN_PROGRESS";
    const releasesPlanned = build.state === "ALLOCATING";

    // Finished units not received yet are received first, as closing does (#459): their parts are
    // consumed, so dropping them would lose the boards and their cost. A unit nobody wants in stock
    // is then taken out with an adjustment, which leaves a record. If they cannot be received (no
    // output location, or an archived one) the cancel is refused and nothing changes.
    if (releasesInProduction) {
      const finished = await getFinishedUnreceivedUnitsWithinTx(tx, buildId);
      if (finished.length > 0) {
        const forAssembly = await loadBuildForAssembly(tx, workspaceId, buildId);
        if (!forAssembly.outputLocationId) {
          throw new BuildActionError("output-location-required");
        }
        await receiveBuildUnitsWithinTx(tx, { userId, workspaceId, build: forAssembly, unitIndexes: finished });
      }
    }

    // What remains reserved/allocated depends on the phase: before start the hold lives on the
    // allocation entries (`allocatedQty`, live since creation per ADR 0025); once started it lives
    // on the un-assembled portion of the per-designator rows (`reservedQty`).
    const releaseField = releasesPlanned ? "allocatedQty" : "reservedQty";

    const remainingByPart = new Map<string, Prisma.Decimal>();
    for (const line of build.lineItems) {
      if (releasesPlanned) {
        for (const a of line.allocations) addAmount(remainingByPart, a.partId, a.quantity);
      } else {
        for (const a of line.assignments) {
          if (a.partId && !a.assembled) addAmount(remainingByPart, a.partId, a.quantity);
        }
      }
    }

    await lockParts(tx, workspaceId, [...remainingByPart.keys()]);
    for (const { amount, keys } of groupByAmount(remainingByPart)) {
      await tx.part.updateMany({
        where: { workspaceId, id: { in: keys } },
        data: { [releaseField]: { decrement: amount } }
      });
    }
    if (releasesInProduction || releasesPlanned) {
      // Units already received (#419), including those just received above, are in stock, no
      // longer in production.
      const received = releasesInProduction
        ? await tx.buildUnitReceipt.count({ where: { buildId } })
        : 0;
      // The output part may not be among the consumed parts above, so lock/update it separately.
      await lockParts(tx, workspaceId, [getOutputPartId(build)]);
      await tx.part.update({
        where: { id: getOutputPartId(build) },
        data: releasesInProduction
          ? { inProductionQty: { decrement: build.targetQuantity - received } }
          : { plannedQty: { decrement: build.targetQuantity } }
      });
    }
    await tx.build.update({
      where: { id: buildId },
      data: { state: "CANCELLED", cancelledAt: new Date() }
    });
    return null;
  }, { fallbackError: "cancel-failed" });
}

// --- Shared helpers ---

/** A refusal raised inside a build transaction; its `code` is the action's error. */
class BuildActionError extends Error {
  constructor(readonly code: string) {
    super(code);
    this.name = "BuildActionError";
  }
}

/** Counts a build once it is completed (#659), by whichever step completed it. */
function countClosed<T extends { completed: boolean }>(
  workspaceId: string,
  buildId: string,
  result: ActionResult<T>
): ActionResult<T> {
  if (result.ok && result.data.completed) countUse("build_closed", { workspaceId, work: buildId });

  return result;
}

/**
 * Run a build mutation in one transaction and turn what it throws into the action's error result: a
 * {@link BuildActionError} or a domain code thrown by shared inventory code (`insufficient-stock`,
 * `location-archived`, …) is returned as it is; anything else — a database error, an expired
 * transaction — is logged and returned as the fixed `fallbackError`, never as its text (#379).
 * The transaction gets the longer limit for work that grows with the build.
 */
async function runBuildTransaction<T>(
  workspaceId: string,
  fn: (tx: Prisma.TransactionClient) => Promise<T>,
  options: { fallbackError: string }
): Promise<ActionResult<T>> {
  try {
    return { ok: true, data: await workspaceDb(workspaceId).$transaction(fn, LARGE_TRANSACTION_OPTIONS) };
  } catch (error) {
    if (error instanceof BuildActionError) return { ok: false, error: error.code };
    if (error instanceof StockReservedByBuildError) {
      return { ok: false, error: error.code, details: error.details };
    }
    return { ok: false, error: toActionErrorCode(error, options.fallbackError) };
  }
}

/**
 * Lock the build row (`SELECT … FOR UPDATE`) for the rest of the transaction. Every build mutation
 * takes this lock first, before reading the build's state or its rows, so overlapping requests on
 * one build run one after the other and each sees what the previous one committed (#371). Always
 * taken before any `Part` lock, so the two never deadlock. Throws `build-not-found`.
 */
async function lockBuildOrThrow(
  tx: Prisma.TransactionClient,
  workspaceId: string,
  buildId: string
): Promise<void> {
  const rows = await tx.$queryRaw<{ id: string }[]>`
    SELECT id FROM "Build"
    WHERE "workspaceId" = ${workspaceId} AND id = ${buildId}
    FOR UPDATE
  `;
  if (rows.length === 0) throw new BuildActionError("build-not-found");
}

/**
 * Makes the workspace's build creations run one after the other, until the transaction ends (#596).
 * Taken before any row lock, and by creations only, so nothing that holds a row ever waits for it.
 */
async function lockBuildCreation(tx: Prisma.TransactionClient, workspaceId: string): Promise<void> {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`build-creation:${workspaceId}`}, 0))`;
}

type TransitionAllocation = {
  partId: string;
  sourceLocationId: string | null;
  quantity: Prisma.Decimal;
};

type BuildForTransition = {
  state: BuildState;
  targetQuantity: number;
  outputPartId: string;
  lines: {
    id: string;
    designators: string;
    designatorCount: number;
    quantityPerDesignator: Prisma.Decimal;
    allocations: TransitionAllocation[];
  }[];
};

async function loadBuildForTransition(
  db: Prisma.TransactionClient,
  workspaceId: string,
  buildId: string
): Promise<BuildForTransition | null> {
  const build = await db.build.findFirst({
    where: { id: buildId, workspaceId },
    select: {
      state: true,
      targetQuantity: true,
      ...buildOutputSelect,
      lineItems: {
        select: {
          id: true,
          designators: true,
          designatorCount: true,
          quantityPerDesignator: true,
          allocations: { select: { partId: true, sourceLocationId: true, quantity: true } }
        }
      }
    }
  });
  if (!build) return null;
  return {
    state: build.state as BuildState,
    targetQuantity: build.targetQuantity,
    outputPartId: getOutputPartId(build),
    lines: build.lineItems
  };
}

/**
 * What a line needs of its part (#418): designators × quantity per designator × target quantity,
 * in the part's unit.
 */
function lineRequirement(
  line: { designatorCount: number; quantityPerDesignator: Prisma.Decimal },
  targetQuantity: number
): Prisma.Decimal {
  return line.quantityPerDesignator.mul(line.designatorCount).mul(targetQuantity);
}

/** A line is fully allocated when its entries cover the requirement and each has a source location. */
function isFullyAllocated(build: Pick<BuildForTransition, "targetQuantity" | "lines">): boolean {
  return build.lines.every((line) => {
    const required = lineRequirement(line, build.targetQuantity);
    if (required.isZero()) return true;
    if (line.allocations.length === 0) return false;
    if (line.allocations.some((a) => !a.sourceLocationId)) return false;
    const allocated = line.allocations.reduce(
      (total, a) => total.plus(a.quantity),
      new Prisma.Decimal(0)
    );
    return allocated.equals(required);
  });
}

/** Per-part required quantity across all allocation entries. */
function buildRequirements(build: Pick<BuildForTransition, "lines">): Map<string, Prisma.Decimal> {
  const byPart = new Map<string, Prisma.Decimal>();
  for (const line of build.lines) {
    for (const allocation of line.allocations) addAmount(byPart, allocation.partId, allocation.quantity);
  }
  return byPart;
}

/** Per-(part, location) required quantity across all allocation entries with a source location. */
function requirementsByPartLocation(
  build: Pick<BuildForTransition, "lines">
): Map<string, Prisma.Decimal> {
  const byKey = new Map<string, Prisma.Decimal>();
  for (const line of build.lines) {
    for (const allocation of line.allocations) {
      if (!allocation.sourceLocationId) continue;
      addAmount(byKey, partLocationKey(allocation.partId, allocation.sourceLocationId), allocation.quantity);
    }
  }
  return byKey;
}

/** Adds `amount` to the decimal kept under `key`. */
function addAmount<K>(map: Map<K, Prisma.Decimal>, key: K, amount: Prisma.Decimal | number): void {
  map.set(key, (map.get(key) ?? new Prisma.Decimal(0)).plus(amount));
}

/** An allocation entry as an action or the API sends it: the quantity in the part's unit. */
export type AllocationEntryInput = {
  partId: string;
  sourceLocationId: string | null;
  quantity: number | string;
};

type NormalizedAllocationEntry = {
  partId: string;
  sourceLocationId: string | null;
  quantity: Prisma.Decimal;
};

/**
 * Checks a line's allocation entries (#418): each quantity is a whole number of the line's
 * designator rows greater than zero (`invalid-allocation-quantity`) — so with a quantity per
 * designator of 1, a whole number — and a part that is not divisible takes no fraction, neither in
 * the quantity nor per designator (`fractional-quantity-not-allowed`); the part exists
 * (`part-not-found`) and a source location is usable.
 */
async function validateAllocationEntries(
  workspaceId: string,
  entries: AllocationEntryInput[],
  quantityPerDesignator: Prisma.Decimal
): Promise<{ entries: NormalizedAllocationEntry[] } | { error: string }> {
  const normalized: NormalizedAllocationEntry[] = [];
  for (const entry of entries) {
    let quantity: Prisma.Decimal;
    try {
      quantity = new Prisma.Decimal(entry.quantity);
    } catch {
      return { error: "invalid-allocation-quantity" };
    }
    if (!quantity.isFinite() || quantity.lessThanOrEqualTo(0)) {
      return { error: "invalid-allocation-quantity" };
    }
    if (!quantity.div(quantityPerDesignator).isInteger()) {
      return { error: "invalid-allocation-quantity" };
    }
    const part = await workspaceDb(workspaceId).part.findFirst({
      where: { id: entry.partId, workspaceId },
      select: { id: true, divisible: true }
    });
    if (!part) return { error: "part-not-found" };
    if (!part.divisible && (!quantity.isInteger() || !quantityPerDesignator.isInteger())) {
      return { error: "fractional-quantity-not-allowed" };
    }
    if (entry.sourceLocationId) {
      const error = await assertUsableLocation(workspaceId, entry.sourceLocationId);
      if (error) return { error };
    }
    normalized.push({ partId: entry.partId, sourceLocationId: entry.sourceLocationId, quantity });
  }
  return { entries: normalized };
}

/**
 * The one rule for which parts a build line takes (#599): those its BOM line matches now, so never
 * an archived part (#431). Shared by the allocation saves and {@link reassignDesignatorAssignment}.
 * A line whose BOM line no longer exists has no spec left and is not checked. Returns
 * `part-does-not-match-spec`, or null when every part fits its line; one round of queries for any
 * number of lines.
 */
async function assertPartsMatchLines(
  workspaceId: string,
  buildId: string,
  lines: { bomLineItemId: string | null; quantityPerDesignator: Prisma.Decimal; partIds: string[] }[]
): Promise<"part-does-not-match-spec" | null> {
  const filled = lines.filter((line) => line.partIds.length > 0);
  const specs = await loadLineSpecs(
    workspaceId,
    filled.flatMap(({ bomLineItemId, quantityPerDesignator }) =>
      bomLineItemId ? [{ bomLineItemId, quantityPerDesignator }] : []
    ),
    readBuildValues(workspaceId, buildId)
  );
  const checked = filled.flatMap((line) => {
    const spec = line.bomLineItemId ? specs.get(line.bomLineItemId) : undefined;
    return spec ? [{ spec, partIds: line.partIds }] : [];
  });
  const matches = await findMatchingPartsForSpecs({
    workspaceId,
    specs: checked.map(({ spec }) => spec)
  });
  const allMatch = checked.every(({ partIds }, index) => {
    const matchIds = new Set((matches[index] ?? []).map((match) => match.id));
    return partIds.every((partId) => matchIds.has(partId));
  });
  return allMatch ? null : "part-does-not-match-spec";
}

/** Allocation entries summed per part and per (part, source location). */
function sumAllocationEntries(entries: NormalizedAllocationEntry[]) {
  const perPart = new Map<string, Prisma.Decimal>();
  const perPartLocation = new Map<string, { partId: string; locationId: string; qty: Prisma.Decimal }>();
  for (const entry of entries) {
    addAmount(perPart, entry.partId, entry.quantity);
    if (entry.sourceLocationId) {
      const key = partLocationKey(entry.partId, entry.sourceLocationId);
      const existing = perPartLocation.get(key);
      perPartLocation.set(key, {
        partId: entry.partId,
        locationId: entry.sourceLocationId,
        qty: (existing?.qty ?? new Prisma.Decimal(0)).plus(entry.quantity)
      });
    }
  }
  return { perPart, perPartLocation };
}

/** The change in `allocatedQty` per part from the old entries to the new ones; zero changes left out. */
function allocationDeltas(
  perPart: Map<string, Prisma.Decimal>,
  oldPerPart: Map<string, Prisma.Decimal>
): Map<string, Prisma.Decimal> {
  const deltas = new Map<string, Prisma.Decimal>();
  for (const partId of new Set([...perPart.keys(), ...oldPerPart.keys()])) {
    const delta = (perPart.get(partId) ?? new Prisma.Decimal(0)).minus(
      oldPerPart.get(partId) ?? new Prisma.Decimal(0)
    );
    if (!delta.isZero()) deltas.set(partId, delta);
  }
  return deltas;
}

function partLocationKey(partId: string, locationId: string): string {
  return `${partId}::${locationId}`;
}

function splitPartLocationKey(key: string): { partId: string; locationId: string } {
  const index = key.indexOf("::");
  return { partId: key.slice(0, index), locationId: key.slice(index + 2) };
}

/**
 * Locks every part a build touches — its allocations' and designators' parts and its output part —
 * in one statement, in id order, right after the build's own lock (#463). Its later steps (issues,
 * releases, the output's receipt) then only take locks it already holds, so it cannot deadlock with
 * another request that changes the same parts, such as a receipt or a stock-take.
 */
async function lockBuildParts(tx: Prisma.TransactionClient, workspaceId: string, buildId: string) {
  const rows = await tx.$queryRaw<Array<{ partId: string }>>`
    SELECT a."partId" AS "partId"
    FROM "BuildDesignatorAssignment" a
    JOIN "BuildLineItem" l ON l.id = a."buildLineItemId"
    WHERE l."buildId" = ${buildId} AND a."partId" IS NOT NULL
    UNION
    SELECT al."partId"
    FROM "BuildLineAllocation" al
    JOIN "BuildLineItem" l ON l.id = al."buildLineItemId"
    WHERE l."buildId" = ${buildId}
    UNION
    SELECT ${outputPartSql}
    FROM "Build" b
    ${outputJoinsSql}
    WHERE b.id = ${buildId}
  `;
  await lockParts(tx, workspaceId, rows.map((row) => row.partId));
}

/** Refuses the write when a part about to get a fraction stopped being divisible meanwhile (#744). */
async function assertFractionsStillFit(
  tx: Prisma.TransactionClient,
  workspaceId: string,
  partIds: Iterable<string | null>
): Promise<void> {
  if (!(await lockStillDivisible(tx, workspaceId, partIds))) {
    throw new BuildActionError("fractional-quantity-not-allowed");
  }
}

async function lockParts(
  tx: Prisma.TransactionClient,
  workspaceId: string,
  partIds: Iterable<string | null>
): Promise<void> {
  await lockPartsInIdOrder(tx, workspaceId, partIds);
}

/**
 * Validate that a storage location exists in the workspace and can receive/issue stock.
 * Returns an internal error code string when unusable, otherwise null.
 */
export async function assertUsableLocation(
  workspaceId: string,
  locationId: string,
  db: Prisma.TransactionClient = workspaceDb(workspaceId)
): Promise<string | null> {
  const location = await db.storageLocation.findFirst({
    where: { id: locationId, workspaceId },
    select: { id: true, isAssignable: true, isArchived: true }
  });
  if (!location) return "location-not-found";
  if (location.isArchived) return "location-archived";
  if (!location.isAssignable) return "location-not-assignable";
  return null;
}
