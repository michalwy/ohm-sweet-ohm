"use client";

import { useId, useState, type ReactNode } from "react";

import { DateDisplay } from "@/app/date-display";
import { DetailMessage, type DetailPanelTab } from "@/app/detail-panel";
import { DetailField, DetailFields, DetailTableBar, tableBarButtonClassName } from "@/app/detail-tab-content";
import { EquipmentLink, PartLink } from "@/app/entity-links";
import { InlineEdit } from "@/app/inline-edit";
import { InnerList, type InnerListColumn } from "@/app/inner-list";
import { sortableNumber } from "@/app/inner-list-layout";
import { EmptyCell } from "@/app/list-table-cell";
import { describeTakenBack, orderEquipmentCopy } from "@/app/order-equipment-copy";
import { PartLifecycleBadge, type PartLifecycleCopy } from "@/app/part-lifecycle-badge";
import { usePurchaseOrderPlatforms } from "@/app/purchase-order-platform-input";
import {
  PurchaseOrderParcels,
  type PurchaseOrderParcelsCopy,
  type SaveParcels
} from "@/app/purchase-order-parcels";
import { PurchaseOrderReceipts, type PurchaseOrderReceiptsCopy } from "@/app/purchase-order-receipts";
import { PurchaseOrderReturns, type PurchaseOrderReturnsCopy } from "@/app/purchase-order-returns";
import { UndoDialog } from "@/app/purchase-order-undo-dialog";
import { RemoveLineButton } from "@/app/remove-line-button";
import type { SaveInline } from "@/app/use-purchase-order-inline-save";
import { countPiecesWithoutRecord, getRecordsAddedLater } from "@/lib/orderEquipment";
import {
  effectiveTaxRate,
  outstandingQuantity,
  shownLineTotal,
  shownUnitPrice
} from "@/lib/purchaseOrderAmounts";
import { canEditInline, type InlineItemField, type InlineOrderField } from "@/lib/purchaseOrderInline";
import { returnableQuantity } from "@/lib/purchaseOrderReturns";
import { undoAddReceivedToEquipmentForWorkspace } from "@/server/purchase-orders/purchaseOrderActions";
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
  // Parcels
  parcels: PurchaseOrderParcelsCopy;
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
  onReceiptDateChanged: () => void;
  onReceiptUndone: () => void;
  onRemoveCost: (cost: PurchaseOrderAdditionalCost) => void;
  /** Makes records of what was received without one (#896). */
  onAddToEquipment: (item: PurchaseOrderItem) => void;
  onAddToEquipmentUndone: () => void;
  onReturnItem: (item: PurchaseOrderItem) => void;
  onReturnUndone: () => void;
  onSaveInline: SaveInline;
  onSaveParcels: SaveParcels;
};

type OrderTabProps = PurchaseOrderDetailTabsInput & { order: PurchaseOrderDetail };

/** An amount with its currency; an order without one is shown without. */
export function formatOrderAmount(amount: string, currency: string | null): string {
  return currency ? `${amount} ${currency}` : amount;
}

/** The tabs of one order. All six are there in every state; one with nothing in it says so. */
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
    tab("parcels", copy.parcels.title, ({ canWrite, closeLabel, onSaveParcels, order }) => ({
      count: order.parcels.length,
      flush: true,
      content: (
        <PurchaseOrderParcels
          key={order.id}
          canWrite={canWrite}
          closeLabel={closeLabel}
          copy={copy.parcels}
          order={order}
          onSave={onSaveParcels}
        />
      )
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

/** Why something cannot change, under a table that reaches the panel's edges. */
function TableNote({ children }: { children: ReactNode }) {
  return <p className="px-4 py-2 text-xs text-[var(--color-text-muted)]">{children}</p>;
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
              className="min-h-8 rounded-md border border-amber-300 bg-[var(--color-bg-elevated)] px-3 text-sm font-medium text-[var(--color-text-secondary)] transition hover:bg-[var(--color-bg-hover)] disabled:cursor-not-allowed disabled:opacity-60"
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
        <OrderItemsTable {...props} isGrossMode={isGrossMode} showReturns={showReturns} />
      )}

      {order.status === "ORDERED" && order.lockedAfterReceipt ? <TableNote>{copy.orderLockedNotice}</TableNote> : null}
    </>
  );
}

