import { Prisma } from "@/generated/prisma/client";
import { allocateCosts, getAllocationBase, hasOwnRate } from "@/server/purchase-orders/costAllocation";
import { grossUnitPrice } from "@/server/purchase-orders/itemPricing";

/**
 * What one ordered piece of an order's item costs, with its share of the order's additional costs (ADR 0015):
 * what a receipt books for a part, and what an equipment record shows as its price (ADR 0056).
 */

type Decimal = Prisma.Decimal;

type PricedItem = {
  id: string;
  quantity: Decimal;
  unitPrice: Decimal | null;
  unitGrossPrice: Decimal | null;
  lineNetValue: Decimal | null;
  lineGrossValue: Decimal | null;
  currency: string | null;
  taxRate: Decimal | null;
};

type CostRow = Parameters<typeof allocateCosts>[1][number] & Parameters<typeof hasOwnRate>[0];

/** In the order's currency, and in the primary one; each null where the item has no such price. */
export type PieceCost = {
  unitCost: Decimal | null;
  unitGrossCost: Decimal | null;
  unitCostPrimary: Decimal | null;
  unitGrossCostPrimary: Decimal | null;
};

const ZERO = new Prisma.Decimal(0);

export function getPieceCosts(order: {
  currency: string | null;
  taxRate: Decimal | null;
  primaryCurrency: string;
  /** All of the order's items: the shares depend on every one. */
  items: PricedItem[];
  costs: CostRow[];
}) {
  // Spread in proportion to the lines' net values over the full ordered quantity, so that the share of one
  // piece stays the same however the order is received. Net and gross totals are spread separately, by the
  // same weights, so that each cost's own tax rate carries through.
  const base = getAllocationBase(order.items, order.currency);
  const all = allocateCosts(base, order.costs);
  // A cost with a rate of its own is in the primary currency already (#714); the others follow the
  // receipt's rate, as the prices do.
  const atReceiptRate = allocateCosts(base, order.costs.filter((cost) => !hasOwnRate(cost)));
  const atOwnRate = allocateCosts(base, order.costs.filter(hasOwnRate));
  const byId = new Map(order.items.map((item) => [item.id, item]));

  const hasNet = (item: PricedItem) => item.unitPrice !== null || all.net.has(item.id);
  const hasGross = (item: PricedItem) => item.lineGrossValue !== null || all.gross.has(item.id);

  return {
    /** The currency an item costs something in; null for one without any cost. */
    currencyOf(itemId: string): string | null {
      const item = byId.get(itemId)!;
      // An order without a currency is priced in the primary currency, as its totals are (#373).
      return hasNet(item) || hasGross(item) ? (item.currency ?? order.currency ?? order.primaryCurrency) : null;
    },

    /** `rate` is 1 of the order's currency in the primary one; null where they are the same. */
    costOf(itemId: string, rate: Decimal | null): PieceCost {
      const item = byId.get(itemId)!;
      const shareOf = (shares: Map<string, Decimal>) => shares.get(itemId) ?? ZERO;
      const toPrimary = (amount: Decimal) => (rate ? amount.mul(rate) : amount);
      const cost: PieceCost = { unitCost: null, unitGrossCost: null, unitCostPrimary: null, unitGrossCostPrimary: null };
      if (hasNet(item)) {
        const unitPrice = item.unitPrice ?? ZERO;
        cost.unitCost = unitPrice.plus(shareOf(all.net));
        cost.unitCostPrimary = toPrimary(unitPrice.plus(shareOf(atReceiptRate.net))).plus(shareOf(atOwnRate.netPrimary));
      }
      if (hasGross(item)) {
        // From the unit price and the tax rate, not from the line's gross value rounded to cents,
        // which drifts for sub-cent prices: 0.0012 at 23 % is 0.0015, not 0.01 / 5 = 0.002 (#414).
        // A unit price typed gross is used as typed (#607).
        const gross = grossUnitPrice(item, item.taxRate ?? order.taxRate ?? ZERO) ?? ZERO;
        cost.unitGrossCost = gross.plus(shareOf(all.gross));
        cost.unitGrossCostPrimary = toPrimary(gross.plus(shareOf(atReceiptRate.gross))).plus(
          shareOf(atOwnRate.grossPrimary)
        );
      }
      return cost;
    }
  };
}
