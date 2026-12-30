import "server-only";

import { Prisma } from "@/generated/prisma/client";
import { isStockCondition, type StockCondition } from "@/lib/stockConditions";
import { groupByAmount } from "@/server/db/groupByAmount";
import { workspaceDb } from "@/server/db/prisma";
import { parseDecimalInput } from "@/server/numbers";
import {
  addConditionQuantities,
  conditionQuantitySelect,
  emptyConditionQuantities,
  getConditionCost,
  getConditionCostOrStandIn,
  getConditionCostsForParts,
  getTotalQuantity,
  refreshPartAverages,
  resolveHeldCondition,
  saveConditionCosts,
  takeInBuildOrder,
  toConditionQuantities,
  toConditionSplit,
  type ConditionCosts,
  type ConditionQuantities,
  type UnitCosts
} from "@/server/inventory/stockConditions";
import { trimUnitAmount, UNIT_AMOUNT_DECIMALS } from "@/lib/unitAmount";
import {
  adjustmentReasonFitsQuantity,
  DEFAULT_ADJUSTMENT_REASON,
  isInventoryAdjustmentReason,
  type InventoryAdjustmentReason
} from "@/lib/adjustmentReasons";
import {
  formatBuildLabel,
  StockReservedByBuildError
} from "@/server/inventory/stockReservedError";
import {
  decodeListCursor,
  encodeListCursor,
  getListPageSize,
  type ListPage
} from "@/server/pagination";
import { toMovementDate } from "@/server/inventory/movementDate";
import { countUse } from "@/server/telemetry/usage";

export type InventoryEntryType = "RECEIPT" | "ISSUE" | "TRANSFER" | "ADJUSTMENT";

export type CreateInventoryEntryInput = {
  workspaceId: string;
  partId: string;
  entryType: InventoryEntryType;
  quantity: string;
  fromLocationId?: string | null;
  toLocationId?: string | null;
  /**
   * The condition of the pieces (#627). Left out, a receipt brings pieces whose condition is not
   * stated; any other movement is about the only condition held at its location, and is refused
   * where there are several (`stock-condition-required`).
   */
  condition?: StockCondition | null;
  /**
   * Turns pieces of `condition` into pieces of this one, where they lie (#627): only on a
   * `TRANSFER` from a location to itself (`toLocationId` may be left out), else
   * `invalid-condition-change`.
   */
  toCondition?: StockCondition | null;
  /**
   * What one salvaged piece received by hand cost, in the primary currency (#627); 0 when left
   * out. Refused on any other movement (`unit-cost-not-allowed`).
   */
  salvagedUnitCost?: string | null;
  note?: string | null;
  /**
   * When it happened, for a movement written down afterwards (#790; the owner, 2026-12-30): not in the
   * future (`invalid-occurred-date-in-future`), now when left out. For the history only: the stock is
   * checked and valued as it is now.
   */
  occurredAt?: Date | null;
  /**
   * Why an adjustment changed the stock (#416); `OTHER` when an adjustment gives none. Any other
   * movement refuses one (`invalid-adjustment-reason`).
   */
  adjustmentReason?: InventoryAdjustmentReason | null;
  createdByUserId?: string | null;
  unitCost?: Prisma.Decimal | null;
  costCurrency?: string | null;
  unitCostPrimary?: Prisma.Decimal | null;
  unitGrossCostPrimary?: Prisma.Decimal | null;
  /** The rate that converted a receipt's cost into the primary currency, kept with it (#411). */
  exchangeRate?: { rate: Prisma.Decimal; source: "PROVIDER" | "MANUAL"; date: Date } | null;
  /**
   * Where the movement came from (#468), set by the code that books it and never taken from an API
   * or form input: the purchase order item a receipt received, or the build that produced it.
   */
  purchaseOrderItemId?: string | null;
  buildId?: string | null;
  /**
   * The return to a supplier an `ISSUE` belongs to (#423), set by the code that books the return. The
   * pieces then leave at the cost given with the movement (what they came in at) instead of at the
   * average of their condition, and the average of the pieces left changes to match.
   */
  purchaseOrderReturnId?: string | null;
  /**
   * The movement this one undoes, set by the code that undoes a delivery (#713: an `ISSUE` against a
   * receipt) or a return (#748: a `RECEIPT` against its issue), which also puts the averages back
   * (`restoreAverages`).
   */
  undoesEntryId?: string | null;
};

export async function createInventoryEntry(input: CreateInventoryEntryInput) {
  const entry = await workspaceDb(input.workspaceId).$transaction((tx) => createInventoryEntryWithinTx(tx, input));

  countStockAdded(input.workspaceId, entry.id, input.entryType);

  return entry;
}

/** Counts stock that somebody put in by hand (#659); call it once the movement is kept. */
export function countStockAdded(workspaceId: string, entryId: string, entryType: InventoryEntryType) {
  if (entryType === "RECEIPT") countUse("stock_added", { workspaceId, work: entryId });
}

/**
 * Core inventory-entry creation usable inside a caller-provided transaction, so a higher-level
 * mutation (e.g. a build assembling a designator) can issue stock and update its own
 * denormalized counters atomically in one transaction. `createInventoryEntry` simply wraps
 * this in `prisma.$transaction`.
 */
export async function createInventoryEntryWithinTx(
  tx: Prisma.TransactionClient,
  input: CreateInventoryEntryInput
) {
  const quantity = parseQuantity(input.quantity, input.entryType);
  const adjustmentReason = parseAdjustmentReason(input.entryType, input.adjustmentReason);
  // Lost or damaged only lowers the stock, found only raises it (#416).
  if (adjustmentReason && !adjustmentReasonFitsQuantity(adjustmentReason, quantity.isNegative())) {
    throw new Error("invalid-adjustment-reason-sign");
  }
  const occurredAt = toMovementDate(input.occurredAt, {
    now: new Date(),
    futureCode: "invalid-occurred-date-in-future"
  });
  const toCondition = parseCondition(input.toCondition);
  const nextEntryShape = {
    fromLocationId: input.fromLocationId ?? null,
    toLocationId: input.toLocationId ?? (toCondition ? (input.fromLocationId ?? null) : null)
  };

  if (toCondition) {
    validateConditionChangeShape(input.entryType, nextEntryShape);
  } else {
    validateEntryShape(input.entryType, nextEntryShape);
  }

  {
    await lockPartRow(tx, {
      workspaceId: input.workspaceId,
      partId: input.partId
    });

    const part = await tx.part.findFirst({
      where: {
        id: input.partId,
        workspaceId: input.workspaceId
      },
      select: {
        id: true,
        currentStock: true,
        avgNetCostPrimary: true,
        avgGrossCostPrimary: true,
        divisible: true
      }
    });

    if (!part) {
      throw new Error("part-not-found");
    }

    // Only a divisible part moves in fractions (#418).
    if (!part.divisible && !quantity.isInteger()) {
      throw new Error("fractional-quantity-not-allowed");
    }

    const locations = await getValidatedLocations(tx, {
      workspaceId: input.workspaceId,
      fromLocationId: nextEntryShape.fromLocationId,
      toLocationId: nextEntryShape.toLocationId
    });

    const stockByLocation = await getPartConditionStockWithDb(tx, input);
    const givenCondition = parseCondition(input.condition);
    const sourceStock =
      stockByLocation.get(locations.fromLocationId ?? locations.toLocationId ?? "") ??
      emptyConditionQuantities();
    const condition =
      input.entryType === "RECEIPT"
        ? (givenCondition ?? "NOT_STATED")
        : resolveHeldCondition(givenCondition, sourceStock);
    if (toCondition === condition) {
      throw new Error("invalid-condition-change");
    }

    const movement = {
      workspaceId: input.workspaceId,
      partId: input.partId,
      entryType: input.entryType,
      quantity,
      fromLocationId: locations.fromLocationId,
      toLocationId: locations.toLocationId,
      condition,
      toCondition
    };

    await assertLocationBalanceRules(tx, { ...movement, heldInCondition: sourceStock[condition] });

    const relocation =
      input.entryType === "TRANSFER" && !toCondition && locations.fromLocationId
        ? await computeReservationUnitsToRelocate(tx, {
            workspaceId: input.workspaceId,
            partId: input.partId,
            locationId: locations.fromLocationId,
            transferQuantity: quantity
          })
        : null;

    // Each condition has its own average (#627); a part that never had a movement in a stated
    // condition has only its own, for its not stated pieces.
    const storedCosts = (
      await getConditionCostsForParts(tx, { workspaceId: input.workspaceId, partIds: [part.id] })
    ).get(part.id);
    const costOf = (held: StockCondition) => getConditionCost(part, storedCosts, held);
    const averageCost = getConditionCostOrStandIn(condition, costOf);

    const cost = await getMovementCost(
      { ...input, condition, averageCost },
      quantity,
      () => getPrimaryCurrency(tx, input.workspaceId)
    );

    const entry = await tx.inventoryEntry.create({
      data: {
        ...movement,
        note: normalizeOptionalText(input.note ?? null),
        adjustmentReason,
        createdByUserId: input.createdByUserId ?? null,
        unitCost: cost.unitCost,
        costCurrency: cost.costCurrency,
        unitCostPrimary: cost.unitCostPrimary,
        unitGrossCostPrimary: cost.unitGrossCostPrimary,
        exchangeRate: input.exchangeRate?.rate ?? null,
        exchangeRateSource: input.exchangeRate?.source ?? null,
        exchangeRateDate: input.exchangeRate?.date ?? null,
        purchaseOrderItemId: input.purchaseOrderItemId ?? null,
        purchaseOrderReturnId: input.purchaseOrderReturnId ?? null,
        undoesEntryId: input.undoesEntryId ?? null,
        buildId: input.buildId ?? null,
        occurredAt
      }
    });

    await applyMovementsToLocationStock(tx, { workspaceId: input.workspaceId, movements: [movement] });

    if (relocation && relocation.toRelocate.greaterThan(0) && locations.fromLocationId && locations.toLocationId) {
      await relocateReservationsForTransfer(tx, {
        workspaceId: input.workspaceId,
        partId: input.partId,
        fromLocationId: locations.fromLocationId,
        toLocationId: locations.toLocationId,
        quantityToRelocate: relocation.toRelocate,
        transferQuantity: quantity,
        freeAtSource: relocation.free
      });
    }

    const onHand = [...stockByLocation.values()].reduce(addConditionQuantities, emptyConditionQuantities());
    const changedCosts = getChangedConditionCosts({
      entryType: input.entryType,
      quantity,
      condition,
      toCondition,
      cost: { net: cost.unitCostPrimary, gross: cost.unitGrossCostPrimary },
      isReturn: Boolean(input.purchaseOrderReturnId),
      onHand,
      averageOf: costOf
    });
    const usesConditions = storedCosts !== undefined || condition !== "NOT_STATED" || toCondition !== null;
    const partAverage = usesConditions ? undefined : changedCosts.get("NOT_STATED");

    await tx.part.update({
      where: {
        id: input.partId
      },
      data: {
        currentStock: {
          increment: getPartStockDelta({
            entryType: input.entryType,
            quantity
          })
        },
        ...(partAverage && { avgNetCostPrimary: partAverage.net, avgGrossCostPrimary: partAverage.gross })
      }
    });

    if (usesConditions) {
      if (changedCosts.size > 0) {
        await saveConditionCosts(tx, {
          workspaceId: input.workspaceId,
          partId: part.id,
          part,
          stored: storedCosts,
          changed: changedCosts
        });
      }
      await refreshPartAverages(tx, { workspaceId: input.workspaceId, partIds: [part.id] });
    }

    return entry;
  }
}

