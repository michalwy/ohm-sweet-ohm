"use client";

import { useId, type ReactNode } from "react";

import { DateDisplay } from "@/app/date-display";
import { DetailMessage, type DetailPanelTab } from "@/app/detail-panel";
import { DetailField, DetailFields, DetailTableBar, tableBarButtonClassName } from "@/app/detail-tab-content";
import { PartLink } from "@/app/entity-links";
import { Tooltip } from "@/app/floating";
import { InlineEdit } from "@/app/inline-edit";
import { EmptyCell } from "@/app/list-table-cell";
import { PartLifecycleBadge, type PartLifecycleCopy } from "@/app/part-lifecycle-badge";
import { usePurchaseOrderPlatforms } from "@/app/purchase-order-platform-input";
import { PurchaseOrderReceipts, type PurchaseOrderReceiptsCopy } from "@/app/purchase-order-receipts";
import { PurchaseOrderReturns, type PurchaseOrderReturnsCopy } from "@/app/purchase-order-returns";
import type { SaveInline } from "@/app/use-purchase-order-inline-save";
import {
  effectiveTaxRate,
  outstandingQuantity,
  shownLineTotal,
  shownUnitPrice
} from "@/lib/purchaseOrderAmounts";
import { canEditInline, type InlineItemField, type InlineOrderField } from "@/lib/purchaseOrderInline";
import { returnableQuantity } from "@/lib/purchaseOrderReturns";
import type {
  PurchaseOrderAdditionalCost,
  PurchaseOrderDetail,
  PurchaseOrderItem,
  PurchaseOrderStatusValue
} from "@/server/purchase-orders/purchaseOrderMutations";

// The tabs of the purchase orders list's details panel (#802). The page keeps the order's query and the
// dialogs; what is in a tab, and which of its buttons an order's state allows, is decided here.

export type PurchaseOrderDetailTabsCopy = PartLifecycleCopy & {
  items: string;
  detailsTab: string;
  costsTab: string;
  receiptsTab: string;
  returnsTab: string;
  loadingDetails: string;
  requestFailed: string;
  // Items
  part: string;
  manufacturer: string;
  itemDescription: string;
  supplierSku: string;
  quantity: string;
  unitPrice: string;
  grossUnitPrice: string;
  taxRateShort: string;
  lineTotal: string;
  grossLineTotal: string;
  received: string;
  noItems: string;
  returnItem: string;
  nonInventoryItem: string;
  noAttribute: string;
  priceEstimated: string;
  priceEstimatedHelp: string;
  pricesEstimatedNotice: string;
  pricesEstimatedLockedNotice: string;
  confirmPrices: string;
  orderLockedNotice: string;
  /** Under an item's received quantity, once some of it went back (#423); `{quantity}` is filled in. */
  returnedCount: string;
  /** Beside it while replacements are on order; `{quantity}` is filled in. */
  awaitedCount: string;
  // Details
  supplier: string;
  orderNumber: string;
  supplierOrderNumber: string;
  platform: string;
  orderedAt: string;
  receivedAt: string;
  currency: string;
  priceEntryMode: string;
  priceEntryModeNet: string;
  priceEntryModeGross: string;
  taxRate: string;
  created: string;
  createdBy: string;
  notes: string;
  totalNetValue: string;
  totalGrossValue: string;
  estimatedRate: string;
  /** `{from}`, `{rate}`, `{to}` and `{source}` are filled in. */
  estimatedRateValue: string;
  rateSourceProvider: string;
  rateSourceManual: string;
  // Costs
  costLabel: string;
  costAmount: string;
  costAmountGross: string;
  additionalCostsEmpty: string;
  additionalCostsLockedNotice: string;
  addAdditionalCost: string;
  removeCost: string;
  /** `{date}` and `{rate}` are filled in: "1 USD = 0.92 EUR". */
  costRate: string;
  /** `{amount}` is filled in, with its currency. */
  lateCostInStock: string;
  lateCostAwaiting: string;
  lateCostOnOrderOnly: string;
  // Receipts and returns
  noReceipts: string;
  /** Something was received, before OSO kept receipts (#713). */
  receiptsNotKept: string;
  receipts: PurchaseOrderReceiptsCopy;
  noReturns: string;
  returns: PurchaseOrderReturnsCopy;
};

