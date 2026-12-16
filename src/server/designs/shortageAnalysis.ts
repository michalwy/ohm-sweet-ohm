import "server-only";

import { authorizeWorkspacePermission, hasWorkspacePermission } from "@/server/access-control/authorize";
import { prisma } from "@/server/db/prisma";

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
 *   lines (or sub-designs) competes for one pool ("net once").
 * - When a matched part is itself the output part of another Design, its own stock is netted
 *   first and the still-unmet remainder explodes into that Design's LATEST revision.
 * - Cycles (a design that transitively requires itself) are reported, never looped.
 * - Archived parts never match a line (#431), so their stock is not counted and they are never
 *   procurement candidates; a line pinned to one is flagged `pinnedPartArchived`.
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
  matchers: MatcherRow[];
}): MatchSpec {
  return {
    pinnedPartId: row.pinnedPartId,
    categoryId: row.categoryId,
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
  allocatedOnHand: number;
  /** Allocated without a source location: incoming stock. */
  allocatedIncoming: number;
  /** Hard reservation of a started build (unassembled designators): on-hand stock. */
  reserved: number;
};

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
    const build = await prisma.build.findFirst({ where: { id: buildId, workspaceId }, select: { id: true } });
    if (!build) throw new Error("build-not-found");
  }

  const revision = await prisma.designRevision.findFirst({
    where: { id: revisionId, workspaceId },
    select: { id: true, design: { select: { id: true, name: true } } }
  });
  if (!revision) throw new Error("revision-not-found");

  // Map each Design output part to its design + latest revision so matched parts that are
  // themselves assembled products can be exploded recursively.
  const designs = await prisma.design.findMany({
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

  // Shared pools, lazily seeded per part: `onHandPool` is what is available — on hand minus what
  // other builds hold of it (#420) — and `incomingPool` is on order plus in production, minus other
  // builds' allocations against incoming stock and whatever they hold beyond what is on hand.
  const onHandPool = new Map<string, number>();
  const incomingPool = new Map<string, number>();
  // Per part, per other build: how much that build holds (#420), for naming the holders.
  const heldByPart = new Map<string, Map<string, number>>();
  const buildMeta = new Map<string, BuildMeta>();
  async function ensurePool(partIds: string[]): Promise<void> {
    const missing = [...new Set(partIds)].filter((id) => !onHandPool.has(id));
    if (missing.length === 0) return;
    const [parts, holdings] = await Promise.all([
      prisma.part.findMany({
        where: { workspaceId, id: { in: missing } },
        select: { id: true, currentStock: true, reservedQty: true, inProductionQty: true, onOrderQty: true }
      }),
      loadBuildHoldings(missing)
    ]);
    const found = new Set<string>();
    for (const part of parts) {
      const own = buildId ? holdings.get(part.id)?.get(buildId) : undefined;
      let otherAllocatedOnHand = 0;
      let otherAllocatedIncoming = 0;
      for (const [holderId, holding] of holdings.get(part.id) ?? []) {
        if (holderId === buildId) continue;
        otherAllocatedOnHand += holding.allocatedOnHand;
        otherAllocatedIncoming += holding.allocatedIncoming;
        const total = holding.allocatedOnHand + holding.allocatedIncoming + holding.reserved;
        if (total > 0) {
          const byBuild = heldByPart.get(part.id) ?? new Map<string, number>();
          byBuild.set(holderId, total);
          heldByPart.set(part.id, byBuild);
        }
      }
      // `reservedQty` holds every started build's reservation; the build's own stays available.
      const onHand =
        Number(part.currentStock) - Number(part.reservedQty) + (own?.reserved ?? 0) - otherAllocatedOnHand;
      const incoming =
        Number(part.inProductionQty) + Number(part.onOrderQty) - otherAllocatedIncoming + Math.min(onHand, 0);
      onHandPool.set(part.id, Math.max(onHand, 0));
      incomingPool.set(part.id, Math.max(incoming, 0));
      found.add(part.id);
    }
    // A pinned part that no longer exists still counts as zero available.
    for (const id of missing) {
      if (!found.has(id)) {
        onHandPool.set(id, 0);
        incomingPool.set(id, 0);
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
      prisma.buildLineAllocation.groupBy({
        by: ["buildLineItemId", "partId", "sourceLocationId"],
        where: { workspaceId, partId: { in: ids }, buildLineItem: { build: { state: "ALLOCATING" } } },
        _sum: { quantity: true }
      }),
      prisma.buildDesignatorAssignment.groupBy({
        by: ["buildLineItemId", "partId"],
        where: {
          workspaceId,
          partId: { in: ids },
          assembled: false,
          buildLineItem: { build: { state: { in: ["STARTED", "IN_PROGRESS"] } } }
        },
        _count: { _all: true }
      })
    ]);
    const lineItemIds = [
      ...new Set([...allocations, ...reservations].map((row) => row.buildLineItemId))
    ];
    const lineItems =
      lineItemIds.length === 0
        ? []
        : await prisma.buildLineItem.findMany({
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
      const holding = byBuild.get(holderId) ?? { allocatedOnHand: 0, allocatedIncoming: 0, reserved: 0 };
      byBuild.set(holderId, holding);
      return holding;
    }
    for (const row of allocations) {
      const holding = holdingFor(row.partId, row.buildLineItemId);
      if (!holding) continue;
      const quantity = row._sum.quantity ?? 0;
      if (row.sourceLocationId) holding.allocatedOnHand += quantity;
      else holding.allocatedIncoming += quantity;
    }
    for (const row of reservations) {
      if (!row.partId) continue;
      const holding = holdingFor(row.partId, row.buildLineItemId);
      if (holding) holding.reserved += row._count._all;
    }
    return result;
  }

  /** The other builds holding stock of these parts, most held first. */
  function holdersOf(partIds: string[]): ShortageHolder[] {
    if (!showHolders) return [];
    const totals = new Map<string, number>();
    for (const partId of new Set(partIds)) {
      for (const [holderId, quantity] of heldByPart.get(partId) ?? []) {
        totals.set(holderId, (totals.get(holderId) ?? 0) + quantity);
      }
    }
    return [...totals.entries()]
      .map(([holderId, heldQty]) => {
        const meta = buildMeta.get(holderId)!;
        return { buildId: holderId, ...meta, heldQty };
      })
      .sort(
        (a, b) =>
          b.heldQty - a.heldQty ||
          a.designName.localeCompare(b.designName) ||
          a.revisionNumber - b.revisionNumber ||
          a.buildId.localeCompare(b.buildId)
      );
  }

  let incomingConsumed = 0;

  const lines: LineShortage[] = [];
  const procurement = new Map<string, ProcurementItem>();
  const cycles: CycleReport[] = [];

  async function explode(
    currentRevisionId: string,
    multiplier: number,
    isRoot: boolean,
    visited: Set<string>,
    visitedPath: string[]
  ): Promise<void> {
    const rows = await prisma.bomLineItem.findMany({
      where: { revisionId: currentRevisionId, workspaceId },
      orderBy: [{ sortOrder: "asc" }, { createdAt: "asc" }],
      select: {
        id: true,
        designators: true,
        quantity: true,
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
          matchers: row.matchers
        })
      )
    });
    await ensurePool(candidatesByRow.flat().map((candidate) => candidate.id));

    for (const [rowIndex, row] of rows.entries()) {
      const required = row.quantity * multiplier;
      const candidates = candidatesByRow[rowIndex] ?? [];

      // Consume shared stock across all matching parts in a deterministic order
      // (findMatchingParts returns candidates by catalogNumber asc), netting each part's
      // own stock — including a sub-design output part's stock — before any sourcing:
      // first what is on hand, then what is incoming, so incoming stock is used only for
      // what on-hand stock of every matching part cannot cover.
      function consume(from: Map<string, number>, wanted: number): number {
        let left = wanted;
        for (const candidate of candidates) {
          if (left <= 0) break;
          const stock = from.get(candidate.id) ?? 0;
          const take = Math.min(stock, left);
          if (take > 0) {
            from.set(candidate.id, stock - take);
            left -= take;
          }
        }
        return wanted - left;
      }
      const fromOnHand = consume(onHandPool, required);
      const fromIncoming = consume(incomingPool, required - fromOnHand);
      incomingConsumed += fromIncoming;
      const remaining = required - fromOnHand - fromIncoming;

      if (isRoot) {
        // Determine sourcing design for the badge before pushing line data.
        const firstCandidate = candidates[0];
        const sourcingDesign =
          remaining > 0 && firstCandidate
            ? (outputDesignByPartId.get(firstCandidate.id) ?? null)
            : null;
        lines.push({
          lineItemId: row.id,
          designators: row.designators,
          categoryName: row.category?.name ?? null,
          requiredQty: required,
          availableQty: fromOnHand,
          incomingQty: fromIncoming,
          gapQty: required - fromOnHand,
          gapAfterIncomingQty: remaining,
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

      if (remaining <= 0 || candidates.length === 0) continue;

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
        existing.shortageQty += remaining;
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
    targetQuantity,
    true,
    new Set<string>([revision.design.id]),
    [revision.design.name]
  );

  return {
    lines,
    procurement: [...procurement.values()]
      .map((item) => ({
        ...item,
        candidates: [...item.candidates].sort((a, b) =>
          a.catalogNumber.localeCompare(b.catalogNumber)
        )
      }))
      .sort((a, b) => a.catalogNumber.localeCompare(b.catalogNumber)),
    cycles,
    requiresIncoming: incomingConsumed > 0
  };
}
