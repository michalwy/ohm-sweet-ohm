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

type OrderPricing = { grossMode: boolean; orderTaxRate: string | null | undefined };

type PricedItem = {
  quantity: string;
  unitPrice: string | null;
  lineNetValue: string | null;
  lineGrossValue: string | null;
  taxRate: string | null;
};

/** An item's stored (net) unit price as the order's entry mode shows it, or null without a price. */
export function shownUnitPrice(item: PricedItem, { grossMode, orderTaxRate }: OrderPricing): string | null {
  if (item.unitPrice === null) return null;
  const rate = effectiveTaxRate(item.taxRate, orderTaxRate) ?? 0;
  return formatUnitAmount(grossMode ? Number(item.unitPrice) * (1 + rate / 100) : item.unitPrice);
}

/** An item's stored line total as the order's entry mode shows it, or null without a price. */
export function shownLineTotal(item: PricedItem, { grossMode }: Pick<OrderPricing, "grossMode">): string | null {
  return grossMode ? item.lineGrossValue : item.lineNetValue;
}

/** The net amount to send for a typed one: in gross mode worked out from it, in net mode itself. */
function toNet(amount: string, grossMode: boolean, taxRate: number): string {
  return grossMode && taxRate !== 0 ? (Number(amount) / (1 + taxRate / 100)).toFixed(10) : amount;
}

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
export function itemPriceFields(item: PricedItem, order: OrderPricing): ItemPriceFields {
  return {
    quantity: item.quantity,
    unitPrice: shownUnitPrice(item, order) ?? "",
    lineTotal: shownLineTotal(item, order) ?? "",
    taxRate: item.taxRate ?? ""
  };
}

/**
 * The net unit price and line total the item dialog sends, or the field that cannot be read. An
 * edited item whose quantity, prices and tax rate were not touched sends what is stored, so saving
 * another field never moves its amounts (#590).
 */
export function itemPricesToSave(
  fields: ItemPriceFields,
  order: OrderPricing,
  edited?: PricedItem | null
):
  | { ok: true; unitPrice: string | null; lineNetTotal: string | null }
  | { ok: false; field: "unitPrice" | "lineTotal" | "taxRate" } {
  if (edited) {
    const opened = itemPriceFields(edited, order);
    if ((Object.keys(opened) as Array<keyof ItemPriceFields>).every((key) => fields[key].trim() === opened[key])) {
      return { ok: true, unitPrice: edited.unitPrice, lineNetTotal: edited.lineNetValue };
    }
  }

  const rate = effectiveTaxRate(fields.taxRate, order.orderTaxRate);
  if (rate === null) return { ok: false, field: "taxRate" };

  const net = (typed: string) => {
    if (!typed.trim()) return null;
    const amount = readTypedAmount(typed);
    return amount === null ? undefined : toNet(amount, order.grossMode, rate);
  };
  const unitPrice = net(fields.unitPrice);
  if (unitPrice === undefined) return { ok: false, field: "unitPrice" };
  const lineNetTotal = net(fields.lineTotal);
  if (lineNetTotal === undefined) return { ok: false, field: "lineTotal" };
  return { ok: true, unitPrice, lineNetTotal };
}

/** The net amount the additional cost dialog sends, or the field that cannot be used. */
export function additionalCostToSave(
  fields: { amount: string; taxRate: string },
  order: OrderPricing
): { ok: true; amount: string } | { ok: false; field: "amount" | "taxRate" } {
  const amount = readTypedAmount(fields.amount);
  if (amount === null || Number(amount) === 0) return { ok: false, field: "amount" };
  const rate = effectiveTaxRate(fields.taxRate, order.orderTaxRate);
  if (rate === null) return { ok: false, field: "taxRate" };
  return { ok: true, amount: toNet(amount, order.grossMode, rate) };
}

/**
 * What leaving an inline price cell does: nothing when it was left with the value it opened with, or
 * empty (#595); a refusal when the text is not an amount; otherwise the prices to save.
 */
export type InlinePriceChange =
  | { kind: "unchanged" }
  | { kind: "invalid" }
  | { kind: "save"; unitPrice: string; lineNetTotal?: string };

function readInlineAmount(typed: string, shown: string | null): string | "unchanged" | "invalid" {
  if (!typed.trim()) return "unchanged";
  const amount = readTypedAmount(typed);
  if (amount === null) return "invalid";
  return shown !== null && Number(amount) === Number(shown) ? "unchanged" : amount;
}

/** The unit price cell: a new unit price, from which the server works the line total out again. */
export function inlineUnitPriceChange(typed: string, item: PricedItem, order: OrderPricing): InlinePriceChange {
  const amount = readInlineAmount(typed, shownUnitPrice(item, order));
  if (amount === "unchanged" || amount === "invalid") return { kind: amount };
  return { kind: "save", unitPrice: toNet(amount, order.grossMode, effectiveTaxRate(item.taxRate, order.orderTaxRate) ?? 0) };
}

/** The line total cell: a new line total, and the unit price it gives. */
export function inlineLineTotalChange(typed: string, item: PricedItem, order: OrderPricing): InlinePriceChange {
  const amount = readInlineAmount(typed, shownLineTotal(item, order));
  if (amount === "unchanged" || amount === "invalid") return { kind: amount };
  const lineNetTotal = toNet(amount, order.grossMode, effectiveTaxRate(item.taxRate, order.orderTaxRate) ?? 0);
  return { kind: "save", unitPrice: (Number(lineNetTotal) / Number(item.quantity)).toFixed(10), lineNetTotal };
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
