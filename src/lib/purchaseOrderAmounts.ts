// Isomorphic: what the purchase order screen shows for an amount, and what it sends when one is typed.

import { readPlainDecimal, subtractPlainDecimals } from "@/lib/plainDecimal";
import { formatUnitAmount } from "@/lib/unitAmount";

/**
 * An amount typed on the purchase order screen — a unit price, a line total or an additional cost —
 * as a plain decimal, or null when it is not one (#591). A single decimal comma is read as a point
 * (`1,50`). Anything else that is not a plain decimal, a minus and grouped digits (`1 000,50`,
 * `1.234,50`) included, is refused whole: no part of what was typed is dropped.
 */
export function readTypedAmount(typed: string): string | null {
  const text = typed.trim();
  const amount = readPlainDecimal(text.includes(".") ? text : text.replace(",", "."));
  return amount === null || amount.startsWith("-") ? null : amount;
}

/**
 * The tax rate (%) a line or an additional cost is saved with: its own, else the order's, else 0
 * (#590). A rate of 0 is a rate. The supplier's and the workspace's defaults only pre-fill a new
 * order's rate, so they play no part here. Null when a rate being typed is not a number yet.
 */
export function effectiveTaxRate(
  ownTaxRate: string | null | undefined,
  orderTaxRate: string | null | undefined
): number | null {
  const text = ownTaxRate?.trim() || orderTaxRate?.trim() || "0";
  const rate = readPlainDecimal(text);
  return rate === null || rate.startsWith("-") ? null : Number(rate);
}

type EntryMode = { grossMode: boolean };
type OrderPricing = EntryMode & { orderTaxRate: string | null | undefined };

type PricedItem = {
  quantity: string;
  unitPrice: string | null;
  unitGrossPrice: string | null;
  lineNetValue: string | null;
  lineGrossValue: string | null;
  taxRate: string | null;
};

/** An item's stored unit price as the order's entry mode shows it, or null without a price. */
export function shownUnitPrice(item: PricedItem, { grossMode }: EntryMode): string | null {
  const price = grossMode ? item.unitGrossPrice : item.unitPrice;
  return price === null ? null : formatUnitAmount(price);
}

/** An item's stored line total as the order's entry mode shows it, or null without a price. */
export function shownLineTotal(item: PricedItem, { grossMode }: EntryMode): string | null {
  return grossMode ? item.lineGrossValue : item.lineNetValue;
}

/**
 * An item's prices as the screen sends them: in the order's entry mode, as typed. The server stores a
 * gross one as it is and works the net one out (#607).
 */
export type SentItemPrices =
  | { unitPrice: string | null; lineNetTotal?: string | null; keepPrice?: "line" }
  | { unitGrossPrice?: string | null; lineGrossTotal?: string | null };

/**
 * The figure shown beside a typed amount: net in gross mode, gross in net mode. Empty until both the
 * amount and the tax rate can be read, and for zero.
 */
export function oppositeAmount(
  typed: string,
  { grossMode, taxRate, format }: { grossMode: boolean; taxRate: number | null; format: (amount: number) => string }
): string {
  const amount = Number(readTypedAmount(typed) ?? 0);
  if (amount === 0 || taxRate === null) return "";
  const factor = 1 + taxRate / 100;
  return format(grossMode ? amount / factor : amount * factor);
}

/** The line total a typed quantity and unit price give, or empty while either cannot be read. */
export function lineTotalFor(quantity: string, unitPrice: string): string {
  const pieces = Number(readPlainDecimal(quantity) ?? 0);
  const price = readTypedAmount(unitPrice);
  return pieces > 0 && price !== null ? (Number(price) * pieces).toFixed(2) : "";
}

/** The unit price a typed quantity and line total give, or empty while either cannot be read. */
export function unitPriceFor(quantity: string, lineTotal: string): string {
  const pieces = Number(readPlainDecimal(quantity) ?? 0);
  const total = readTypedAmount(lineTotal);
  return pieces > 0 && total !== null ? formatUnitAmount(Number(total) / pieces) : "";
}

/** The fields of the item dialog that decide what a line costs, as they are typed. */
export type ItemPriceFields = { quantity: string; unitPrice: string; lineTotal: string; taxRate: string };

/** What the item dialog opens with for an existing item. */
export function itemPriceFields(item: PricedItem, order: EntryMode): ItemPriceFields {
  return {
    quantity: item.quantity,
    unitPrice: shownUnitPrice(item, order) ?? "",
    lineTotal: shownLineTotal(item, order) ?? "",
    taxRate: item.taxRate ?? ""
  };
}