function OrderItemsTable({
  canWrite,
  copy,
  isGrossMode,
  order,
  showReturns,
  ...input
}: OrderTabProps & { isGrossMode: boolean; showReturns: boolean }) {
  const [itemToTakeBack, setItemToTakeBack] = useState<PurchaseOrderItem | null>(null);
  const isReceivable = order.status !== "DRAFT" && order.status !== "CANCELLED";
  const canAdd = (item: PurchaseOrderItem) => canWrite && isReceivable && countPiecesWithoutRecord(order, item) > 0;
  const canTakeBack = (item: PurchaseOrderItem) => canWrite && getRecordsAddedLater(order, item.id).length > 0;
  const hasEquipmentAction = order.items.some((item) => canAdd(item) || canTakeBack(item));
  const action = (item: PurchaseOrderItem, label: string, onClick: () => void) => (
    <button
      aria-label={`${label}: ${item.partCatalogNumber ?? item.description ?? ""}`}
      className="min-h-7 whitespace-nowrap rounded border border-[var(--color-border-strong)] bg-[var(--color-bg-elevated)] px-2 py-0.5 text-xs font-medium text-[var(--color-text-secondary)] transition hover:border-[var(--color-border-hover)] hover:bg-[var(--color-bg-hover)]"
      type="button"
      onClick={onClick}
    >
      {label}
    </button>
  );
  // All that was ordered came, and no replacement is awaited (#423).
  const isFullyReceived = (item: PurchaseOrderItem) =>
    outstandingQuantity(item) === "0" && item.outstandingQuantity === "0";
  const inline = (item: PurchaseOrderItem, field: InlineItemField, label: string) => ({
    // Once anything is received, items and prices are fixed (#407).
    canEdit: canWrite && canEditInline(order, "item"),
    label: `${label}: ${item.partCatalogNumber ?? item.description ?? ""}`,
    onLost: input.onInlineLost,
    onSave: (text: string, saveAgain: () => void) => input.onSaveInline(order.id, { item: item.id, field }, text, saveAgain)
  });
  const amount = (item: PurchaseOrderItem, value: string | null) =>
    value === null ? copy.noAttribute : formatOrderAmount(value, item.currency);
  const unitPrice = (item: PurchaseOrderItem) => shownUnitPrice(item, { grossMode: isGrossMode });
  const lineTotal = (item: PurchaseOrderItem) => shownLineTotal(item, { grossMode: isGrossMode });
  const unitPriceLabel = isGrossMode ? copy.grossUnitPrice : copy.unitPrice;
  const lineTotalLabel = isGrossMode ? copy.grossLineTotal : copy.lineTotal;

  const columns: InnerListColumn<PurchaseOrderItem>[] = [
    {
      id: "part",
      label: copy.part,
      defaultWidth: 190,
      sortBy: (item) => item.partCatalogNumber,
      cell: (item) =>
        item.partId ? (
          <div className="flex flex-wrap items-center gap-1.5 font-medium text-[var(--color-text-primary)]">
            <PartLink name={item.partCatalogNumber ?? item.partId} partId={item.partId} />
            <PartLifecycleBadge
              badgeLabels={copy.lifecycleBadgeLabels}
              labels={copy.lifecycleStatusLabels}
              status={item.partLifecycleStatus}
            />
          </div>
        ) : (
          <span className="italic text-[var(--color-text-muted)]">
            {item.isEquipment ? orderEquipmentCopy.equipment : copy.nonInventoryItem}
          </span>
        )
    },
    {
      id: "manufacturer",
      label: copy.manufacturer,
      defaultWidth: 140,
      sortBy: (item) => item.manufacturerName,
      cell: (item) => item.manufacturerName ?? <EmptyCell />
    },
    {
      id: "description",
      label: copy.itemDescription,
      grows: true,
      defaultWidth: 200,
      sortBy: (item) => (item.partId === null ? item.description : item.partDescription),
      cell: (item) =>
        item.partId === null ? (
          // Its only name, so never cut.
          <>
            <span className="font-medium text-[var(--color-text-primary)]">{item.description || <EmptyCell />}</span>
            <ItemEquipment item={item} order={order} />
          </>
        ) : item.partDescription ? (
          <span className="line-clamp-2" title={item.partDescription}>
            {item.partDescription}
          </span>
        ) : (
          <EmptyCell />
        )
    },
    {
      id: "supplierSku",
      label: copy.supplierSku,
      defaultWidth: 150,
      sortBy: (item) => item.supplierSku,
      cell: (item) => <InlineEdit {...inline(item, "supplierSku", copy.supplierSku)} value={item.supplierSku ?? ""} />
    },
    {
      id: "quantity",
      label: copy.quantity,
      align: "right",
      defaultWidth: 90,
      sortBy: (item) => sortableNumber(item.quantity),
      cell: (item) => (
        <InlineEdit {...inline(item, "quantity", copy.quantity)} align="right" inputMode="decimal" value={item.quantity} />
      )
    },
    {
      id: "unitPrice",
      label: unitPriceLabel,
      align: "right",
      defaultWidth: 130,
      cellTitle: (item) => (item.unitPrice === null ? undefined : amount(item, item.unitPrice)),
      sortBy: (item) => sortableNumber(unitPrice(item)),
      cell: (item) => (
        <>
          <InlineEdit
            {...inline(item, "unitPrice", unitPriceLabel)}
            isMono
            align="right"
            inputMode="decimal"
            value={unitPrice(item) ?? ""}
          >
            {amount(item, unitPrice(item))}
          </InlineEdit>
          {item.priceEstimated ? (
            <div className="text-xs text-amber-700" title={copy.priceEstimatedHelp}>
              {copy.priceEstimated}
            </div>
          ) : null}
        </>
      )
    },
    {
      id: "taxRate",
      label: copy.taxRateShort,
      align: "right",
      defaultWidth: 70,
      cellClassName: "text-[var(--color-text-muted)]",
      sortBy: (item) => sortableNumber(effectiveTaxRate(item.taxRate, order.taxRate) ?? 0),
      cell: (item) => `${effectiveTaxRate(item.taxRate, order.taxRate) ?? 0}%`
    },
    {
      id: "lineTotal",
      label: lineTotalLabel,
      align: "right",
      defaultWidth: 130,
      cellTitle: (item) => (item.lineNetValue === null ? undefined : amount(item, item.lineNetValue)),
      sortBy: (item) => sortableNumber(lineTotal(item)),
      cell: (item) => (
        <InlineEdit
          {...inline(item, "lineTotal", lineTotalLabel)}
          isMono
          align="right"
          inputMode="decimal"
          value={lineTotal(item) ?? ""}
        >
          {amount(item, lineTotal(item))}
        </InlineEdit>
      )
    },
    {
      id: "received",
      label: copy.received,
      align: "right",
      defaultWidth: 110,
      sortBy: (item) => sortableNumber(item.receivedQuantity),
      cell: (item) => (
        <>
          {item.receivedQuantity}
          {isFullyReceived(item) ? <span className="ml-1 text-xs text-[var(--color-success)]">✓</span> : null}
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
        </>
      )
    }
  ];

  return (
    <>
      <InnerList
        flush
        columns={columns}
        end={
          showReturns || hasEquipmentAction
            ? {
                width: hasEquipmentAction ? 146 : 90,
                cell: (item) => (
                  <div className="flex flex-col items-end gap-1">
                    {canAdd(item)
                      ? action(item, orderEquipmentCopy.add.action, () => input.onAddToEquipment(item))
                      : null}
                    {canTakeBack(item)
                      ? action(item, orderEquipmentCopy.takeBack.undo, () => setItemToTakeBack(item))
                      : null}
                    {showReturns && returnableQuantity(item) !== "0"
                      ? action(item, copy.returnItem, () => input.onReturnItem(item))
                      : null}
                  </div>
                )
              }
            : undefined
        }
        getRowKey={(item) => item.id}
        // The buttons at the end stay as clear as they are usable.
        getRowProps={(item) => ({ className: isFullyReceived(item) ? "[&>td:not(:last-child)]:opacity-60" : "" })}
        label={copy.items}
        listKey="purchase-order-items"
        rows={order.items}
      />
      {itemToTakeBack ? (
        <UndoDialog
          key={itemToTakeBack.id}
          closeLabel={input.closeLabel}
          copy={orderEquipmentCopy.takeBack}
          getErrorMessage={input.getErrorMessage}
          lines={describeTakenBack(getRecordsAddedLater(order, itemToTakeBack.id))}
          onClose={() => setItemToTakeBack(null)}
          onUndone={input.onAddToEquipmentUndone}
          undo={() =>
            undoAddReceivedToEquipmentForWorkspace({
              workspaceSlug: input.workspaceSlug,
              orderId: order.id,
              itemId: itemToTakeBack.id
            })
          }
          workspaceSlug={input.workspaceSlug}
        />
      ) : null}
    </>
  );
}

