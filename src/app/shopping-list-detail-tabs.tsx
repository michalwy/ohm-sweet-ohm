"use client";

import { DateDisplay } from "@/app/date-display";
import { DetailMessage, type DetailPanelTab } from "@/app/detail-panel";
import { DetailFact, DetailTableBar, tableBarButtonClassName, type Loaded } from "@/app/detail-tab-content";
import { PartLink } from "@/app/entity-links";
import { Tooltip } from "@/app/floating";
import { PartLifecycleBadge, type PartLifecycleCopy } from "@/app/part-lifecycle-badge";
import type {
  ShoppingListDetail,
  ShoppingListItem,
  ShoppingListSummary
} from "@/server/shopping-lists/shoppingListMutations";

// The tabs of the shopping lists' details panel (#803). The page keeps the selection and the dialogs.

export type ShoppingListDetailTabsCopy = PartLifecycleCopy & {
  addItem: string;
  alreadyOnOrder: string;
  cheaperAt: string;
  convertToOrder: string;
  created: string;
  createdBy: string;
  description: string;
  detailsTab: string;
  editItem: string;
  estimate: string;
  estimatedTotal: string;
  linesWithoutPrice: string;
  listItems: string;
  loadingDetails: string;
  multiAdd: { pickerTitle: string };
  noItems: string;
  oldExchangeRate: string;
  orderedBadge: string;
  part: string;
  priceFrom: string;
  quantity: string;
  removeItem: string;
  requestFailed: string;
};

export type ShoppingListDetailTabsInput = {
  copy: ShoppingListDetailTabsCopy;
  /** The list as the page has it, there before its items are. */
  list: ShoppingListSummary | ShoppingListDetail;
  detail: Loaded<ShoppingListDetail | null>;
  canWrite: boolean;
  canConvert: boolean;
  isRemovingItem: boolean;
  selectedItemIds: ReadonlySet<string>;
  onToggleItems: (itemIds: string[], selected: boolean) => void;
  onConvert: () => void;
  onAddItem: () => void;
  onAddMultiple: () => void;
  onEditItem: (item: ShoppingListItem) => void;
  onRemoveItem: (item: ShoppingListItem) => void;
};

export function getShoppingListDetailTabs(input: ShoppingListDetailTabsInput): DetailPanelTab[] {
  const { copy, detail, list } = input;

  return [
    {
      id: "items",
      label: copy.listItems,
      count: detail.isError ? undefined : detail.data?.items.length,
      content: <ShoppingListItemsTab {...input} />
    },
    {
      id: "details",
      label: copy.detailsTab,
      content: (
        <>
          {list.description ? (
            <DetailFact label={copy.description}>
              <span className="whitespace-pre-line">{list.description}</span>
            </DetailFact>
          ) : null}
          <div className="flex flex-wrap gap-x-8 gap-y-2">
            <DetailFact label={copy.created}>
              <DateDisplay value={list.createdAt} />
            </DetailFact>
            {"createdByName" in list && list.createdByName ? (
              <DetailFact label={copy.createdBy}>{list.createdByName}</DetailFact>
            ) : null}
          </div>
        </>
      )
    }
  ];
}