export type PurchaseOrderDetailTabsInput = {
  copy: PurchaseOrderDetailTabsCopy;
  /** Undefined while it loads. */
  order: PurchaseOrderDetail | undefined;
  /** The order could not be read. */
  isFailed: boolean;
  canWrite: boolean;
  closeLabel: string;
  primaryCurrency: string;
  workspaceSlug: string;
  isConfirmingPrices: boolean;
  getErrorMessage: (error: string) => string;
  onAddCost: () => void;
  onConfirmPrices: () => void;
  /** A value typed in its place was refused and is gone with the place. */
  onInlineLost: (reason: string) => void;
  onReceiptUndone: () => void;
  onRemoveCost: (cost: PurchaseOrderAdditionalCost) => void;
  onReturnItem: (item: PurchaseOrderItem) => void;
  onReturnUndone: () => void;
  onSaveInline: SaveInline;
};

type OrderTabProps = PurchaseOrderDetailTabsInput & { order: PurchaseOrderDetail };

/** An amount with its currency; an order without one is shown without. */
export function formatOrderAmount(amount: string, currency: string | null): string {
  return currency ? `${amount} ${currency}` : amount;
}

/** The tabs of one order. All five are there in every state; one with nothing in it says so. */
export function getPurchaseOrderDetailTabs(input: PurchaseOrderDetailTabsInput): DetailPanelTab[] {
  const { copy } = input;
  const tab = (
    id: string,
    label: string,
    fill: (props: OrderTabProps) => Pick<DetailPanelTab, "content" | "count" | "flush">
  ): DetailPanelTab => ({
    id,
    label,
    ...(input.order
      ? fill({ ...input, order: input.order })
      : { content: <DetailMessage>{input.isFailed ? copy.requestFailed : copy.loadingDetails}</DetailMessage> })
  });

  return [
    tab("items", copy.items, (props) => ({
      count: props.order.items.length,
      flush: true,
      content: <OrderItemsTab key={props.order.id} {...props} />
    })),
    tab("details", copy.detailsTab, (props) => ({ content: <OrderDetailsTab key={props.order.id} {...props} /> })),
    tab("costs", copy.costsTab, (props) => ({
      count: props.order.additionalCosts.length,
      flush: true,
      content: <OrderCostsTab {...props} />
    })),
    tab("receipts", copy.receiptsTab, (props) => ({
      count: props.order.receipts.length,
      content: <OrderReceiptsTab {...props} />
    })),
    tab("returns", copy.returnsTab, (props) => ({
      count: props.order.returns.length,
      content: <OrderReturnsTab {...props} />
    }))
  ];
}

const tableClassName =
  "w-full text-left text-sm [&_td:first-child]:pl-4 [&_td:last-child]:pr-4 [&_th:first-child]:pl-4 [&_th:last-child]:pr-4";
// Over the rows: one that is dimmed is drawn on a layer of its own.
const tableHeadClassName = "sticky top-0 z-10 bg-[var(--color-bg-subtle)] text-[var(--color-text-secondary)]";
const numberHeadingClassName = "whitespace-nowrap px-3 py-2 text-right font-semibold";

/** Why something cannot change, under a table that reaches the panel's edges. */
function TableNote({ children }: { children: ReactNode }) {
  return <p className="px-4 py-2 text-xs text-[var(--color-text-muted)]">{children}</p>;
}

