import "server-only";

import { Prisma } from "@/generated/prisma/client";
import { STOCK_CONDITIONS, type StockCondition } from "@/lib/stockConditions";
import { UNIT_AMOUNT_DECIMALS } from "@/lib/unitAmount";

/**
 * Stock by condition, and what each condition costs (#627, ADR 0049).
 *
 * `PartLocationStock` keeps the quantity of each stated condition beside the total; what is left is
 * not stated. `PartConditionCost` keeps each condition's moving average. A part without a row there
 * has never had a movement in a stated condition: all of its stock is not stated and its average is
 * `Part.avgNetCostPrimary`, exactly as before conditions existed.
 */

export type ConditionQuantities = Record<StockCondition, Prisma.Decimal>;

/** The columns of `PartLocationStock` that {@link toConditionQuantities} reads. */
export const conditionQuantitySelect = {
  quantity: true,
  newQuantity: true,
  nosQuantity: true,
  usedQuantity: true,
  salvagedQuantity: true
} satisfies Prisma.PartLocationStockSelect;

type ConditionQuantityRow = Prisma.PartLocationStockGetPayload<{ select: typeof conditionQuantitySelect }>;

export function emptyConditionQuantities(): ConditionQuantities {
  const zero = new Prisma.Decimal(0);
  return { NEW: zero, NOS: zero, NOT_STATED: zero, USED: zero, SALVAGED: zero };
}

/**
 * A stored balance split by condition; the five always add up to its total. "Not stated" is below
 * zero only where the release before conditions took pieces that this one had booked in a stated
 * condition; the stock integrity report lists such a location.
 */
export function toConditionQuantities(row: ConditionQuantityRow): ConditionQuantities {
  const stated = {
    NEW: new Prisma.Decimal(row.newQuantity),
    NOS: new Prisma.Decimal(row.nosQuantity),
    USED: new Prisma.Decimal(row.usedQuantity),
    SALVAGED: new Prisma.Decimal(row.salvagedQuantity)
  };
  return {
    ...stated,
    NOT_STATED: new Prisma.Decimal(row.quantity)
      .minus(stated.NEW)
      .minus(stated.NOS)
      .minus(stated.USED)
      .minus(stated.SALVAGED)
  };
}

export function addConditionQuantities(left: ConditionQuantities, right: ConditionQuantities): ConditionQuantities {
  const sum = emptyConditionQuantities();
  for (const condition of STOCK_CONDITIONS) sum[condition] = left[condition].plus(right[condition]);
  return sum;
}

export function getTotalQuantity(quantities: ConditionQuantities) {
  return Object.values(quantities).reduce((sum, quantity) => sum.plus(quantity), new Prisma.Decimal(0));
}

/**
 * The conditions with pieces there, in the order a build takes them. A quantity stored as "not a
 * number" before the database refused it (#467) counts as held, so a report shows it.
 */
export function getHeldConditions(quantities: ConditionQuantities): StockCondition[] {
  return STOCK_CONDITIONS.filter(
    (condition) => quantities[condition].isNaN() || quantities[condition].greaterThan(0)
  );
}

/** The conditions whose quantity is not zero, as the API and the UI show a split. */
export function toConditionSplit(quantities: ConditionQuantities) {
  return STOCK_CONDITIONS.filter((condition) => !quantities[condition].isZero()).map((condition) => ({
    condition,
    quantity: quantities[condition].toString()
  }));
}

export const STOCK_CONDITION_REQUIRED = "stock-condition-required";

/**
 * A movement that does not say which pieces it is about, at a location that holds the part in
 * several conditions (the owner, 2026-12-25): the app never guesses. `details` names the conditions
 * held there.
 */
export class StockConditionRequiredError extends Error {
  readonly code = STOCK_CONDITION_REQUIRED;

  constructor(readonly quantities: ConditionQuantities) {
    super(STOCK_CONDITION_REQUIRED);
    this.name = "StockConditionRequiredError";
  }

  /** Passed on by the REST and MCP adapters as the error's `details`. */
  get details(): Record<string, string> {
    return {
      conditions: getHeldConditions(this.quantities)
        .map((condition) => `${condition} (${this.quantities[condition]})`)
        .join(", ")
    };
  }
}

/**
 * The condition a movement at a location is about: the one it names; else the only one held there;
 * not stated where the part has no stock. Several and none named: {@link StockConditionRequiredError}.
 */