/** The records that came of an equipment item, or the one that more is bought of (#895). */
function ItemEquipment({ item, order }: { item: PurchaseOrderItem; order: PurchaseOrderDetail }) {
  const records = new Map(
    order.equipment.flatMap((row) => (row.itemId === item.id ? [[row.equipmentId, row.equipmentName] as const] : []))
  );
  if (item.equipmentId && item.equipmentName && !records.has(item.equipmentId)) {
    records.set(item.equipmentId, orderEquipmentCopy.moreOf.replace("{name}", () => item.equipmentName!));
  }
  if (records.size === 0) return null;
  return (
    <ul className="text-xs text-[var(--color-text-secondary)]">
      {[...records].map(([equipmentId, name]) => (
        <li key={equipmentId}>
          <EquipmentLink equipmentId={equipmentId} name={name} />
        </li>
      ))}
    </ul>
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
  const shownAmount = (cost: PurchaseOrderAdditionalCost) =>
    isGrossMode ? (cost.grossAmount ?? cost.amount) : cost.amount;
  const columns: InnerListColumn<PurchaseOrderAdditionalCost>[] = [
    {
      id: "label",
      label: copy.costLabel,
      grows: true,
      defaultWidth: 240,
      cellClassName: "text-[var(--color-text-primary)]",
      sortBy: (cost) => cost.label,
      cell: (cost) => (
        <>
          {cost.label}
          <CostDetails
            copy={copy}
            cost={cost}
            grossMode={isGrossMode}
            orderCurrency={order.currency}
            primaryCurrency={primaryCurrency}
          />
        </>
      )
    },
    {
      id: "taxRate",
      label: copy.taxRateShort,
      align: "right",
      defaultWidth: 90,
      cellClassName: "text-[var(--color-text-muted)]",
      sortBy: (cost) => sortableNumber(effectiveTaxRate(cost.taxRate, order.taxRate) ?? 0),
      cell: (cost) => `${effectiveTaxRate(cost.taxRate, order.taxRate) ?? 0}%`
    },
    {
      id: "amount",
      label: isGrossMode ? copy.costAmountGross : copy.costAmount,
      align: "right",
      defaultWidth: 180,
      cellClassName: "font-mono text-[var(--color-text-primary)]",
      sortBy: (cost) => sortableNumber(shownAmount(cost)),
      cell: (cost) => formatOrderAmount(shownAmount(cost), order.currency)
    }
  ];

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
        <InnerList
          flush
          columns={columns}
          end={
            canRemoveSome
              ? {
                  width: 56,
                  cell: (cost) =>
                    cost.afterReceipt ? <RemoveLineButton label={copy.removeCost} onClick={() => onRemoveCost(cost)} /> : null
                }
              : undefined
          }
          getRowKey={(cost) => cost.id}
          label={copy.costsTab}
          listKey="purchase-order-costs"
          rows={costs}
        />
      )}
      {order.additionalCostsLocked ? <TableNote>{copy.additionalCostsLockedNotice}</TableNote> : null}
    </>
  );
}

function OrderReceiptsTab({
  canWrite,
  closeLabel,
  copy,
  getErrorMessage,
  onReceiptDateChanged,
  onReceiptUndone,
  order,
  workspaceSlug
}: OrderTabProps) {
  if (order.receipts.length === 0) {
    return <DetailMessage>{order.lockedAfterReceipt ? copy.receiptsNotKept : copy.noReceipts}</DetailMessage>;
  }

  return (
    <PurchaseOrderReceipts
      canWrite={canWrite}
      closeLabel={closeLabel}
      copy={copy.receipts}
      equipment={order.equipment}
      getErrorMessage={getErrorMessage}
      items={order.items}
      orderId={order.id}
      receipts={order.receipts}
      workspaceSlug={workspaceSlug}
      onDateChanged={onReceiptDateChanged}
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