function ShoppingListItemsTab(input: ShoppingListDetailTabsInput) {
  const { copy, canConvert, canWrite, selectedItemIds } = input;
  const detail = input.detail.isError ? null : input.detail.data;

  return (
    <>
      <DetailTableBar
        actions={
          <>
            {selectedItemIds.size > 0 ? (
              <button
                className={tableBarButtonClassName}
                disabled={!canConvert}
                type="button"
                onClick={input.onConvert}
              >
                {copy.convertToOrder} ({selectedItemIds.size})
              </button>
            ) : null}
            <button
              className={tableBarButtonClassName}
              disabled={!canWrite}
              type="button"
              onClick={input.onAddMultiple}
            >
              {copy.multiAdd.pickerTitle}
            </button>
            <button className={tableBarButtonClassName} disabled={!canWrite} type="button" onClick={input.onAddItem}>
              {copy.addItem}
            </button>
          </>
        }
      />
      {input.detail.isError ? (
        <DetailMessage>{copy.requestFailed}</DetailMessage>
      ) : !detail ? (
        <DetailMessage>{copy.loadingDetails}</DetailMessage>
      ) : detail.items.length === 0 ? (
        <DetailMessage>{copy.noItems}</DetailMessage>
      ) : (
        <ShoppingListItemsTable {...input} detail={detail} />
      )}
      {detail && detail.items.length > 0 && detail.estimatedTotal !== null ? (
        <p className="text-sm text-[var(--color-text-secondary)]">
          {copy.estimatedTotal}:{" "}
          <span className="font-semibold tabular-nums text-[var(--color-text-primary)]">
            {detail.estimatedTotal} {detail.primaryCurrency}
          </span>
          {detail.linesWithoutPrice > 0 ? ` · ${detail.linesWithoutPrice} ${copy.linesWithoutPrice}` : ""}
        </p>
      ) : null}
      {detail?.oldExchangeRates.map((old) => (
        <p className="text-xs text-[var(--color-warning)]" key={old.currency}>
          {copy.oldExchangeRate
            .replace("{from}", old.currency)
            .replace("{rate}", old.rate)
            .replace("{to}", detail.primaryCurrency)
            .replace("{date}", old.date)}
        </p>
      ))}
    </>
  );
}

