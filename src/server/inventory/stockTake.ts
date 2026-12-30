import { randomUUID } from "node:crypto";

import "server-only";

import { Prisma } from "@/generated/prisma/client";
import { readPlainDecimal } from "@/lib/plainDecimal";
import { compareStockConditions, type StockCondition } from "@/lib/stockConditions";
import { LARGE_TRANSACTION_OPTIONS, workspaceDb } from "@/server/db/prisma";
import { STORED_DECIMAL_PLACES } from "@/server/numbers";
import {
  assertMovementLocations,
  createInventoryEntryWithinTx,
  getPartLocationKey,
  getReservedQuantitiesAtLocations
} from "@/server/inventory/entryMutations";
import {
  conditionQuantitySelect,
  emptyConditionQuantities,
  getHeldConditions,
  getTotalQuantity,
  resolveHeldCondition,
  toConditionQuantities
} from "@/server/inventory/stockConditions";
import { countUse } from "@/server/telemetry/usage";

/**
 * Stock-take of one storage location (#417, the owner's decision Q9): the user counts the parts held
 * there, sees the difference per part, and posts every difference as a `STOCK_TAKE` adjustment in
 * one step, all of them or none. A part not counted is left as recorded.
 *
 * Each condition of a part is counted on its own (#627, the owner, 2026-12-25), and one not counted
 * is left as recorded too.
 */

/**
 * One counted part, or its pieces in one condition. `condition` may be left out where the location
 * holds the part in at most one. `recordedQuantity` is the quantity recorded at the location when the count was
 * made (#488): when it is given and the recorded quantity has changed since, the count was made
 * against stock that has moved, and the whole stock-take is refused (`stock-changed-during-count`)
 * rather than reversing the movement booked in between. Without it the count is taken as made now.
 */
export type StockTakeCount = {
  partId: string;
  condition?: StockCondition | null;
  countedQuantity: string;
  recordedQuantity?: string | null;
};

export const STOCK_CHANGED_DURING_COUNT = "stock-changed-during-count";

/** A part whose recorded quantity changed after it was counted (#488). */
export type ChangedStockTakePart = {
  partId: string;
  catalogNumber: string;
  /** What the count was made against. */
  countedAgainst: string;
  /** What is recorded now. */
  recordedQuantity: string;
};

/**
 * Stock moved at the location while it was being counted (#488): nothing is recorded, and the
 * answer names the parts, so the count sheet can be reloaded.
 */
export class StockChangedDuringCountError extends Error {
  readonly code = STOCK_CHANGED_DURING_COUNT;

  constructor(readonly parts: ChangedStockTakePart[]) {
    super(STOCK_CHANGED_DURING_COUNT);
    this.name = "StockChangedDuringCountError";
  }

  /** Passed on by the REST and MCP adapters as the error's `details`. */
  get details(): Record<string, string> {
    return {
      partIds: this.parts.map((part) => part.partId).join(","),
      catalogNumbers: this.parts.map((part) => part.catalogNumber).join(", ")
    };
  }
}

/**
 * Why a counted part cannot be posted: the count is not a number of zero or more; it is a fraction
 * of a part that is not divisible (#418); it leaves less of the part, over all conditions, than
 * started builds have reserved at the location, which a stock-take may not take (#409, Q4); or the
 * location holds the part in several conditions and the count does not say which one (#627).
 */
export type StockTakeProblem =
  | "invalid-quantity"
  | "fractional-quantity-not-allowed"
  | "stock-reserved-by-build"
  | "stock-condition-required";

export type StockTakeLine = {
  partId: string;
  catalogNumber: string;
  manufacturerName: string;
  description: string | null;
  /** The condition counted (#627). */
  condition: StockCondition;
  /** The stock recorded at the location in that condition before the count. */
  recordedQuantity: string;
  countedQuantity: string;
  /** counted − recorded: the adjustment posting records; "0" when there is none. */
  difference: string;
  /**
   * What started builds have reserved at the location, whatever the condition; what is left of the
   * part there may not go below it.
   */
  reservedQuantity: string;
  problem: StockTakeProblem | null;
};

export type StockTakeResult = {
  /** Whether the adjustments were recorded; false for a preview. */
  posted: boolean;
  /** How many adjustments posting records (or recorded): the counts with a difference. */
  adjustmentCount: number;
  lines: StockTakeLine[];
};

type StockTakeInput = {
  workspaceId: string;
  locationId: string;
  counts: StockTakeCount[];
};

