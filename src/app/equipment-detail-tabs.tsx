"use client";

import type { ReactNode } from "react";

import { DateDisplay, DateTimeDisplay, DayDisplay, useDayFormat } from "@/app/date-display";
import { DetailColumns, DetailMessage, type DetailPanelTab } from "@/app/detail-panel";
import { DetailField, DetailFields, getRowsTab, type Loaded } from "@/app/detail-tab-content";
import { equipmentCopy, equipmentStateNames } from "@/app/equipment-copy";
import { WarrantyBadge } from "@/app/equipment-state-badge";
import { EquipmentLink, PoLink } from "@/app/entity-links";
import { InnerList, type InnerListColumn } from "@/app/inner-list";
import { EmptyCell } from "@/app/list-table-cell";
import { warrantyNotice } from "@/lib/equipment";
import { equipmentLabel } from "@/lib/orderEquipment";
import type { EquipmentRecord } from "@/server/equipment/equipment";
import type { EquipmentDetail } from "@/server/equipment/equipmentActions";

// The tabs of the equipment's details panel (#894): the record with its purchase, its files and its history.

const copy = equipmentCopy;

export type EquipmentHistoryEntry = EquipmentDetail["history"][number];

/** Where files that are dropped on the panel show up. */
export const FILES_TAB_ID = "files";

export function getEquipmentDetailTabs({
  canReadPurchases,
  detail,
  equipment,
  files,
  primaryCurrency,
  today
}: {
  canReadPurchases: boolean;
  detail: Loaded<EquipmentDetail>;
  /** The record as the list has it, there before its history is. */
  equipment: EquipmentRecord;
  /** Its files (#897); nothing where the installation keeps none, and then there is no tab for them. */
  files?: ReactNode;
  primaryCurrency: string;
  today: string;
}): DetailPanelTab[] {
  return [
    {
      id: "details",
      label: copy.detailsTab,
      content: (
        <EquipmentDetails
          canReadPurchases={canReadPurchases}
          detail={detail.data}
          equipment={equipment}
          primaryCurrency={primaryCurrency}
          today={today}
        />
      )
    },
    ...(files ? [{ id: FILES_TAB_ID, label: copy.files.tab, count: equipment.fileCount, content: files }] : []),
    {
      id: "history",
      label: copy.historyTab,
      ...getRowsTab(
        copy,
        { ...detail, data: detail.data?.history },
        copy.history.empty,
        (rows) => <EquipmentHistory rows={rows} />
      )
    }
  ];
}

/** One of the two prices; an old one that is neither says so in both places (#895). */
export function EquipmentPrice({
  field,
  purchase
}: {
  field: "netPrice" | "grossPrice";
  purchase: EquipmentRecord["purchase"];
}) {
  const price = purchase?.[field] ?? purchase?.unmarkedPrice;
  if (!purchase || !price) return <EmptyCell />;
  return (
    <>
      {price} {purchase.currency}
      {purchase.unmarkedPrice ? (
        <span className="block text-xs text-[var(--color-text-muted)]">{copy.unmarkedPrice}</span>
      ) : null}
    </>
  );
}

