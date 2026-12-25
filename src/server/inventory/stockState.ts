import "server-only";

import { Prisma } from "@/generated/prisma/client";
import { STOCK_CONDITIONS, type StockCondition } from "@/lib/stockConditions";
import { UNIT_AMOUNT_DECIMALS } from "@/lib/unitAmount";
import { getChangedConditionCosts } from "@/server/inventory/entryMutations";
import {
  addConditionQuantities,
  conditionQuantitySelect,
  emptyConditionQuantities,
  getConditionCost,
  getConditionCostOrStandIn,
  getConditionCostsForParts,
  getTotalQuantity,
  refreshPartAverages,
  toConditionQuantities,
  type ConditionCosts,
  type ConditionQuantities,
  type UnitCosts
} from "@/server/inventory/stockConditions";

/**
 * What a part holds and what it costs at one moment, and how it got from there to now (#713, ADR
 * 0052). A delivery writes the state down before it books anything; undoing the delivery starts from
 * it and goes through the part's later movements again without the delivery's, by the same rules as
 * when they were booked. The averages that come out are the ones the part would have had, to the last
 * decimal, which subtracting the delivery's value from a rounded average would not give.
 */
export type PartStockState = {
  /** The part's pieces per condition, over all locations. */
  onHand: ConditionQuantities;
  /** The stored averages per condition; undefined for a part that has none (ADR 0049). */
  costs: ConditionCosts | undefined;
  /** The part's own average. */
  average: UnitCosts;
};

/** The states of `partIds` as they are now. Read under the parts' locks. */
export async function readStockStates(
  tx: Prisma.TransactionClient,
  input: { workspaceId: string; partIds: string[] }
): Promise<Map<string, PartStockState>> {
  const where = { workspaceId: input.workspaceId, partId: { in: input.partIds } };
  const parts = await tx.part.findMany({
    where: { workspaceId: input.workspaceId, id: { in: input.partIds } },
    select: { id: true, avgNetCostPrimary: true, avgGrossCostPrimary: true }
  });
  const balances = await tx.partLocationStock.findMany({ where, select: { partId: true, ...conditionQuantitySelect } });
  const costs = await getConditionCostsForParts(tx, input);

  return new Map(
    parts.map((part) => [
      part.id,
      {
        onHand: balances
          .filter((row) => row.partId === part.id)
          .map(toConditionQuantities)
          .reduce(addConditionQuantities, emptyConditionQuantities()),
        costs: costs.get(part.id),
        average: { net: part.avgNetCostPrimary, gross: part.avgGrossCostPrimary }
      }
    ])
  );
}

type StoredCosts = { net: string | null; gross: string | null };
type StoredStockState = {
  onHand: Record<StockCondition, string>;
  costs: Partial<Record<StockCondition, StoredCosts>> | null;
  average: StoredCosts;
};

const storeCosts = (costs: UnitCosts): StoredCosts => ({
  net: costs.net?.toFixed() ?? null,
  gross: costs.gross?.toFixed() ?? null
});
const loadAmount = (amount: string | null) => (amount === null ? null : new Prisma.Decimal(amount));
const loadCosts = (costs: StoredCosts): UnitCosts => ({ net: loadAmount(costs.net), gross: loadAmount(costs.gross) });

/** A state as `PurchaseOrderReceiptPart.stockBefore` holds it: every amount a plain decimal string. */
export function storeStockState(state: PartStockState): StoredStockState {
  return {
    onHand: Object.fromEntries(
      STOCK_CONDITIONS.map((condition) => [condition, state.onHand[condition].toFixed()])
    ) as StoredStockState["onHand"],
    costs: state.costs
      ? Object.fromEntries([...state.costs].map(([condition, costs]) => [condition, storeCosts(costs)]))
      : null,
    average: storeCosts(state.average)
  };
}

export function loadStockState(stored: Prisma.JsonValue): PartStockState {
  const { onHand, costs, average } = stored as StoredStockState;
  return {
    onHand: Object.fromEntries(
      STOCK_CONDITIONS.map((condition) => [condition, new Prisma.Decimal(onHand[condition])])
    ) as ConditionQuantities,
    costs: costs
      ? new Map(
          STOCK_CONDITIONS.flatMap((condition) => {
            const own = costs[condition];
            return own ? [[condition, loadCosts(own)] as const] : [];
          })
        )
      : undefined,
    average: loadCosts(average)
  };
}

/** What {@link applyMovement} reads of a movement. */
export const stockStateMovementSelect = {
  id: true,
  entryType: true,
  quantity: true,
  condition: true,
  toCondition: true,
  unitCost: true,
  unitCostPrimary: true,
  unitGrossCostPrimary: true
} satisfies Prisma.InventoryEntrySelect;

export type StockStateMovement = Prisma.InventoryEntryGetPayload<{ select: typeof stockStateMovementSelect }> & {
  /** The movement's cost is its own although it has none in the order's currency (a replacement, #423). */
  hasOwnCost?: boolean;
};

/** Whether a movement takes pieces of the part out of stock. */
export function takesPiecesOut(movement: Pick<StockStateMovement, "entryType" | "quantity">): boolean {
  return movement.entryType === "ISSUE" || (movement.entryType === "ADJUSTMENT" && movement.quantity.isNegative());
}

/**
 * The state after one more movement, as `createInventoryEntryWithinTx` leaves it. Only for a movement
 * that takes nothing out of stock (`takesPiecesOut`): that is all that can follow a delivery that may
 * be undone. A movement that was booked at the part's average takes the average there is now.
 */