/**
 * The averages a movement changes, per condition (#627): a receipt averages its cost into its own
 * condition's; a change of condition averages what the pieces cost into the condition they join and
 * leaves the one they left as it was, so the value of stock stays the same. Pieces returned to their
 * supplier take what they came in at out of their condition's average (#423). Nothing else changes
 * an average, except the first pieces of a condition that come in by an adjustment with a cost.
 */
export function getChangedConditionCosts(input: {
  entryType: InventoryEntryType;
  quantity: Prisma.Decimal;
  condition: StockCondition;
  toCondition: StockCondition | null;
  cost: UnitCosts;
  isReturn: boolean;
  onHand: ConditionQuantities;
  averageOf: (condition: StockCondition) => UnitCosts;
}): ConditionCosts {
  const changed: ConditionCosts = new Map();
  if (input.isReturn) {
    const average = input.averageOf(input.condition);
    if (average.net === null && average.gross === null) return changed;
    const averageWithout = (old: Prisma.Decimal | null, cost: Prisma.Decimal | null) =>
      computeAverageWithout(old, input.onHand[input.condition], cost, input.quantity);
    changed.set(input.condition, {
      net: averageWithout(average.net, input.cost.net),
      gross: averageWithout(average.gross, input.cost.gross)
    });
    return changed;
  }
  const joined = input.toCondition ?? input.condition;
  const bringsPieces =
    input.toCondition !== null ||
    input.entryType === "RECEIPT" ||
    (input.entryType === "ADJUSTMENT" && input.quantity.greaterThan(0));
  if (!bringsPieces) return changed;

  const average = input.averageOf(joined);
  const averageWith = (old: Prisma.Decimal | null, cost: Prisma.Decimal | null) =>
    computeMovingAverage(old, input.onHand[joined], cost, input.quantity);
  changed.set(
    joined,
    input.entryType === "ADJUSTMENT"
      ? { net: average.net ?? input.cost.net, gross: average.gross ?? input.cost.gross }
      : { net: averageWith(average.net, input.cost.net), gross: averageWith(average.gross, input.cost.gross) }
  );

  // The first known cost of new pieces also prices the not stated ones that have none (#457), and
  // the other way round.
  for (const condition of ["NEW", "NOT_STATED"] as const) {
    if (condition !== joined && input.onHand[condition].lessThanOrEqualTo(0)) continue;
    const own = changed.get(condition) ?? input.averageOf(condition);
    if (own.net !== null && own.gross !== null) continue;
    const cost = getConditionCostOrStandIn(condition, (held) => changed.get(held) ?? input.averageOf(held));
    if (cost.net !== own.net || cost.gross !== own.gross) changed.set(condition, cost);
  }
  return changed;
}

function parseCondition(value: StockCondition | null | undefined): StockCondition | null {
  if (value === null || value === undefined) return null;
  if (!isStockCondition(value)) throw new Error("invalid-stock-condition");
  return value;
}

/** A change of condition moves nothing: a transfer whose two locations are the same (#627). */
function validateConditionChangeShape(
  entryType: InventoryEntryType,
  locations: { fromLocationId: string | null; toLocationId: string | null }
) {
  if (
    entryType !== "TRANSFER" ||
    !locations.fromLocationId ||
    locations.fromLocationId !== locations.toLocationId
  ) {
    throw new Error("invalid-condition-change");
  }
}

/**
 * Checks, inside the caller's transaction, that a RECEIPT may book into each of `locationIds`, with
 * the same errors `createInventoryEntryWithinTx` raises. Receiving a purchase order calls it for all
 * its items before it writes anything, so one bad item refuses the whole delivery (#370).
 */
export async function assertReceiptLocations(
  tx: Prisma.TransactionClient,
  input: { workspaceId: string; locationIds: Array<string | null> }
) {
  for (const locationId of input.locationIds) {
    validateEntryShape("RECEIPT", { fromLocationId: null, toLocationId: locationId });
  }
  await assertMovementLocations(tx, {
    workspaceId: input.workspaceId,
    locationIds: input.locationIds.filter((id): id is string => id !== null)
  });
}

export async function getPartLocationBalances(input: {
  workspaceId: string;
  partId: string;
}) {
  return getPartLocationBalancesWithDb(workspaceDb(input.workspaceId), input);
}

/**
 * Parses a movement quantity. Only an adjustment may be negative (a correction that lowers the stock
 * at its location); a receipt, an issue or a transfer must move a quantity greater than zero, and
 * zero is never a movement.
 */
function parseQuantity(rawValue: string, entryType: InventoryEntryType) {
  const normalized = rawValue.trim();
  if (!normalized) {
    throw new Error("missing-required-fields");
  }

  // A plain decimal only (#456); a quantity too small to be stored is zero.
  const quantity = parseDecimalInput(normalized, "invalid-quantity");

  if (quantity.equals(0)) {
    throw new Error("invalid-quantity");
  }

  if (entryType !== "ADJUSTMENT" && quantity.lessThan(0)) {
    throw new Error("invalid-quantity");
  }

  return quantity;
}

/**
 * An adjustment always records a reason, `OTHER` when none is given (#416); any other movement
 * carries none, and giving one is `invalid-adjustment-reason`, as is a value that is not a reason.
 */
function parseAdjustmentReason(
  entryType: InventoryEntryType,
  rawValue: InventoryAdjustmentReason | null | undefined
): InventoryAdjustmentReason | null {
  if (rawValue !== null && rawValue !== undefined && !isInventoryAdjustmentReason(rawValue)) {
    throw new Error("invalid-adjustment-reason");
  }

  if (entryType !== "ADJUSTMENT") {
    if (rawValue) {
      throw new Error("invalid-adjustment-reason");
    }
    return null;
  }

  return rawValue ?? DEFAULT_ADJUSTMENT_REASON;
}

function validateEntryShape(
  entryType: InventoryEntryType,
  locations: { fromLocationId: string | null; toLocationId: string | null }
) {
  if (entryType === "RECEIPT") {
    if (!locations.toLocationId || locations.fromLocationId) {
      throw new Error("invalid-entry-shape");
    }
    return;
  }

  if (entryType === "ISSUE") {
    if (!locations.fromLocationId || locations.toLocationId) {
      throw new Error("invalid-entry-shape");
    }
    return;
  }

  if (entryType === "TRANSFER") {
    if (
      !locations.fromLocationId ||
      !locations.toLocationId ||
      locations.fromLocationId === locations.toLocationId
    ) {
      throw new Error("invalid-entry-shape");
    }
    return;
  }

  if (entryType === "ADJUSTMENT") {
    if (!locations.toLocationId || locations.fromLocationId) {
      throw new Error("invalid-entry-shape");
    }
  }
}

async function getValidatedLocations(
  db: Prisma.TransactionClient,
  input: {
  workspaceId: string;
  fromLocationId: string | null;
  toLocationId: string | null;
}
) {
  await assertMovementLocations(db, {
    workspaceId: input.workspaceId,
    locationIds: [input.fromLocationId, input.toLocationId].filter((id): id is string => Boolean(id))
  });

  return {
    fromLocationId: input.fromLocationId,
    toLocationId: input.toLocationId
  };
}

/**
 * Every location a movement books into or out of must exist in the workspace, not be archived and
 * be assignable: `location-not-found`, `location-archived`, `location-not-assignable` otherwise.
 * One query for any number of locations.
 *
 * The rows are read `FOR SHARE` (#499): until the movement's transaction ends, no one can archive
 * the location, make it organizational or delete it, and a change that got there first is seen
 * once it commits. Archiving, which takes the row `FOR UPDATE` and then checks the stock
 * (`locationMutations.ts`), therefore either refuses with `location-has-stock` or makes the
 * movement refuse with `location-archived`; never both succeed.
 */
