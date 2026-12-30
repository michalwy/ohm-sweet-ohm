import { Prisma } from "@/generated/prisma/client";
import { UNIT_AMOUNT_DECIMALS } from "@/lib/unitAmount";

/**
 * What a purchase order line costs: its net and gross figures, from the prices it is given (ADR 0015).
 * A price typed net is the source of the gross one, and a price typed gross is stored as typed and is
 * the source of the net one (#607).
 */

type Decimal = Prisma.Decimal;

/** An item's prices as they are given: net or gross, a unit price, a line total or both. */
export type ItemPrices = { basis: "net" | "gross"; unit: Decimal | null; lineTotal: Decimal | null };

/** Prices as the API is sent them; the app sends its own, already worked out. */
export type SentPrices = {
  unitPrice?: string | null;
  lineNetTotal?: string | null;
  /** Prices typed gross, instead of the two net ones: stored as they are, the net worked out (#607). */
  unitGrossPrice?: string | null;
  lineGrossTotal?: string | null;
};

/**
 * Whether the amounts sent for an item or a cost are gross. A gross order takes net or gross ones, never
 * both at once: neither would silently win (#492). A net order takes net ones only, as in the app (#794).
 */
export function isSentGross(
  order: { priceEntryMode: string | null },
  net: Array<string | null | undefined>,
  gross: Array<string | null | undefined>
): boolean {
  const isAmount = (value: string | null | undefined) => value !== null && value !== undefined;
  if (!gross.some(isAmount)) return false;
  if (order.priceEntryMode !== "gross") throw new Error("invalid-gross-amount-on-net-order");
  if (net.some(isAmount)) throw new Error("invalid-net-and-gross-amounts");
  return true;
}

/** `isSentGross` for the prices of an item: refuses those the order does not take. */
export function assertSentPrices(order: { priceEntryMode: string | null }, prices: SentPrices): boolean {
  return isSentGross(order, [prices.unitPrice, prices.lineNetTotal], [prices.unitGrossPrice, prices.lineGrossTotal]);
}

/** The net unit price of a line total, as the UI derives it when you type a line total. */
export function unitPriceFromLineTotal(lineNetTotal: string, quantity: string): string | null {
  try {
    const qty = new Prisma.Decimal(quantity.trim());

    return qty.greaterThan(0) ? new Prisma.Decimal(lineNetTotal.trim()).div(qty).toFixed(10) : null;
  } catch {
    return null;
  }
}

/** The net unit price of a new item: as sent, else that of its line total. */
export function netUnitPriceSent(item: SentPrices & { quantity: string }): string | null {
  return item.unitPrice ?? (item.lineNetTotal ? unitPriceFromLineTotal(item.lineNetTotal, item.quantity) : null);
}

export type LineFigures = {
  unitPrice: Decimal | null;
  /** The gross unit price as it was typed; null for a price that was typed net. */
  unitGrossPrice: Decimal | null;
  lineNetValue: Decimal | null;
  lineGrossValue: Decimal | null;
  lineNetValuePrimary: Decimal | null;
  lineGrossValuePrimary: Decimal | null;
};

export const UNPRICED_LINE: LineFigures = {
  unitPrice: null,
  unitGrossPrice: null,
  lineNetValue: null,
  lineGrossValue: null,
  lineNetValuePrimary: null,
  lineGrossValuePrimary: null
};

/** 1 + the tax rate: what a net amount is multiplied by to give the gross one. */
export function taxFactor(taxRate: Decimal): Decimal {
  return new Prisma.Decimal(1).plus(taxRate.div(100));
}

/** An amount given net or gross, as both, to the cent, and in the primary currency when its rate is known. */
export function amountFigures(basis: "net" | "gross", given: Decimal, taxRate: Decimal, primaryRate: Decimal | null) {
  const amount = given.toDecimalPlaces(2);
  const net = basis === "net" ? amount : amount.div(taxFactor(taxRate)).toDecimalPlaces(2);
  const gross = basis === "gross" ? amount : amount.mul(taxFactor(taxRate)).toDecimalPlaces(2);
  return {
    net,
    gross,
    netPrimary: primaryRate ? net.mul(primaryRate).toDecimalPlaces(2) : null,
    grossPrimary: primaryRate ? gross.mul(primaryRate).toDecimalPlaces(2) : null
  };
}

type StoredAmounts = { net: Decimal; gross: Decimal | null; netPrimary: Decimal | null; grossPrimary: Decimal | null };

/**
 * Stored amounts at a new tax rate: the one that is kept stays and the other follows (#374, #746). In
 * the primary currency the one that follows is converted at the rate when it is known, else worked out
 * from its stored twin, so it never stays at the old tax (#501); without a stored figure there is none.
 */
export function retaxedAmounts(
  kept: "net" | "gross",
  stored: StoredAmounts,
  taxRate: Decimal,
  primaryRate: Decimal | null
): StoredAmounts {
  const factor = taxFactor(taxRate);
  if (kept === "gross" && stored.gross) {
    const { net, gross, netPrimary, grossPrimary } = amountFigures("gross", stored.gross, taxRate, primaryRate);
    if (!stored.netPrimary || !stored.grossPrimary) return { ...stored, net, gross };
    return {
      net,
      gross,
      netPrimary: netPrimary ?? stored.grossPrimary.div(factor).toDecimalPlaces(2),
      grossPrimary: grossPrimary ?? stored.grossPrimary
    };
  }
  const { gross, grossPrimary } = amountFigures("net", stored.net, taxRate, primaryRate);
  return {
    ...stored,
    gross,
    grossPrimary: stored.netPrimary
      ? (grossPrimary ?? stored.netPrimary.mul(factor).toDecimalPlaces(2))
      : stored.grossPrimary
  };
}

