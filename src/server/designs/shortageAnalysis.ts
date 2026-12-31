import "server-only";

import { createHash } from "node:crypto";

import { Prisma } from "@/generated/prisma/client";
import { authorizeWorkspacePermission, hasWorkspacePermission } from "@/server/access-control/authorize";
import { workspaceDb } from "@/server/db/prisma";
import { createStockMatching, fromStockAmount, toStockAmount, type StockTake } from "@/lib/stockMatching";
import {
  designParameterOrder,
  designParameterSelect,
  formulaValues,
  resolveParameterValues,
  type GivenParameterValues,
  type ParameterValue,
  type ParameterValues
} from "@/server/designs/designParameters";
import { describeValues, valuesByOutputPart, variantValuesSelect } from "@/server/designs/designVariants";
import { getLineQuantity, lineQuantitySelect } from "@/server/designs/lineQuantities";
import { matcherParameterSelect, withParameterValues } from "@/server/designs/parameterMatchers";
import { buildOutputSelect, getOutputPartId, makesPart } from "@/server/builds/buildOutput";
import { getShownValue, shownValueSelect } from "@/server/parts/attributeValues";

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
 * - A build still being allocated counts as producing already (the owner, 2026-12-30, #749): its
 *   parts are held for it, so without its output they would be bought twice. A line counts on it
 *   only for what on-hand and other incoming stock cannot cover, and what a build counted on is
 *   itself short of is bought too: it cannot start, so produces nothing, until it has all its parts.
 *   A build never counts its own output for itself.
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
 * - What to buy is added up per part only where the same parts can substitute for all of it (the
 *   owner, 2026-12-30, #750), so every candidate of a procurement item fits its whole quantity and
 *   a part can be listed more than once.
 * - Cycles (a design that transitively requires itself) are reported, never looped.
 * - Archived parts never match a line (#431), so their stock is not counted and they are never
 *   procurement candidates; a line pinned to one is flagged `pinnedPartArchived`.
 * - A line needs designators × quantity per designator × the quantity built (#418), so a line of
 *   0.5 m of wire takes fractions; the arithmetic is decimal throughout and only divisible parts
 *   match a fractional line. The figures are returned as numbers.
 * - A quantity that is a formula (#826, ADR 0055) is worked out for the values the analysis is given,
 *   each design's own: the ones left out, and all of a sub-assembly's, are the defaults. A line that
 *   comes to 0 is not there for them, so it is in no part of the answer. A matcher that compares with a
 *   parameter (#829) takes the same values.
 */

export type LineShortageMatcherFilter = {
  attributeId: string;
  /** For the app only, as `LineShortage.pinnedPartCatalogNumber`: the API and MCP answers leave it out (#863). */
  attributeName: string;
  type: "TEXT" | "NUMBER" | "QUANTITY" | "BOOLEAN" | "CHOICE";
  operator: "EQ" | "NEQ" | "LT" | "LTE" | "GT" | "GTE";
  /** The compared value as it is shown (e.g. "10kΩ", "SMD"). Used for QUANTITY and TEXT. */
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
  /** How many more incoming stock (on order or from another build, #749) covers once it arrives. */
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
  /** The values that sub-assembly is needed with, `SYMBOL=value` (#827). */
  sourcingParameterValues: string[];
  /** Pinned part id, if this line is pinned to a specific part. Used to navigate to that part's detail directly. */
  pinnedPartId: string | null;
  /** What the app names the line by. Not in the schema of the API and MCP answers, so it is not in them (#863). */
  pinnedPartCatalogNumber: string | null;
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
  /**
   * Identifies the item within the analysis: one part has an item per set of candidates (#750).
   * Derived from the candidates, so the same item keeps its id when the analysis runs again.
   */
  id: string;
  partId: string;
  catalogNumber: string;
  manufacturerName: string;
  shortageQty: number;
  /**
   * The leaf (purchasable) parts that fit every BOM line behind this shortage, sub-assemblies'
   * lines included, so each of them can stand in for the whole `shortageQty` (#750). Sub-assembly
   * output parts are excluded — substitution is offered only among parts that can actually be
   * bought, not built. Always includes `partId` itself.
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
  /** True when all lines are covered but at least one relies on incoming stock (on order or from another build, not yet on hand). */
  requiresIncoming: boolean;
};

type OutputDesign = {
  designId: string;
  designName: string;
  latestRevisionId: string | null;
  /** What this part of the design is made with: its variant's values (#827). */
  values: Map<string, ParameterValue>;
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

function procurementItemId(partId: string, candidates: ProcurementCandidate[]): string {
  const candidateIds = candidates.map((candidate) => candidate.partId).sort();
  return createHash("sha256").update([partId, ...candidateIds].join(" ")).digest("hex").slice(0, 16);
}

type BuildHolding = {
  /** Allocated from a source location: on-hand stock. */
  allocatedOnHand: Prisma.Decimal;
  /** Allocated without a source location: incoming stock. */
  allocatedIncoming: Prisma.Decimal;
  /** Hard reservation of a started build (unassembled designators): on-hand stock. */
  reserved: Prisma.Decimal;
};

/** A build still being allocated and what its lines need, less what is allocated to them (#749). */
type PlannedBuild = {
  buildId: string;
  designId: string;
  designName: string;
  partId: string;
  targetQuantity: number;
  lines: {
    sourceBomLineItemId: string | null;
    perDesignator: Prisma.Decimal;
    unallocated: Prisma.Decimal;
    allocations: { partId: string; quantity: Prisma.Decimal }[];
  }[];
};

/** Where a line takes its stock from first (`StockSource.tier`): on hand, then incoming, then these. */
const TIER_PLANNED = 2;
const TIER_PLANNED_SHORT = 3;

const isShortOfParts = (build: PlannedBuild) => build.lines.some((line) => line.unallocated.greaterThan(0));

const ZERO = new Prisma.Decimal(0);

type BuildMeta = { designName: string; revisionNumber: number; state: BuildState };

/** Builds under way: they hold parts (#420) and will produce their output (#749). */
const activeStates: BuildState[] = ["ALLOCATING", "STARTED", "IN_PROGRESS"];

const bomLineSelect = {
  id: true,
  designators: true,
  quantity: true,
  ...lineQuantitySelect,
  pinnedPartId: true,
  pinnedPart: { select: { catalogNumber: true, isArchived: true, divisible: true } },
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
      ...shownValueSelect,
      ...matcherParameterSelect,
      attribute: { select: { name: true, type: true } }
    }
  }
} satisfies Prisma.BomLineItemSelect;

type BomLineRow = Prisma.BomLineItemGetPayload<{ select: typeof bomLineSelect }>;

/** A line, matched for the values it is needed with, and how much of its parts it needs. */
type LineNeed = {
  row: BomLineRow;
  /** What each designator takes, for the values the line is needed with. */
  perDesignator: Prisma.Decimal;
  required: Prisma.Decimal;
};

/** A line and what the pool gave it. */
type ServedLine = LineNeed & {
  candidates: Awaited<ReturnType<typeof findMatchingPartsForSpecs>>[number];
  fromOnHand: Prisma.Decimal;
  fromIncoming: Prisma.Decimal;
  remaining: Prisma.Decimal;
};

export async function analyzeShortage({
  userId,
  workspaceId,
  revisionId,
  targetQuantity,
  parameterValues,
  buildId,
  canReadBuilds
}: {
  userId: string;
  workspaceId: string;
  revisionId: string;
  targetQuantity: number;
  /** Values of the design's parameters (#826); for those left out the build's own, else the defaults. */
  parameterValues?: GivenParameterValues;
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

  let builtPartId: string | undefined;
  if (buildId !== undefined) {
    if (!showHolders) throw new Error("workspace-permission-denied");
    const build = await workspaceDb(workspaceId).build.findFirst({ where: { id: buildId, workspaceId }, select: buildOutputSelect });
    if (!build) throw new Error("build-not-found");
    builtPartId = getOutputPartId(build);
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
      },
      parameters: { orderBy: [...designParameterOrder], select: designParameterSelect },
      variants: { select: { outputPartId: true, ...variantValuesSelect } }
    }
  });
  const values = resolveParameterValues(
    designs.find(({ id }) => id === revision.design.id)?.parameters ?? [],
    parameterValues
  );
  // By output part: what is pinned or matched says which variant is meant, and so what it is made with.
  const outputDesignByPartId = new Map<string, OutputDesign>();
  for (const design of designs) {
    for (const [partId, partValues] of valuesByOutputPart(design)) {
      outputDesignByPartId.set(partId, {
        designId: design.id,
        designName: design.name,
        latestRevisionId: design.revisions[0]?.id ?? null,
        values: partValues
      });
    }
  }

  const built = builtPartId === undefined ? undefined : outputDesignByPartId.get(builtPartId);
  if (built?.designId === revision.design.id) {
    for (const [symbol, value] of built.values) if (parameterValues?.[symbol] === undefined) values.set(symbol, value);
  }

  // One shared pool, lazily seeded per part: on hand is what is available — on hand minus what
  // other builds hold of it (#420) — and incoming is on order plus what other builds will still
  // produce (#749), minus other builds' allocations against incoming stock and whatever they hold
  // beyond what is on hand.
  const pool = createStockMatching();
  const pooledPartIds = new Set<string>();
  // Per part, per other build: how much that build holds (#420), for naming the holders.
  const heldByPart = new Map<string, Map<string, Prisma.Decimal>>();
  const buildMeta = new Map<string, BuildMeta>();
  const plannedBuilds = new Map<string, PlannedBuild>();
  // Per part, what other builds hold beyond everything on hand and incoming: held on paper only.
  const heldBeyondStock = new Map<string, Prisma.Decimal>();
  async function ensurePool(partIds: string[]): Promise<void> {
    const missing = [...new Set(partIds)].filter((id) => !pooledPartIds.has(id));
    if (missing.length === 0) return;
    missing.forEach((id) => pooledPartIds.add(id));
    const [parts, holdings, outputs] = await Promise.all([
      workspaceDb(workspaceId).part.findMany({
        where: { workspaceId, id: { in: missing } },
        select: { id: true, currentStock: true, reservedQty: true, onOrderQty: true }
      }),
      loadBuildHoldings(missing),
      loadBuildOutputs(missing)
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
      const incoming = part.onOrderQty
        .plus(outputs.inProduction.get(part.id) ?? 0)
        .minus(otherAllocatedIncoming)
        .plus(Prisma.Decimal.min(onHand, 0));
      const source = { partId: part.id, sourceLocationId: null };
      pool.addSource({ ...source, incoming: false, amount: toStockAmount(onHand.toFixed()) });
      pool.addSource({ ...source, incoming: true, amount: toStockAmount(incoming.toFixed()) });

      // What the others hold beyond that comes off what is planned; the rest does not exist at all.
      let beyond = Prisma.Decimal.max(incoming.negated(), 0);
      const planned = outputs.planned.filter((build) => build.partId === part.id);
      for (const [tier, builds] of [
        [TIER_PLANNED, planned.filter((build) => !isShortOfParts(build))],
        [TIER_PLANNED_SHORT, planned.filter(isShortOfParts)]
      ] as const) {
        for (const build of builds) {
          const claimed = Prisma.Decimal.min(beyond, build.targetQuantity);
          beyond = beyond.minus(claimed);
          plannedBuilds.set(build.buildId, build);
          pool.addSource({
            ...source,
            incoming: true,
            tier,
            buildId: build.buildId,
            amount: toStockAmount(claimed.negated().plus(build.targetQuantity).toFixed())
          });
        }
      }
      heldBeyondStock.set(part.id, beyond);
    }
  }

  /**
   * What the other builds will still produce of each part: the units not received yet of started ones
   * (`Part.inProductionQty`), and each build being allocated with its whole target (#749). Both come
   * from one read of the builds, so a build that starts meanwhile is counted once.
   */
  async function loadBuildOutputs(
    ids: string[]
  ): Promise<{ inProduction: Map<string, number>; planned: PlannedBuild[] }> {
    const builds = await workspaceDb(workspaceId).build.findMany({
      where: {
        workspaceId,
        ...(buildId ? { id: { not: buildId } } : {}),
        state: { in: activeStates },
        ...makesPart(ids)
      },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
      select: {
        id: true,
        state: true,
        targetQuantity: true,
        _count: { select: { unitReceipts: true } },
        variant: { select: { outputPartId: true } },
        designRevision: { select: { design: { select: { id: true, name: true, outputPartId: true } } } }
      }
    });
    const allocating = builds.filter((build) => build.state === "ALLOCATING");
    const lineItems =
      allocating.length === 0
        ? []
        : await workspaceDb(workspaceId).buildLineItem.findMany({
            where: { workspaceId, buildId: { in: allocating.map((build) => build.id) } },
            orderBy: [{ createdAt: "asc" }, { id: "asc" }],
            select: {
              buildId: true,
              sourceBomLineItemId: true,
              designatorCount: true,
              quantityPerDesignator: true,
              allocations: { select: { partId: true, quantity: true } }
            }
          });

    const inProduction = new Map<string, number>();
    for (const build of builds) {
      if (build.state === "ALLOCATING") continue;
      const partId = getOutputPartId(build);
      const open = build.targetQuantity - build._count.unitReceipts;
      inProduction.set(partId, (inProduction.get(partId) ?? 0) + open);
    }
    const planned = allocating.map((build) => ({
      buildId: build.id,
      designId: build.designRevision.design.id,
      designName: build.designRevision.design.name,
      partId: getOutputPartId(build),
      targetQuantity: build.targetQuantity,
      lines: lineItems
        .filter((line) => line.buildId === build.id)
        .map((line) => ({
          sourceBomLineItemId: line.sourceBomLineItemId,
          perDesignator: line.quantityPerDesignator,
          allocations: line.allocations,
          unallocated: Prisma.Decimal.max(
            line.allocations.reduce(
              (missing, allocation) => missing.minus(allocation.quantity),
              line.quantityPerDesignator.mul(line.designatorCount).mul(build.targetQuantity)
            ),
            0
          )
        }))
    }));
    return { inProduction, planned };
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
            where: { workspaceId, id: { in: lineItemIds }, build: { state: { in: activeStates } } },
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
  // By part and its candidates (`ProcurementItem.id`). Shortage quantities are summed as decimals and returned as numbers at the end.
  const procurement = new Map<string, Omit<ProcurementItem, "shortageQty"> & { shortageQty: Prisma.Decimal }>();
  const cycles: CycleReport[] = [];

  /**
   * Serves one design's lines from the pool. Every line takes from all its matching parts, a
   * sub-design's output part among them, in the order findMatchingParts returns (catalog number):
   * first what is on hand, then what is incoming.
   */
  async function serveLines(rows: LineNeed[]): Promise<ServedLine[]> {
    // Every line's candidates and their stock, in a fixed number of queries per design (#380).
    const candidatesByRow = await findMatchingPartsForSpecs({
      workspaceId,
      specs: rows.map(({ row, perDesignator }) =>
        toMatchSpec({
          pinnedPartId: row.pinnedPartId,
          categoryId: row.category?.id ?? null,
          quantityPerDesignator: perDesignator,
          matchers: row.matchers
        })
      )
    });
    await ensurePool(candidatesByRow.flat().map((candidate) => candidate.id));

    const servedRows = rows.map((need, rowIndex) => {
      const candidates = candidatesByRow[rowIndex] ?? [];
      const takes = pool.serve({
        required: toStockAmount(need.required.toFixed()),
        partIds: candidates.map((candidate) => candidate.id)
      });
      served.push(takes);
      return { ...need, candidates, takes };
    });
    // Read before any sub-assembly takes stock, so a line shows what a build of this revision gets.
    return servedRows.map(({ takes, ...line }) => {
      const fromOnHand = sumTakes(takes(), false);
      const fromIncoming = sumTakes(takes(), true);
      return { ...line, fromOnHand, fromIncoming, remaining: line.required.minus(fromOnHand).minus(fromIncoming) };
    });
  }

  /** Explodes a revision for `multiplier` units made with these values: its own lines first, then what they are short of. */
  async function explode(
    currentRevisionId: string,
    multiplier: Prisma.Decimal,
    values: ParameterValues,
    isRoot: boolean,
    visited: Set<string>,
    visitedPath: string[]
  ): Promise<void> {
    const rows = await workspaceDb(workspaceId).bomLineItem.findMany({
      where: { revisionId: currentRevisionId, workspaceId },
      orderBy: [{ sortOrder: "asc" }, { createdAt: "asc" }],
      select: bomLineSelect
    });
    const servedLines = await serveLines(
      rows.flatMap((row) => {
        const perDesignator = getLineQuantity(row, formulaValues(values));
        if (perDesignator === null) return [];
        const matchers = withParameterValues(row.matchers, values);
        return [{ row: { ...row, matchers }, perDesignator, required: perDesignator.mul(row.quantity).mul(multiplier) }];
      })
    );

    if (isRoot) {
      for (const { row, required, candidates, fromOnHand, fromIncoming, remaining } of servedLines) {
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
          sourcingParameterValues: describeValues(sourcingDesign?.values ?? []),
          pinnedPartId: row.pinnedPartId,
          pinnedPartCatalogNumber: row.pinnedPart?.catalogNumber ?? null,
          pinnedPartArchived: row.pinnedPart?.isArchived ?? false,
          categoryId: row.category?.id ?? null,
          matchers: row.matchers.map((m) => ({
            attributeId: m.attributeId,
            attributeName: m.attribute.name,
            type: m.attribute.type as LineShortageMatcherFilter["type"],
            operator: m.operator as LineShortageMatcherFilter["operator"],
            displayValue: getShownValue(m),
            numberValue: m.numberValue?.toString() ?? null,
            booleanValue: m.booleanValue ?? null,
            choiceOptionId: m.choiceOptionId ?? null
          })),
          heldByOtherBuilds: holdersOf(candidates.map((candidate) => candidate.id))
        });
      }
    }

    await sourceRemainders(servedLines, visited, visitedPath);
  }

  /**
   * What a build still being allocated is itself short of (#749, the owner, 2026-12-30): its lines,
   * less what is allocated to them, served from what is left in the pool.
   */
  async function completePlannedBuild(build: PlannedBuild): Promise<void> {
    await ensurePool(build.lines.flatMap((line) => line.allocations.map((allocation) => allocation.partId)));
    const missingByLine = new Map<string, Omit<LineNeed, "row">>();
    for (const line of build.lines) {
      let missing = line.unallocated;
      // An allocation of stock that several builds hold and that is not there covers nothing.
      for (const { partId, quantity } of line.allocations) {
        const beyond = heldBeyondStock.get(partId) ?? ZERO;
        const uncovered = Prisma.Decimal.min(beyond, quantity);
        heldBeyondStock.set(partId, beyond.minus(uncovered));
        missing = missing.plus(uncovered);
      }
      // A line whose BOM line was deleted has no spec left, so nothing can be suggested for it.
      if (missing.greaterThan(0) && line.sourceBomLineItemId) {
        missingByLine.set(line.sourceBomLineItemId, { perDesignator: line.perDesignator, required: missing });
      }
    }
    if (missingByLine.size === 0) return;

    const rows = await workspaceDb(workspaceId).bomLineItem.findMany({
      where: { id: { in: [...missingByLine.keys()] }, workspaceId },
      orderBy: [{ sortOrder: "asc" }, { createdAt: "asc" }],
      select: bomLineSelect
    });
    const values = outputDesignByPartId.get(build.partId)?.values ?? new Map();
    await sourceRemainders(
      await serveLines(
        rows.map((row) => ({
          row: { ...row, matchers: withParameterValues(row.matchers, values) },
          ...missingByLine.get(row.id)!
        }))
      ),
      new Set([revision!.design.id, build.designId]),
      [revision!.design.name, build.designName]
    );
  }

  /** What the lines are still short of: explodes the sub-assemblies, and lists the rest as to buy. */
  async function sourceRemainders(
    servedLines: ServedLine[],
    visited: Set<string>,
    visitedPath: string[]
  ): Promise<void> {
    for (const { candidates, remaining } of servedLines) {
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
          sourcingDesign.values,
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

      const id = procurementItemId(sourcing.id, leafCandidates);
      const existing = procurement.get(id);
      if (existing) {
        existing.shortageQty = existing.shortageQty.plus(remaining);
      } else {
        procurement.set(id, {
          id,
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
    values,
    true,
    new Set<string>([revision.design.id]),
    [revision.design.name]
  );

  // Builds still being allocated whose output a line counts on, each once. Completing one can make
  // lines count on another, so this goes on until no new one turns up.
  const completed = new Set<string>();
  for (;;) {
    const next = served
      .flatMap((takes) => takes())
      .find((take) => take.buildId !== undefined && !completed.has(take.buildId))?.buildId;
    if (next === undefined) break;
    completed.add(next);
    await completePlannedBuild(plannedBuilds.get(next)!);
  }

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
      // The items of one part stay together, the one with the fewest substitutes first.
      .sort(
        (a, b) =>
          a.catalogNumber.localeCompare(b.catalogNumber) ||
          a.partId.localeCompare(b.partId) ||
          a.candidates.length - b.candidates.length ||
          a.id.localeCompare(b.id)
      ),
    cycles,
    requiresIncoming: served.some((takes) => takes().some((take) => take.incoming))
  };
}