export async function assertMovementLocations(
  db: Prisma.TransactionClient,
  input: { workspaceId: string; locationIds: string[] }
) {
  const ids = [...new Set(input.locationIds)];

  if (ids.length === 0) {
    return;
  }

  const locations = await db.$queryRaw<Array<{ id: string; isAssignable: boolean; isArchived: boolean }>>`
    SELECT id, "isAssignable", "isArchived"
    FROM "StorageLocation"
    WHERE "workspaceId" = ${input.workspaceId}
      AND id IN (${Prisma.join(ids)})
    ORDER BY id
    FOR SHARE
  `;

  if (locations.length !== ids.length) {
    throw new Error("location-not-found");
  }

  if (locations.some((location) => location.isArchived)) {
    throw new Error("location-archived");
  }

  if (locations.some((location) => !location.isAssignable)) {
    throw new Error("location-not-assignable");
  }
}

/**
 * Stock never goes below zero at a location (#409, the owner's decision Q11), and an issue or a
 * negative adjustment takes only stock no build has reserved there (Q4): more than the location
 * holds is `insufficient-stock`; more than is free once started builds' reservations there are set
 * aside is `stock-reserved-by-build`, naming the free quantity and the builds. A transfer may take
 * reserved stock, because it carries those reservations along to its destination. A movement also
 * never takes more pieces of its condition than the location holds (#627); reservations name no
 * condition, so what is free is counted over all of them.
 */
async function assertLocationBalanceRules(
  db: Prisma.TransactionClient,
  input: {
  workspaceId: string;
  partId: string;
  entryType: InventoryEntryType;
  quantity: Prisma.Decimal;
  fromLocationId: string | null;
  toLocationId: string | null;
  toCondition: StockCondition | null;
  /** The pieces of the movement's condition held where it takes them from (#627). */
  heldInCondition: Prisma.Decimal;
}
) {
  const takes =
    input.entryType === "ADJUSTMENT"
      ? input.quantity.negated()
      : input.entryType === "RECEIPT"
        ? new Prisma.Decimal(0)
        : input.quantity;
  if (takes.greaterThan(0) && input.heldInCondition.lessThan(takes)) {
    throw new Error("insufficient-stock");
  }
  // The pieces stay where they are, whoever has reserved them.
  if (input.toCondition) return;

  if (input.entryType === "ISSUE" && input.fromLocationId) {
    await assertTakesOnlyFreeStock(db, {
      workspaceId: input.workspaceId,
      partId: input.partId,
      locationId: input.fromLocationId,
      quantity: input.quantity
    });
    return;
  }

  if (input.entryType === "TRANSFER" && input.fromLocationId) {
    await assertNonNegativeAfterDelta(db, {
      workspaceId: input.workspaceId,
      partId: input.partId,
      locationId: input.fromLocationId,
      delta: input.quantity.negated()
    });
    return;
  }

  if (
    input.entryType === "ADJUSTMENT" &&
    input.toLocationId &&
    input.quantity.lessThan(0)
  ) {
    await assertTakesOnlyFreeStock(db, {
      workspaceId: input.workspaceId,
      partId: input.partId,
      locationId: input.toLocationId,
      quantity: input.quantity.negated()
    });
  }
}

async function assertTakesOnlyFreeStock(
  db: Prisma.TransactionClient,
  input: {
    workspaceId: string;
    partId: string;
    locationId: string;
    quantity: Prisma.Decimal;
  }
) {
  const [balances, reservedByLocation] = await Promise.all([
    getPartLocationBalancesWithDb(db, input),
    getReservedQuantitiesByLocationWithDb(db, input)
  ]);
  const balance = balances.get(input.locationId) ?? new Prisma.Decimal(0);

  if (balance.lessThan(input.quantity)) {
    throw new Error("insufficient-stock");
  }

  const free = balance.minus(reservedByLocation.get(input.locationId) ?? 0);
  if (free.lessThan(input.quantity)) {
    throw await createStockReservedError(db, {
      workspaceId: input.workspaceId,
      partId: input.partId,
      locationId: input.locationId,
      requestedQuantity: input.quantity,
      freeQuantity: free
    });
  }
}

/**
 * The `stock-reserved-by-build` refusal for taking `requestedQuantity` of a part from a location
 * where only `freeQuantity` is not held by started builds: loads the builds that hold the rest
 * (oldest first, with how many units each holds there) and the names to show. Only called on the
 * refusal path.
 */
export async function createStockReservedError(
  db: Prisma.TransactionClient,
  input: {
    workspaceId: string;
    partId: string;
    locationId: string;
    requestedQuantity: Prisma.Decimal | number;
    freeQuantity: Prisma.Decimal;
  }
) {
  const held = {
    partId: input.partId,
    sourceLocationId: input.locationId,
    ...heldReservationWhere
  } satisfies Prisma.BuildDesignatorAssignmentWhereInput;

  const [part, location, assignmentCounts] = await Promise.all([
    db.part.findFirst({
      where: { id: input.partId, workspaceId: input.workspaceId },
      select: { catalogNumber: true }
    }),
    db.storageLocation.findFirst({
      where: { id: input.locationId, workspaceId: input.workspaceId },
      select: { name: true }
    }),
    db.buildDesignatorAssignment.groupBy({
      by: ["buildLineItemId"],
      where: { workspaceId: input.workspaceId, ...held },
      _sum: { quantity: true }
    })
  ]);

  const lineItems = await db.buildLineItem.findMany({
    where: { id: { in: assignmentCounts.map((row) => row.buildLineItemId) } },
    select: {
      id: true,
      build: {
        select: {
          id: true,
          createdAt: true,
          targetQuantity: true,
          designRevision: { select: { revisionNumber: true, design: { select: { name: true } } } }
        }
      }
    }
  });
  // What each line's unassembled rows hold: a piece each, or the line's fraction (#418).
  const heldByLineItem = new Map(
    assignmentCounts.map((row) => [row.buildLineItemId, row._sum.quantity ?? new Prisma.Decimal(0)])
  );

  const builds = new Map<
    string,
    { buildId: string; createdAt: Date; label: string; quantity: Prisma.Decimal }
  >();
  for (const line of lineItems) {
    const build = builds.get(line.build.id) ?? {
      buildId: line.build.id,
      createdAt: line.build.createdAt,
      label: formatBuildLabel({
        designName: line.build.designRevision.design.name,
        revisionNumber: line.build.designRevision.revisionNumber,
        targetQuantity: line.build.targetQuantity
      }),
      quantity: new Prisma.Decimal(0)
    };
    build.quantity = build.quantity.plus(heldByLineItem.get(line.id) ?? 0);
    builds.set(build.buildId, build);
  }

  const freeQuantity = Prisma.Decimal.max(input.freeQuantity, 0);

  return new StockReservedByBuildError({
    partId: input.partId,
    catalogNumber: part?.catalogNumber ?? "",
    locationId: input.locationId,
    locationName: location?.name ?? "",
    requestedQuantity: new Prisma.Decimal(input.requestedQuantity).toString(),
    freeQuantity: freeQuantity.toString(),
    builds: [...builds.values()]
      .sort(
        (left, right) =>
          left.createdAt.getTime() - right.createdAt.getTime() ||
          left.buildId.localeCompare(right.buildId)
      )
      .map(({ buildId, label, quantity }) => ({ buildId, label, quantity: quantity.toString() }))
  });
}

async function assertNonNegativeAfterDelta(
  db: Prisma.TransactionClient,
  input: {
  workspaceId: string;
  partId: string;
  locationId: string;
  delta: Prisma.Decimal;
}
) {
  const balances = await getPartLocationBalancesWithDb(db, {
    workspaceId: input.workspaceId,
    partId: input.partId
  });
  const current = balances.get(input.locationId) ?? new Prisma.Decimal(0);
  const next = current.plus(input.delta);

  if (next.lessThan(0)) {
    throw new Error("insufficient-stock");
  }
}

/** A unit cost rounded to the 4 decimals it is kept with (#414); null stays null. */
function toUnitAmount(value: Prisma.Decimal | null | undefined): Prisma.Decimal | null {
  return value == null ? null : value.toDecimalPlaces(UNIT_AMOUNT_DECIMALS);
}

type MovementCost = {
  unitCost: Prisma.Decimal | null;
  costCurrency: string | null;
  unitCostPrimary: Prisma.Decimal | null;
  unitGrossCostPrimary: Prisma.Decimal | null;
};

/**
 * The cost a movement records (#412, the owner's decision Q6). A receipt or a positive adjustment
 * that brings no cost of its own (neither `unitCost` nor `unitCostPrimary`) is valued at the current
 * average cost of its condition (#627), net and gross, and records it; under the moving average that
 * leaves the average as it was. Such an entry is recognised by a primary cost without a `unitCost`
 * ({@link isCostFromAverage}). A change of condition records the average the pieces take along. Every
 * other movement records what it was given.
 *
 * Salvaged pieces are the exception (the owner, 2026-12-25, #627): received without a cost they cost
 * what was entered, else nothing, and that is a cost of their own.
 */