/**
 * A line's figures. A given line total is kept as it is: a total of 10 for 3 pieces stays 10, where
 * the unit price times the quantity would give 3.33 × 3 = 9.99. A net line total without a unit price
 * prices nothing (the API works the unit price out first).
 */
export function lineFigures(
  prices: ItemPrices,
  quantity: Decimal,
  taxRate: Decimal,
  primaryRate: Decimal | null
): LineFigures {
  const unit = prices.unit ?? (prices.basis === "gross" ? (prices.lineTotal?.div(quantity) ?? null) : null);
  if (!unit) return UNPRICED_LINE;
  const line = amountFigures(prices.basis, prices.lineTotal ?? unit.mul(quantity), taxRate, primaryRate);
  return {
    unitPrice: (prices.basis === "gross" ? unit.div(taxFactor(taxRate)) : unit).toDecimalPlaces(UNIT_AMOUNT_DECIMALS),
    unitGrossPrice: prices.basis === "gross" ? unit.toDecimalPlaces(UNIT_AMOUNT_DECIMALS) : null,
    lineNetValue: line.net,
    lineGrossValue: line.gross,
    lineNetValuePrimary: line.netPrimary,
    lineGrossValuePrimary: line.grossPrimary
  };
}

type StoredUnitPrices = { unitPrice: Decimal | null; unitGrossPrice: Decimal | null };

/**
 * An item's gross unit price as it was typed, or null when it was typed net. Null too when it is not
 * the gross of the item's net unit price: a release that does not know the column changes the net
 * price alone. Both prices are rounded, hence the allowance.
 */
export function typedGrossUnitPrice(item: StoredUnitPrices, taxRate: Decimal): Decimal | null {
  if (!item.unitPrice || !item.unitGrossPrice) return null;
  const difference = item.unitGrossPrice.div(taxFactor(taxRate)).minus(item.unitPrice).abs();
  return difference.lessThanOrEqualTo("0.0001") ? item.unitGrossPrice : null;
}

/** An item's gross unit price: as typed, else worked out from the net one. */
export function grossUnitPrice(item: StoredUnitPrices, taxRate: Decimal): Decimal | null {
  return typedGrossUnitPrice(item, taxRate) ?? item.unitPrice?.mul(taxFactor(taxRate)) ?? null;
}

type StoredLine = StoredUnitPrices & { lineNetValue: Decimal | null; lineGrossValue: Decimal | null; quantity: Decimal };

/** Whether the prices and quantity sent for an item are the net ones it already has. */
export function isStoredPrice(prices: ItemPrices, quantity: Decimal, stored: StoredLine): boolean {
  return (
    prices.basis === "net" &&
    quantity.equals(stored.quantity) &&
    sameAmount(prices.unit, stored.unitPrice) &&
    sameAmount(prices.lineTotal, stored.lineNetValue)
  );
}

/**
 * The prices to work an edited item out from. An edit that sends the item's own net unit price back
 * (a note saved, a quantity changed through the API) does not touch its price, so a gross price that
 * was typed for it stays the source; its gross line total too, unless the line itself changes.
 */
export function pricesForEdit(
  prices: ItemPrices,
  quantity: Decimal,
  stored: StoredLine,
  storedTaxRate: Decimal,
  taxRate: Decimal
): ItemPrices {
  const typed = typedGrossUnitPrice(stored, storedTaxRate);
  if (!typed || prices.basis === "gross" || !taxRate.equals(storedTaxRate)) return prices;
  if (isStoredPrice(prices, quantity, stored)) return { basis: "gross", unit: typed, lineTotal: stored.lineGrossValue };
  return !prices.lineTotal && sameAmount(prices.unit, stored.unitPrice)
    ? { basis: "gross", unit: typed, lineTotal: null }
    : prices;
}

/**
 * The prices of an item whose edit leaves its price alone (#746): its unit price, and with `line` its
 * line total too while the quantity is the same. A price typed gross is the source at the same tax
 * rate and, on a gross order, at a new one too; otherwise the net one is.
 */
export function keptPrices(
  keep: "unit" | "line",
  quantity: Decimal,
  stored: StoredLine,
  storedTaxRate: Decimal,
  taxRate: Decimal,
  isGrossOrder: boolean
): ItemPrices {
  const typed = isGrossOrder || taxRate.equals(storedTaxRate) ? typedGrossUnitPrice(stored, storedTaxRate) : null;
  const keepsLine = keep === "line" && quantity.equals(stored.quantity);
  return typed
    ? { basis: "gross", unit: typed, lineTotal: keepsLine ? stored.lineGrossValue : null }
    : { basis: "net", unit: stored.unitPrice, lineTotal: keepsLine ? stored.lineNetValue : null };
}

/** Whether two amounts are equal; two missing ones are. */
export function sameAmount(a: Decimal | null, b: Decimal | null): boolean {
  return a === null || b === null ? a === b : a.equals(b);
}