function ShoppingListItemsTable({
  canWrite,
  copy,
  detail,
  isRemovingItem,
  selectedItemIds,
  onEditItem,
  onRemoveItem,
  onToggleItems
}: Omit<ShoppingListDetailTabsInput, "detail"> & { detail: ShoppingListDetail }) {
  const selectableIds = detail.items.filter((item) => !item.orderedInPurchaseOrderId).map((item) => item.id);
  const allSelected = selectableIds.length > 0 && selectableIds.every((id) => selectedItemIds.has(id));

  return (
    <div className="overflow-hidden rounded-md border border-[var(--color-border)]">
      <table className="w-full border-collapse text-left text-sm">
        <thead>
          <tr className="border-b border-[var(--color-border)] bg-[var(--color-bg-subtle)]">
            <th className="w-8 px-3 py-2">
              <input
                ref={(checkbox) => {
                  if (checkbox) checkbox.indeterminate = !allSelected && selectableIds.some((id) => selectedItemIds.has(id));
                }}
                aria-label="Select all items"
                checked={allSelected}
                disabled={selectableIds.length === 0}
                type="checkbox"
                onChange={() => onToggleItems(selectableIds, !allSelected)}
              />
            </th>
            <th className="px-3 py-2 font-semibold text-[var(--color-text-secondary)]">{copy.part}</th>
            <th className="w-20 px-3 py-2 text-right font-semibold text-[var(--color-text-secondary)]">{copy.quantity}</th>
            <th className="w-28 px-3 py-2 text-right font-semibold text-[var(--color-text-secondary)]">{copy.estimate}</th>
            <th className="px-3 py-2 font-semibold text-[var(--color-text-secondary)]">{copy.description}</th>
            <th className="w-20 px-3 py-2" />
          </tr>
        </thead>
        <tbody>
          {detail.items.map((item) => (
            <tr key={item.id} className="group border-b border-[var(--color-border)] last:border-b-0">
              <td className="px-3 py-2">
                <input
                  aria-label={`Select ${item.partCatalogNumber}`}
                  checked={selectedItemIds.has(item.id)}
                  disabled={Boolean(item.orderedInPurchaseOrderId)}
                  title={item.orderedInPurchaseOrderId ? copy.alreadyOnOrder : undefined}
                  type="checkbox"
                  onChange={() => onToggleItems([item.id], !selectedItemIds.has(item.id))}
                />
              </td>
              <td className="px-3 py-2">
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="font-medium text-[var(--color-text-primary)]">
                    <PartLink partId={item.partId} name={item.partCatalogNumber} />
                  </span>
                  <span className="text-[var(--color-text-muted)]">{item.manufacturerName}</span>
                  <PartLifecycleBadge
                    badgeLabels={copy.lifecycleBadgeLabels}
                    labels={copy.lifecycleStatusLabels}
                    status={item.partLifecycleStatus}
                  />
                  {item.orderedInPurchaseOrderId ? (
                    <span className="rounded-full bg-[var(--color-success-soft)] px-2 py-0.5 text-xs font-medium text-[var(--color-success)]">
                      {item.orderedInPurchaseOrderNumber
                        ? `${copy.orderedBadge}: #${item.orderedInPurchaseOrderNumber}`
                        : item.orderedInPurchaseOrderSupplierName
                          ? `${copy.orderedBadge} (${item.orderedInPurchaseOrderSupplierName})`
                          : copy.orderedBadge}
                    </span>
                  ) : null}
                </div>
                {item.partDescription ? (
                  <p className="text-xs text-[var(--color-text-muted)]">{item.partDescription}</p>
                ) : null}
              </td>
              <td className="w-20 px-3 py-2 text-right text-[var(--color-text-secondary)]">{item.quantity}</td>
              <td className="w-28 px-3 py-2 text-right text-[var(--color-text-secondary)]">
                {item.estimateSupplierName ? (
                  <div
                    title={`${copy.priceFrom} ${item.estimateSupplierName}: ${item.estimateUnitPrice} ${item.estimateCurrency}${
                      item.estimateRecordedAt ? ` (${item.estimateRecordedAt.slice(0, 10)})` : ""
                    }`}
                  >
                    <span className="tabular-nums">
                      {item.estimateLineCost ? `${item.estimateLineCost} ${detail.primaryCurrency}` : "—"}
                    </span>
                    <p className="text-xs text-[var(--color-text-muted)]">{item.estimateSupplierName}</p>
                    {item.cheaperSupplierName ? (
                      <p className="text-xs text-[var(--color-warning)]">
                        {copy.cheaperAt} {item.cheaperSupplierName}
                        {item.cheaperLineCost ? `: ${item.cheaperLineCost} ${detail.primaryCurrency}` : ""}
                      </p>
                    ) : null}
                  </div>
                ) : (
                  "—"
                )}
              </td>
              <td className="px-3 py-2 text-[var(--color-text-secondary)]">{item.description ?? "—"}</td>
              <td className="px-3 py-2">
                <div className="flex justify-end gap-1">
                  <Tooltip label={copy.editItem}>
                    <button
                      aria-label={copy.editItem}
                      className="min-h-7 rounded border border-[var(--color-border-strong)] bg-[var(--color-bg-elevated)] px-2 py-0.5 text-xs font-medium text-[var(--color-text-secondary)] transition hover:border-[var(--color-border-hover)] hover:bg-[var(--color-bg-subtle)] disabled:cursor-not-allowed disabled:opacity-60"
                      disabled={!canWrite}
                      type="button"
                      onClick={() => onEditItem(item)}
                    >
                      <svg aria-hidden="true" className="h-3.5 w-3.5" fill="none" viewBox="0 0 20 20" xmlns="http://www.w3.org/2000/svg">
                        <path d="M13.9 3.3a1.5 1.5 0 0 1 2.1 0l.7.7a1.5 1.5 0 0 1 0 2.1l-8.4 8.4-3.3.8.8-3.3 8.4-8.4Z" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" strokeWidth="1.5" />
                      </svg>
                    </button>
                  </Tooltip>
                  <Tooltip label={copy.removeItem}>
                    <button
                      aria-label={copy.removeItem}
                      className="min-h-7 rounded border border-[var(--color-error-border)] bg-[var(--color-bg-elevated)] px-2 py-0.5 text-xs font-medium text-[var(--color-error)] transition hover:bg-[var(--color-error-soft)] disabled:cursor-not-allowed disabled:opacity-60"
                      disabled={!canWrite || isRemovingItem}
                      type="button"
                      onClick={() => onRemoveItem(item)}
                    >
                      <svg aria-hidden="true" className="h-3.5 w-3.5" fill="none" viewBox="0 0 20 20" xmlns="http://www.w3.org/2000/svg">
                        <path d="M5.5 6h9m-7.5 0V4.75A1.75 1.75 0 0 1 8.75 3h2.5A1.75 1.75 0 0 1 13 4.75V6m-6.5 0 .6 9.1A1.75 1.75 0 0 0 8.84 16.75h2.32a1.75 1.75 0 0 0 1.74-1.65L13.5 6M8.75 8.5v5m2.5-5v5" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" strokeWidth="1.5" />
                      </svg>
                    </button>
                  </Tooltip>
                </div>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
