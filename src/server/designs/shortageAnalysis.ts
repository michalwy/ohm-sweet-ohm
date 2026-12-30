import "server-only";

import { Prisma } from "@/generated/prisma/client";
import { authorizeWorkspacePermission, hasWorkspacePermission } from "@/server/access-control/authorize";
import { workspaceDb } from "@/server/db/prisma";
import { createStockMatching, fromStockAmount, toStockAmount, type StockTake } from "@/lib/stockMatching";

import { findMatchingPartsForSpecs, type MatchSpec } from "./matching";

/**
 * Shortage analysis explodes a Design revision's BOM against current stock for a target
 * build quantity and reports what cannot be fulfilled.
 *
 * Semantics (see docs/decisions ADR on shortage analysis):
 * - Availability of a part = what is physically on hand minus what OTHER builds hold: the hard
 *   reservations of started builds and the allocations of builds still being allocated (the
 *   owner, 2026-12-16, #420). When the analysis is run for a build (`buildId`), that build's own
 *   allocations and reservations stay available to it. Incoming stock (on order or in
 *   production) is reported separately and never counts as available (the owner, 2026-12-16,
 *   #364); other builds' allocations against incoming stock (no source location) reduce it, and
 *   so does whatever other builds hold beyond what is on hand.
 * - Each top-level line names the other builds holding stock of its matching parts, and how much
 *   each holds (only for a caller that may read builds).
 * - A BOM line's available quantity aggregates the available stock of ALL parts matching
 *   its spec. Its shortage is reported twice: now (on hand only) and after delivery (on hand
 *   plus incoming). Procurement and sub-assembly explosion use the shortage after delivery,
 *   so stock already on order is not bought again.
 * - Stock is a single shared pool consumed as the tree is walked, so a part used by several
 *   lines (or sub-designs) competes for one pool ("net once"). A line several parts fit leaves the
 *   part another line needs to that line (#735, `src/lib/stockMatching.ts`, shared with the
 *   pre-fill of a new build), so a line is short only when the matching parts together cannot
 *   cover it. A design's own lines are served before the lines of the sub-assemblies it still needs.
 * - When a matched part is itself the output part of another Design, its own stock is netted
 *   first and the still-unmet remainder explodes into that Design's LATEST revision.
 * - Cycles (a design that transitively requires itself) are reported, never looped.
 * - Archived parts never match a line (#431), so their stock is not counted and they are never
 *   procurement candidates; a line pinned to one is flagged `pinnedPartArchived`.
 * - A line needs designators × quantity per designator × the quantity built (#418), so a line of
 *   0.5 m of wire takes fractions; the arithmetic is decimal throughout and only divisible parts
 *   match a fractional line. The figures are returned as numbers.
 */

export type LineShortageMatcherFilter = {
  attributeId: string;
  type: "TEXT" | "NUMBER" | "QUANTITY" | "BOOLEAN" | "CHOICE";
  operator: "EQ" | "NEQ" | "LT" | "LTE" | "GT" | "GTE";
  /** Formatted display value as stored in BomMatcher.displayValue (e.g. "10kΩ", "SMD"). Used for QUANTITY and TEXT. */
  displayValue: string | null;
  /** Parsed decimal string from BomMatcher.numberValue. Used for NUMBER type to build filter URL params. */
  numberValue: string | null;
  /** Only set for BOOLEAN matchers. */
  booleanValue: boolean | null;
  /** Only set for CHOICE matchers. */
  choiceOptionId: string | null;
};

type BuildState = "ALLOCATING" | "STARTED" | "IN_PROGRESS" | "COMPLETED" | "CANCELLED";

/** Another build holding stock of a line's matching parts (#420). */
export type ShortageHolder = {
  buildId: string;
  designName: string;
  revisionNumber: number;
  state: BuildState;
  /** Units of the line's matching parts the build holds: allocated while allocating, reserved once started. */
  heldQty: number;
};

