import "server-only";

import { Prisma } from "@/generated/prisma/client";
import { groupByAmount } from "@/server/db/groupByAmount";
import { workspaceDb } from "@/server/db/prisma";
import { parseDecimalInput } from "@/server/numbers";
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

export type InventoryEntryType = "RECEIPT" | "ISSUE" | "TRANSFER" | "ADJUSTMENT";

export type CreateInventoryEntryInput = {
  workspaceId: string;
  partId: string;
  entryType: InventoryEntryType;
  quantity: string;
  fromLocationId?: string | null;
  toLocationId?: string | null;
  note?: string | null;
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
};

export async function createInventoryEntry(input: CreateInventoryEntryInput) {
  return workspaceDb(input.workspaceId).$transaction((tx) => createInventoryEntryWithinTx(tx, input));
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
  const nextEntryShape = {
    fromLocationId: input.fromLocationId ?? null,
    toLocationId: input.toLocationId ?? null
  };

  validateEntryShape(input.entryType, nextEntryShape);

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

    await assertLocationBalanceRules(tx, {
      workspaceId: input.workspaceId,
      partId: input.partId,
      entryType: input.entryType,
      quantity,
      fromLocationId: locations.fromLocationId,
      toLocationId: locations.toLocationId
    });

    const relocation =
      input.entryType === "TRANSFER" && locations.fromLocationId
        ? await computeReservationUnitsToRelocate(tx, {
            workspaceId: input.workspaceId,
            partId: input.partId,
            locationId: locations.fromLocationId,
            transferQuantity: quantity
          })
        : null;

    // Unit costs keep 4 decimals, as does the average they feed (#414).
    const unitCost = toUnitAmount(input.unitCost);
    const cost = getMovementCost(
      {
        entryType: input.entryType,
        unitCost,
        unitCostPrimary: toUnitAmount(input.unitCostPrimary),
        unitGrossCostPrimary: toUnitAmount(input.unitGrossCostPrimary)
      },
      quantity,
      part
    );

    const entry = await tx.inventoryEntry.create({
      data: {
        workspaceId: input.workspaceId,
        partId: input.partId,
        entryType: input.entryType,
        quantity,
        fromLocationId: locations.fromLocationId,
        toLocationId: locations.toLocationId,
        note: normalizeOptionalText(input.note ?? null),
        adjustmentReason,
        createdByUserId: input.createdByUserId ?? null,
        unitCost,
        costCurrency: input.costCurrency ?? null,
        unitCostPrimary: cost.unitCostPrimary,
        unitGrossCostPrimary: cost.unitGrossCostPrimary,
        exchangeRate: input.exchangeRate?.rate ?? null,
        exchangeRateSource: input.exchangeRate?.source ?? null,
        exchangeRateDate: input.exchangeRate?.date ?? null,
        purchaseOrderItemId: input.purchaseOrderItemId ?? null,
        buildId: input.buildId ?? null
      }
    });

    await applyMovementToLocationStock(tx, {
      workspaceId: input.workspaceId,
      partId: input.partId,
      entryType: input.entryType,
      quantity,
      fromLocationId: locations.fromLocationId,
      toLocationId: locations.toLocationId
    });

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

    const isReceipt = input.entryType === "RECEIPT";
    const stockBefore = new Prisma.Decimal(part.currentStock);
    const newAvgNet = isReceipt
      ? computeMovingAverage(part.avgNetCostPrimary, stockBefore, cost.unitCostPrimary, quantity)
      : undefined;
    const newAvgGross = isReceipt
      ? computeMovingAverage(part.avgGrossCostPrimary, stockBefore, cost.unitGrossCostPrimary, quantity)
      : undefined;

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
        ...(newAvgNet !== undefined && { avgNetCostPrimary: newAvgNet }),
        ...(newAvgGross !== undefined && { avgGrossCostPrimary: newAvgGross })
      }
    });

    return entry;
  }
}

/**
 * Checks, inside the caller's transaction, that `locationId` is a location a RECEIPT may book into,
 * with the same errors `createInventoryEntryWithinTx` raises. Receiving a purchase order calls it
 * for every item before it writes anything, so one bad item refuses the whole delivery (#370).
 */