export function resolveHeldCondition(
  given: StockCondition | null | undefined,
  quantities: ConditionQuantities
): StockCondition {
  if (given) return given;
  const held = getHeldConditions(quantities);
  if (held.length > 1) throw new StockConditionRequiredError(quantities);
  return held[0] ?? "NOT_STATED";
}

/**
 * Takes `quantity` out of `available` in the order a build uses pieces, new first and salvaged last
 * (the owner, 2026-12-25), and says how many of each it took. `available` is reduced, so the next
 * take continues where this one stopped.
 */
export function takeInBuildOrder(
  available: ConditionQuantities,
  quantity: Prisma.Decimal
): Array<{ condition: StockCondition; quantity: Prisma.Decimal }> {
  const taken: Array<{ condition: StockCondition; quantity: Prisma.Decimal }> = [];
  let missing = quantity;
  for (const condition of STOCK_CONDITIONS) {
    if (missing.lessThanOrEqualTo(0)) break;
    if (available[condition].lessThanOrEqualTo(0)) continue;
    const part = Prisma.Decimal.min(missing, available[condition]);
    available[condition] = available[condition].minus(part);
    missing = missing.minus(part);
    taken.push({ condition, quantity: part });
  }
  if (missing.greaterThan(0)) throw new Error("insufficient-stock");
  return taken;
}

/** A net and a gross unit cost in the primary currency; null when not known. */
export type UnitCosts = { net: Prisma.Decimal | null; gross: Prisma.Decimal | null };

type PartAverages = { avgNetCostPrimary: Prisma.Decimal | null; avgGrossCostPrimary: Prisma.Decimal | null };

export type ConditionCosts = Map<StockCondition, UnitCosts>;

/** The stored averages per condition of each part that has any; a part without a row is absent. */
export async function getConditionCostsForParts(
  db: Prisma.TransactionClient,
  input: { workspaceId: string; partIds?: string[] }
): Promise<Map<string, ConditionCosts>> {
  const rows = await db.partConditionCost.findMany({
    where: { workspaceId: input.workspaceId, ...(input.partIds && { partId: { in: input.partIds } }) },
    select: { partId: true, condition: true, avgNetCostPrimary: true, avgGrossCostPrimary: true }
  });
  const byPart = new Map<string, ConditionCosts>();
  for (const row of rows) {
    const costs = byPart.get(row.partId) ?? new Map<StockCondition, UnitCosts>();
    costs.set(row.condition, { net: row.avgNetCostPrimary, gross: row.avgGrossCostPrimary });
    byPart.set(row.partId, costs);
  }
  return byPart;
}

/** The average cost of a part's pieces in one condition; `costs` are the part's stored rows, if any. */
export function getConditionCost(
  part: PartAverages,
  costs: ConditionCosts | undefined,
  condition: StockCondition
): UnitCosts {
  if (costs) return costs.get(condition) ?? { net: null, gross: null };
  return condition === "NOT_STATED"
    ? { net: part.avgNetCostPrimary, gross: part.avgGrossCostPrimary }
    : { net: null, gross: null };
}

const COST_STAND_IN: Partial<Record<StockCondition, StockCondition>> = { NEW: "NOT_STATED", NOT_STATED: "NEW" };

/**
 * New and not stated pieces stand in for each other where one of the two has no known cost, so that
 * stock entered by hand is still valued at the first purchase (#457) and a build without a cost at
 * what the part's stock costs (#412), whether or not anyone states conditions. Used, NOS and
 * salvaged pieces never lend or borrow a cost.
 */
export function getConditionCostOrStandIn(
  condition: StockCondition,
  costOf: (condition: StockCondition) => UnitCosts
): UnitCosts {
  const own = costOf(condition);
  const other = COST_STAND_IN[condition];
  if (!other) return own;
  const standIn = costOf(other);
  return { net: own.net ?? standIn.net, gross: own.gross ?? standIn.gross };
}

/**
 * Stores the averages a movement changed. The part's first movement in a stated condition also
 * writes down what its not stated pieces cost, which until then was the part's own average.
 */
