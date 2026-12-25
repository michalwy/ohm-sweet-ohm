import "server-only";

import { Prisma } from "@/generated/prisma/client";
import { workspaceDb } from "@/server/db/prisma";
import {
  calendarDay,
  findLatestStoredExchangeRate,
  resolveExchangeRateForReading
} from "@/server/currency/exchangeRates";
import { formatUnitDecimal } from "@/server/currency/unitAmounts";
import { UNIT_AMOUNT_DECIMALS } from "@/lib/unitAmount";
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

/** What lines are priced from: the parts' supplier prices, and the rates that compare them. */
type PriceBasis = {
  primary: string;
  prices: Array<{
    partId: string;
    supplierId: string;
    currency: string;
    recordedAt: Date;
    supplier: { name: string };
    breaks: Array<{ minQuantity: Prisma.Decimal; unitPrice: Prisma.Decimal }>;
  }>;
  /** The supplier each part was last ordered from. */
  lastSupplierByPart: Map<string, string>;
  /** The latest known rate of each currency into the primary one; null when none is known. */
  rates: Map<string, Prisma.Decimal | null>;
};

type Option = {
  supplierId: string;
  supplierName: string;
  currency: string;
  unitPrice: Prisma.Decimal;
  recordedAt: Date;
  /** The line's cost in the primary currency; null when no rate is known. */
  lineCost: Prisma.Decimal | null;
};

/** Reads the prices of `partIds`. It may ask the rate provider: never call it inside a transaction. */
async function readPriceBasis(
  workspaceId: string,
  partIds: string[],
  today: Date,
  otherCurrencies: readonly string[] = []
): Promise<PriceBasis> {
  const workspace = await workspaceDb(workspaceId).workspace.findUniqueOrThrow({
    where: { id: workspaceId },
    select: { primaryCurrency: true }
  });
  const primary = workspace.primaryCurrency;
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

  // The other currencies matter only when there is a price to convert.
  const currencies = prices.length > 0 ? [...prices.map((price) => price.currency), ...otherCurrencies] : [];
  for (const currency of new Set(currencies)) {
    if (rates.has(currency)) continue;
    const rate =
      (await findLatestStoredExchangeRate(workspaceId, currency, primary, day)) ??
      (await resolveExchangeRateForReading(workspaceId, currency, primary, day));
    rates.set(currency, rate?.rate ?? null);
  }

  const lastSupplierByPart = new Map(
    lastOrdered.flatMap((item) => (item.partId ? [[item.partId, item.purchaseOrder.supplierId]] : []))
  );
  return { primary, prices, lastSupplierByPart, rates };
}

/** A line at every supplier with a price for its part, at the break its quantity reaches. */
function lineOptions(basis: PriceBasis, line: { partId: string; quantity: Prisma.Decimal }): Option[] {
  return basis.prices
    .filter((price) => price.partId === line.partId)
    .flatMap((price) => {
      const row = selectPriceBreak(price.breaks, line.quantity);
      if (!row) return [];
      const rate = basis.rates.get(price.currency) ?? null;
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
}

/** The option a line is estimated at, and the cheapest one (null when no option has a known rate). */
function chooseOption(
  options: Option[],
  lastSupplierId: string | undefined
): { chosen: Option | null; cheapest: Option | null } {
  const costed = options
    .filter((option) => option.lineCost !== null)
    .sort((a, b) => (a.lineCost as Prisma.Decimal).comparedTo(b.lineCost as Prisma.Decimal));
  const cheapest = costed[0] ?? null;
  const chosen = options.find((option) => option.supplierId === lastSupplierId) ?? cheapest ?? options[0] ?? null;
  return { chosen, cheapest };
}

/** The net unit price a line proposes on a purchase order, or null when it has none. */
export type OrderPriceProposal = (
  line: { partId: string; quantity: Prisma.Decimal },
  order: { supplierId: string; currency: string | null }
) => Prisma.Decimal | null;

/**
 * The prices shopping list lines take to a purchase order (#712): the order's supplier's own price
 * when it has one for the part, else the price the list shows as the line's estimate. A price in
 * another currency is converted through the primary one at the latest known rates; without them the
 * line has no price, and nothing fails. Null when none of the parts has a price at all.
 *
 * Read before the transaction (it may ask the rate provider); the answer prices a line from the
 * quantity it has under its lock.
 */
export async function readOrderPriceProposals(
  workspaceId: string,
  partIds: string[],
  orderCurrency: string | null,
  today = new Date()
): Promise<OrderPriceProposal | null> {
  const basis = await readPriceBasis(workspaceId, [...new Set(partIds)], today, orderCurrency ? [orderCurrency] : []);
  if (basis.prices.length === 0) return null;

  return (line, order) => {
    const options = lineOptions(basis, line);
    const option =
      options.find((candidate) => candidate.supplierId === order.supplierId) ??
      chooseOption(options, basis.lastSupplierByPart.get(line.partId)).chosen;
    if (!option) return null;

    // An order without a currency is in the primary one.
    const currency = order.currency ?? basis.primary;
    if (option.currency === currency) return option.unitPrice.toDecimalPlaces(UNIT_AMOUNT_DECIMALS);
    const from = basis.rates.get(option.currency);
    const to = basis.rates.get(currency);
    return from && to ? option.unitPrice.times(from).div(to).toDecimalPlaces(UNIT_AMOUNT_DECIMALS) : null;
  };
}

export async function estimateShoppingListLines(
  workspaceId: string,
  lines: readonly Line[],
  today = new Date()
): Promise<{ lines: Map<string, ShoppingListLineEstimate>; list: ShoppingListEstimate }> {
  const partIds = [...new Set(lines.filter((line) => !line.ordered).map((line) => line.partId))];
  const basis = await readPriceBasis(workspaceId, partIds, today);
  const result = new Map<string, ShoppingListLineEstimate>();
  let total = new Prisma.Decimal(0);
  let linesWithoutPrice = 0;

  for (const line of lines) {
    if (line.ordered) {
      result.set(line.id, NO_LINE_ESTIMATE);
      continue;
    }

    const { chosen, cheapest } = chooseOption(lineOptions(basis, line), basis.lastSupplierByPart.get(line.partId));

    if (!chosen) {
      linesWithoutPrice += 1;
      result.set(line.id, NO_LINE_ESTIMATE);
      continue;
    }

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
    list: { primaryCurrency: basis.primary, estimatedTotal: total.toFixed(2), linesWithoutPrice }
  };
}