/** The remove button of a line. */
function RemoveLineButton({ label, onClick }: { label: string; onClick: () => void }) {
  return (
    <Tooltip label={label}>
      <button
        aria-label={label}
        className="min-h-7 rounded border border-[var(--color-error-border)] bg-[var(--color-bg-elevated)] px-2 py-0.5 text-xs font-medium text-[var(--color-error)] transition hover:bg-[var(--color-error-soft)]"
        type="button"
        onClick={onClick}
      >
        <svg aria-hidden="true" className="h-3.5 w-3.5" fill="none" viewBox="0 0 20 20">
          <path
            d="M5.5 6h9m-7.5 0V4.75A1.75 1.75 0 0 1 8.75 3h2.5A1.75 1.75 0 0 1 13 4.75V6m-6.5 0 .6 9.1A1.75 1.75 0 0 0 8.84 16.75h2.32a1.75 1.75 0 0 0 1.74-1.65L13.5 6M8.75 8.5v5m2.5-5v5"
            stroke="currentColor"
            strokeLinecap="round"
            strokeLinejoin="round"
            strokeWidth="1.5"
          />
        </svg>
      </button>
    </Tooltip>
  );
}

function OrderItemsTab(props: OrderTabProps) {
  const { canWrite, copy, order } = props;
  const isGrossMode = order.priceEntryMode === "gross";
  const isFinal = isFinalStatus(order.status);
  // Received items can go back to the supplier in any state of the order (#423).
  const showReturns = canWrite && order.items.some((item) => returnableQuantity(item) !== "0");
  /** Prices carried over from a shopping list and not checked yet (#712). */
  const estimatedPriceCount = isFinal ? 0 : order.items.filter((item) => item.priceEstimated).length;

  return (
    <>
      <DetailTableBar flush>
        {estimatedPriceCount > 0 ? (
          <div className="flex min-w-0 flex-1 basis-96 flex-wrap items-center justify-between gap-2 rounded-md border border-amber-300 bg-amber-50 px-3 py-1.5 text-sm text-amber-900">
            <p className="min-w-0 flex-1">
              {(order.lockedAfterReceipt ? copy.pricesEstimatedLockedNotice : copy.pricesEstimatedNotice).replace(
                "{count}",
                String(estimatedPriceCount)
              )}
            </p>
            <button
              className="min-h-8 rounded-md border border-amber-300 bg-[var(--color-bg-elevated)] px-3 text-sm font-medium text-[var(--color-text-secondary)] transition hover:bg-[var(--color-bg-subtle)] disabled:cursor-not-allowed disabled:opacity-60"
              disabled={!canWrite || props.isConfirmingPrices}
              type="button"
              onClick={props.onConfirmPrices}
            >
              {copy.confirmPrices}
            </button>
          </div>
        ) : null}
      </DetailTableBar>

      {order.items.length === 0 ? (
        <div className="p-4">
          <DetailMessage>{copy.noItems}</DetailMessage>
        </div>
      ) : (
        <table className={tableClassName}>
          <thead className={tableHeadClassName}>
            <tr>
              <th className="px-3 py-2 font-semibold">{copy.part}</th>
              <th className="px-3 py-2 font-semibold">{copy.manufacturer}</th>
              <th className="px-3 py-2 font-semibold">{copy.itemDescription}</th>
              <th className="whitespace-nowrap px-3 py-2 font-semibold">{copy.supplierSku}</th>
              <th className={numberHeadingClassName}>{copy.quantity}</th>
              <th className={numberHeadingClassName}>{isGrossMode ? copy.grossUnitPrice : copy.unitPrice}</th>
              <th className={numberHeadingClassName}>{copy.taxRateShort}</th>
              <th className={numberHeadingClassName}>{isGrossMode ? copy.grossLineTotal : copy.lineTotal}</th>
              <th className={numberHeadingClassName}>{copy.received}</th>
              {showReturns ? <th className="px-3 py-2" /> : null}
            </tr>
          </thead>
          <tbody>
            {order.items.map((item) => (
              <OrderItemRow
                key={item.id}
                {...props}
                isGrossMode={isGrossMode}
                item={item}
                showReturns={showReturns}
              />
            ))}
          </tbody>
        </table>
      )}

      {order.status === "ORDERED" && order.lockedAfterReceipt ? <TableNote>{copy.orderLockedNotice}</TableNote> : null}
    </>
  );
}

