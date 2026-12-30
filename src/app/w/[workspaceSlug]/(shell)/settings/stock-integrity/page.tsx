import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import type { ReactNode } from "react";

import { actorHasPermission } from "@/server/access-control/actor";
import {
  getCurrentSession,
  getCurrentWorkspaceContextBySlug
} from "@/server/auth/currentContext";
import {
  getStockIntegrityReport,
  type StockIntegrityReport
} from "@/server/inventory/stockIntegrity";
import { requestFailedText } from "@/app/request-failed-copy";
import { STOCK_CONDITION_LABELS } from "@/app/stock-condition-copy";

export const dynamic = "force-dynamic";

/**
 * The workspace's stock integrity report (#422; moved here from the instance administration panel
 * by #547): every stored stock quantity against the value recomputed from its source, only where
 * they differ. Read-only; the workspace's administrators only, as its other settings are.
 */

const copy = {
  noPermission: "Only workspace admins can see the stock integrity report.",
  requestFailed: requestFailedText,
  consistent: "No differences found: every stored quantity matches its source.",
  none: "None.",
  shown: (shown: number, total: number) =>
    shown === total ? `${total} row${total === 1 ? "" : "s"}.` : `The first ${shown} of ${total} rows.`,
  partsTitle: "Part quantities",
  partsNote:
    "Stock is the sum of movements; on order is what ordered purchase orders still await; planned is shopping list items not yet on an order, draft order items and allocating builds' output; allocated and reserved come from builds; in production is started builds' output.",
  locationsTitle: "Stock per location",
  locationsNote: "The stored balance at each location against the sum of the movements in and out of it.",
  conditionsTitle: "Stock per condition",
  conditionsNote:
    "The stored quantity of each condition at a location against the sum of the movements in it. A difference, or a condition below zero, is put right with \"Change condition\" on the part.",
  negativeTitle: "Negative balances",
  negativeNote: "Stored balances below zero at a location.",
  ordersTitle: "Orders received but not closed",
  ordersNote: "Purchase orders whose items are all received while the order is not marked received.",
  notANumberTitle: "Values that are not a number",
  notANumberNote:
    "Stored quantities, prices, amounts, rates and average costs that hold NaN. Such a value passes every comparison above, so it is listed here by table and column. The database refuses new ones; these were stored before it did.",
  overReservedTitle: "Locations holding less than is reserved",
  overReservedNote:
    "What started builds reserve at a location (designators not assembled yet) against the stored balance there: the build cannot be assembled from it.",
  unlocatedTitle: "Reservations without a location",
  unlocatedNote:
    "Designators of started builds that reserve a part but name no location to take it from, so they can never be assembled.",
  orderItemsTitle: "Order items and their receipts",
  orderItemsNote:
    "Purchase order items whose received quantity differs from the receipts that name them. Items received before receipts recorded their order item are left out.",
  columnPart: "Part",
  columnQuantity: "Quantity",
  columnStored: "Stored",
  columnExpected: "Recomputed",
  columnLocation: "Location",
  columnCondition: "Condition",
  columnBalance: "Balance",
  columnOrder: "Order",
  columnSupplier: "Supplier",
  columnStatus: "Status",
  columnItems: "Items",
  columnTable: "Table",
  columnRecord: "Row",
  columnField: "Column",
  columnReserved: "Reserved",
  columnBuild: "Build",
  columnReceived: "Received",
  columnBooked: "Booked",
  noOrderNumber: "(no number)",
  field: {
    currentStock: "Stock",
    onOrderQty: "On order",
    plannedQty: "Planned",
    allocatedQty: "Allocated",
    reservedQty: "Reserved",
    inProductionQty: "In production"
  } as Record<string, string>,
  orderStatus: {
    DRAFT: "Draft",
    ORDERED: "Ordered",
    RECEIVED: "Received",
    CLOSED: "Closed",
    CANCELLED: "Cancelled"
  } as Record<string, string>
};

type StockIntegrityPageProps = {
  params: Promise<{ workspaceSlug: string }>;
};