export async function assertReceiptLocation(
  tx: Prisma.TransactionClient,
  input: { workspaceId: string; locationId: string | null }
) {
  validateEntryShape("RECEIPT", { fromLocationId: null, toLocationId: input.locationId });
  await getValidatedLocations(tx, {
    workspaceId: input.workspaceId,
    fromLocationId: null,
    toLocationId: input.locationId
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
 * reserved stock, because it carries those reservations along to its destination.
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
}
) {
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

/**
 * The cost a movement records (#412, the owner's decision Q6). A receipt or a positive adjustment
 * that brings no cost of its own (neither `unitCost` nor `unitCostPrimary`) is valued at the part's
 * current average cost, net and gross, and records it; under the moving average that leaves the
 * average as it was. Such an entry is recognised by a primary cost without a `unitCost`
 * ({@link isCostFromAverage}). Every other movement records what it was given.
 */
function getMovementCost(
  input: Pick<CreateInventoryEntryInput, "entryType" | "unitCost" | "unitCostPrimary" | "unitGrossCostPrimary">,
  quantity: Prisma.Decimal,
  part: { avgNetCostPrimary: Prisma.Decimal | null; avgGrossCostPrimary: Prisma.Decimal | null }
) {
  const unitCostPrimary = input.unitCostPrimary ?? null;
  const unitGrossCostPrimary = input.unitGrossCostPrimary ?? null;
  const bringsStock =
    input.entryType === "RECEIPT" || (input.entryType === "ADJUSTMENT" && quantity.greaterThan(0));
  const costless = input.unitCost == null && unitCostPrimary === null && unitGrossCostPrimary === null;

  if (bringsStock && costless) {
    return { unitCostPrimary: part.avgNetCostPrimary, unitGrossCostPrimary: part.avgGrossCostPrimary };
  }

  return { unitCostPrimary, unitGrossCostPrimary };
}

/**
 * Whether an entry's cost was taken from the part's average cost (#412): it has a primary cost but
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
 * The part's average cost after a receipt (ADR 0015). Stock on hand without a known cost — a part
 * with no average yet, such as stock entered by hand — is valued at the first known cost (#457), so
 * that cost becomes the average of the whole stock instead of being averaged in against zero.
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

/**
 * The change a movement makes to the stock at each location: receipts, adjustments and incoming
 * transfers add at the destination; issues and outgoing transfers subtract at the source.
 */
export function getLocationStockDeltas(input: {
  entryType: InventoryEntryType;
  quantity: Prisma.Decimal;
  fromLocationId: string | null;
  toLocationId: string | null;
}) {
  const deltas: Array<{ locationId: string; delta: Prisma.Decimal }> = [];

  if (input.entryType === "RECEIPT" || input.entryType === "ADJUSTMENT") {
    if (input.toLocationId) {
      deltas.push({ locationId: input.toLocationId, delta: input.quantity });
    }
  } else if (input.entryType === "ISSUE") {
    if (input.fromLocationId) {
      deltas.push({ locationId: input.fromLocationId, delta: input.quantity.negated() });
    }
  } else if (input.fromLocationId && input.toLocationId) {
    deltas.push({ locationId: input.fromLocationId, delta: input.quantity.negated() });
    deltas.push({ locationId: input.toLocationId, delta: input.quantity });
  }

  return deltas;
}

/**
 * Books a movement into the stored per-location balances, inside the transaction that writes the
 * movement, so the two never disagree (#378, ADR 0034). Every writer of an `InventoryEntry` calls
 * this with the same movement.
 */
export async function applyMovementToLocationStock(
  tx: Prisma.TransactionClient,
  input: {
    workspaceId: string;
    partId: string;
    entryType: InventoryEntryType;
    quantity: Prisma.Decimal;
    fromLocationId: string | null;
    toLocationId: string | null;
  }
) {
  for (const { locationId, delta } of getLocationStockDeltas(input)) {
    // The row is made at 0 if missing, then the change applied: an upsert would check its proposed
    // insert (the bare delta) against the database's stock rules (#381) before finding the row,
    // and so refuse taking stock out of a row that holds it.
    await tx.partLocationStock.createMany({
      data: [{ workspaceId: input.workspaceId, partId: input.partId, locationId, quantity: 0 }],
      skipDuplicates: true
    });
    await tx.partLocationStock.update({
      where: { partId_locationId: { partId: input.partId, locationId } },
      data: { quantity: { increment: delta } }
    });
  }
}

/**
 * `applyMovementToLocationStock` for many movements at once (#379): the same rows end up with the
 * same balances, in a number of statements that does not grow with the number of movements — one
 * read, one insert for the rows that do not exist yet, and one update per distinct net change.
 * A location a movement touched gets its row even when the net change is zero (ADR 0034).
 */
export async function applyMovementsToLocationStock(
  tx: Prisma.TransactionClient,
  input: {
    workspaceId: string;
    movements: Array<{
      partId: string;
      entryType: InventoryEntryType;
      quantity: Prisma.Decimal;
      fromLocationId: string | null;
      toLocationId: string | null;
    }>;
  }
) {
  const changes = new Map<string, { partId: string; locationId: string; delta: Prisma.Decimal }>();
  for (const movement of input.movements) {
    for (const { locationId, delta } of getLocationStockDeltas(movement)) {
      const key = getPartLocationKey(movement.partId, locationId);
      const change = changes.get(key);
      if (change) {
        change.delta = change.delta.plus(delta);
      } else {
        changes.set(key, { partId: movement.partId, locationId, delta });
      }
    }
  }
  if (changes.size === 0) return;

  const pairs = [...changes.values()];
  const existing = await tx.partLocationStock.findMany({
    where: {
      workspaceId: input.workspaceId,
      partId: { in: [...new Set(pairs.map((pair) => pair.partId))] },
      locationId: { in: [...new Set(pairs.map((pair) => pair.locationId))] }
    },
    select: { partId: true, locationId: true }
  });
  const existingKeys = new Set(existing.map((row) => getPartLocationKey(row.partId, row.locationId)));

  const missing = pairs.filter((pair) => !existingKeys.has(getPartLocationKey(pair.partId, pair.locationId)));
  if (missing.length > 0) {
    await tx.partLocationStock.createMany({
      data: missing.map((pair) => ({
        workspaceId: input.workspaceId,
        partId: pair.partId,
        locationId: pair.locationId,
        quantity: pair.delta
      }))
    });
  }

  const byDelta = groupByAmount(
    new Map(
      pairs
        .filter((pair) => existingKeys.has(getPartLocationKey(pair.partId, pair.locationId)))
        .map((pair) => [pair, pair.delta] as const)
    )
  );
  for (const { amount, keys } of byDelta) {
    await tx.partLocationStock.updateMany({
      where: {
        workspaceId: input.workspaceId,
        OR: keys.map((pair) => ({ partId: pair.partId, locationId: pair.locationId }))
      },
      data: { quantity: { increment: amount } }
    });
  }
}

/**
 * Many issues, inside the caller's transaction (#379): what `createInventoryEntryWithinTx` does for
 * one `ISSUE`, for any number of them, in a number of statements that grows with neither the number
 * of issues nor the number of parts. Each issue is still its own movement with its own note
 * (assembly keeps one per designator, ADR 0024) and its own quantity — one piece, or the fraction a
 * designator of a divisible part takes (#418).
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
) {
  if (input.issues.length === 0) return;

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

  const locked = await tx.$queryRaw<Array<{ id: string; divisible: boolean }>>`
    SELECT id, divisible
    FROM "Part"
    WHERE "workspaceId" = ${input.workspaceId}
      AND id IN (${Prisma.join(partIds)})
    ORDER BY id
    FOR UPDATE
  `;
  if (locked.length !== partIds.length) {
    throw new Error("part-not-found");
  }
  const divisibleById = new Map(locked.map((part) => [part.id, part.divisible]));
  for (const issue of input.issues) {
    if (issue.quantity.lessThanOrEqualTo(0)) {
      throw new Error("invalid-quantity");
    }
    if (!divisibleById.get(issue.partId) && !issue.quantity.isInteger()) {
      throw new Error("fractional-quantity-not-allowed");
    }
  }

  await assertMovementLocations(tx, {
    workspaceId: input.workspaceId,
    locationIds: [...perPartLocation.values()].map((pair) => pair.locationId)
  });

  const balances = await getLocationBalancesForParts(tx, { workspaceId: input.workspaceId, partIds });
  for (const { partId, locationId, quantity } of perPartLocation.values()) {
    const balance = balances.get(partId)?.get(locationId) ?? new Prisma.Decimal(0);
    if (balance.lessThan(quantity)) {
      throw new Error("insufficient-stock");
    }
  }

  await tx.inventoryEntry.createMany({
    data: input.issues.map((issue) => ({
      workspaceId: input.workspaceId,
      partId: issue.partId,
      entryType: "ISSUE" as const,
      quantity: issue.quantity,
      fromLocationId: issue.fromLocationId,
      toLocationId: null,
      note: normalizeOptionalText(issue.note),
      createdByUserId: input.createdByUserId,
      buildId: input.buildId ?? null
    }))
  });

  await applyMovementsToLocationStock(tx, {
    workspaceId: input.workspaceId,
    movements: [...perPartLocation.values()].map((pair) => ({
      partId: pair.partId,
      entryType: "ISSUE" as const,
      quantity: pair.quantity,
      fromLocationId: pair.locationId,
      toLocationId: null
    }))
  });

  for (const { amount, keys } of groupByAmount(perPart)) {
    await tx.part.updateMany({
      where: { workspaceId: input.workspaceId, id: { in: keys } },
      data: input.releaseReserved
        ? { currentStock: { decrement: amount }, reservedQty: { decrement: amount } }
        : { currentStock: { decrement: amount } }
    });
  }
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
  fromLocationName: string | null;
  toLocationName: string | null;
  /** Set on adjustments only (#416). */
  adjustmentReason: InventoryAdjustmentReason | null;
  /** The net cost per unit in the primary currency, as recorded with the movement (#412). */
  unitCost: string | null;
  /** The cost was taken from the part's average cost: the movement brought none (#412). */
  costFromAverage: boolean;
  note: string | null;
  createdAt: string;
  authorName: string | null;
  /** The rate a receipt's foreign-currency cost was converted at (#411); null otherwise. */
  exchangeRate: ReceiptExchangeRate | null;
} & MovementSource;

/**
 * Where a movement came from (#468): the purchase order (and its item) a receipt received, or the
 * build whose assembly issued it or whose output it is. Both null for a movement recorded by hand,
 * by a stock-take, or booked before #468.
 */
export type MovementSource = {
  purchaseOrder: { id: string; orderNumber: string | null; itemId: string } | null;
  build: { id: string; designName: string; revisionNumber: number } | null;
};

const movementSourceSelect = {
  purchaseOrderItem: { select: { id: true, purchaseOrder: { select: { id: true, orderNumber: true } } } },
  build: {
    select: { id: true, designRevision: { select: { revisionNumber: true, design: { select: { name: true } } } } }
  }
} satisfies Prisma.InventoryEntrySelect;

function toMovementSource(
  entry: Prisma.InventoryEntryGetPayload<{ select: typeof movementSourceSelect }>
): MovementSource {
  return {
    purchaseOrder: entry.purchaseOrderItem
      ? {
          id: entry.purchaseOrderItem.purchaseOrder.id,
          orderNumber: entry.purchaseOrderItem.purchaseOrder.orderNumber,
          itemId: entry.purchaseOrderItem.id
        }
      : null,
    build: entry.build
      ? {
          id: entry.build.id,
          designName: entry.build.designRevision.design.name,
          revisionNumber: entry.build.designRevision.revisionNumber
        }
      : null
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

/**
 * A part's latest 50 movements, newest first — what the movement-history dialog shows. With
 * `adjustmentReason`, only the adjustments made for that reason (#416).
 */
export async function getPartInventoryHistory(input: {
  workspaceId: string;
  partId: string;
  adjustmentReason?: InventoryAdjustmentReason | null;
}): Promise<InventoryHistoryItem[]> {
  const entries = await workspaceDb(input.workspaceId).inventoryEntry.findMany({
    where: {
      workspaceId: input.workspaceId,
      partId: input.partId,
      ...getAdjustmentReasonFilter(input.adjustmentReason)
    },
    orderBy: { createdAt: "desc" },
    take: 50,
    select: {
      id: true,
      entryType: true,
      quantity: true,
      adjustmentReason: true,
      unitCost: true,
      unitCostPrimary: true,
      note: true,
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

  return entries.map((entry) => ({
    id: entry.id,
    entryType: entry.entryType,
    quantity: entry.quantity.toString(),
    fromLocationName: entry.fromLocation?.name ?? null,
    toLocationName: entry.toLocation?.name ?? null,
    adjustmentReason: entry.adjustmentReason,
    unitCost: formatUnitCost(entry.unitCostPrimary),
    costFromAverage: isCostFromAverage(entry),
    note: entry.note,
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

export type PartStockBalance = {
  locationId: string;
  quantity: string;
  availableQuantity: string;
};

/**
 * A part's balance and available quantity per location (the part stock breakdown): every location
 * a movement of the part touched, so a balance may be zero.
 */
export async function getPartStockBalances(input: {
  workspaceId: string;
  partId: string;
}): Promise<PartStockBalance[]> {
  const [balances, availableBalances] = await Promise.all([
    getPartLocationBalances(input),
    getPartLocationAvailableBalances(input)
  ]);

  return [...balances.entries()].map(([locationId, quantity]) => ({
    locationId,
    quantity: quantity.toString(),
    availableQuantity: (availableBalances.get(locationId) ?? quantity).toString()
  }));
}

export type InventoryEntryDetail = {
  id: string;
  partId: string;
  entryType: InventoryEntryType;
  quantity: string;
  fromLocationId: string | null;
  fromLocationName: string | null;
  toLocationId: string | null;
  toLocationName: string | null;
  adjustmentReason: InventoryAdjustmentReason | null;
  unitCost: string | null;
  costFromAverage: boolean;
  note: string | null;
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
  fromLocationId: true,
  toLocationId: true,
  adjustmentReason: true,
  unitCost: true,
  unitCostPrimary: true,
  note: true,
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
    fromLocationId: entry.fromLocationId,
    fromLocationName: entry.fromLocation?.name ?? null,
    toLocationId: entry.toLocationId,
    toLocationName: entry.toLocation?.name ?? null,
    adjustmentReason: entry.adjustmentReason,
    unitCost: formatUnitCost(entry.unitCostPrimary),
    costFromAverage: isCostFromAverage(entry),
    note: entry.note,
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

type InventoryEntryCursor = { createdAt: string; id: string };

/**
 * A part's movement history one page at a time (#280), newest first by default — the paged form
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
  const decoded = parseInventoryEntryCursor(input.cursor);
  const after = dir === "asc" ? "gt" : "lt";

  const filtered = Boolean(input.adjustmentReason);
  const [totalCount, filteredCount, rows] = await Promise.all([
    workspaceDb(input.workspaceId).inventoryEntry.count({ where: partWhere }),
    filtered ? workspaceDb(input.workspaceId).inventoryEntry.count({ where: baseWhere }) : null,
    workspaceDb(input.workspaceId).inventoryEntry.findMany({
      where: decoded
        ? {
            AND: [
              baseWhere,
              {
                OR: [
                  { createdAt: { [after]: new Date(decoded.createdAt) } },
                  { createdAt: new Date(decoded.createdAt), id: { [after]: decoded.id } }
                ]
              }
            ]
          }
        : baseWhere,
      orderBy: [{ createdAt: dir }, { id: dir }],
      take: limit + 1,
      select: inventoryEntryDetailSelect
    })
  ]);

  const hasMore = rows.length > limit;
  const items = rows.slice(0, limit).map(toInventoryEntryDetail);
  const last = items[items.length - 1];
  const nextCursor =
    hasMore && last
      ? encodeListCursor<InventoryEntryCursor>({ createdAt: last.createdAt, id: last.id })
      : null;

  return { items, nextCursor, totalCount, filteredCount: filteredCount ?? totalCount };
}

/** A cursor this module encoded, or null for none or for one that is not (it restarts the list). */
function parseInventoryEntryCursor(cursor: string | null | undefined) {
  const decoded = decodeListCursor<Partial<InventoryEntryCursor>>(cursor);

  if (
    typeof decoded?.createdAt !== "string" ||
    typeof decoded.id !== "string" ||
    Number.isNaN(Date.parse(decoded.createdAt))
  ) {
    return null;
  }

  return { createdAt: decoded.createdAt, id: decoded.id };
}