export async function getMovementCost(
  input: Pick<
    CreateInventoryEntryInput,
    | "entryType"
    | "toCondition"
    | "salvagedUnitCost"
    | "unitCost"
    | "costCurrency"
    | "unitCostPrimary"
    | "unitGrossCostPrimary"
  > & { condition: StockCondition; averageCost: UnitCosts },
  quantity: Prisma.Decimal,
  /** Asked only for salvaged pieces that come without a cost. */
  primaryCurrency: () => Promise<string>
): Promise<MovementCost> {
  // Unit costs keep 4 decimals, as does the average they feed (#414).
  const unitCost = toUnitAmount(input.unitCost);
  const unitCostPrimary = toUnitAmount(input.unitCostPrimary);
  const unitGrossCostPrimary = toUnitAmount(input.unitGrossCostPrimary);
  const given = { unitCost, costCurrency: input.costCurrency ?? null, unitCostPrimary, unitGrossCostPrimary };
  const { averageCost } = input;
  const fromAverage = {
    unitCost: null,
    costCurrency: null,
    unitCostPrimary: averageCost.net,
    unitGrossCostPrimary: averageCost.gross
  };

  const entered = parseSalvagedUnitCost(input);

  if (input.toCondition) return fromAverage;

  const isReceipt = input.entryType === "RECEIPT";
  const bringsStock = isReceipt || (input.entryType === "ADJUSTMENT" && quantity.greaterThan(0));
  const costless = unitCost === null && unitCostPrimary === null && unitGrossCostPrimary === null;
  if (!bringsStock || !costless) return given;

  const averageKnown = averageCost.net !== null || averageCost.gross !== null;
  if (input.condition === "SALVAGED" && (isReceipt || !averageKnown)) {
    const own = entered ?? new Prisma.Decimal(0);
    return {
      unitCost: own,
      costCurrency: await primaryCurrency(),
      unitCostPrimary: own,
      unitGrossCostPrimary: own
    };
  }

  return fromAverage;
}

export async function getPrimaryCurrency(tx: Prisma.TransactionClient, workspaceId: string): Promise<string> {
  const workspace = await tx.workspace.findUniqueOrThrow({
    where: { id: workspaceId },
    select: { primaryCurrency: true }
  });
  return workspace.primaryCurrency;
}

/** The cost entered for salvaged pieces received by hand (#627), or null; zero or more. */
function parseSalvagedUnitCost(
  input: Pick<CreateInventoryEntryInput, "entryType" | "condition" | "salvagedUnitCost">
): Prisma.Decimal | null {
  const raw = input.salvagedUnitCost?.trim();
  if (!raw) return null;
  if (input.entryType !== "RECEIPT" || input.condition !== "SALVAGED") {
    throw new Error("unit-cost-not-allowed");
  }
  const value = parseDecimalInput(raw, "invalid-unit-cost", UNIT_AMOUNT_DECIMALS);
  if (value.isNegative()) throw new Error("invalid-unit-cost");
  return value;
}

/**
 * Whether an entry's cost was taken from an average cost (#412): it has a primary cost but
 * no cost of its own. A purchase-order receipt and a build's output always record `unitCost` beside
 * the primary one.
 */
export function isCostFromAverage(entry: {
  unitCost: Prisma.Decimal | null;
  unitCostPrimary: Prisma.Decimal | null;
}) {
  return entry.unitCost === null && entry.unitCostPrimary !== null;
}

/**
 * A condition's average cost after pieces joined it (ADR 0015, ADR 0049). Pieces on hand in that
 * condition without a known cost — no average yet, such as stock entered by hand — are valued at the
 * first known cost (#457), so that cost becomes the average of them all instead of being averaged in
 * against zero.
 */
function computeMovingAverage(
  oldAvg: Prisma.Decimal | null,
  stockBefore: Prisma.Decimal,
  unitCost: Prisma.Decimal | null,
  qty: Prisma.Decimal
): Prisma.Decimal | null {
  if (unitCost === null) return oldAvg;
  if (oldAvg === null) return unitCost.toDecimalPlaces(UNIT_AMOUNT_DECIMALS);
  const stockBeforeNonNeg = stockBefore.lessThan(0) ? new Prisma.Decimal(0) : stockBefore;
  const newStock = stockBeforeNonNeg.plus(qty);
  if (newStock.isZero()) return oldAvg;
  const oldTotal = oldAvg.mul(stockBeforeNonNeg);
  return oldTotal.plus(unitCost.mul(qty)).div(newStock).toDecimalPlaces(UNIT_AMOUNT_DECIMALS);
}

/**
 * A condition's average cost after pieces that came in at `unitCost` were returned (#423, ADR 0050):
 * the value of what is left, as if they had never been there. Unknown costs change nothing, and with
 * nothing left the condition keeps its last average, as it does after any issue. Pieces used in the
 * meantime left at the average of their day, so what is left can be worth less than what is taken
 * out; the average then stops at zero.
 */
function computeAverageWithout(
  oldAvg: Prisma.Decimal | null,
  stockBefore: Prisma.Decimal,
  unitCost: Prisma.Decimal | null,
  qty: Prisma.Decimal
): Prisma.Decimal | null {
  const left = stockBefore.minus(qty);
  if (oldAvg === null || unitCost === null || left.lessThanOrEqualTo(0)) return oldAvg;
  const value = oldAvg.mul(stockBefore).minus(unitCost.mul(qty));
  return Prisma.Decimal.max(value.div(left), 0).toDecimalPlaces(UNIT_AMOUNT_DECIMALS);
}

function getPartStockDelta(input: {
  entryType: InventoryEntryType;
  quantity: Prisma.Decimal;
}) {
  if (input.entryType === "RECEIPT") {
    return input.quantity;
  }

  if (input.entryType === "ISSUE") {
    return input.quantity.negated();
  }

  if (input.entryType === "TRANSFER") {
    return new Prisma.Decimal(0);
  }

  return input.quantity;
}

/**
 * A part's balance per location, from the stored balances (`PartLocationStock`, #378): one indexed
 * read whatever the length of the part's movement history. Every location a movement of the part
 * touched is present, so a balance may be zero; the order is the order the part first reached each
 * location.
 */
export async function getPartLocationBalancesWithDb(
  db: Prisma.TransactionClient,
  input: {
    workspaceId: string;
    partId: string;
  }
) {
  const rows = await db.partLocationStock.findMany({
    where: {
      workspaceId: input.workspaceId,
      partId: input.partId
    },
    orderBy: [{ createdAt: "asc" }, { locationId: "asc" }],
    select: {
      locationId: true,
      quantity: true
    }
  });

  return new Map(rows.map((row) => [row.locationId, new Prisma.Decimal(row.quantity)]));
}

/** `getPartLocationBalancesWithDb` with each location's balance split by condition (#627). */
async function getPartConditionStockWithDb(
  db: Prisma.TransactionClient,
  input: { workspaceId: string; partId: string }
): Promise<Map<string, ConditionQuantities>> {
  const rows = await db.partLocationStock.findMany({
    where: { workspaceId: input.workspaceId, partId: input.partId },
    orderBy: [{ createdAt: "asc" }, { locationId: "asc" }],
    select: { locationId: true, ...conditionQuantitySelect }
  });
  return new Map(rows.map((row) => [row.locationId, toConditionQuantities(row)]));
}

/** A movement as it is booked into the per-location balances. */
export type LocationStockMovement = {
  partId: string;
  entryType: InventoryEntryType;
  quantity: Prisma.Decimal;
  fromLocationId: string | null;
  toLocationId: string | null;
  /** The condition of the pieces (#627); not stated when left out. */
  condition?: StockCondition;
  /** Set on a change of condition only. */
  toCondition?: StockCondition | null;
};

/**
 * The change a movement makes to the stock at each location: receipts, adjustments and incoming
 * transfers add at the destination; issues and outgoing transfers subtract at the source. A change
 * of condition (#627) takes from one condition and adds to the other at the same location.
 */
export function getLocationStockDeltas(input: Omit<LocationStockMovement, "partId">) {
  const condition = input.condition ?? "NOT_STATED";
  const deltas: Array<{ locationId: string; condition: StockCondition; delta: Prisma.Decimal }> = [];

  if (input.entryType === "RECEIPT" || input.entryType === "ADJUSTMENT") {
    if (input.toLocationId) {
      deltas.push({ locationId: input.toLocationId, condition, delta: input.quantity });
    }
  } else if (input.entryType === "ISSUE") {
    if (input.fromLocationId) {
      deltas.push({ locationId: input.fromLocationId, condition, delta: input.quantity.negated() });
    }
  } else if (input.fromLocationId && input.toLocationId) {
    deltas.push({ locationId: input.fromLocationId, condition, delta: input.quantity.negated() });
    deltas.push({
      locationId: input.toLocationId,
      condition: input.toCondition ?? condition,
      delta: input.quantity
    });
  }

  return deltas;
}

/**
 * Books a movement into the stored per-location balances, inside the transaction that writes the
 * movement, so the two never disagree (#378, ADR 0034). Every writer of an `InventoryEntry` calls
 * this, or its batch form, with the same movement.
 */
export async function applyMovementToLocationStock(
  tx: Prisma.TransactionClient,
  input: { workspaceId: string } & LocationStockMovement
) {
  const { workspaceId, ...movement } = input;
  await applyMovementsToLocationStock(tx, { workspaceId, movements: [movement] });
}

/**
 * `applyMovementToLocationStock` for many movements at once (#379), in two statements whatever their
 * number: one makes the rows that do not exist yet, at 0; one applies each row's net change, to its
 * total and to the conditions in it (#627), together. The rows are made at 0 first because an upsert
 * would check its proposed insert (the bare change) against the database's stock rules (#381) before
 * finding the row, and so refuse taking stock out of a row that holds it. A location a movement
 * touched gets its row even when the net change is zero (ADR 0034).
 */