/** The differences a count would post, and the problems that would block it. Writes nothing. */
export async function previewStockTake(input: StockTakeInput): Promise<StockTakeResult> {
  const lines = await getStockTakeLines(workspaceDb(input.workspaceId), input);

  return { posted: false, adjustmentCount: countAdjustments(lines), lines };
}

/**
 * Posts a count: one `STOCK_TAKE` adjustment per count that differs from the recorded stock, in one transaction. The parts are locked first and the differences computed under the
 * lock. A count that says what it was made against is checked against it there (#488), so a
 * movement booked during the count is never reversed. Any line with a problem refuses the whole
 * count (`stock-take-blocked`) and nothing is recorded.
 */
export async function postStockTake(
  input: StockTakeInput & { note?: string | null; createdByUserId: string | null }
): Promise<StockTakeResult> {
  const result = await workspaceDb(input.workspaceId).$transaction(async (tx) => {
    const partIds = [...new Set(input.counts.map((count) => count.partId))];

    // In id order, as every multi-part movement locks them, so two writers cannot deadlock.
    await tx.$queryRaw`
      SELECT id
      FROM "Part"
      WHERE "workspaceId" = ${input.workspaceId}
        AND id IN (${Prisma.join(partIds)})
      ORDER BY id
      FOR UPDATE
    `;

    const lines = await getStockTakeLines(tx, input);

    if (lines.some((line) => line.problem !== null)) {
      throw new Error("stock-take-blocked");
    }

    // What was found goes in before what is missing comes out: a part counted as used instead of new
    // never stands below what builds have reserved in between.
    const found = lines.filter((line) => new Prisma.Decimal(line.difference).greaterThan(0));
    const missing = lines.filter((line) => new Prisma.Decimal(line.difference).lessThan(0));
    for (const line of [...found, ...missing]) {
      await createInventoryEntryWithinTx(tx, {
        workspaceId: input.workspaceId,
        partId: line.partId,
        entryType: "ADJUSTMENT",
        // Plain notation: the movement reads its quantity as a plain decimal (#456).
        quantity: new Prisma.Decimal(line.difference).toFixed(),
        toLocationId: input.locationId,
        condition: line.condition,
        adjustmentReason: "STOCK_TAKE",
        note: input.note ?? null,
        createdByUserId: input.createdByUserId
      });
    }

    return { posted: true, adjustmentCount: countAdjustments(lines), lines };
  }, LARGE_TRANSACTION_OPTIONS);

  // A count that found nothing to correct leaves no record, so each has a number of its own.
  countUse("stock_take_posted", { workspaceId: input.workspaceId, work: randomUUID() });

  return result;
}

function countAdjustments(lines: StockTakeLine[]) {
  return lines.filter((line) => !new Prisma.Decimal(line.difference).isZero()).length;
}

/**
 * One line per counted part, in the order of the parts' manufacturer and catalog number. The
 * location must be one a movement can book into (`location-not-found`, `location-archived`,
 * `location-not-assignable`); every part must be the workspace's (`part-not-found`) and counted
 * once in each condition (`duplicate-stock-take-part`); a count made against a recorded quantity that has changed
 * since refuses the whole stock-take (`StockChangedDuringCountError`, #488).
 */