/**
 * The unit price and line total the item dialog sends, or the field that cannot be read. An edited
 * item whose quantity, prices and tax rate were not touched keeps its prices, so saving another field
 * never moves its amounts (#590), nor brings back a net price that a change of the order's tax rate
 * replaced since the dialog opened (#746). The stored ones go along for a server that does not know
 * `keepPrice` yet.
 */
export function itemPricesToSave(
  fields: ItemPriceFields,
  order: OrderPricing,
  edited?: PricedItem | null
): { ok: true; prices: SentItemPrices } | { ok: false; field: "unitPrice" | "lineTotal" | "taxRate" } {
  if (edited) {
    const opened = itemPriceFields(edited, order);
    if ((Object.keys(opened) as Array<keyof ItemPriceFields>).every((key) => fields[key].trim() === opened[key])) {
      return { ok: true, prices: { unitPrice: edited.unitPrice, lineNetTotal: edited.lineNetValue, keepPrice: "line" } };
    }
  }

  if (effectiveTaxRate(fields.taxRate, order.orderTaxRate) === null) return { ok: false, field: "taxRate" };
  const unit = readTypedAmount(fields.unitPrice);
  if (unit === null && fields.unitPrice.trim()) return { ok: false, field: "unitPrice" };
  const total = readTypedAmount(fields.lineTotal);
  if (total === null && fields.lineTotal.trim()) return { ok: false, field: "lineTotal" };
  return {
    ok: true,
    prices: order.grossMode ? { unitGrossPrice: unit, lineGrossTotal: total } : { unitPrice: unit, lineNetTotal: total }
  };
}

/** The amount the additional cost dialog sends, as typed, or the field that cannot be used. */
export function additionalCostToSave(
  fields: { amount: string; taxRate: string },
  order: OrderPricing
): { ok: true; cost: { amount: string } | { grossAmount: string } } | { ok: false; field: "amount" | "taxRate" } {
  const amount = readTypedAmount(fields.amount);
  if (amount === null || Number(amount) === 0) return { ok: false, field: "amount" };
  if (effectiveTaxRate(fields.taxRate, order.orderTaxRate) === null) return { ok: false, field: "taxRate" };
  return { ok: true, cost: order.grossMode ? { grossAmount: amount } : { amount } };
}

/**
 * What leaving an inline price cell does: nothing when it was left with the value it opened with, or
 * empty (#595); a refusal when the text is not an amount; otherwise the prices to save.
 */
export type InlinePriceChange =
  | { kind: "unchanged" }
  | { kind: "invalid" }
  | { kind: "save"; prices: SentItemPrices };

function readInlineAmount(typed: string, shown: string | null): string | "unchanged" | "invalid" {
  if (!typed.trim()) return "unchanged";
  const amount = readTypedAmount(typed);
  if (amount === null) return "invalid";
  return shown !== null && Number(amount) === Number(shown) ? "unchanged" : amount;
}

/** The unit price cell: a new unit price, from which the server works the line total out again. */
export function inlineUnitPriceChange(typed: string, item: PricedItem, order: EntryMode): InlinePriceChange {
  const amount = readInlineAmount(typed, shownUnitPrice(item, order));
  if (amount === "unchanged" || amount === "invalid") return { kind: amount };
  return { kind: "save", prices: order.grossMode ? { unitGrossPrice: amount } : { unitPrice: amount } };
}

/** The line total cell: a new line total, and the unit price it gives (the server's work for a gross one). */
export function inlineLineTotalChange(typed: string, item: PricedItem, order: EntryMode): InlinePriceChange {
  const amount = readInlineAmount(typed, shownLineTotal(item, order));
  if (amount === "unchanged" || amount === "invalid") return { kind: amount };
  if (order.grossMode) return { kind: "save", prices: { lineGrossTotal: amount } };
  return { kind: "save", prices: { unitPrice: (Number(amount) / Number(item.quantity)).toFixed(10), lineNetTotal: amount } };
}

/** What of an order line is still to be received, exactly (#593): `"0"` once all of it arrived. */
export function outstandingQuantity(item: { quantity: string; receivedQuantity: string }): string {
  const outstanding = subtractPlainDecimals(item.quantity, item.receivedQuantity);
  return outstanding.startsWith("-") ? "0" : outstanding;
}

/** How much a typed receipt quantity goes beyond what is outstanding, or null when it does not. */
export function overDeliveredQuantity(typed: string, outstanding: string): string | null {
  const quantity = readPlainDecimal(typed);
  if (quantity === null) return null;
  const extra = subtractPlainDecimals(quantity, outstanding);
  return extra === "0" || extra.startsWith("-") ? null : extra;
}
