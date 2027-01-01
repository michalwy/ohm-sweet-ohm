"use client";

import { DateDisplay } from "@/app/date-display";
import { DetailMessage, type DetailPanelTab } from "@/app/detail-panel";
import { DetailField, DetailFields, DetailTableBar, tableBarButtonClassName, type Loaded } from "@/app/detail-tab-content";
import { PartLink } from "@/app/entity-links";
import { InlineEdit } from "@/app/inline-edit";
import { InnerList, type InnerListColumn } from "@/app/inner-list";
import { sortableNumber } from "@/app/inner-list-layout";
import { PartLifecycleBadge, type PartLifecycleCopy } from "@/app/part-lifecycle-badge";
import { ItemEstimate, ItemOrderBadge, type ShoppingListItemCellsCopy } from "@/app/shopping-list-item-cells";
import type { SaveListInline } from "@/app/use-shopping-list-inline-save";
import type { InlineListPlace, ListItemField } from "@/lib/shoppingListForm";
import type {
  ShoppingListDetail,
  ShoppingListItem,
  ShoppingListSummary
} from "@/server/shopping-lists/shoppingListMutations";

// The tabs of the shopping lists' details panel (#803). The page keeps the selection and the dialogs. An
// item's quantity and description and the list's own description are edited where they stand (#808).

export type ShoppingListDetailTabsCopy = PartLifecycleCopy & ShoppingListItemCellsCopy & {
  alreadyOnOrder: string;
  convertToOrder: string;
  created: string;
  createdBy: string;
  description: string;
  detailsTab: string;
  estimate: string;
  estimatedTotal: string;
  linesWithoutPrice: string;
  listItems: string;
  loadingDetails: string;
  noItems: string;
  oldExchangeRate: string;
  part: string;
  quantity: string;
  requestFailed: string;
};

export type ShoppingListDetailTabsInput = {
  copy: ShoppingListDetailTabsCopy;
  /** The list as the page has it, there before its items are. */
  list: ShoppingListSummary | ShoppingListDetail;
  detail: Loaded<ShoppingListDetail | null>;
  canWrite: boolean;
  canConvert: boolean;
  selectedItemIds: ReadonlySet<string>;
  onToggleItems: (itemIds: string[], selected: boolean) => void;
  onConvert: () => void;
  /** Saves one value where it stands and answers why it was refused, or null. */
  onSaveInline: SaveListInline;
  /** A refused text went away with the panel. */
  onInlineLost: (reason: string) => void;
};

export function getShoppingListDetailTabs(input: ShoppingListDetailTabsInput): DetailPanelTab[] {
  const { copy, detail, list } = input;

  return [
    {
      id: "items",
      label: copy.listItems,
      count: detail.isError ? undefined : detail.data?.items.length,
      content: <ShoppingListItemsTab key={list.id} {...input} />
    },
    {
      id: "details",
      label: copy.detailsTab,
      content: (
        <DetailFields key={list.id}>
          <DetailField wide label={copy.description}>
            <InlineEdit
              {...inlineAt(input, { item: null, field: "description" }, copy.description)}
              isLong
              value={(detail.data ?? list).description ?? ""}
            />
          </DetailField>
          <DetailField label={copy.created}>
            <DateDisplay value={list.createdAt} />
          </DetailField>
          {list.createdByName ? (
            <DetailField label={copy.createdBy}>{list.createdByName}</DetailField>
          ) : null}
        </DetailFields>
      )
    }
  ];
}

/** One value that is edited where it stands. */
function inlineAt(
  { canWrite, detail, list, onInlineLost, onSaveInline }: ShoppingListDetailTabsInput,
  place: InlineListPlace,
  label: string
) {
  return {
    label,
    // It is judged against the list as it was read.
    canEdit: canWrite && Boolean(detail.data),
    onSave: (text: string, saveAgain: () => void) => onSaveInline(list.id, place, text, saveAgain),
    onLost: onInlineLost
  };
}

function ShoppingListItemsTab(input: ShoppingListDetailTabsInput) {
  const { copy, canConvert, selectedItemIds } = input;
  const detail = input.detail.isError ? null : input.detail.data;

  return (
    <>
      <DetailTableBar
        actions={
          selectedItemIds.size > 0 ? (
            <button
              className={tableBarButtonClassName}
              disabled={!canConvert}
              type="button"
              onClick={input.onConvert}
            >
              {copy.convertToOrder} ({selectedItemIds.size})
            </button>
          ) : null
        }
      />
      {input.detail.isError ? (
        <DetailMessage>{copy.requestFailed}</DetailMessage>
      ) : !detail ? (
        <DetailMessage>{copy.loadingDetails}</DetailMessage>
      ) : detail.items.length === 0 ? (
        <DetailMessage>{copy.noItems}</DetailMessage>
      ) : (
        <ShoppingListItemsTable detail={detail} input={input} />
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

function ShoppingListItemsTable({ input, detail }: { input: ShoppingListDetailTabsInput; detail: ShoppingListDetail }) {
  const { copy, selectedItemIds, onToggleItems } = input;
  const inline = (item: ShoppingListItem, field: ListItemField, label: string) =>
    inlineAt(input, { item: item.id, field }, `${label}: ${item.partCatalogNumber}`);
  const selectableIds = detail.items.filter((item) => !item.orderedInPurchaseOrderId).map((item) => item.id);
  const allSelected = selectableIds.length > 0 && selectableIds.every((id) => selectedItemIds.has(id));

  const columns: InnerListColumn<ShoppingListItem>[] = [
    {
      id: "part",
      label: copy.part,
      grows: true,
      defaultWidth: 260,
      sortBy: (item) => item.partCatalogNumber,
      cell: (item) => (
        <>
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
            <ItemOrderBadge copy={copy} item={item} />
          </div>
          {item.partDescription ? (
            <p className="text-xs text-[var(--color-text-muted)]">{item.partDescription}</p>
          ) : null}
        </>
      )
    },
    {
      id: "quantity",
      label: copy.quantity,
      align: "right",
      defaultWidth: 110,
      sortBy: (item) => sortableNumber(item.quantity),
      cell: (item) => (
        <InlineEdit {...inline(item, "quantity", copy.quantity)} align="right" inputMode="decimal" value={item.quantity} />
      )
    },
    {
      id: "estimate",
      label: copy.estimate,
      align: "right",
      defaultWidth: 180,
      sortBy: (item) => sortableNumber(item.estimateLineCost),
      cell: (item) => <ItemEstimate copy={copy} item={item} primaryCurrency={detail.primaryCurrency} />
    },
    {
      id: "description",
      label: copy.description,
      grows: true,
      defaultWidth: 200,
      sortBy: (item) => item.description,
      cell: (item) => <InlineEdit {...inline(item, "description", copy.description)} value={item.description ?? ""} />
    }
  ];

  return (
    <InnerList
      columns={columns}
      getRowKey={(item) => item.id}
      label={copy.listItems}
      lead={{
        width: 40,
        heading: (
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
        ),
        cell: (item) => (
          <input
            aria-label={`Select ${item.partCatalogNumber}`}
            checked={selectedItemIds.has(item.id)}
            disabled={Boolean(item.orderedInPurchaseOrderId)}
            title={item.orderedInPurchaseOrderId ? copy.alreadyOnOrder : undefined}
            type="checkbox"
            onChange={() => onToggleItems([item.id], !selectedItemIds.has(item.id))}
          />
        )
      }}
      listKey="shopping-list-items"
      rows={detail.items}
    />
  );
}