async function getStockTakeLines(
  db: Prisma.TransactionClient,
  input: StockTakeInput
): Promise<StockTakeLine[]> {
  if (input.counts.length === 0) {
    throw new Error("missing-required-fields");
  }

  const partIds = [...new Set(input.counts.map((count) => count.partId))];

  // Held until a posting commits, so the location cannot be archived meanwhile (#499).
  await assertMovementLocations(db, { workspaceId: input.workspaceId, locationIds: [input.locationId] });

  const [parts, balances, reserved] = await Promise.all([
    db.part.findMany({
      where: { workspaceId: input.workspaceId, id: { in: partIds } },
      select: {
        id: true,
        catalogNumber: true,
        description: true,
        divisible: true,
        manufacturer: { select: { name: true } }
      }
    }),
    db.partLocationStock.findMany({
      where: { workspaceId: input.workspaceId, locationId: input.locationId, partId: { in: partIds } },
      select: { partId: true, ...conditionQuantitySelect }
    }),
    getReservedQuantitiesAtLocations(
      { workspaceId: input.workspaceId, locationIds: [input.locationId] },
      db
    )
  ]);

  if (parts.length !== partIds.length) {
    throw new Error("part-not-found");
  }

  const partsById = new Map(parts.map((part) => [part.id, part]));
  const recordedByPart = new Map(balances.map((row) => [row.partId, toConditionQuantities(row)]));
  const zero = new Prisma.Decimal(0);

  // Which pieces each count is about: the condition it names, else the only one held there. Where
  // there are several and it names none, it is compared with all of them and blocked below.
  const counted = input.counts.map((count) => {
    const quantities = recordedByPart.get(count.partId) ?? emptyConditionQuantities();
    const isAmbiguous = !count.condition && getHeldConditions(quantities).length > 1;
    const condition = isAmbiguous ? "NOT_STATED" : resolveHeldCondition(count.condition, quantities);
    return {
      count,
      condition,
      isAmbiguous,
      recorded: isAmbiguous ? getTotalQuantity(quantities) : quantities[condition],
      quantity: parseCount(count.countedQuantity)
    };
  });

  const countKeys = counted.map(({ count, condition }) => `${count.partId}:${condition}`);
  const hasDuplicate =
    new Set(countKeys).size !== countKeys.length ||
    counted.some(
      ({ count, isAmbiguous }) =>
        isAmbiguous && input.counts.filter((other) => other.partId === count.partId).length > 1
    );
  if (hasDuplicate) {
    throw new Error("duplicate-stock-take-part");
  }

  const changed: ChangedStockTakePart[] = [];
  for (const { count, recorded } of counted) {
    if (count.recordedQuantity === undefined || count.recordedQuantity === null) continue;
    const countedAgainst = parseCount(count.recordedQuantity);
    if (!countedAgainst) throw new Error("invalid-quantity");
    if (!recorded.equals(countedAgainst)) {
      changed.push({
        partId: count.partId,
        catalogNumber: partsById.get(count.partId)!.catalogNumber,
        countedAgainst: countedAgainst.toString(),
        recordedQuantity: recorded.toString()
      });
    }
  }
  if (changed.length > 0) {
    throw new StockChangedDuringCountError(changed);
  }

  // What is left of each part at the location once every count of it is posted.
  const leftByPart = new Map<string, Prisma.Decimal>();
  for (const { count, recorded, quantity } of counted) {
    const left =
      leftByPart.get(count.partId) ??
      getTotalQuantity(recordedByPart.get(count.partId) ?? emptyConditionQuantities());
    leftByPart.set(count.partId, quantity ? left.plus(quantity).minus(recorded) : left);
  }

  const lines = counted.map(({ count, condition, isAmbiguous, recorded, quantity }): StockTakeLine => {
    const part = partsById.get(count.partId)!;
    const reservedHere = reserved.get(getPartLocationKey(count.partId, input.locationId)) ?? zero;
    const difference = quantity ? quantity.minus(recorded) : zero;

    let problem: StockTakeProblem | null = null;
    if (!quantity) {
      problem = "invalid-quantity";
    } else if (isAmbiguous) {
      problem = "stock-condition-required";
    } else if (!part.divisible && !quantity.isInteger()) {
      problem = "fractional-quantity-not-allowed";
    } else if (difference.lessThan(0) && leftByPart.get(count.partId)!.lessThan(reservedHere)) {
      problem = "stock-reserved-by-build";
    }

    return {
      partId: part.id,
      catalogNumber: part.catalogNumber,
      manufacturerName: part.manufacturer.name,
      description: part.description,
      condition,
      recordedQuantity: recorded.toString(),
      countedQuantity: quantity ? quantity.toString() : count.countedQuantity,
      difference: difference.toString(),
      reservedQuantity: reservedHere.toString(),
      problem
    };
  });

  return lines.sort(
    (left, right) =>
      compareText(left.manufacturerName, right.manufacturerName) ||
      compareText(left.catalogNumber, right.catalogNumber) ||
      left.partId.localeCompare(right.partId) ||
      compareStockConditions(left.condition, right.condition)
  );
}

/** A count of zero or more, written as a plain decimal (#456), or null for anything else. */
function parseCount(raw: string): Prisma.Decimal | null {
  const normalized = readPlainDecimal(raw);
  if (normalized === null) return null;

  const value = new Prisma.Decimal(normalized).toDecimalPlaces(STORED_DECIMAL_PLACES);
  return value.isNegative() ? null : value;
}

function compareText(left: string, right: string) {
  return left.localeCompare(right, "en", { numeric: true });
}
