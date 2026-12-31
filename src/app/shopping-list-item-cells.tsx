import type { ShoppingListItem } from "@/server/shopping-lists/shoppingListMutations";

// What an item of a shopping list says beside its fields, in the preview and in the large dialog (#808).

export type ShoppingListItemCellsCopy = {
  cheaperAt: string;
  orderedBadge: string;
  priceFrom: string;
};

/** On which order the item is; nothing while it is on none. */
export function ItemOrderBadge({ copy, item }: { copy: ShoppingListItemCellsCopy; item: ShoppingListItem }) {
  if (!item.orderedInPurchaseOrderId) return null;
  return (
    <span className="rounded-full bg-[var(--color-success-soft)] px-2 py-0.5 text-xs font-medium text-[var(--color-success)]">
      {item.orderedInPurchaseOrderNumber
        ? `${copy.orderedBadge}: #${item.orderedInPurchaseOrderNumber}`
        : item.orderedInPurchaseOrderSupplierName
          ? `${copy.orderedBadge} (${item.orderedInPurchaseOrderSupplierName})`
          : copy.orderedBadge}
    </span>
  );
}

/** What the saved quantity will cost, where, and where it would cost less. */
export function ItemEstimate({
  copy,
  item,
  primaryCurrency
}: {
  copy: ShoppingListItemCellsCopy;
  item: ShoppingListItem;
  primaryCurrency: string;
}) {
  if (!item.estimateSupplierName) return "—";
  return (
    <div
      title={`${copy.priceFrom} ${item.estimateSupplierName}: ${item.estimateUnitPrice} ${item.estimateCurrency}${
        item.estimateRecordedAt ? ` (${item.estimateRecordedAt.slice(0, 10)})` : ""
      }`}
    >
      <span className="tabular-nums">{item.estimateLineCost ? `${item.estimateLineCost} ${primaryCurrency}` : "—"}</span>
      <p className="text-xs text-[var(--color-text-muted)]">{item.estimateSupplierName}</p>
      {item.cheaperSupplierName ? (
        <p className="text-xs text-[var(--color-warning)]">
          {copy.cheaperAt} {item.cheaperSupplierName}
          {item.cheaperLineCost ? `: ${item.cheaperLineCost} ${primaryCurrency}` : ""}
        </p>
      ) : null}
    </div>
  );
}