export async function applyMovementsToLocationStock(
  tx: Prisma.TransactionClient,
  input: { workspaceId: string; movements: LocationStockMovement[] }
) {
  const changes = new Map<
    string,
    { partId: string; locationId: string; total: Prisma.Decimal; byCondition: ConditionQuantities }
  >();
  for (const movement of input.movements) {
    for (const { locationId, condition, delta } of getLocationStockDeltas(movement)) {
      const key = getPartLocationKey(movement.partId, locationId);
      const change = changes.get(key) ?? {
        partId: movement.partId,
        locationId,
        total: new Prisma.Decimal(0),
        byCondition: emptyConditionQuantities()
      };
      change.total = change.total.plus(delta);
      change.byCondition[condition] = change.byCondition[condition].plus(delta);
      changes.set(key, change);
    }
  }
  if (changes.size === 0) return;

  const rows = [...changes.values()];
  await tx.partLocationStock.createMany({
    data: rows.map(({ partId, locationId }) => ({
      workspaceId: input.workspaceId,
      partId,
      locationId,
      quantity: 0
    })),
    skipDuplicates: true
  });

  // Plain notation, so that PostgreSQL reads every digit of a very small or very large number.
  const deltasOf = (condition: StockCondition) => rows.map((row) => row.byCondition[condition].toFixed());
  await tx.$executeRaw`
    UPDATE "PartLocationStock" s
    SET "quantity" = s."quantity" + change.total,
        "newQuantity" = s."newQuantity" + change.new,
        "nosQuantity" = s."nosQuantity" + change.nos,
        "usedQuantity" = s."usedQuantity" + change.used,
        "salvagedQuantity" = s."salvagedQuantity" + change.salvaged,
        "updatedAt" = ${new Date()}
    FROM UNNEST(
      ${rows.map((row) => row.partId)}::text[],
      ${rows.map((row) => row.locationId)}::text[],
      ${rows.map((row) => row.total.toFixed())}::numeric[],
      ${deltasOf("NEW")}::numeric[],
      ${deltasOf("NOS")}::numeric[],
      ${deltasOf("USED")}::numeric[],
      ${deltasOf("SALVAGED")}::numeric[]
    ) AS change("partId", "locationId", total, new, nos, used, salvaged)
    WHERE s."workspaceId" = ${input.workspaceId}
      AND s."partId" = change."partId"
      AND s."locationId" = change."locationId"
  `;
}

/**
 * Many issues, inside the caller's transaction (#379): what `createInventoryEntryWithinTx` does for
 * one `ISSUE`, for any number of them, in a number of statements that grows with neither the number
 * of issues nor the number of parts. Each issue is still its own movement with its own note
 * (assembly keeps one per designator, ADR 0024) and its own quantity — one piece, or the fraction a
 * designator of a divisible part takes (#418).
 *
 * An issue names no condition: the pieces are taken new first, then NOS, not stated, used and
 * salvaged (the owner, 2026-12-25, #627), and one that takes from two conditions is a movement for
 * each. The answer has, per issue and in their order, what one piece of it cost: the averages of the
 * conditions it took from, weighed by how many it took of each. A condition without a known cost
 * adds nothing to it, as a part without one adds nothing to a build (ADR 0015).
 *
 * The parts are locked (in id order) before any balance is read, as a single movement does. The
 * whole batch is refused, with the codes a single issue has, when a part or a location is not
 * usable, a fraction is issued of a part that is not divisible (`fractional-quantity-not-allowed`)
 * or a location holds less of a part than the batch takes from it (`insufficient-stock`).
 */
export async function issueQuantitiesWithinTx(
  tx: Prisma.TransactionClient,
  input: {
    workspaceId: string;
    createdByUserId: string | null;
    issues: Array<{
      partId: string;
      fromLocationId: string;
      quantity: Prisma.Decimal;
      note: string | null;
    }>;
    /**
     * The issues consume stock reserved for them (a build's assembly): reserved goes down with the
     * stock in the same statement, so reserved never stands above stock, not even in between
     * (the database's rule, #381).
     */
    releaseReserved?: boolean;
    /** The build whose assembly issues the stock, recorded on every movement (#468). */
    buildId?: string | null;
  }
): Promise<UnitCosts[]> {
  if (input.issues.length === 0) return [];

  const perPart = new Map<string, Prisma.Decimal>();
  const perPartLocation = new Map<
    string,
    { partId: string; locationId: string; quantity: Prisma.Decimal }
  >();
  for (const issue of input.issues) {
    perPart.set(issue.partId, (perPart.get(issue.partId) ?? new Prisma.Decimal(0)).plus(issue.quantity));
    const key = getPartLocationKey(issue.partId, issue.fromLocationId);
    const pair = perPartLocation.get(key);
    if (pair) {
      pair.quantity = pair.quantity.plus(issue.quantity);
    } else {
      perPartLocation.set(key, {
        partId: issue.partId,
        locationId: issue.fromLocationId,
        quantity: issue.quantity
      });
    }
  }
  const partIds = [...perPart.keys()];

  const locked = await tx.$queryRaw<
    Array<{
      id: string;
      divisible: boolean;
      avgNetCostPrimary: Prisma.Decimal | null;
      avgGrossCostPrimary: Prisma.Decimal | null;
    }>
  >`
    SELECT id, divisible, "avgNetCostPrimary", "avgGrossCostPrimary"
    FROM "Part"
    WHERE "workspaceId" = ${input.workspaceId}
      AND id IN (${Prisma.join(partIds)})
    ORDER BY id
    FOR UPDATE
  `;
  if (locked.length !== partIds.length) {
    throw new Error("part-not-found");
  }
  const partsById = new Map(locked.map((part) => [part.id, part]));
  for (const issue of input.issues) {
    if (issue.quantity.lessThanOrEqualTo(0)) {
      throw new Error("invalid-quantity");
    }
    if (!partsById.get(issue.partId)!.divisible && !issue.quantity.isInteger()) {
      throw new Error("fractional-quantity-not-allowed");
    }
  }

  await assertMovementLocations(tx, {
    workspaceId: input.workspaceId,
    locationIds: [...perPartLocation.values()].map((pair) => pair.locationId)
  });

  const [stockRows, costsByPart] = await Promise.all([
    tx.partLocationStock.findMany({
      where: { workspaceId: input.workspaceId, partId: { in: partIds } },
      select: { partId: true, locationId: true, ...conditionQuantitySelect }
    }),
    getConditionCostsForParts(tx, { workspaceId: input.workspaceId, partIds })
  ]);
  const balances = new Map(
    stockRows.map((row) => [getPartLocationKey(row.partId, row.locationId), new Prisma.Decimal(row.quantity)])
  );
  for (const [key, { quantity }] of perPartLocation) {
    if ((balances.get(key) ?? new Prisma.Decimal(0)).lessThan(quantity)) {
      throw new Error("insufficient-stock");
    }
  }

  const available = new Map(
    stockRows.map((row) => [getPartLocationKey(row.partId, row.locationId), toConditionQuantities(row)])
  );
  const takes = input.issues.map((issue) => ({
    issue,
    taken: takeInBuildOrder(
      available.get(getPartLocationKey(issue.partId, issue.fromLocationId))!,
      issue.quantity
    )
  }));

  await tx.inventoryEntry.createMany({
    data: takes.flatMap(({ issue, taken }) =>
      taken.map(({ condition, quantity }) => ({
        workspaceId: input.workspaceId,
        partId: issue.partId,
        entryType: "ISSUE" as const,
        quantity,
        condition,
        fromLocationId: issue.fromLocationId,
        toLocationId: null,
        note: normalizeOptionalText(issue.note),
        createdByUserId: input.createdByUserId,
        buildId: input.buildId ?? null
      }))
    )
  });

  await applyMovementsToLocationStock(tx, {
    workspaceId: input.workspaceId,
    movements: takes.flatMap(({ issue, taken }) =>
      taken.map(({ condition, quantity }) => ({
        partId: issue.partId,
        entryType: "ISSUE" as const,
        quantity,
        fromLocationId: issue.fromLocationId,
        toLocationId: null,
        condition
      }))
    )
  });

  for (const { amount, keys } of groupByAmount(perPart)) {
    await tx.part.updateMany({
      where: { workspaceId: input.workspaceId, id: { in: keys } },
      data: input.releaseReserved
        ? { currentStock: { decrement: amount }, reservedQty: { decrement: amount } }
        : { currentStock: { decrement: amount } }
    });
  }

  // Taking pieces of one condition changes the mix, and with it the average over all of them.
  await refreshPartAverages(tx, { workspaceId: input.workspaceId, partIds: [...costsByPart.keys()] });

  return takes.map(({ issue, taken }) =>
    getTakenUnitCosts(
      issue.quantity,
      taken.map(({ condition, quantity }) => ({
        quantity,
        cost: getConditionCost(partsById.get(issue.partId)!, costsByPart.get(issue.partId), condition)
      }))
    )
  );
}

/** What one piece of a take cost, over the conditions it took from; null when none has a cost. */
function getTakenUnitCosts(
  total: Prisma.Decimal,
  taken: Array<{ quantity: Prisma.Decimal; cost: UnitCosts }>
): UnitCosts {
  const perPiece = (kind: "net" | "gross") => {
    const known = taken.filter(({ cost }) => cost[kind] !== null);
    if (known.length === 0) return null;
    if (taken.length === 1) return known[0]!.cost[kind];
    return known
      .reduce((sum, { quantity, cost }) => sum.plus(quantity.times(cost[kind]!)), new Prisma.Decimal(0))
      .div(total)
      .toDecimalPlaces(UNIT_AMOUNT_DECIMALS);
  };
  return { net: perPiece("net"), gross: perPiece("gross") };
}