function EquipmentDetails({
  canReadPurchases,
  detail,
  equipment,
  primaryCurrency,
  today
}: {
  canReadPurchases: boolean;
  /** What comes after the record itself: its orders and what it was replaced by. */
  detail: EquipmentDetail | undefined;
  equipment: EquipmentRecord;
  primaryCurrency: string;
  today: string;
}) {
  const { purchase } = equipment;
  const inPrimary = (price: string | null | undefined) =>
    price && purchase?.currency !== primaryCurrency ? (
      <span className="block text-xs text-[var(--color-text-muted)]">
        ≈{price} {primaryCurrency}
      </span>
    ) : null;
  // The first delivery of a record that an order made is the purchase itself.
  const orders = detail && detail.orders.length > (purchase?.purchaseOrderId ? 1 : 0) ? detail.orders : [];
  const others = (records: EquipmentDetail["replacedBy"]) =>
    records.map(({ id, name, serialNumber }) => (
      <div className="group" key={id}>
        <EquipmentLink equipmentId={id} name={equipmentLabel({ name, serialNumber })} />
      </div>
    ));
  const record = (
    <Section heading={copy.recordHeading}>
      <DetailFields>
        {equipment.state === "LENT" ? (
          <>
            <DetailField label={copy.lentTo}>{equipment.lentTo}</DetailField>
            <DetailField label={copy.lentUntil}>
              {equipment.lentUntil ? <DayDisplay day={equipment.lentUntil} /> : null}
            </DetailField>
          </>
        ) : null}
        <DetailField label={copy.location}>{equipment.locationPath}</DetailField>
        <DetailField label={copy.quantity}>{equipment.quantity}</DetailField>
        <DetailField label={copy.warrantyEndsOn}>
          {equipment.warrantyEndsOn ? <WarrantyEnd equipment={equipment} today={today} /> : null}
        </DetailField>
        <DetailField label={copy.manufacturer}>{equipment.manufacturerName}</DetailField>
        <DetailField label={copy.model}>{equipment.model}</DetailField>
        <DetailField label={copy.serialNumber}>{equipment.serialNumber}</DetailField>
        <DetailField label={copy.category}>{equipment.category}</DetailField>
        <DetailField label={copy.manual}>
          {equipment.manualUrl ? (
            <a
              className="text-[var(--color-accent)] hover:underline"
              href={equipment.manualUrl}
              rel="noreferrer"
              target="_blank"
            >
              {copy.openManual}
            </a>
          ) : null}
        </DetailField>
        {detail?.replaces ? <DetailField label={copy.replaces}>{others([detail.replaces])}</DetailField> : null}
        {detail && detail.replacedBy.length > 0 ? (
          <DetailField label={copy.replacedBy}>{others(detail.replacedBy)}</DetailField>
        ) : null}
        <DetailField label={copy.created}>
          <DateDisplay value={equipment.createdAt} />
        </DetailField>
        <DetailField wide label={copy.notes}>
          {equipment.notes ? <div className="max-w-5xl whitespace-pre-line">{equipment.notes}</div> : null}
        </DetailField>
      </DetailFields>
    </Section>
  );
  if (!canReadPurchases) return record;

  return (
    <DetailColumns>
      {record}
      <Section heading={copy.purchaseHeading}>
        {purchase ? (
          <DetailFields>
            <DetailField label={copy.supplier}>{purchase.supplierName}</DetailField>
            <DetailField label={copy.purchasedOn}>
              {purchase.purchasedOn ? <DayDisplay day={purchase.purchasedOn} /> : null}
            </DetailField>
            {purchase.unmarkedPrice ? (
              <DetailField label={copy.price}>
                <EquipmentPrice field="netPrice" purchase={purchase} />
              </DetailField>
            ) : (
              <>
                <DetailField label={copy.netPrice}>
                  {purchase.netPrice ? <EquipmentPrice field="netPrice" purchase={purchase} /> : null}
                  {inPrimary(purchase.netPricePrimary)}
                </DetailField>
                <DetailField label={copy.grossPrice}>
                  {purchase.grossPrice ? <EquipmentPrice field="grossPrice" purchase={purchase} /> : null}
                  {inPrimary(purchase.grossPricePrimary)}
                </DetailField>
              </>
            )}
            {purchase.purchaseOrderId ? (
              <DetailField label={copy.purchaseOrder}>
                <span className="group">
                  <PoLink
                    poId={purchase.purchaseOrderId}
                    reference={purchase.orderNumber ?? copy.orders.noNumber}
                  />
                </span>
              </DetailField>
            ) : (
              <DetailField label={copy.orderNumber}>{purchase.orderNumber}</DetailField>
            )}
          </DetailFields>
        ) : orders.length > 0 ? null : (
          <DetailMessage>{copy.noPurchase}</DetailMessage>
        )}
        {orders.length > 0 ? <EquipmentOrders orders={orders} /> : null}
      </Section>
    </DetailColumns>
  );
}

/** The orders its pieces came on, where that is more than its own purchase says (#895). */
function EquipmentOrders({ orders }: { orders: EquipmentDetail["orders"] }) {
  const columns: InnerListColumn<EquipmentDetail["orders"][number]>[] = [
    {
      id: "order",
      label: copy.orders.order,
      isAlwaysShown: true,
      grows: true,
      defaultWidth: 180,
      sortBy: ({ orderNumber }) => orderNumber,
      cell: ({ isReplacement, orderNumber, purchaseOrderId, supplierName }) => (
        <>
          <PoLink poId={purchaseOrderId} reference={orderNumber ?? copy.orders.noNumber} />
          <span className="block text-xs text-[var(--color-text-muted)]">
            {supplierName}
            {isReplacement ? ` · ${copy.orders.replacement}` : ""}
          </span>
        </>
      )
    },
    {
      id: "receivedAt",
      label: copy.orders.receivedAt,
      defaultWidth: 110,
      sortBy: ({ receivedAt }) => receivedAt,
      cell: ({ receivedAt }) => (receivedAt ? <DateDisplay value={receivedAt} /> : <EmptyCell />)
    },
    {
      id: "quantity",
      label: copy.orders.quantity,
      align: "right",
      defaultWidth: 80,
      sortBy: ({ quantity }) => quantity,
      cell: ({ quantity }) => quantity
    },
    ...(["netPrice", "grossPrice"] as const).map((field) => ({
      id: field,
      label: copy[field],
      align: "right" as const,
      defaultWidth: 130,
      cell: (row: EquipmentDetail["orders"][number]) => (row[field] ? `${row[field]} ${row.currency}` : <EmptyCell />)
    }))
  ];

  return (
    <div className="grid gap-2">
      <h4 className="text-sm font-medium text-[var(--color-text-secondary)]">{copy.ordersHeading}</h4>
      <InnerList
        alignTop
        columns={columns}
        getRowKey={(row) => `${row.purchaseOrderId}-${row.receivedAt}-${row.quantity}-${row.isReplacement}`}
        label={copy.ordersHeading}
        listKey="equipment-orders"
        rows={orders}
      />
    </div>
  );
}