export async function saveConditionCosts(
  tx: Prisma.TransactionClient,
  input: {
    workspaceId: string;
    partId: string;
    part: PartAverages;
    stored: ConditionCosts | undefined;
    changed: ConditionCosts;
  }
) {
  const next = new Map(input.changed);
  if (!input.stored && !next.has("NOT_STATED")) {
    next.set("NOT_STATED", getConditionCost(input.part, undefined, "NOT_STATED"));
  }
  await writeConditionCosts(tx, {
    workspaceId: input.workspaceId,
    rows: [...next].map(([condition, cost]) => ({ partId: input.partId, condition, cost }))
  });
}

/** Writes averages per condition, of any number of parts, in one statement (#799). */
export async function writeConditionCosts(
  tx: Prisma.TransactionClient,
  input: { workspaceId: string; rows: Array<{ partId: string; condition: StockCondition; cost: UnitCosts }> }
) {
  const { workspaceId, rows } = input;
  if (rows.length === 0) return;

  const now = new Date();
  await tx.$executeRaw`
    INSERT INTO "PartConditionCost"
      ("workspaceId", "partId", "condition", "avgNetCostPrimary", "avgGrossCostPrimary", "createdAt", "updatedAt")
    SELECT ${workspaceId}, "partId", condition::"StockCondition", net, gross, ${now}, ${now}
    FROM UNNEST(
      ${rows.map((row) => row.partId)}::text[],
      ${rows.map((row) => row.condition)}::text[],
      ${rows.map((row) => row.cost.net?.toFixed() ?? null)}::numeric[],
      ${rows.map((row) => row.cost.gross?.toFixed() ?? null)}::numeric[]
    ) AS cost("partId", condition, net, gross)
    ON CONFLICT ("partId", "condition") DO UPDATE
    SET "avgNetCostPrimary" = EXCLUDED."avgNetCostPrimary",
        "avgGrossCostPrimary" = EXCLUDED."avgGrossCostPrimary",
        "updatedAt" = EXCLUDED."updatedAt"
  `;
}

/**
 * Sets each part's own average to the average over its pieces on hand in every condition whose cost
 * is known, so on-hand value ÷ on-hand quantity; null when no pieces on hand have a known cost. A
 * part with no stock left keeps the average it had, and a part without stored condition averages is
 * not touched: its own average is the only one it has. One statement for any number of parts, run
 * after the balances and the condition averages are written.
 */
export async function refreshPartAverages(
  tx: Prisma.TransactionClient,
  input: { workspaceId: string; partIds: string[] }
) {
  if (input.partIds.length === 0) return;

  await tx.$executeRaw`
    WITH held AS (
      SELECT s."partId", c.condition, SUM(c.quantity) AS quantity
      FROM "PartLocationStock" s
      CROSS JOIN LATERAL (VALUES
        ('NEW'::"StockCondition", s."newQuantity"),
        ('NOS'::"StockCondition", s."nosQuantity"),
        ('USED'::"StockCondition", s."usedQuantity"),
        ('SALVAGED'::"StockCondition", s."salvagedQuantity"),
        ('NOT_STATED'::"StockCondition",
         s."quantity" - s."newQuantity" - s."nosQuantity" - s."usedQuantity" - s."salvagedQuantity")
      ) AS c(condition, quantity)
      WHERE s."workspaceId" = ${input.workspaceId}
        AND s."partId" = ANY(${input.partIds}::text[])
      GROUP BY s."partId", c.condition
      HAVING SUM(c.quantity) > 0
    ),
    averages AS (
      SELECT held."partId",
             SUM(held.quantity * cost."avgNetCostPrimary")
               / SUM(held.quantity) FILTER (WHERE cost."avgNetCostPrimary" IS NOT NULL) AS net,
             SUM(held.quantity * cost."avgGrossCostPrimary")
               / SUM(held.quantity) FILTER (WHERE cost."avgGrossCostPrimary" IS NOT NULL) AS gross
      FROM held
      LEFT JOIN "PartConditionCost" cost
        ON cost."partId" = held."partId" AND cost."condition" = held.condition
      GROUP BY held."partId"
    )
    UPDATE "Part" p
    SET "avgNetCostPrimary" = ROUND(averages.net, ${UNIT_AMOUNT_DECIMALS}::int),
        "avgGrossCostPrimary" = ROUND(averages.gross, ${UNIT_AMOUNT_DECIMALS}::int)
    FROM averages
    WHERE p.id = averages."partId"
      AND p."workspaceId" = ${input.workspaceId}
      AND EXISTS (SELECT 1 FROM "PartConditionCost" x WHERE x."partId" = p.id)
  `;
}