function OrderItemRow({
  canWrite,
  copy,
  isGrossMode,
  item,
  order,
  showReturns,
  ...input
}: OrderTabProps & {
  isGrossMode: boolean;
  item: PurchaseOrderItem;
  showReturns: boolean;
}) {
  // All that was ordered came, and no replacement is awaited (#423).
  const isFullyReceived = outstandingQuantity(item) === "0" && item.outstandingQuantity === "0";
  const name = item.partCatalogNumber ?? item.description ?? "";
  const inline = (field: InlineItemField, label: string) => ({
    // Once anything is received, items and prices are fixed (#407).
    canEdit: canWrite && canEditInline(order, "item"),
    label: `${label}: ${name}`,
    onLost: input.onInlineLost,
    onSave: (text: string, saveAgain: () => void) => input.onSaveInline(order.id, { item: item.id, field }, text, saveAgain)
  });
  const amount = (value: string | null) => (value === null ? copy.noAttribute : formatOrderAmount(value, item.currency));
  const unitPrice = shownUnitPrice(item, { grossMode: isGrossMode });
  const lineTotal = shownLineTotal(item, { grossMode: isGrossMode });

  return (
    <tr
      className={`group border-t border-[var(--color-border)] first:border-t-0 ${
        // The Return button at the end stays as clear as it is usable.
        !isFullyReceived ? "" : showReturns ? "[&>td:not(:last-child)]:opacity-60" : "opacity-60"
      }`}
    >
      <td className="px-3 py-2">
        {item.partId ? (
          <div className="flex flex-wrap items-center gap-1.5 font-medium text-[var(--color-text-primary)]">
            <PartLink name={item.partCatalogNumber ?? item.partId} partId={item.partId} />
            <PartLifecycleBadge
              badgeLabels={copy.lifecycleBadgeLabels}
              labels={copy.lifecycleStatusLabels}
              status={item.partLifecycleStatus}
            />
          </div>
        ) : (
          <span className="italic text-[var(--color-text-muted)]">{copy.nonInventoryItem}</span>
        )}
      </td>
      <td className="px-3 py-2 text-[var(--color-text-secondary)]">{item.manufacturerName ?? <EmptyCell />}</td>
      <td className="min-w-48 px-3 py-2 text-[var(--color-text-secondary)]">
        {item.partId === null ? (
          // Its only name, so never cut.
          <span className="font-medium text-[var(--color-text-primary)]">{item.description || <EmptyCell />}</span>
        ) : item.partDescription ? (
          <span className="line-clamp-2" title={item.partDescription}>
            {item.partDescription}
          </span>
        ) : (
          <EmptyCell />
        )}
      </td>
      <td className="px-3 py-2 text-[var(--color-text-secondary)]">
        <InlineEdit {...inline("supplierSku", copy.supplierSku)} value={item.supplierSku ?? ""} />
      </td>
      <td className="whitespace-nowrap px-3 py-2 text-[var(--color-text-secondary)]">
        <InlineEdit {...inline("quantity", copy.quantity)} align="right" inputMode="decimal" value={item.quantity} />
      </td>
      <td
        className="whitespace-nowrap px-3 py-2 text-right text-[var(--color-text-secondary)]"
        title={item.unitPrice === null ? undefined : amount(item.unitPrice)}
      >
        <InlineEdit
          {...inline("unitPrice", isGrossMode ? copy.grossUnitPrice : copy.unitPrice)}
          isMono
          align="right"
          inputMode="decimal"
          value={unitPrice ?? ""}
        >
          {amount(unitPrice)}
        </InlineEdit>
        {item.priceEstimated ? (
          <div className="text-xs text-amber-700" title={copy.priceEstimatedHelp}>
            {copy.priceEstimated}
          </div>
        ) : null}
      </td>
      <td className="whitespace-nowrap px-3 py-2 text-right text-[var(--color-text-muted)]">
        {`${effectiveTaxRate(item.taxRate, order.taxRate) ?? 0}%`}
      </td>
      <td
        className="whitespace-nowrap px-3 py-2 text-[var(--color-text-secondary)]"
        title={item.lineNetValue === null ? undefined : amount(item.lineNetValue)}
      >
        <InlineEdit
          {...inline("lineTotal", isGrossMode ? copy.grossLineTotal : copy.lineTotal)}
          isMono
          align="right"
          inputMode="decimal"
          value={lineTotal ?? ""}
        >
          {amount(lineTotal)}
        </InlineEdit>
      </td>
      <td className="whitespace-nowrap px-3 py-2 text-right text-[var(--color-text-secondary)]">
        {item.receivedQuantity}
        {isFullyReceived ? <span className="ml-1 text-xs text-[var(--color-success)]">✓</span> : null}
        {item.returnedQuantity !== "0" ? (
          <div className="text-xs text-[var(--color-text-muted)]">
            {copy.returnedCount.replace("{quantity}", item.returnedQuantity)}
          </div>
        ) : null}
        {item.returnedQuantity !== "0" && item.outstandingQuantity !== "0" ? (
          <div className="text-xs text-amber-700">
            {copy.awaitedCount.replace("{quantity}", item.outstandingQuantity)}
          </div>
        ) : null}
      </td>
      {showReturns ? (
        <td className="px-3 py-2 text-right">
          {returnableQuantity(item) !== "0" ? (
            <button
              aria-label={`${copy.returnItem}: ${item.partCatalogNumber ?? item.description ?? ""}`}
              className="min-h-7 whitespace-nowrap rounded border border-[var(--color-border-strong)] bg-[var(--color-bg-elevated)] px-2 py-0.5 text-xs font-medium text-[var(--color-text-secondary)] transition hover:border-[var(--color-border-hover)] hover:bg-[var(--color-bg-subtle)]"
              type="button"
              onClick={() => input.onReturnItem(item)}
            >
              {copy.returnItem}
            </button>
          ) : null}
        </td>
      ) : null}
    </tr>
  );
}