export type LineShortage = {
  lineItemId: string;
  designators: string;
  categoryName: string | null;
  requiredQty: number;
  /** How many of the required parts on-hand stock covers. */
  availableQty: number;
  /** How many more incoming stock (on order or in production) covers once it arrives. */
  incomingQty: number;
  /** Shortage now: required − available (on hand only). */
  gapQty: number;
  /** Shortage after delivery: required − available − incoming. */
  gapAfterIncomingQty: number;
  matchCount: number;
  /** Design name when the shortage remainder is resolved by building this sub-assembly, else null. */
  sourcingDesignName: string | null;
  /** Design id when the shortage remainder is resolved by building this sub-assembly, else null. */
  sourcingDesignId: string | null;
  /** Latest revision id of the sourcing design, or null if the design has no revision yet. */
  sourcingLatestRevisionId: string | null;
  /** Pinned part id, if this line is pinned to a specific part. Used to navigate to that part's detail directly. */
  pinnedPartId: string | null;
  /** True when the pinned part is archived: archived parts never match, so the line matches nothing (#431). */
  pinnedPartArchived: boolean;
  /** Category id for building a categoryId filter URL param. Null if the line has no category scope. */
  categoryId: string | null;
  /** Serialized matcher data for building attr_<id>=<value> filter URL params. */
  matchers: LineShortageMatcherFilter[];
  /**
   * Other builds holding stock of the line's matching parts, most held first (#420). Empty when
   * none does, or when the caller may not read builds.
   */
  heldByOtherBuilds: ShortageHolder[];
};

export type ProcurementCandidate = {
  partId: string;
  catalogNumber: string;
  manufacturerName: string;
};

export type ProcurementItem = {
  partId: string;
  catalogNumber: string;
  manufacturerName: string;
  shortageQty: number;
  /**
   * Other leaf (purchasable) parts that also matched the spec(s) sourcing this shortage,
   * unioned across every BOM line/recursion that contributed to it. Sub-assembly output
   * parts are excluded — substitution is offered only among parts that can actually be
   * bought, not built. Always includes `partId` itself. Used only for shopping-list
   * substitution at read time; never affects `partId`/`shortageQty` above.
   */
  candidates: ProcurementCandidate[];
};

export type CycleReport = {
  /** Design names forming the cycle, in traversal order, ending with the repeated design. */
  path: string[];
};

export type ShortageAnalysis = {
  lines: LineShortage[];
  procurement: ProcurementItem[];
  cycles: CycleReport[];
  /** True when all lines are covered but at least one relies on incoming stock (on order or in production, not yet on hand). */
  requiresIncoming: boolean;
};

type OutputDesign = {
  designId: string;
  designName: string;
  latestRevisionId: string | null;
};

type MatcherRow = {
  attributeId: string;
  operator: MatchSpec["matchers"][number]["operator"];
  textValue: string | null;
  numberValue: { toString(): string } | null;
  quantityBaseValue: { toString(): string } | null;
  booleanValue: boolean | null;
  choiceOptionId: string | null;
  displayValue: string | null;
  attribute: { type: MatchSpec["matchers"][number]["type"] };
};

function toMatchSpec(row: {
  pinnedPartId: string | null;
  categoryId: string | null;
  quantityPerDesignator: Prisma.Decimal;
  matchers: MatcherRow[];
}): MatchSpec {
  return {
    pinnedPartId: row.pinnedPartId,
    categoryId: row.categoryId,
    requiresDivisible: !row.quantityPerDesignator.isInteger(),
    matchers: row.matchers.map((matcher) => ({
      attributeId: matcher.attributeId,
      type: matcher.attribute.type,
      operator: matcher.operator,
      textValue: matcher.textValue,
      numberValue: matcher.numberValue?.toString() ?? null,
      quantityBaseValue: matcher.quantityBaseValue?.toString() ?? null,
      booleanValue: matcher.booleanValue,
      choiceOptionId: matcher.choiceOptionId
    }))
  };
}

type BuildHolding = {
  /** Allocated from a source location: on-hand stock. */
  allocatedOnHand: Prisma.Decimal;
  /** Allocated without a source location: incoming stock. */
  allocatedIncoming: Prisma.Decimal;
  /** Hard reservation of a started build (unassembled designators): on-hand stock. */
  reserved: Prisma.Decimal;
};

const ZERO = new Prisma.Decimal(0);