/**
 * `getPartLocationBalancesWithDb` for many parts in one query (refs #380), from the stored balances
 * (#378): per part, its balance at every location its movements touched. Each part's locations are
 * listed in the order stock first reached them. A part with no movements is absent.
 */
export async function getLocationBalancesForParts(
  db: Prisma.TransactionClient,
  input: { workspaceId: string; partIds: string[] }
) {
  const byPart = new Map<string, Map<string, Prisma.Decimal>>();
  const partIds = [...new Set(input.partIds)];
  if (partIds.length === 0) return byPart;

  const rows = await db.partLocationStock.findMany({
    where: { workspaceId: input.workspaceId, partId: { in: partIds } },
    orderBy: [{ partId: "asc" }, { createdAt: "asc" }, { locationId: "asc" }],
    select: { partId: true, locationId: true, quantity: true }
  });

  for (const row of rows) {
    const balances = byPart.get(row.partId) ?? new Map<string, Prisma.Decimal>();
    balances.set(row.locationId, new Prisma.Decimal(row.quantity));
    byPart.set(row.partId, balances);
  }
  return byPart;
}

/**
 * `getPartLocationAvailableBalancesWithDb` for many parts in two queries (refs #380): per part,
 * each location's balance minus the hard reservations held there.
 */
export async function getLocationAvailableBalancesForParts(
  db: Prisma.TransactionClient,
  input: { workspaceId: string; partIds: string[] }
) {
  const partIds = [...new Set(input.partIds)];
  const [balancesByPart, reservedRows] = await Promise.all([
    getLocationBalancesForParts(db, { workspaceId: input.workspaceId, partIds }),
    partIds.length === 0
      ? []
      : db.buildDesignatorAssignment.groupBy({
          by: ["partId", "sourceLocationId"],
          where: {
            workspaceId: input.workspaceId,
            partId: { in: partIds },
            sourceLocationId: { not: null },
            ...heldReservationWhere
          },
          _sum: { quantity: true }
        })
  ]);

  const reserved = new Map<string, Prisma.Decimal>();
  for (const row of reservedRows) {
    if (row.partId && row.sourceLocationId) {
      reserved.set(
        getPartLocationKey(row.partId, row.sourceLocationId),
        row._sum.quantity ?? new Prisma.Decimal(0)
      );
    }
  }

  const availableByPart = new Map<string, Map<string, Prisma.Decimal>>();
  for (const [partId, balances] of balancesByPart) {
    const available = new Map<string, Prisma.Decimal>();
    for (const [locationId, balance] of balances) {
      available.set(
        locationId,
        balance.minus(reserved.get(getPartLocationKey(partId, locationId)) ?? 0)
      );
    }
    availableByPart.set(partId, available);
  }
  return availableByPart;
}

export async function getPartLocationAvailableBalances(input: {
  workspaceId: string;
  partId: string;
}) {
  return getPartLocationAvailableBalancesWithDb(workspaceDb(input.workspaceId), input);
}

/**
 * Per-location balance minus the hard reservation currently held at that specific location, so
 * pickers can show what is truly still usable there (ADR 0021/0023, refs #172). A build's
 * `reservedQty` is a part-level aggregate, but each unit of it traces back to the source location
 * on its (not-yet-assembled) `BuildDesignatorAssignment` row once the build is `STARTED`/
 * `IN_PROGRESS` — that link is what lets the aggregate be attributed back to a location.
 */
export async function getPartLocationAvailableBalancesWithDb(
  db: Prisma.TransactionClient,
  input: {
    workspaceId: string;
    partId: string;
  }
) {
  const [balances, reservedByLocation] = await Promise.all([
    getPartLocationBalancesWithDb(db, input),
    getReservedQuantitiesByLocationWithDb(db, input)
  ]);

  const available = new Map<string, Prisma.Decimal>();
  for (const [locationId, balance] of balances) {
    const reserved = reservedByLocation.get(locationId) ?? new Prisma.Decimal(0);
    available.set(locationId, balance.minus(reserved));
  }
  return available;
}

/** A designator assignment holds a hard reservation until it is assembled, while its build runs. */
const heldReservationWhere = {
  assembled: false,
  buildLineItem: { build: { state: { in: ["STARTED" as const, "IN_PROGRESS" as const] } } }
} satisfies Prisma.BuildDesignatorAssignmentWhereInput;

/**
 * Hard reservations held at any of `locationIds`, per part and location: the same figure
 * `getPartLocationAvailableBalancesWithDb` subtracts, for many parts at once.
 */
export async function getReservedQuantitiesAtLocations(
  input: {
    workspaceId: string;
    locationIds: string[];
  },
  db: Prisma.TransactionClient = workspaceDb(input.workspaceId)
) {
  const rows = await db.buildDesignatorAssignment.groupBy({
    by: ["partId", "sourceLocationId"],
    where: {
      workspaceId: input.workspaceId,
      partId: { not: null },
      sourceLocationId: { in: input.locationIds },
      ...heldReservationWhere
    },
    _sum: { quantity: true }
  });

  const reserved = new Map<string, Prisma.Decimal>();
  for (const row of rows) {
    if (row.partId && row.sourceLocationId) {
      reserved.set(
        getPartLocationKey(row.partId, row.sourceLocationId),
        row._sum.quantity ?? new Prisma.Decimal(0)
      );
    }
  }
  return reserved;
}

export function getPartLocationKey(partId: string, locationId: string) {
  return `${partId}:${locationId}`;
}

async function getReservedQuantitiesByLocationWithDb(
  db: Prisma.TransactionClient,
  input: {
    workspaceId: string;
    partId: string;
  }
) {
  const rows = await db.buildDesignatorAssignment.groupBy({
    by: ["sourceLocationId"],
    where: {
      workspaceId: input.workspaceId,
      partId: input.partId,
      sourceLocationId: { not: null },
      ...heldReservationWhere
    },
    _sum: { quantity: true }
  });

  const reserved = new Map<string, Prisma.Decimal>();
  for (const row of rows) {
    if (row.sourceLocationId) {
      reserved.set(row.sourceLocationId, row._sum.quantity ?? new Prisma.Decimal(0));
    }
  }
  return reserved;
}

/**
 * A transfer that dips into stock already held by a hard reservation (a started build's
 * not-yet-assembled `BuildDesignatorAssignment` rows) would otherwise leave that reservation
 * pointing at a location with no physical stock left to cover it, producing negative available
 * quantity there. Compute how much reserved stock the transfer must carry along with it so the
 * source location's available quantity never drops below zero (in the part's unit, #418).
 */
async function computeReservationUnitsToRelocate(
  db: Prisma.TransactionClient,
  input: {
    workspaceId: string;
    partId: string;
    locationId: string;
    transferQuantity: Prisma.Decimal;
  }
) {
  const [balances, reservedByLocation] = await Promise.all([
    getPartLocationBalancesWithDb(db, input),
    getReservedQuantitiesByLocationWithDb(db, input)
  ]);

  const balance = balances.get(input.locationId) ?? new Prisma.Decimal(0);
  const reserved = reservedByLocation.get(input.locationId) ?? new Prisma.Decimal(0);
  const available = balance.minus(reserved);
  const deficit = input.transferQuantity.minus(available);

  if (deficit.lessThanOrEqualTo(0)) {
    return { toRelocate: new Prisma.Decimal(0), free: available };
  }

  return { toRelocate: deficit.greaterThan(reserved) ? reserved : deficit, free: available };
}

/**
 * Moves the oldest not-yet-assembled reservations at `fromLocationId` onto `toLocationId` so a
 * transfer that consumed reserved stock keeps the build's future assembly sourcing correct: whole
 * rows, oldest first, until they hold at least `quantityToRelocate` (a row of a divisible part may
 * hold a fraction, #418).
 *
 * A row follows whole (ADR 0036), so it may need more than the transfer brought: a transfer that
 * would leave either location holding less than is reserved there is refused with
 * `stock-reserved-by-build`, naming the free quantity at the source and the builds holding the rest
 * (#460). It runs after the movement is booked, so the balances read are the new ones; the caller's
 * transaction rolls back on the refusal, so nothing moves.
 */
async function relocateReservationsForTransfer(
  db: Prisma.TransactionClient,
  input: {
    workspaceId: string;
    partId: string;
    fromLocationId: string;
    toLocationId: string;
    quantityToRelocate: Prisma.Decimal;
    transferQuantity: Prisma.Decimal;
    freeAtSource: Prisma.Decimal;
  }
) {
  const rows = await db.buildDesignatorAssignment.findMany({
    where: {
      workspaceId: input.workspaceId,
      partId: input.partId,
      sourceLocationId: input.fromLocationId,
      assembled: false,
      buildLineItem: { build: { state: { in: ["STARTED", "IN_PROGRESS"] } } }
    },
    select: { id: true, quantity: true },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }]
  });

  const ids: string[] = [];
  let moved = new Prisma.Decimal(0);
  for (const row of rows) {
    if (moved.greaterThanOrEqualTo(input.quantityToRelocate)) break;
    ids.push(row.id);
    moved = moved.plus(row.quantity);
  }

  if (ids.length === 0) {
    return;
  }

  const [balances, reservedByLocation] = await Promise.all([
    getPartLocationBalancesWithDb(db, input),
    getReservedQuantitiesByLocationWithDb(db, input)
  ]);
  const zero = new Prisma.Decimal(0);
  const sourceShort = (balances.get(input.fromLocationId) ?? zero).lessThan(
    (reservedByLocation.get(input.fromLocationId) ?? zero).minus(moved)
  );
  const destinationShort = (balances.get(input.toLocationId) ?? zero).lessThan(
    (reservedByLocation.get(input.toLocationId) ?? zero).plus(moved)
  );

  if (sourceShort || destinationShort) {
    throw await createStockReservedError(db, {
      workspaceId: input.workspaceId,
      partId: input.partId,
      locationId: input.fromLocationId,
      requestedQuantity: input.transferQuantity,
      freeQuantity: input.freeAtSource
    });
  }

  await db.buildDesignatorAssignment.updateMany({
    where: { id: { in: ids } },
    data: { sourceLocationId: input.toLocationId }
  });
}