export default async function StockIntegrityPage({ params }: StockIntegrityPageProps) {
  const { workspaceSlug } = await params;
  const session = await getCurrentSession();

  if (!session) {
    redirect("/sign-in");
  }

  const context = await getCurrentWorkspaceContextBySlug(workspaceSlug);

  if (!context) {
    notFound();
  }

  const canRead = actorHasPermission(context, "admin");
  let report: StockIntegrityReport | null = null;
  let isDatabaseAvailable = true;

  if (canRead) {
    try {
      report = await getStockIntegrityReport({ workspaceId: context.workspace.id });
    } catch {
      isDatabaseAvailable = false;
    }
  }

  return (
    <>
      {!canRead ? (
        <p className="text-sm text-[var(--color-text-muted)]">{copy.noPermission}</p>
      ) : !isDatabaseAvailable || !report ? (
        <p className="rounded-md border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-900">
          {copy.requestFailed}
        </p>
      ) : (
        <StockIntegrityView report={report} workspaceSlug={workspaceSlug} />
      )}
    </>
  );
}

const thClass = "py-1 pr-2";
const numericThClass = "py-1 pr-2 text-right";
const tdClass = "py-2 pr-2";
const numericTdClass = "py-2 pr-2 text-right tabular-nums";

function ReportSection({
  id,
  title,
  note,
  shown,
  total,
  children
}: {
  id: string;
  title: string;
  note: string;
  shown: number;
  total: number;
  children: ReactNode;
}) {
  return (
    <section aria-labelledby={id}>
      <div className="mb-1 flex items-baseline justify-between gap-4">
        <h2 id={id} className="text-base font-semibold text-[var(--color-text-primary)]">
          {title}
        </h2>
        {total > 0 ? (
          <span className="text-xs text-[var(--color-text-muted)]">{copy.shown(shown, total)}</span>
        ) : null}
      </div>
      <p className="mb-3 text-sm text-[var(--color-text-muted)]">{note}</p>
      {total === 0 ? (
        <p className="text-sm text-[var(--color-text-muted)]">{copy.none}</p>
      ) : (
        <table className="flush-table w-full border-collapse text-sm">{children}</table>
      )}
    </section>
  );
}

function HeaderRow({ children }: { children: ReactNode }) {
  return (
    <thead>
      <tr className="border-b border-[var(--color-border-strong)] text-left text-xs uppercase tracking-wide text-[var(--color-text-muted)]">
        {children}
      </tr>
    </thead>
  );
}

const rowClass = "border-b border-[var(--color-border)]";

function PartCell({
  partId,
  catalogNumber,
  manufacturerName,
  workspaceSlug
}: {
  partId: string;
  catalogNumber: string;
  manufacturerName: string;
  workspaceSlug: string;
}) {
  return (
    <td className={tdClass}>
      <Link
        className="font-medium text-[var(--color-text-primary)] hover:underline"
        href={`/w/${encodeURIComponent(workspaceSlug)}/parts?selectedPartId=${partId}&pinnedId=${partId}`}
      >
        {catalogNumber}
      </Link>
      <span className="ml-2 text-xs text-[var(--color-text-muted)]">{manufacturerName}</span>
    </td>
  );
}