function OrderDetailsTab({ canWrite, copy, onInlineLost, onSaveInline, order, primaryCurrency, workspaceSlug }: OrderTabProps) {
  const { data: platforms } = usePurchaseOrderPlatforms(workspaceSlug);
  const platformsId = useId();
  const inline = (field: InlineOrderField) => ({
    canEdit: canWrite && canEditInline(order, "order"),
    label: copy[field],
    value: order[field] ?? "",
    onLost: onInlineLost,
    onSave: (text: string, saveAgain: () => void) => onSaveInline(order.id, { item: null, field }, text, saveAgain)
  });
  const { currency, estimatedExchangeRate } = order;
  const isForeign = currency !== null && currency !== primaryCurrency;
  const value = (amount: string | null, primaryAmount: string | null) =>
    amount === null ? null : (
      <span className="font-mono">
        {formatOrderAmount(amount, currency)}
        {isForeign && primaryAmount !== null ? (
          <span className="block text-xs text-[var(--color-text-muted)]">
            ≈{primaryAmount} {primaryCurrency}
          </span>
        ) : null}
      </span>
    );

  return (
    <DetailFields>
      <DetailField label={copy.supplier}>{order.supplierName}</DetailField>
      <DetailField label={copy.orderNumber}>{order.orderNumber}</DetailField>
      <DetailField label={copy.supplierOrderNumber}>
        <InlineEdit {...inline("supplierOrderNumber")} />
      </DetailField>
      <DetailField label={copy.platform}>
        <InlineEdit {...inline("platform")} maxLength={100} suggestions={platformsId} />
        <datalist id={platformsId}>
          {(platforms ?? []).map((platform) => (
            <option key={platform} value={platform} />
          ))}
        </datalist>
      </DetailField>
      <DetailField label={copy.orderedAt}>{order.orderedAt ? <DateDisplay value={order.orderedAt} /> : null}</DetailField>
      <DetailField label={copy.receivedAt}>
        {order.receivedAt ? <DateDisplay value={order.receivedAt} /> : null}
      </DetailField>
      <DetailField label={copy.currency}>{currency}</DetailField>
      <DetailField label={copy.priceEntryMode}>
        {order.priceEntryMode === "gross" ? copy.priceEntryModeGross : copy.priceEntryModeNet}
      </DetailField>
      <DetailField label={copy.taxRate}>{order.taxRate}</DetailField>
      <DetailField label={copy.totalNetValue}>{value(order.totalNetValue, order.totalNetValuePrimary)}</DetailField>
      <DetailField label={copy.totalGrossValue}>
        {value(order.totalGrossValue, order.totalGrossValuePrimary)}
      </DetailField>
      {estimatedExchangeRate && currency ? (
        // An estimate: receipts are costed at their own day's rate (#411).
        <DetailField label={copy.estimatedRate}>
          {copy.estimatedRateValue
            .replace("{from}", currency)
            .replace("{rate}", estimatedExchangeRate.rate)
            .replace("{to}", primaryCurrency)
            .replace(
              "{source}",
              (estimatedExchangeRate.source === "MANUAL" ? copy.rateSourceManual : copy.rateSourceProvider).replace(
                "{date}",
                estimatedExchangeRate.date
              )
            )}
        </DetailField>
      ) : null}
      <DetailField label={copy.created}>
        <DateDisplay value={order.createdAt} />
      </DetailField>
      <DetailField label={copy.createdBy}>{order.createdByName}</DetailField>
      <DetailField wide label={copy.notes}>
        <InlineEdit {...inline("notes")} isLong />
      </DetailField>
    </DetailFields>
  );
}