function normalizeOptionalText(value: string | null) {
  const normalized = value?.trim();
  return normalized ? normalized : null;
}

export type InventoryHistoryItem = {
  id: string;
  entryType: "RECEIPT" | "ISSUE" | "TRANSFER" | "ADJUSTMENT";
  quantity: string;
  /** The condition of the pieces moved (#627). */
  condition: StockCondition;
  /** On a change of condition, what the pieces became; null for any other movement. */
  toCondition: StockCondition | null;
  fromLocationName: string | null;
  toLocationName: string | null;
  /** Set on adjustments only (#416). */
  adjustmentReason: InventoryAdjustmentReason | null;
  /** The net cost per unit in the primary currency, as recorded with the movement (#412). */
  unitCost: string | null;
  /** The cost was taken from the part's average cost: the movement brought none (#412). */
  costFromAverage: boolean;
  note: string | null;
  /** When it happened (#788): the date given for it, else when it was entered. */
  occurredAt: string;
  createdAt: string;
  authorName: string | null;
  /** The rate a receipt's foreign-currency cost was converted at (#411); null otherwise. */
  exchangeRate: ReceiptExchangeRate | null;
} & MovementSource;

/**
 * Where a movement came from (#468): the purchase order (and its item) a receipt received or an
 * issue returned to the supplier (#423), or the build whose assembly issued it or whose output it is.
 * Both null for a movement recorded by hand, by a stock-take, or booked before #468.
 */
export type MovementSource = {
  purchaseOrder: { id: string; orderNumber: string | null; itemId: string } | null;
  build: { id: string; designName: string; revisionNumber: number } | null;
  /** The movement this one took back, for a delivery (#713) or a return (#748) undone on its order. */
  undoesEntryId: string | null;
};

const orderItemSourceSelect = {
  select: { id: true, purchaseOrder: { select: { id: true, orderNumber: true } } }
} satisfies Prisma.PurchaseOrderItemDefaultArgs;

const movementSourceSelect = {
  undoesEntryId: true,
  purchaseOrderItem: orderItemSourceSelect,
  purchaseOrderReturn: { select: { purchaseOrderItem: orderItemSourceSelect } },
  undoesEntry: { select: { purchaseOrderReturn: { select: { purchaseOrderItem: orderItemSourceSelect } } } },
  build: {
    select: { id: true, designRevision: { select: { revisionNumber: true, design: { select: { name: true } } } } }
  }
} satisfies Prisma.InventoryEntrySelect;

function toMovementSource(
  entry: Prisma.InventoryEntryGetPayload<{ select: typeof movementSourceSelect }>
): MovementSource {
  const orderReturn = entry.purchaseOrderReturn ?? entry.undoesEntry?.purchaseOrderReturn;
  const orderItem = entry.purchaseOrderItem ?? orderReturn?.purchaseOrderItem;
  return {
    purchaseOrder: orderItem
      ? {
          id: orderItem.purchaseOrder.id,
          orderNumber: orderItem.purchaseOrder.orderNumber,
          itemId: orderItem.id
        }
      : null,
    build: entry.build
      ? {
          id: entry.build.id,
          designName: entry.build.designRevision.design.name,
          revisionNumber: entry.build.designRevision.revisionNumber
        }
      : null,
    undoesEntryId: entry.undoesEntryId
  };
}

/** 1 `currency` in the primary currency, where the rate came from, and the day it is for (#411). */
export type ReceiptExchangeRate = {
  rate: string;
  currency: string;
  source: "PROVIDER" | "MANUAL";
  date: string;
};

function toReceiptExchangeRate(entry: {
  exchangeRate: Prisma.Decimal | null;
  exchangeRateSource: "PROVIDER" | "MANUAL" | null;
  exchangeRateDate: Date | null;
  costCurrency: string | null;
}): ReceiptExchangeRate | null {
  if (!entry.exchangeRate || !entry.exchangeRateSource || !entry.costCurrency) return null;
  return {
    rate: entry.exchangeRate.toString(),
    currency: entry.costCurrency,
    source: entry.exchangeRateSource,
    date: entry.exchangeRateDate?.toISOString().slice(0, 10) ?? ""
  };
}

type MovementPosition = { at: Date; createdAt: Date; id: string };

/**
 * One page of a part's movements in the order they happened (#788): by the day given for each, else by
 * when it was entered; those of one moment in the order entered. Prisma cannot sort by the first of two
 * columns that is set, so the database is asked for the ids. It sorts one part's movements only, which
 * an index gives it. `after` is the last one of the page before.
 */
async function readMovementPositions(input: {
  workspaceId: string;
  partId: string;
  adjustmentReason?: InventoryAdjustmentReason | null;
  dir: "asc" | "desc";
  after?: MovementPosition | null;
  limit: number;
}): Promise<MovementPosition[]> {
  const direction = input.dir === "asc" ? Prisma.sql`ASC` : Prisma.sql`DESC`;
  const { after } = input;
  const isAfter = after
    ? Prisma.sql`AND (at, "createdAt", id) ${input.dir === "asc" ? Prisma.sql`>` : Prisma.sql`<`}
        (${after.at}::timestamp, ${after.createdAt}::timestamp, ${after.id})`
    : Prisma.empty;
  const reason = getAdjustmentReasonFilter(input.adjustmentReason).adjustmentReason
    ? Prisma.sql`AND "entryType" = 'ADJUSTMENT' AND "adjustmentReason"::text = ${input.adjustmentReason}`
    : Prisma.empty;

  return workspaceDb(input.workspaceId).$queryRaw<MovementPosition[]>`
    SELECT at, "createdAt", id
    FROM (
      SELECT COALESCE("occurredAt", "createdAt") AS at, "createdAt", id
      FROM "InventoryEntry"
      WHERE "workspaceId" = ${input.workspaceId} AND "partId" = ${input.partId} ${reason}
    ) AS movement
    WHERE TRUE ${isAfter}
    ORDER BY at ${direction}, "createdAt" ${direction}, id ${direction}
    LIMIT ${input.limit}
  `;
}

/** The rows of a page of movements, in the page's order. */
function inPageOrder<Row extends { id: string }>(positions: Array<{ id: string }>, rows: Row[]): Row[] {
  const byId = new Map(rows.map((row) => [row.id, row]));
  return positions.flatMap(({ id }) => byId.get(id) ?? []);
}

/**
 * A part's latest 50 movements, newest first — what the movement-history dialog shows. With
 * `adjustmentReason`, only the adjustments made for that reason (#416).
 */
export async function getPartInventoryHistory(input: {
  workspaceId: string;
  partId: string;
  adjustmentReason?: InventoryAdjustmentReason | null;
}): Promise<InventoryHistoryItem[]> {
  const positions = await readMovementPositions({ ...input, dir: "desc", limit: 50 });
  const entries = await workspaceDb(input.workspaceId).inventoryEntry.findMany({
    where: { workspaceId: input.workspaceId, id: { in: positions.map(({ id }) => id) } },
    select: {
      id: true,
      entryType: true,
      quantity: true,
      condition: true,
      toCondition: true,
      adjustmentReason: true,
      unitCost: true,
      unitCostPrimary: true,
      note: true,
      occurredAt: true,
      createdAt: true,
      costCurrency: true,
      exchangeRate: true,
      exchangeRateSource: true,
      exchangeRateDate: true,
      fromLocation: { select: { name: true } },
      toLocation: { select: { name: true } },
      createdByUser: { select: { name: true } },
      ...movementSourceSelect
    }
  });

  return inPageOrder(positions, entries).map((entry) => ({
    id: entry.id,
    entryType: entry.entryType,
    quantity: entry.quantity.toString(),
    condition: entry.condition,
    toCondition: entry.toCondition,
    fromLocationName: entry.fromLocation?.name ?? null,
    toLocationName: entry.toLocation?.name ?? null,
    adjustmentReason: entry.adjustmentReason,
    unitCost: formatUnitCost(entry.unitCostPrimary),
    costFromAverage: isCostFromAverage(entry),
    note: entry.note,
    occurredAt: (entry.occurredAt ?? entry.createdAt).toISOString(),
    createdAt: entry.createdAt.toISOString(),
    authorName: entry.createdByUser?.name ?? null,
    exchangeRate: toReceiptExchangeRate(entry),
    ...toMovementSource(entry)
  }));
}

/** The history filter for one adjustment reason; none when no reason is asked for. */
function getAdjustmentReasonFilter(
  reason: InventoryAdjustmentReason | null | undefined
): Prisma.InventoryEntryWhereInput {
  if (!reason) {
    return {};
  }
  if (!isInventoryAdjustmentReason(reason)) {
    throw new Error("invalid-adjustment-reason");
  }
  return { entryType: "ADJUSTMENT", adjustmentReason: reason };
}

