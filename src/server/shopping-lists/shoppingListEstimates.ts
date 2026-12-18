import "server-only";

import { Prisma } from "@/generated/prisma/client";
import { workspaceDb } from "@/server/db/prisma";
import {
  calendarDay,
  findLatestStoredExchangeRate,
  resolveExchangeRateForReading
} from "@/server/currency/exchangeRates";
import { formatUnitDecimal } from "@/server/currency/unitAmounts";
import { selectPriceBreak } from "@/server/parts/supplierPrices";

/**
 * What a shopping list will cost (#421, the owner's decision Q18), from the parts' supplier price
 * lists: each line priced at the break its quantity reaches, converted to the workspace's primary
 * currency at the latest known rate.
 *
 * A line is estimated at the supplier the part was last ordered from, when that supplier has a
 * price for it; otherwise at the cheapest supplier with a price. When another supplier would cost
 * less for the line, it is named. A line already converted to a purchase order is not estimated
 * (its price is on the order), and a line without any price says so. `linesWithoutPrice` counts every
 * open line left out of the total: no price at all, or a price in a currency with no known rate.
 */

export type ShoppingListLineEstimate = {
  estimateSupplierName: string | null;
  estimateUnitPrice: string | null;
  estimateCurrency: string | null;
  estimateLineCost: string | null;
  estimateRecordedAt: string | null;
  cheaperSupplierName: string | null;
  cheaperLineCost: string | null;
};

export type ShoppingListEstimate = {
  primaryCurrency: string;
  estimatedTotal: string;
  linesWithoutPrice: number;
};

export const NO_LINE_ESTIMATE: ShoppingListLineEstimate = {
  estimateSupplierName: null,
  estimateUnitPrice: null,
  estimateCurrency: null,
  estimateLineCost: null,
  estimateRecordedAt: null,
  cheaperSupplierName: null,
  cheaperLineCost: null
};

type Line = { id: string; partId: string; quantity: Prisma.Decimal; ordered: boolean };

type Option = {
  supplierId: string;
  supplierName: string;
  currency: string;
  unitPrice: Prisma.Decimal;
  recordedAt: Date;
  /** The line's cost in the primary currency; null when no rate is known. */
  lineCost: Prisma.Decimal | null;
};

export async function estimateShoppingListLines(
  workspaceId: string,
  lines: readonly Line[],
  today = new Date()
): Promise<{ lines: Map<string, ShoppingListLineEstimate>; list: ShoppingListEstimate }> {
  const workspace = await workspaceDb(workspaceId).workspace.findUniqueOrThrow({
    where: { id: workspaceId },
    select: { primaryCurrency: true }
  });
  const primary = workspace.primaryCurrency;
  const open = lines.filter((line) => !line.ordered);
  const partIds = [...new Set(open.map((line) => line.partId))];

  const [prices, lastOrdered] =
    partIds.length === 0
      ? [[], []]
      : await Promise.all([
          workspaceDb(workspaceId).partSupplierPrice.findMany({
            where: { workspaceId, partId: { in: partIds } },
            select: {
              partId: true,
              supplierId: true,
              currency: true,
              recordedAt: true,
              supplier: { select: { name: true } },
              breaks: { select: { minQuantity: true, unitPrice: true } }
            }
          }),
          workspaceDb(workspaceId).purchaseOrderItem.findMany({
            where: {
              partId: { in: partIds },
              purchaseOrder: { workspaceId, status: { in: ["ORDERED", "RECEIVED", "CLOSED"] } }
            },
            orderBy: [{ purchaseOrder: { orderedAt: "desc" } }, { createdAt: "desc" }],
            distinct: ["partId"],
            select: { partId: true, purchaseOrder: { select: { supplierId: true } } }
          })
        ]);

  const rates = new Map<string, Prisma.Decimal | null>([[primary, new Prisma.Decimal(1)]]);
  const day = calendarDay(today);

  for (const currency of new Set(prices.map((price) => price.currency))) {
    if (rates.has(currency)) continue;
    const rate =
      (await findLatestStoredExchangeRate(workspaceId, currency, primary, day)) ??
      (await resolveExchangeRateForReading(workspaceId, currency, primary, day));
    rates.set(currency, rate?.rate ?? null);
  }

  const lastSupplierByPart = new Map(
    lastOrdered.flatMap((item) => (item.partId ? [[item.partId, item.purchaseOrder.supplierId]] : []))
  );
  const result = new Map<string, ShoppingListLineEstimate>();
  let total = new Prisma.Decimal(0);
  let linesWithoutPrice = 0;

  for (const line of lines) {
    if (line.ordered) {
      result.set(line.id, NO_LINE_ESTIMATE);
      continue;
    }

    const options: Option[] = prices
      .filter((price) => price.partId === line.partId)
      .flatMap((price) => {
        const row = selectPriceBreak(price.breaks, line.quantity);
        if (!row) return [];
        const rate = rates.get(price.currency) ?? null;
        return [
          {
            supplierId: price.supplierId,
            supplierName: price.supplier.name,
            currency: price.currency,
            unitPrice: row.unitPrice,
            recordedAt: price.recordedAt,
            lineCost: rate ? row.unitPrice.times(line.quantity).times(rate) : null
          }
        ];
      });

    if (options.length === 0) {
      linesWithoutPrice += 1;
      result.set(line.id, NO_LINE_ESTIMATE);
      continue;
    }

    const costed = options
      .filter((option) => option.lineCost !== null)
      .sort((a, b) => (a.lineCost as Prisma.Decimal).comparedTo(b.lineCost as Prisma.Decimal));
    const cheapest = costed[0] ?? null;
    const lastSupplierId = lastSupplierByPart.get(line.partId);
    const chosen =
      options.find((option) => option.supplierId === lastSupplierId) ?? cheapest ?? options[0];
    const cheaper =
      cheapest &&
      cheapest.supplierId !== chosen.supplierId &&
      (chosen.lineCost === null || cheapest.lineCost!.lessThan(chosen.lineCost))
        ? cheapest
        : null;

    if (chosen.lineCost) {
      total = total.plus(chosen.lineCost);
    } else {
      // No rate into the primary currency: the line has a price but stays out of the total.
      linesWithoutPrice += 1;
    }

    result.set(line.id, {
      estimateSupplierName: chosen.supplierName,
      estimateUnitPrice: formatUnitDecimal(chosen.unitPrice),
      estimateCurrency: chosen.currency,
      estimateLineCost: chosen.lineCost ? chosen.lineCost.toFixed(2) : null,
      estimateRecordedAt: chosen.recordedAt.toISOString(),
      cheaperSupplierName: cheaper?.supplierName ?? null,
      cheaperLineCost: cheaper?.lineCost ? cheaper.lineCost.toFixed(2) : null
    });
  }

  return {
    lines: result,
    list: { primaryCurrency: primary, estimatedTotal: total.toFixed(2), linesWithoutPrice }
  };
}