function OrderCostsTab({ canWrite, copy, onAddCost, onRemoveCost, order, primaryCurrency }: OrderTabProps) {
  const isGrossMode = order.priceEntryMode === "gross";
  const costs = order.additionalCosts;
  // Only a cost that comes after a receipt is entered here (#714); the others are in the order's dialog.
  const takesLateCosts = canWrite && order.additionalCostsLocked && order.status !== "CANCELLED";
  const canRemoveSome = canWrite && costs.some((cost) => cost.afterReceipt);

  return (
    <>
      <DetailTableBar
        flush
        actions={
          takesLateCosts ? (
            <button className={tableBarButtonClassName} type="button" onClick={onAddCost}>
              {copy.addAdditionalCost}
            </button>
          ) : null
        }
      />
      {costs.length === 0 ? (
        <div className="p-4">
          <DetailMessage>{copy.additionalCostsEmpty}</DetailMessage>
        </div>
      ) : (
        <table className={tableClassName}>
          <thead className={tableHeadClassName}>
            <tr>
              <th className="px-3 py-2 font-semibold">{copy.costLabel}</th>
              <th className={numberHeadingClassName}>{copy.taxRateShort}</th>
              <th className={numberHeadingClassName}>{isGrossMode ? copy.costAmountGross : copy.costAmount}</th>
              {canRemoveSome ? <th className="w-16 px-3 py-2" /> : null}
            </tr>
          </thead>
          <tbody>
            {costs.map((cost) => (
              <tr key={cost.id} className="border-t border-[var(--color-border)] first:border-t-0">
                <td className="px-3 py-2 text-[var(--color-text-primary)]">
                  {cost.label}
                  <CostDetails
                    copy={copy}
                    cost={cost}
                    grossMode={isGrossMode}
                    orderCurrency={order.currency}
                    primaryCurrency={primaryCurrency}
                  />
                </td>
                <td className="whitespace-nowrap px-3 py-2 text-right text-[var(--color-text-muted)]">
                  {`${effectiveTaxRate(cost.taxRate, order.taxRate) ?? 0}%`}
                </td>
                <td className="whitespace-nowrap px-3 py-2 text-right font-mono text-[var(--color-text-primary)]">
                  {formatOrderAmount(isGrossMode ? (cost.grossAmount ?? cost.amount) : cost.amount, order.currency)}
                </td>
                {canRemoveSome ? (
                  <td className="px-3 py-2 text-right">
                    {cost.afterReceipt ? <RemoveLineButton label={copy.removeCost} onClick={() => onRemoveCost(cost)} /> : null}
                  </td>
                ) : null}
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {order.additionalCostsLocked ? <TableNote>{copy.additionalCostsLockedNotice}</TableNote> : null}
    </>
  );
}

function OrderReceiptsTab({ canWrite, closeLabel, copy, getErrorMessage, onReceiptUndone, order, workspaceSlug }: OrderTabProps) {
  if (order.receipts.length === 0) {
    return <DetailMessage>{order.lockedAfterReceipt ? copy.receiptsNotKept : copy.noReceipts}</DetailMessage>;
  }

  return (
    <PurchaseOrderReceipts
      canWrite={canWrite}
      closeLabel={closeLabel}
      copy={copy.receipts}
      getErrorMessage={getErrorMessage}
      items={order.items}
      orderId={order.id}
      receipts={order.receipts}
      workspaceSlug={workspaceSlug}
      onUndone={onReceiptUndone}
    />
  );
}

function OrderReturnsTab({ canWrite, closeLabel, copy, getErrorMessage, onReturnUndone, order, workspaceSlug }: OrderTabProps) {
  if (order.returns.length === 0) {
    return <DetailMessage>{copy.noReturns}</DetailMessage>;
  }

  return (
    <PurchaseOrderReturns
      canWrite={canWrite}
      closeLabel={closeLabel}
      copy={copy.returns}
      getErrorMessage={getErrorMessage}
      items={order.items}
      orderId={order.id}
      returns={order.returns}
      workspaceSlug={workspaceSlug}
      onUndone={onReturnUndone}
    />
  );
}

/** Under a cost: what it was entered in and at which rate, and where one added after a receipt went (#714). */
function CostDetails({
  copy,
  cost,
  grossMode,
  orderCurrency,
  primaryCurrency
}: {
  copy: PurchaseOrderDetailTabsCopy;
  cost: PurchaseOrderAdditionalCost;
  grossMode: boolean;
  orderCurrency: string | null;
  primaryCurrency: string;
}) {
  const { afterReceipt, entered, exchangeRate } = cost;
  const parts = [
    entered ? `${grossMode ? entered.grossAmount : entered.amount} ${entered.currency}` : null,
    exchangeRate
      ? copy.costRate
          .replace("{rate}", `1 ${entered?.currency ?? orderCurrency ?? ""} = ${exchangeRate.rate} ${primaryCurrency}`)
          .replace("{date}", exchangeRate.date)
      : null,
    ...(afterReceipt
      ? [
          { text: copy.lateCostInStock, amount: afterReceipt.inStock },
          { text: copy.lateCostAwaiting, amount: afterReceipt.awaitingReceipt },
          { text: copy.lateCostOnOrderOnly, amount: afterReceipt.onOrderOnly }
        ].map(({ text, amount }) =>
          Number(amount) > 0 ? text.replace("{amount}", `${amount} ${primaryCurrency}`) : null
        )
      : [])
  ].filter(Boolean);
  return parts.length > 0 ? <p className="text-xs text-[var(--color-text-muted)]">{parts.join(" · ")}</p> : null;
}

/**
 * Received, closed and cancelled orders are final: nothing on them changes (#408), except that a
 * return for a replacement (#423) and undoing a receipt (#713) open the first two again, and undoing
 * such a return (#748) finishes the order again.
 */
function isFinalStatus(status: PurchaseOrderStatusValue) {
  return status === "RECEIVED" || status === "CLOSED" || status === "CANCELLED";
}