async function lockPartRow(
  db: Prisma.TransactionClient,
  input: {
    workspaceId: string;
    partId: string;
  }
) {
  const lockedParts = await db.$queryRaw<Array<{ id: string }>>`
    SELECT id
    FROM "Part"
    WHERE id = ${input.partId}
      AND "workspaceId" = ${input.workspaceId}
    FOR UPDATE
  `;

  if (lockedParts.length === 0) {
    throw new Error("part-not-found");
  }
}

/** Throws `part-not-found` unless the part belongs to the workspace. */
export async function assertPartInWorkspace(input: { workspaceId: string; partId: string }) {
  const part = await workspaceDb(input.workspaceId).part.findFirst({
    where: { id: input.partId, workspaceId: input.workspaceId },
    select: { id: true }
  });

  if (!part) {
    throw new Error("part-not-found");
  }
}

/** How many pieces are in one condition (#627). */
export type ConditionQuantity = { condition: StockCondition; quantity: string };

export type PartStockBalance = {
  locationId: string;
  quantity: string;
  availableQuantity: string;
  /** The balance split by condition; only conditions with pieces there. */
  conditions: ConditionQuantity[];
};

/** A part's pieces in one condition over all locations, with their average net cost (#627). */
export type PartConditionStock = ConditionQuantity & {
  /** In the primary currency, 2 to 4 decimals; null when not known. */
  avgNetCost: string | null;
};

export type PartStockBreakdown = { balances: PartStockBalance[]; conditions: PartConditionStock[] };

/**
 * A part's balance and available quantity per location: every location a movement of the part
 * touched, so a balance may be zero.
 */
export async function getPartStockBalances(input: {
  workspaceId: string;
  partId: string;
}): Promise<PartStockBalance[]> {
  return (await getPartStockBreakdown(input)).balances;
}

/** The part stock breakdown: `getPartStockBalances`, and the part's pieces per condition (#627). */
export async function getPartStockBreakdown(input: {
  workspaceId: string;
  partId: string;
}): Promise<PartStockBreakdown> {
  const db = workspaceDb(input.workspaceId);
  const [stockByLocation, reservedByLocation, part, costsByPart] = await Promise.all([
    getPartConditionStockWithDb(db, input),
    getReservedQuantitiesByLocationWithDb(db, input),
    db.part.findFirst({
      where: { id: input.partId, workspaceId: input.workspaceId },
      select: { avgNetCostPrimary: true, avgGrossCostPrimary: true }
    }),
    getConditionCostsForParts(db, { workspaceId: input.workspaceId, partIds: [input.partId] })
  ]);

  const balances = [...stockByLocation.entries()].map(([locationId, quantities]) => {
    const quantity = getTotalQuantity(quantities);
    return {
      locationId,
      quantity: quantity.toString(),
      availableQuantity: quantity.minus(reservedByLocation.get(locationId) ?? 0).toString(),
      conditions: toConditionSplit(quantities)
    };
  });
  const onHand = [...stockByLocation.values()].reduce(addConditionQuantities, emptyConditionQuantities());

  return {
    balances,
    conditions: toConditionSplit(onHand).map((row) => ({
      ...row,
      avgNetCost: part
        ? formatUnitCost(getConditionCost(part, costsByPart.get(input.partId), row.condition).net)
        : null
    }))
  };
}

export type InventoryEntryDetail = {
  id: string;
  partId: string;
  entryType: InventoryEntryType;
  quantity: string;
  condition: StockCondition;
  toCondition: StockCondition | null;
  fromLocationId: string | null;
  fromLocationName: string | null;
  toLocationId: string | null;
  toLocationName: string | null;
  adjustmentReason: InventoryAdjustmentReason | null;
  unitCost: string | null;
  costFromAverage: boolean;
  note: string | null;
  /** When it happened (#788): the date given for it, else when it was entered. */
  occurredAt: string;
  createdAt: string;
  authorName: string | null;
  exchangeRate: ReceiptExchangeRate | null;
} & MovementSource;

/** A recorded unit cost as the history shows it: 2 to 4 decimals (Q17, #414), or null for none. */
function formatUnitCost(value: Prisma.Decimal | null) {
  return value === null ? null : trimUnitAmount(new Prisma.Decimal(value).toFixed(UNIT_AMOUNT_DECIMALS));
}

const inventoryEntryDetailSelect = {
  id: true,
  partId: true,
  entryType: true,
  quantity: true,
  condition: true,
  toCondition: true,
  fromLocationId: true,
  toLocationId: true,
  adjustmentReason: true,
  unitCost: true,
  unitCostPrimary: true,
  note: true,
  occurredAt: true,
  createdAt: true,
  costCurrency: true,
  exchangeRate: true,
  exchangeRateSource: true,
  exchangeRateDate: true,
  fromLocation: { select: { name: true } },
  toLocation: { select: { name: true } },
  createdByUser: { select: { name: true } },
  ...movementSourceSelect
} satisfies Prisma.InventoryEntrySelect;

function toInventoryEntryDetail(
  entry: Prisma.InventoryEntryGetPayload<{ select: typeof inventoryEntryDetailSelect }>
): InventoryEntryDetail {
  return {
    id: entry.id,
    partId: entry.partId,
    entryType: entry.entryType,
    quantity: entry.quantity.toString(),
    condition: entry.condition,
    toCondition: entry.toCondition,
    fromLocationId: entry.fromLocationId,
    fromLocationName: entry.fromLocation?.name ?? null,
    toLocationId: entry.toLocationId,
    toLocationName: entry.toLocation?.name ?? null,
    adjustmentReason: entry.adjustmentReason,
    unitCost: formatUnitCost(entry.unitCostPrimary),
    costFromAverage: isCostFromAverage(entry),
    note: entry.note,
    occurredAt: (entry.occurredAt ?? entry.createdAt).toISOString(),
    createdAt: entry.createdAt.toISOString(),
    authorName: entry.createdByUser?.name ?? null,
    exchangeRate: toReceiptExchangeRate(entry),
    ...toMovementSource(entry)
  };
}

/** One inventory entry of the workspace, with its locations' and author's names. */
export async function getInventoryEntryDetail(input: { workspaceId: string; entryId: string }) {
  const entry = await workspaceDb(input.workspaceId).inventoryEntry.findFirst({
    where: { id: input.entryId, workspaceId: input.workspaceId },
    select: inventoryEntryDetailSelect
  });

  if (!entry) {
    throw new Error("inventory-entry-not-found");
  }

  return toInventoryEntryDetail(entry);
}

/** Without `at`, from a page read before movements had a date of their own (#788): the two were one. */
type InventoryEntryCursor = { at?: string; createdAt: string; id: string };

/**
 * A part's movement history one page at a time (#280), by the day of each movement (#788), newest
 * first by default — the paged form
 * of `getPartInventoryHistory`, which the movement-history dialog reads as its latest 50. With
 * `adjustmentReason`, only the adjustments made for that reason (#416); `totalCount` still counts
 * every movement of the part.
 */
export async function getPartInventoryHistoryPage(input: {
  workspaceId: string;
  partId: string;
  cursor?: string | null;
  pageSize?: number | null;
  sortDir?: "asc" | "desc";
  adjustmentReason?: InventoryAdjustmentReason | null;
}): Promise<ListPage<InventoryEntryDetail>> {
  await assertPartInWorkspace(input);

  const limit = getListPageSize(input.pageSize);
  const dir = input.sortDir === "asc" ? "asc" : "desc";
  const partWhere: Prisma.InventoryEntryWhereInput = {
    workspaceId: input.workspaceId,
    partId: input.partId
  };
  const baseWhere: Prisma.InventoryEntryWhereInput = {
    ...partWhere,
    ...getAdjustmentReasonFilter(input.adjustmentReason)
  };
  const after = parseInventoryEntryCursor(input.cursor);

  const filtered = Boolean(input.adjustmentReason);
  const [totalCount, filteredCount, positions] = await Promise.all([
    workspaceDb(input.workspaceId).inventoryEntry.count({ where: partWhere }),
    filtered ? workspaceDb(input.workspaceId).inventoryEntry.count({ where: baseWhere }) : null,
    readMovementPositions({ ...input, dir, after, limit: limit + 1 })
  ]);
  const page = positions.slice(0, limit);
  const rows = await workspaceDb(input.workspaceId).inventoryEntry.findMany({
    where: { workspaceId: input.workspaceId, id: { in: page.map(({ id }) => id) } },
    select: inventoryEntryDetailSelect
  });
  const items = inPageOrder(page, rows).map(toInventoryEntryDetail);

  const last = page.at(-1);
  const nextCursor =
    positions.length > limit && last
      ? encodeListCursor<InventoryEntryCursor>({
          at: last.at.toISOString(),
          createdAt: last.createdAt.toISOString(),
          id: last.id
        })
      : null;

  return { items, nextCursor, totalCount, filteredCount: filteredCount ?? totalCount };
}

/** A cursor this module encoded, or null for none or for one that is not (it restarts the list). */
function parseInventoryEntryCursor(cursor: string | null | undefined): MovementPosition | null {
  const decoded = decodeListCursor<Partial<InventoryEntryCursor>>(cursor);

  if (
    typeof decoded?.createdAt !== "string" ||
    typeof decoded.id !== "string" ||
    Number.isNaN(Date.parse(decoded.createdAt))
  ) {
    return null;
  }

  const createdAt = new Date(decoded.createdAt);
  const at = typeof decoded.at === "string" && !Number.isNaN(Date.parse(decoded.at)) ? new Date(decoded.at) : createdAt;
  return { at, createdAt, id: decoded.id };
}