type BuildMeta = { designName: string; revisionNumber: number; state: BuildState };

const holdingStates: BuildState[] = ["ALLOCATING", "STARTED", "IN_PROGRESS"];

export async function analyzeShortage({
  userId,
  workspaceId,
  revisionId,
  targetQuantity,
  buildId,
  canReadBuilds
}: {
  userId: string;
  workspaceId: string;
  revisionId: string;
  targetQuantity: number;
  /**
   * The build the analysis is for, when it exists already: its own allocations and reservations
   * stay available to it. Without one, every build's holdings count as another build's (#420).
   */
  buildId?: string;
  /**
   * Whether the caller may see which builds hold stock. The API adapters pass the request
   * actor's `builds:read`; left out, the user's own permission decides.
   */
  canReadBuilds?: boolean;
}): Promise<ShortageAnalysis> {
  await authorizeWorkspacePermission({ userId, workspaceId, permission: "designs:read" });

  if (!Number.isInteger(targetQuantity) || targetQuantity < 1) {
    throw new Error("invalid-target-quantity");
  }

  const showHolders =
    canReadBuilds ?? (await hasWorkspacePermission({ userId, workspaceId, permission: "builds:read" }));

  if (buildId !== undefined) {
    if (!showHolders) throw new Error("workspace-permission-denied");
    const build = await workspaceDb(workspaceId).build.findFirst({ where: { id: buildId, workspaceId }, select: { id: true } });
    if (!build) throw new Error("build-not-found");
  }

  const revision = await workspaceDb(workspaceId).designRevision.findFirst({
    where: { id: revisionId, workspaceId },
    select: { id: true, design: { select: { id: true, name: true } } }
  });
  if (!revision) throw new Error("revision-not-found");

  // Map each Design output part to its design + latest revision so matched parts that are
  // themselves assembled products can be exploded recursively.
  const designs = await workspaceDb(workspaceId).design.findMany({
    where: { workspaceId },
    select: {
      id: true,
      name: true,
      outputPartId: true,
      revisions: {
        orderBy: { revisionNumber: "desc" },
        take: 1,
        select: { id: true }
      }
    }
  });
  const outputDesignByPartId = new Map<string, OutputDesign>();
  for (const design of designs) {
    outputDesignByPartId.set(design.outputPartId, {
      designId: design.id,
      designName: design.name,
      latestRevisionId: design.revisions[0]?.id ?? null
    });
  }

  // One shared pool, lazily seeded per part: on hand is what is available — on hand minus what
  // other builds hold of it (#420) — and incoming is on order plus in production, minus other
  // builds' allocations against incoming stock and whatever they hold beyond what is on hand.
  const pool = createStockMatching();
  const pooledPartIds = new Set<string>();
  // Per part, per other build: how much that build holds (#420), for naming the holders.
  const heldByPart = new Map<string, Map<string, Prisma.Decimal>>();
  const buildMeta = new Map<string, BuildMeta>();
  async function ensurePool(partIds: string[]): Promise<void> {
    const missing = [...new Set(partIds)].filter((id) => !pooledPartIds.has(id));
    if (missing.length === 0) return;
    missing.forEach((id) => pooledPartIds.add(id));
    const [parts, holdings] = await Promise.all([
      workspaceDb(workspaceId).part.findMany({
        where: { workspaceId, id: { in: missing } },
        select: { id: true, currentStock: true, reservedQty: true, inProductionQty: true, onOrderQty: true }
      }),
      loadBuildHoldings(missing)
    ]);
    // A pinned part that no longer exists gets no stock, so it counts as zero available.
    for (const part of parts) {
      const own = buildId ? holdings.get(part.id)?.get(buildId) : undefined;
      let otherAllocatedOnHand = ZERO;
      let otherAllocatedIncoming = ZERO;
      for (const [holderId, holding] of holdings.get(part.id) ?? []) {
        if (holderId === buildId) continue;
        otherAllocatedOnHand = otherAllocatedOnHand.plus(holding.allocatedOnHand);
        otherAllocatedIncoming = otherAllocatedIncoming.plus(holding.allocatedIncoming);
        const total = holding.allocatedOnHand.plus(holding.allocatedIncoming).plus(holding.reserved);
        if (total.greaterThan(0)) {
          const byBuild = heldByPart.get(part.id) ?? new Map<string, Prisma.Decimal>();
          byBuild.set(holderId, total);
          heldByPart.set(part.id, byBuild);
        }
      }
      // `reservedQty` holds every started build's reservation; the build's own stays available.
      const onHand = part.currentStock
        .minus(part.reservedQty)
        .plus(own?.reserved ?? ZERO)
        .minus(otherAllocatedOnHand);
      const incoming = part.inProductionQty
        .plus(part.onOrderQty)
        .minus(otherAllocatedIncoming)
        .plus(Prisma.Decimal.min(onHand, 0));
      for (const [amount, isIncoming] of [
        [onHand, false],
        [incoming, true]
      ] as const) {
        pool.addSource({
          partId: part.id,
          sourceLocationId: null,
          incoming: isIncoming,
          amount: toStockAmount(amount.toFixed())
        });
      }
    }
  }

  /**
   * What each build holds of each part, in a fixed number of queries: allocations of builds still
   * being allocated (split by whether they draw on a location or on incoming stock) and the
   * unassembled designators of started builds.
   */
  async function loadBuildHoldings(ids: string[]): Promise<Map<string, Map<string, BuildHolding>>> {
    const [allocations, reservations] = await Promise.all([
      workspaceDb(workspaceId).buildLineAllocation.groupBy({
        by: ["buildLineItemId", "partId", "sourceLocationId"],
        where: { workspaceId, partId: { in: ids }, buildLineItem: { build: { state: "ALLOCATING" } } },
        _sum: { quantity: true }
      }),
      workspaceDb(workspaceId).buildDesignatorAssignment.groupBy({
        by: ["buildLineItemId", "partId"],
        where: {
          workspaceId,
          partId: { in: ids },
          assembled: false,
          buildLineItem: { build: { state: { in: ["STARTED", "IN_PROGRESS"] } } }
        },
        _sum: { quantity: true }
      })
    ]);
    const lineItemIds = [
      ...new Set([...allocations, ...reservations].map((row) => row.buildLineItemId))
    ];
    const lineItems =
      lineItemIds.length === 0
        ? []
        : await workspaceDb(workspaceId).buildLineItem.findMany({
            where: { workspaceId, id: { in: lineItemIds }, build: { state: { in: holdingStates } } },
            select: {
              id: true,
              build: {
                select: {
                  id: true,
                  state: true,
                  designRevision: { select: { revisionNumber: true, design: { select: { name: true } } } }
                }
              }
            }
          });
    const buildIdByLineItem = new Map<string, string>();
    for (const lineItem of lineItems) {
      buildIdByLineItem.set(lineItem.id, lineItem.build.id);
      buildMeta.set(lineItem.build.id, {
        designName: lineItem.build.designRevision.design.name,
        revisionNumber: lineItem.build.designRevision.revisionNumber,
        state: lineItem.build.state
      });
    }

    const result = new Map<string, Map<string, BuildHolding>>();
    function holdingFor(partId: string, lineItemId: string): BuildHolding | null {
      const holderId = buildIdByLineItem.get(lineItemId);
      if (!holderId) return null;
      const byBuild = result.get(partId) ?? new Map<string, BuildHolding>();
      result.set(partId, byBuild);
      const holding = byBuild.get(holderId) ?? {
        allocatedOnHand: ZERO,
        allocatedIncoming: ZERO,
        reserved: ZERO
      };
      byBuild.set(holderId, holding);
      return holding;
    }
    for (const row of allocations) {
      const holding = holdingFor(row.partId, row.buildLineItemId);
      if (!holding) continue;
      const quantity = row._sum.quantity ?? ZERO;
      if (row.sourceLocationId) holding.allocatedOnHand = holding.allocatedOnHand.plus(quantity);
      else holding.allocatedIncoming = holding.allocatedIncoming.plus(quantity);
    }
    for (const row of reservations) {
      if (!row.partId) continue;
      const holding = holdingFor(row.partId, row.buildLineItemId);
      if (holding) holding.reserved = holding.reserved.plus(row._sum.quantity ?? ZERO);
    }
    return result;
  }

  /** The other builds holding stock of these parts, most held first. */
  function holdersOf(partIds: string[]): ShortageHolder[] {
    if (!showHolders) return [];
    const totals = new Map<string, Prisma.Decimal>();
    for (const partId of new Set(partIds)) {
      for (const [holderId, quantity] of heldByPart.get(partId) ?? []) {
        totals.set(holderId, (totals.get(holderId) ?? ZERO).plus(quantity));
      }
    }
    return [...totals.entries()]
      .map(([holderId, heldQty]) => {
        const meta = buildMeta.get(holderId)!;
        return { buildId: holderId, ...meta, heldQty: heldQty.toNumber() };
      })
      .sort(
        (a, b) =>
          b.heldQty - a.heldQty ||
          a.designName.localeCompare(b.designName) ||
          a.revisionNumber - b.revisionNumber ||
          a.buildId.localeCompare(b.buildId)
      );
  }

  /** What every line of the whole tree holds, read at the end: did any of it rely on incoming stock? */
  const served: (() => StockTake[])[] = [];

  function sumTakes(takes: StockTake[], incoming: boolean): Prisma.Decimal {
    return takes
      .filter((take) => take.incoming === incoming)
      .reduce((total, take) => total.plus(fromStockAmount(take.amount)), ZERO);
  }

  const lines: LineShortage[] = [];
  // Shortage quantities are summed as decimals and returned as numbers at the end.
  const procurement = new Map<string, Omit<ProcurementItem, "shortageQty"> & { shortageQty: Prisma.Decimal }>();
  const cycles: CycleReport[] = [];

  async function explode(
    currentRevisionId: string,
    multiplier: Prisma.Decimal,
    isRoot: boolean,
    visited: Set<string>,
    visitedPath: string[]
  ): Promise<void> {
    const rows = await workspaceDb(workspaceId).bomLineItem.findMany({
      where: { revisionId: currentRevisionId, workspaceId },
      orderBy: [{ sortOrder: "asc" }, { createdAt: "asc" }],
      select: {
        id: true,
        designators: true,
        quantity: true,
        quantityPerDesignator: true,
        pinnedPartId: true,
        pinnedPart: { select: { isArchived: true } },
        category: { select: { id: true, name: true } },
        matchers: {
          select: {
            attributeId: true,
            operator: true,
            textValue: true,
            numberValue: true,
            quantityBaseValue: true,
            booleanValue: true,
            choiceOptionId: true,
            displayValue: true,
            attribute: { select: { type: true } }
          }
        }
      }
    });

    // Every line's candidates and their stock, in a fixed number of queries per revision (#380).
    const candidatesByRow = await findMatchingPartsForSpecs({
      workspaceId,
      specs: rows.map((row) =>
        toMatchSpec({
          pinnedPartId: row.pinnedPartId,
          categoryId: row.category?.id ?? null,
          quantityPerDesignator: row.quantityPerDesignator,
          matchers: row.matchers
        })
      )
    });
    await ensurePool(candidatesByRow.flat().map((candidate) => candidate.id));

    // Every line takes from all its matching parts, a sub-design's output part among them, in the
    // order findMatchingParts returns (catalog number): first what is on hand, then what is
    // incoming. All lines of the revision come before the sub-assemblies they are short of.
    const servedRows = rows.map((row, rowIndex) => {
      const required = row.quantityPerDesignator.mul(row.quantity).mul(multiplier);
      const candidates = candidatesByRow[rowIndex] ?? [];
      const takes = pool.serve({
        required: toStockAmount(required.toFixed()),
        partIds: candidates.map((candidate) => candidate.id)
      });
      served.push(takes);
      return { row, required, candidates, takes };
    });
    // Read before any sub-assembly takes stock, so a line shows what a build of this revision gets.
    const coveredRows = servedRows.map(({ takes, ...rest }) => ({
      ...rest,
      fromOnHand: sumTakes(takes(), false),
      fromIncoming: sumTakes(takes(), true)
    }));

    for (const { row, required, candidates, fromOnHand, fromIncoming } of coveredRows) {
      const remaining = required.minus(fromOnHand).minus(fromIncoming);

      if (isRoot) {
        // Determine sourcing design for the badge before pushing line data.
        const firstCandidate = candidates[0];
        const sourcingDesign =
          remaining.greaterThan(0) && firstCandidate
            ? (outputDesignByPartId.get(firstCandidate.id) ?? null)
            : null;
        lines.push({
          lineItemId: row.id,
          designators: row.designators,
          categoryName: row.category?.name ?? null,
          requiredQty: required.toNumber(),
          availableQty: fromOnHand.toNumber(),
          incomingQty: fromIncoming.toNumber(),
          gapQty: required.minus(fromOnHand).toNumber(),
          gapAfterIncomingQty: remaining.toNumber(),
          matchCount: candidates.length,
          sourcingDesignName: sourcingDesign?.designName ?? null,
          sourcingDesignId: sourcingDesign?.designId ?? null,
          sourcingLatestRevisionId: sourcingDesign?.latestRevisionId ?? null,
          pinnedPartId: row.pinnedPartId,
          pinnedPartArchived: row.pinnedPart?.isArchived ?? false,
          categoryId: row.category?.id ?? null,
          matchers: row.matchers.map((m) => ({
            attributeId: m.attributeId,
            type: m.attribute.type as LineShortageMatcherFilter["type"],
            operator: m.operator as LineShortageMatcherFilter["operator"],
            displayValue: m.displayValue ?? null,
            numberValue: m.numberValue?.toString() ?? null,
            booleanValue: m.booleanValue ?? null,
            choiceOptionId: m.choiceOptionId ?? null
          })),
          heldByOtherBuilds: holdersOf(candidates.map((candidate) => candidate.id))
        });
      }

      if (remaining.lessThanOrEqualTo(0) || candidates.length === 0) continue;

      // Source the still-unmet remainder from the first candidate deterministically: build it
      // when it is a sub-design output part, otherwise treat it as a leaf part to purchase.
      const sourcing = candidates[0];
      const sourcingDesign = outputDesignByPartId.get(sourcing.id);

      if (sourcingDesign) {
        if (visited.has(sourcingDesign.designId)) {
          cycles.push({ path: [...visitedPath, sourcingDesign.designName] });
          continue;
        }
        if (!sourcingDesign.latestRevisionId) {
          // Design has no revision yet: nothing to explode, cannot resolve further.
          continue;
        }
        await explode(
          sourcingDesign.latestRevisionId,
          remaining,
          false,
          new Set(visited).add(sourcingDesign.designId),
          [...visitedPath, sourcingDesign.designName]
        );
        continue;
      }

      const leafCandidates: ProcurementCandidate[] = candidates
        .filter((candidate) => !outputDesignByPartId.has(candidate.id))
        .map((candidate) => ({
          partId: candidate.id,
          catalogNumber: candidate.catalogNumber,
          manufacturerName: candidate.manufacturerName
        }));

      const existing = procurement.get(sourcing.id);
      if (existing) {
        existing.shortageQty = existing.shortageQty.plus(remaining);
        for (const candidate of leafCandidates) {
          if (!existing.candidates.some((c) => c.partId === candidate.partId)) {
            existing.candidates.push(candidate);
          }
        }
      } else {
        procurement.set(sourcing.id, {
          partId: sourcing.id,
          catalogNumber: sourcing.catalogNumber,
          manufacturerName: sourcing.manufacturerName,
          shortageQty: remaining,
          candidates: leafCandidates
        });
      }
    }
  }

  await explode(
    revision.id,
    new Prisma.Decimal(targetQuantity),
    true,
    new Set<string>([revision.design.id]),
    [revision.design.name]
  );

  return {
    lines,
    procurement: [...procurement.values()]
      .map((item) => ({
        ...item,
        shortageQty: item.shortageQty.toNumber(),
        candidates: [...item.candidates].sort((a, b) =>
          a.catalogNumber.localeCompare(b.catalogNumber)
        )
      }))
      .sort((a, b) => a.catalogNumber.localeCompare(b.catalogNumber)),
    cycles,
    requiresIncoming: served.some((takes) => takes().some((take) => take.incoming))
  };
}