function Section({ children, heading }: { children: ReactNode; heading: string }) {
  return (
    <section className="grid grid-cols-[minmax(0,1fr)] gap-3">
      <h3 className="text-sm font-semibold text-[var(--color-text-primary)]">{heading}</h3>
      {children}
    </section>
  );
}

/** The last day of a warranty, and what it means today. */
export function WarrantyEnd({ equipment, today }: { equipment: EquipmentRecord; today: string }) {
  if (!equipment.warrantyEndsOn) return <EmptyCell />;
  return (
    <span className="inline-flex flex-wrap items-center gap-x-2">
      <DayDisplay day={equipment.warrantyEndsOn} />
      <WarrantyBadge notice={warrantyNotice(equipment, today)} />
    </span>
  );
}

/** What an entry changed, each change on its own line. The first says how the record began. */
export function describeEquipmentHistory(entry: EquipmentHistoryEntry, formatDay: (day: string) => string): string[] {
  const { fromLocationId, fromQuantity, fromState, lentTo, lentUntil, toLocationId, toQuantity, toState } = entry;
  const fill = (text: string, values: Record<string, string | number>) =>
    text.replace(/\{(\w+)\}/g, (_, name: string) => String(values[name]));
  const from = entry.fromLocationPath ?? copy.history.noLocation;
  const to = entry.toLocationPath ?? copy.history.noLocation;

  if (toState && !fromState) return [fill(copy.history.added, { quantity: toQuantity ?? 1, location: to })];

  const changes: string[] = [];
  if (fromState && toState) {
    const text =
      toState !== "LENT" ? copy.history.state : lentUntil ? copy.history.lentUntil : copy.history.lent;
    changes.push(
      fill(text, {
        from: equipmentStateNames[fromState],
        to: equipmentStateNames[toState],
        lentTo: lentTo ?? "",
        day: lentUntil ? formatDay(lentUntil) : ""
      })
    );
  }
  if (fromLocationId || toLocationId) changes.push(fill(copy.history.moved, { from, to }));
  if (fromQuantity !== null && toQuantity !== null) {
    changes.push(fill(copy.history.counted, { from: fromQuantity, to: toQuantity }));
  }
  return changes;
}

function EquipmentHistory({ rows }: { rows: EquipmentHistoryEntry[] }) {
  const formatDay = useDayFormat();
  const columns: InnerListColumn<EquipmentHistoryEntry>[] = [
    {
      id: "day",
      label: copy.history.day,
      defaultWidth: 130,
      cell: ({ happenedOn, recordedAt }) =>
        happenedOn ? <DayDisplay day={happenedOn} /> : <DateDisplay value={recordedAt} />
    },
    {
      id: "change",
      label: copy.history.change,
      grows: true,
      defaultWidth: 260,
      cellClassName: "text-[var(--color-text-primary)]",
      cell: (entry) => describeEquipmentHistory(entry, formatDay).map((change) => <div key={change}>{change}</div>)
    },
    {
      id: "note",
      label: copy.history.note,
      defaultWidth: 280,
      cell: ({ note }) => (note ? <span className="whitespace-pre-line">{note}</span> : <EmptyCell />)
    },
    {
      id: "author",
      label: copy.history.author,
      defaultWidth: 160,
      cell: ({ authorName }) => authorName ?? <EmptyCell />
    },
    {
      id: "recorded",
      label: copy.history.recorded,
      defaultWidth: 180,
      defaultVisible: false,
      cell: ({ recordedAt }) => <DateTimeDisplay value={recordedAt} />
    }
  ];

  return (
    <InnerList
      alignTop
      flush
      columns={columns}
      getRowKey={(entry) => entry.id}
      label={copy.historyTab}
      listKey="equipment-history"
      rows={rows}
    />
  );
}