function StockIntegrityView({
  report,
  workspaceSlug
}: {
  report: StockIntegrityReport;
  workspaceSlug: string;
}) {
  const part = (row: { partId: string; catalogNumber: string; manufacturerName: string }) => (
    <PartCell
      partId={row.partId}
      catalogNumber={row.catalogNumber}
      manufacturerName={row.manufacturerName}
      workspaceSlug={workspaceSlug}
    />
  );

  return (
    <div className="grid gap-8">
      {report.consistent ? (
        <p className="rounded-md border border-[var(--color-border)] px-4 py-3 text-sm font-medium">
          {copy.consistent}
        </p>
      ) : null}

      <ReportSection
        id="integrity-parts-heading"
        title={copy.partsTitle}
        note={copy.partsNote}
        shown={report.partQuantities.rows.length}
        total={report.partQuantities.total}
      >
        <HeaderRow>
          <th className={thClass}>{copy.columnPart}</th>
          <th className={thClass}>{copy.columnQuantity}</th>
          <th className={numericThClass}>{copy.columnStored}</th>
          <th className={numericThClass}>{copy.columnExpected}</th>
        </HeaderRow>
        <tbody>
          {report.partQuantities.rows.map((row) => (
            <tr className={rowClass} key={`${row.partId}:${row.field}`}>
              {part(row)}
              <td className={tdClass}>{copy.field[row.field] ?? row.field}</td>
              <td className={numericTdClass}>{row.stored}</td>
              <td className={numericTdClass}>{row.expected}</td>
            </tr>
          ))}
        </tbody>
      </ReportSection>

      <ReportSection
        id="integrity-locations-heading"
        title={copy.locationsTitle}
        note={copy.locationsNote}
        shown={report.locationStock.rows.length}
        total={report.locationStock.total}
      >
        <HeaderRow>
          <th className={thClass}>{copy.columnPart}</th>
          <th className={thClass}>{copy.columnLocation}</th>
          <th className={numericThClass}>{copy.columnStored}</th>
          <th className={numericThClass}>{copy.columnExpected}</th>
        </HeaderRow>
        <tbody>
          {report.locationStock.rows.map((row) => (
            <tr className={rowClass} key={`${row.partId}:${row.locationId}`}>
              {part(row)}
              <td className={tdClass}>{row.locationName}</td>
              <td className={numericTdClass}>{row.stored}</td>
              <td className={numericTdClass}>{row.expected}</td>
            </tr>
          ))}
        </tbody>
      </ReportSection>

      <ReportSection
        id="integrity-conditions-heading"
        title={copy.conditionsTitle}
        note={copy.conditionsNote}
        shown={report.conditionStock.rows.length}
        total={report.conditionStock.total}
      >
        <HeaderRow>
          <th className={thClass}>{copy.columnPart}</th>
          <th className={thClass}>{copy.columnLocation}</th>
          <th className={thClass}>{copy.columnCondition}</th>
          <th className={numericThClass}>{copy.columnStored}</th>
          <th className={numericThClass}>{copy.columnExpected}</th>
        </HeaderRow>
        <tbody>
          {report.conditionStock.rows.map((row) => (
            <tr className={rowClass} key={`${row.partId}:${row.locationId}:${row.condition}`}>
              {part(row)}
              <td className={tdClass}>{row.locationName}</td>
              <td className={tdClass}>{STOCK_CONDITION_LABELS[row.condition]}</td>
              <td className={numericTdClass}>{row.stored}</td>
              <td className={numericTdClass}>{row.expected}</td>
            </tr>
          ))}
        </tbody>
      </ReportSection>

      <ReportSection
        id="integrity-negative-heading"
        title={copy.negativeTitle}
        note={copy.negativeNote}
        shown={report.negativeLocationBalances.rows.length}
        total={report.negativeLocationBalances.total}
      >
        <HeaderRow>
          <th className={thClass}>{copy.columnPart}</th>
          <th className={thClass}>{copy.columnLocation}</th>
          <th className={numericThClass}>{copy.columnBalance}</th>
        </HeaderRow>
        <tbody>
          {report.negativeLocationBalances.rows.map((row) => (
            <tr className={rowClass} key={`${row.partId}:${row.locationId}`}>
              {part(row)}
              <td className={tdClass}>{row.locationName}</td>
              <td className={numericTdClass}>{row.quantity}</td>
            </tr>
          ))}
        </tbody>
      </ReportSection>

      <ReportSection
        id="integrity-orders-heading"
        title={copy.ordersTitle}
        note={copy.ordersNote}
        shown={report.unclosedReceivedOrders.rows.length}
        total={report.unclosedReceivedOrders.total}
      >
        <HeaderRow>
          <th className={thClass}>{copy.columnOrder}</th>
          <th className={thClass}>{copy.columnSupplier}</th>
          <th className={thClass}>{copy.columnStatus}</th>
          <th className={numericThClass}>{copy.columnItems}</th>
        </HeaderRow>
        <tbody>
          {report.unclosedReceivedOrders.rows.map((row) => (
            <tr className={rowClass} key={row.orderId}>
              <td className={tdClass}>{row.orderNumber ?? copy.noOrderNumber}</td>
              <td className={tdClass}>{row.supplierName}</td>
              <td className={tdClass}>{copy.orderStatus[row.status] ?? row.status}</td>
              <td className={numericTdClass}>{row.itemCount}</td>
            </tr>
          ))}
        </tbody>
      </ReportSection>

      <ReportSection
        id="integrity-nan-heading"
        title={copy.notANumberTitle}
        note={copy.notANumberNote}
        shown={report.notANumber.rows.length}
        total={report.notANumber.total}
      >
        <HeaderRow>
          <th className={thClass}>{copy.columnTable}</th>
          <th className={thClass}>{copy.columnRecord}</th>
          <th className={thClass}>{copy.columnField}</th>
        </HeaderRow>
        <tbody>
          {report.notANumber.rows.map((row) => (
            <tr className={rowClass} key={`${row.record}:${row.recordId}:${row.field}`}>
              <td className={tdClass}>{row.record}</td>
              <td className={tdClass}>{row.recordId}</td>
              <td className={tdClass}>{row.field}</td>
            </tr>
          ))}
        </tbody>
      </ReportSection>

      <ReportSection
        id="integrity-over-reserved-heading"
        title={copy.overReservedTitle}
        note={copy.overReservedNote}
        shown={report.overReservedLocations.rows.length}
        total={report.overReservedLocations.total}
      >
        <HeaderRow>
          <th className={thClass}>{copy.columnPart}</th>
          <th className={thClass}>{copy.columnLocation}</th>
          <th className={numericThClass}>{copy.columnReserved}</th>
          <th className={numericThClass}>{copy.columnStored}</th>
        </HeaderRow>
        <tbody>
          {report.overReservedLocations.rows.map((row) => (
            <tr className={rowClass} key={`${row.partId}:${row.locationId}`}>
              {part(row)}
              <td className={tdClass}>{row.locationName}</td>
              <td className={numericTdClass}>{row.reserved}</td>
              <td className={numericTdClass}>{row.stored}</td>
            </tr>
          ))}
        </tbody>
      </ReportSection>

      <ReportSection
        id="integrity-unlocated-heading"
        title={copy.unlocatedTitle}
        note={copy.unlocatedNote}
        shown={report.unlocatedReservations.rows.length}
        total={report.unlocatedReservations.total}
      >
        <HeaderRow>
          <th className={thClass}>{copy.columnPart}</th>
          <th className={thClass}>{copy.columnBuild}</th>
          <th className={numericThClass}>{copy.columnReserved}</th>
        </HeaderRow>
        <tbody>
          {report.unlocatedReservations.rows.map((row) => (
            <tr className={rowClass} key={`${row.buildId}:${row.partId}`}>
              {part(row)}
              <td className={tdClass}>{row.buildId}</td>
              <td className={numericTdClass}>{row.reserved}</td>
            </tr>
          ))}
        </tbody>
      </ReportSection>

      <ReportSection
        id="integrity-order-items-heading"
        title={copy.orderItemsTitle}
        note={copy.orderItemsNote}
        shown={report.orderItemReceipts.rows.length}
        total={report.orderItemReceipts.total}
      >
        <HeaderRow>
          <th className={thClass}>{copy.columnOrder}</th>
          <th className={thClass}>{copy.columnPart}</th>
          <th className={numericThClass}>{copy.columnReceived}</th>
          <th className={numericThClass}>{copy.columnBooked}</th>
        </HeaderRow>
        <tbody>
          {report.orderItemReceipts.rows.map((row) => (
            <tr className={rowClass} key={row.itemId}>
              <td className={tdClass}>{row.orderNumber ?? copy.noOrderNumber}</td>
              {part(row)}
              <td className={numericTdClass}>{row.received}</td>
              <td className={numericTdClass}>{row.booked}</td>
            </tr>
          ))}
        </tbody>
      </ReportSection>
    </div>
  );
}
