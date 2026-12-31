// Isomorphic: the values of an order that its preview edits where they stand (#807), and what each of them
// sends to the save of a whole order (#804). Everything else is changed in the large dialog.

import { readPlainDecimal, subtractPlainDecimals } from "@/lib/plainDecimal";
import { inlineLineTotalChange, inlineUnitPriceChange } from "@/lib/purchaseOrderAmounts";
import { isOrderOpen, seenItem, seenOrder, type SaveInput } from "@/lib/purchaseOrderForm";
import type { InlineChange } from "@/lib/recordEdit";
import type { PurchaseOrderDetail, PurchaseOrderItem } from "@/server/purchase-orders/purchaseOrderMutations";

export type InlineItemField = "supplierSku" | "quantity" | "unitPrice" | "lineTotal";
export type InlineOrderField = "supplierOrderNumber" | "platform" | "notes";
/** One value: of an item, by its id, or of the order itself. */
export type InlinePlace = { item: string; field: InlineItemField } | { item: null; field: InlineOrderField };

/** Which values can be edited: an item's until anything arrived (#407), the order's until it is cancelled. */
export function canEditInline(order: PurchaseOrderDetail, place: "item" | "order"): boolean {
  return place === "item" ? isOrderOpen(order) : order.status !== "CANCELLED";
}

export type InlineOrderEdit = InlineChange<Pick<SaveInput, "order"> & Partial<Pick<SaveInput, "items">>>;

/** What a typed text does to the order as it is now. */
export function readInlineEdit(order: PurchaseOrderDetail, place: InlinePlace, typed: string): InlineOrderEdit {
  const text = typed.trim() || null;
  if (place.item === null) {
    if (text === order[place.field]) return { kind: "unchanged" };
    return { kind: "save", input: { order: { id: order.id, change: { seen: seenOrder(order), set: { [place.field]: text } } } } };
  }

  const item = order.items.find(({ id }) => id === place.item);
  if (!item) return refuse(place, "purchase-order-item-not-found");
  const read = readItemField(item, place.field, typed, order.priceEntryMode === "gross");
  if (read === "unchanged") return { kind: "unchanged" };
  if (typeof read === "string") return refuse(place, read);
  return {
    kind: "save",
    input: { order: { id: order.id }, items: { changed: [{ id: item.id, seen: seenItem(item), set: read }] } }
  };
}

type ItemSet = NonNullable<SaveInput["items"]["changed"]>[number]["set"];

/** What to set, or why it cannot be. A new quantity keeps the unit price: the save works the total out. */
function readItemField(item: PurchaseOrderItem, field: InlineItemField, typed: string, grossMode: boolean): ItemSet | string {
  switch (field) {
    case "supplierSku": {
      const supplierSku = typed.trim() || null;
      return supplierSku === item.supplierSku ? "unchanged" : { supplierSku };
    }
    case "quantity": {
      const quantity = readPlainDecimal(typed);
      if (quantity === null || !(Number(quantity) > 0)) return "invalid-quantity";
      return subtractPlainDecimals(quantity, item.quantity) === "0" ? "unchanged" : { quantity };
    }
    case "unitPrice":
    case "lineTotal": {
      const change = (field === "unitPrice" ? inlineUnitPriceChange : inlineLineTotalChange)(typed, item, { grossMode });
      if (change.kind === "save") return change.prices;
      return change.kind === "unchanged" ? "unchanged" : "invalid-item-price";
    }
  }
}

const refuse = (place: InlinePlace, code: string): InlineOrderEdit => ({
  kind: "refused",
  problem: { line: place.item, fields: [place.field], code }
});

/** Where a refusal of its save stands: the two prices are one value, which a save names by the first. */
export const inlineRefusalPlace = ({ item, field }: InlinePlace) => ({
  line: item,
  field,
  aliases: field === "lineTotal" ? ["unitPrice"] : []
});