export function applyMovement(state: PartStockState, movement: StockStateMovement): PartStockState {
  const { condition, toCondition, quantity } = movement;
  const part = { avgNetCostPrimary: state.average.net, avgGrossCostPrimary: state.average.gross };
  const costOf = (held: StockCondition) => getConditionCost(part, state.costs, held);
  const cost =
    toCondition === null && (movement.unitCost !== null || movement.hasOwnCost)
      ? { net: movement.unitCostPrimary, gross: movement.unitGrossCostPrimary }
      : getConditionCostOrStandIn(condition, costOf);

  const changed = getChangedConditionCosts({
    entryType: movement.entryType,
    quantity,
    condition,
    toCondition,
    cost,
    isReturn: false,
    onHand: state.onHand,
    averageOf: costOf
  });

  const onHand = { ...state.onHand };
  if (toCondition !== null) {
    onHand[condition] = onHand[condition].minus(quantity);
    onHand[toCondition] = onHand[toCondition].plus(quantity);
  } else if (movement.entryType !== "TRANSFER") {
    onHand[condition] = onHand[condition].plus(quantity);
  }

  if (state.costs === undefined && condition === "NOT_STATED" && toCondition === null) {
    return { onHand, costs: undefined, average: changed.get("NOT_STATED") ?? state.average };
  }
  if (changed.size === 0) return { ...state, onHand };
  const costs: ConditionCosts = new Map([...(state.costs ?? [["NOT_STATED", costOf("NOT_STATED")] as const]), ...changed]);
  return { onHand, costs, average: averageOverConditions(onHand, costs, state.average) };
}

/** What one piece in a condition costs in a state. */
export function getStateCost(state: PartStockState, condition: StockCondition): UnitCosts {
  return getConditionCost(
    { avgNetCostPrimary: state.average.net, avgGrossCostPrimary: state.average.gross },
    state.costs,
    condition
  );
}

/**
 * The state after a cost put `unitCostPrimary` more on each of some pieces in stock (#714): their
 * condition's average rises by what they carry, shared by all of its pieces. A condition whose cost is
 * not known stays so.
 */
export function raiseAverages(
  state: PartStockState,
  shares: Array<{
    condition: StockCondition;
    quantity: Prisma.Decimal;
    unitCostPrimary: Prisma.Decimal;
    unitGrossCostPrimary: Prisma.Decimal;
  }>
): PartStockState {
  const raised: ConditionCosts = new Map();
  for (const condition of STOCK_CONDITIONS) {
    const own = shares.filter((share) => share.condition === condition);
    const held = state.onHand[condition];
    if (own.length === 0 || !held.greaterThan(0)) continue;
    const cost = getStateCost(state, condition);
    const raise = (average: Prisma.Decimal | null, field: "unitCostPrimary" | "unitGrossCostPrimary") => {
      if (average === null) return null;
      const added = own.reduce((sum, share) => sum.plus(share[field].mul(share.quantity)), new Prisma.Decimal(0));
      return average.mul(held).plus(added).div(held).toDecimalPlaces(UNIT_AMOUNT_DECIMALS);
    };
    raised.set(condition, { net: raise(cost.net, "unitCostPrimary"), gross: raise(cost.gross, "unitGrossCostPrimary") });
  }
  if (raised.size === 0) return state;
  if (state.costs === undefined) return { ...state, average: raised.get("NOT_STATED") ?? state.average };
  const costs: ConditionCosts = new Map([...state.costs, ...raised]);
  return { ...state, costs, average: averageOverConditions(state.onHand, costs, state.average) };
}

/** The part's own average as `refreshPartAverages` works it out; the last one when nothing is held. */
function averageOverConditions(onHand: ConditionQuantities, costs: ConditionCosts, last: UnitCosts): UnitCosts {
  const held = STOCK_CONDITIONS.filter((condition) => onHand[condition].greaterThan(0));
  if (held.length === 0) return last;
  const over = (field: keyof UnitCosts) => {
    let quantity = new Prisma.Decimal(0);
    let value = new Prisma.Decimal(0);
    for (const condition of held) {
      const cost = costs.get(condition)?.[field] ?? null;
      if (cost === null) continue;
      quantity = quantity.plus(onHand[condition]);
      value = value.plus(cost.mul(onHand[condition]));
    }
    return quantity.isZero() ? null : value.div(quantity).toDecimalPlaces(UNIT_AMOUNT_DECIMALS);
  };
  return { net: over("net"), gross: over("gross") };
}

/** Writes a part's averages as `state` has them. The pieces are put right by movements before. */
export async function restoreAverages(
  tx: Prisma.TransactionClient,
  input: { workspaceId: string; partId: string; state: PartStockState }
) {
  const { workspaceId, partId, state } = input;
  await tx.partConditionCost.deleteMany({
    where: { workspaceId, partId, condition: { notIn: [...(state.costs?.keys() ?? [])] } }
  });
  for (const [condition, cost] of state.costs ?? []) {
    const averages = { avgNetCostPrimary: cost.net, avgGrossCostPrimary: cost.gross };
    await tx.partConditionCost.upsert({
      where: { partId_condition: { partId, condition } },
      create: { workspaceId, partId, condition, ...averages },
      update: averages
    });
  }
  await tx.part.update({
    where: { id: partId },
    data: { avgNetCostPrimary: state.average.net, avgGrossCostPrimary: state.average.gross }
  });
  // The database's own arithmetic has the last word wherever pieces with a stated condition are held.
  if (state.costs) await refreshPartAverages(tx, { workspaceId, partIds: [partId] });
}

/** Whether two states hold the same pieces. */
export function holdSamePieces(left: PartStockState, right: PartStockState): boolean {
  return (
    getTotalQuantity(left.onHand).equals(getTotalQuantity(right.onHand)) &&
    STOCK_CONDITIONS.every((condition) => left.onHand[condition].equals(right.onHand[condition]))
  );
}
