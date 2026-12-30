import "server-only";

import { randomUUID } from "node:crypto";

import { Prisma } from "@/generated/prisma/client";
import type { StockCondition } from "@/lib/stockConditions";
import {
  applyMovementsToLocationStock,
  assertReceiptLocations,
  getMovementCost,
  getPrimaryCurrency,
  type CreateInventoryEntryInput
} from "@/server/inventory/entryMutations";
import { lockPartsInIdOrder } from "@/server/inventory/partLocks";
import { getConditionCostOrStandIn, refreshPartAverages, writeConditionCosts } from "@/server/inventory/stockConditions";
import { applyMovement, getStateCost, readStockStates } from "@/server/inventory/stockState";

export type QuantityReceipt = Pick<
  CreateInventoryEntryInput,
  "unitCost" | "costCurrency" | "unitCostPrimary" | "unitGrossCostPrimary" | "exchangeRate" | "purchaseOrderItemId"
> & {
  partId: string;
  toLocationId: string;
  quantity: Prisma.Decimal;
  condition: StockCondition;
};

/**
 * Many receipts, inside the caller's transaction (#799): what `createInventoryEntryWithinTx` does for
 * one `RECEIPT`, for any number of them, in a number of statements that grows with neither the number
 * of receipts nor the number of parts. The counterpart of `issueQuantitiesWithinTx`.
 *
 * Each receipt is its own movement with its own cost. A part's receipts go into its averages one after
 * the other in the order given, so each starts from what the one before it left, and the averages come
 * out as if the receipts had been booked one by one. Answers the movements' ids, in the same order.
 *
 * The parts are locked (in id order) before anything is read. The whole batch is refused, with the
 * codes a single receipt has, when a part or a location is not usable, a quantity is not above zero or
 * a fraction is received of a part that is not divisible.
 */
export async function receiveQuantitiesWithinTx(
  tx: Prisma.TransactionClient,
  input: { workspaceId: string; createdByUserId: string | null; receipts: QuantityReceipt[] }
): Promise<string[]> {
  const { workspaceId, receipts } = input;
  if (receipts.length === 0) return [];

  const partIds = [...new Set(receipts.map((receipt) => receipt.partId))];
  await lockPartsInIdOrder(tx, workspaceId, partIds);
  const parts = await tx.part.findMany({
    where: { workspaceId, id: { in: partIds } },
    select: { id: true, divisible: true }
  });
  if (parts.length !== partIds.length) throw new Error("part-not-found");
  const divisible = new Set(parts.filter((part) => part.divisible).map((part) => part.id));
  for (const { partId, quantity } of receipts) {
    if (quantity.lessThanOrEqualTo(0)) throw new Error("invalid-quantity");
    if (!divisible.has(partId) && !quantity.isInteger()) throw new Error("fractional-quantity-not-allowed");
  }
  await assertReceiptLocations(tx, { workspaceId, locationIds: receipts.map((receipt) => receipt.toLocationId) });

  const before = await readStockStates(tx, { workspaceId, partIds });
  const states = new Map(before);
  let primaryCurrency: Promise<string> | undefined;
  const entries: Prisma.InventoryEntryCreateManyInput[] = [];
  const ids = createAscendingIds(receipts.length);
  const createdAt = new Date();
  for (const [index, receipt] of receipts.entries()) {
    const { partId, quantity, condition } = receipt;
    const state = states.get(partId)!;
    const cost = await getMovementCost(
      {
        ...receipt,
        entryType: "RECEIPT",
        averageCost: getConditionCostOrStandIn(condition, (held) => getStateCost(state, held))
      },
      quantity,
      () => (primaryCurrency ??= getPrimaryCurrency(tx, workspaceId))
    );
    entries.push({
      id: ids[index]!,
      workspaceId,
      partId,
      entryType: "RECEIPT",
      quantity,
      condition,
      toLocationId: receipt.toLocationId,
      createdByUserId: input.createdByUserId,
      ...cost,
      exchangeRate: receipt.exchangeRate?.rate ?? null,
      exchangeRateSource: receipt.exchangeRate?.source ?? null,
      exchangeRateDate: receipt.exchangeRate?.date ?? null,
      purchaseOrderItemId: receipt.purchaseOrderItemId ?? null,
      createdAt
    });
    states.set(
      partId,
      applyMovement(state, {
        id: ids[index]!,
        entryType: "RECEIPT",
        quantity,
        condition,
        toCondition: null,
        unitCost: cost.unitCost,
        unitCostPrimary: cost.unitCostPrimary,
        unitGrossCostPrimary: cost.unitGrossCostPrimary,
        // The cost is settled above, also where it is the average.
        hasOwnCost: true
      })
    );
  }

  await tx.inventoryEntry.createMany({ data: entries });
  await applyMovementsToLocationStock(tx, {
    workspaceId,
    movements: receipts.map(({ partId, quantity, condition, toLocationId }) => ({
      partId,
      entryType: "RECEIPT" as const,
      quantity,
      condition,
      fromLocationId: null,
      toLocationId
    }))
  });

  // A part without averages per condition has only its own (ADR 0049); the other parts' own averages
  // are worked out from the stored rows below.
  const received = new Map<string, Prisma.Decimal>();
  for (const { partId, quantity } of receipts) {
    received.set(partId, quantity.plus(received.get(partId) ?? 0));
  }
  const changes = partIds.map((partId) => {
    const { costs, average } = states.get(partId)!;
    return { received: received.get(partId)!, average: costs === undefined ? average : null };
  });
  await tx.$executeRaw`
    UPDATE "Part" part
    SET "currentStock" = part."currentStock" + change.received,
        "avgNetCostPrimary" = CASE WHEN change."isOwn" THEN change.net ELSE part."avgNetCostPrimary" END,
        "avgGrossCostPrimary" = CASE WHEN change."isOwn" THEN change.gross ELSE part."avgGrossCostPrimary" END,
        "updatedAt" = ${createdAt}
    FROM UNNEST(
      ${partIds}::text[],
      ${changes.map((change) => change.received.toFixed())}::numeric[],
      ${changes.map((change) => change.average !== null)}::boolean[],
      ${changes.map((change) => change.average?.net?.toFixed() ?? null)}::numeric[],
      ${changes.map((change) => change.average?.gross?.toFixed() ?? null)}::numeric[]
    ) AS change("partId", received, "isOwn", net, gross)
    WHERE part.id = change."partId" AND part."workspaceId" = ${workspaceId}
  `;

  const byCondition = partIds.filter((partId) => states.get(partId)!.costs !== undefined);
  await writeConditionCosts(tx, {
    workspaceId,
    rows: byCondition.flatMap((partId) => {
      const stored = before.get(partId)!.costs;
      return [...states.get(partId)!.costs!]
        .filter(([condition, cost]) => stored?.get(condition) !== cost)
        .map(([condition, cost]) => ({ partId, condition, cost }));
    })
  });
  await refreshPartAverages(tx, { workspaceId, partIds: byCondition });

  return ids;
}

/**
 * Ids in ascending order. The movements of one batch have the same time, and whoever goes through a
 * part's movements again (`averageReplay.ts`) takes them by time and then by id.
 */
function createAscendingIds(count: number): string[] {
  return Array.from({ length: count }, () => randomUUID()).sort();
}
