import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import type { ReactNode } from "react";

import { adminCopy as copy } from "@/app/admin/admin-copy";
import {
  AdminHeader,
  adminCardClass,
  adminNumericClass,
  adminTableClass,
  adminTdClass,
  adminThClass
} from "@/app/admin/admin-header";
import { getSessionInstanceAdmin } from "@/server/admin/instanceAdmin";
import { getStockIntegrityReport } from "@/server/admin/stockIntegrity";
import { getCurrentSession } from "@/server/auth/currentContext";
import { prisma } from "@/server/db/prisma";

export const dynamic = "force-dynamic";

function filterClass(active: boolean) {
  return active
    ? "rounded-md bg-[var(--color-accent-soft)] px-3 py-1.5 text-sm font-semibold text-[var(--color-text-primary)]"
    : "rounded-md px-3 py-1.5 text-sm font-medium text-[var(--color-text-secondary)] transition hover:bg-[var(--color-bg-subtle)]";
}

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
    <section aria-labelledby={id} className={`${adminCardClass} mt-6`}>
      <div className="mb-3 flex items-baseline justify-between gap-4">
        <h2 id={id} className="text-lg font-semibold">
          {title}
        </h2>
        {total > 0 ? (
          <span className="text-xs text-[var(--color-text-muted)]">{copy.integrityShown(shown, total)}</span>
        ) : null}
      </div>
      <p className="mb-3 text-xs leading-5 text-[var(--color-text-muted)]">{note}</p>
      {total === 0 ? <p className="text-sm text-[var(--color-text-muted)]">{copy.integrityNone}</p> : children}
    </section>
  );
}

function PartCell({ catalogNumber, manufacturerName }: { catalogNumber: string; manufacturerName: string }) {
  return (
    <>
      <span className="font-medium text-[var(--color-text-primary)]">{catalogNumber}</span>
      <span className="ml-2 text-xs text-[var(--color-text-muted)]">{manufacturerName}</span>
    </>
  );
}

/**
 * The stock integrity report (#422): every stored stock quantity against the value recomputed from
 * its source, only where they differ. Read-only; instance administrators only.
 */
export default async function AdminStockIntegrityPage({
  searchParams
}: {
  searchParams?: Promise<{ workspace?: string }>;
}) {
  if (!(await getCurrentSession())) {
    redirect("/sign-in");
  }

  if (!(await getSessionInstanceAdmin())) {
    notFound();
  }

  const workspaces = await prisma.workspace.findMany({
    select: { id: true, name: true },
    orderBy: [{ name: "asc" }, { id: "asc" }]
  });
  const requested = (await searchParams)?.workspace;
  const workspace = workspaces.find((candidate) => candidate.id === requested);
  const report = await getStockIntegrityReport({ workspaceId: workspace?.id });

  return (
    <main className="min-h-screen bg-[var(--color-bg-page)] text-[var(--color-text-primary)]">
      <div className="mx-auto flex min-h-screen w-full max-w-6xl flex-col px-6 py-6">
        <AdminHeader backHref="/admin" backLabel={copy.backToAdmin} />

        <div className="py-6">
          <h1 className="text-2xl font-semibold tracking-normal">{copy.integrityTitle}</h1>
          <p className="mt-1 text-sm leading-6 text-[var(--color-text-secondary)]">{copy.integrityIntro}</p>
        </div>

        <nav aria-label={copy.integrityWorkspace} className="flex flex-wrap items-center gap-1">
          <Link
            aria-current={!workspace ? "page" : undefined}
            className={filterClass(!workspace)}
            href="/admin/stock-integrity"
          >
            {copy.integrityAllWorkspaces}
          </Link>
          {workspaces.map((candidate) => (
            <Link
              key={candidate.id}
              aria-current={workspace?.id === candidate.id ? "page" : undefined}
              className={filterClass(workspace?.id === candidate.id)}
              href={`/admin/stock-integrity?workspace=${encodeURIComponent(candidate.id)}`}
            >
              {candidate.name}
            </Link>
          ))}
        </nav>

        {report.consistent ? (
          <p className={`${adminCardClass} mt-6 text-sm font-medium`}>{copy.integrityConsistent}</p>
        ) : null}

        <ReportSection
          id="admin-integrity-parts-heading"
          title={copy.integrityPartsTitle}
          note={copy.integrityPartsNote}
          shown={report.partQuantities.rows.length}
          total={report.partQuantities.total}
        >
          <table className={adminTableClass}>
            <thead>
              <tr>
                <th className={adminThClass}>{copy.columnWorkspace}</th>
                <th className={adminThClass}>{copy.columnPart}</th>
                <th className={adminThClass}>{copy.columnQuantity}</th>
                <th className={`${adminThClass} ${adminNumericClass}`}>{copy.columnStored}</th>
                <th className={`${adminThClass} ${adminNumericClass}`}>{copy.columnExpected}</th>
              </tr>
            </thead>
            <tbody>
              {report.partQuantities.rows.map((row) => (
                <tr key={`${row.partId}:${row.field}`}>
                  <td className={adminTdClass}>{row.workspaceName}</td>
                  <td className={adminTdClass}>
                    <PartCell catalogNumber={row.catalogNumber} manufacturerName={row.manufacturerName} />
                  </td>
                  <td className={adminTdClass}>{copy.integrityField[row.field] ?? row.field}</td>
                  <td className={`${adminTdClass} ${adminNumericClass}`}>{row.stored}</td>
                  <td className={`${adminTdClass} ${adminNumericClass}`}>{row.expected}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </ReportSection>

        <ReportSection
          id="admin-integrity-locations-heading"
          title={copy.integrityLocationsTitle}
          note={copy.integrityLocationsNote}
          shown={report.locationStock.rows.length}
          total={report.locationStock.total}
        >
          <table className={adminTableClass}>
            <thead>
              <tr>
                <th className={adminThClass}>{copy.columnWorkspace}</th>
                <th className={adminThClass}>{copy.columnPart}</th>
                <th className={adminThClass}>{copy.columnLocation}</th>
                <th className={`${adminThClass} ${adminNumericClass}`}>{copy.columnStored}</th>
                <th className={`${adminThClass} ${adminNumericClass}`}>{copy.columnExpected}</th>
              </tr>
            </thead>
            <tbody>
              {report.locationStock.rows.map((row) => (
                <tr key={`${row.partId}:${row.locationId}`}>
                  <td className={adminTdClass}>{row.workspaceName}</td>
                  <td className={adminTdClass}>
                    <PartCell catalogNumber={row.catalogNumber} manufacturerName={row.manufacturerName} />
                  </td>
                  <td className={adminTdClass}>{row.locationName}</td>
                  <td className={`${adminTdClass} ${adminNumericClass}`}>{row.stored}</td>
                  <td className={`${adminTdClass} ${adminNumericClass}`}>{row.expected}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </ReportSection>

        <ReportSection
          id="admin-integrity-negative-heading"
          title={copy.integrityNegativeTitle}
          note={copy.integrityNegativeNote}
          shown={report.negativeLocationBalances.rows.length}
          total={report.negativeLocationBalances.total}
        >
          <table className={adminTableClass}>
            <thead>
              <tr>
                <th className={adminThClass}>{copy.columnWorkspace}</th>
                <th className={adminThClass}>{copy.columnPart}</th>
                <th className={adminThClass}>{copy.columnLocation}</th>
                <th className={`${adminThClass} ${adminNumericClass}`}>{copy.columnBalance}</th>
              </tr>
            </thead>
            <tbody>
              {report.negativeLocationBalances.rows.map((row) => (
                <tr key={`${row.partId}:${row.locationId}`}>
                  <td className={adminTdClass}>{row.workspaceName}</td>
                  <td className={adminTdClass}>
                    <PartCell catalogNumber={row.catalogNumber} manufacturerName={row.manufacturerName} />
                  </td>
                  <td className={adminTdClass}>{row.locationName}</td>
                  <td className={`${adminTdClass} ${adminNumericClass}`}>{row.quantity}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </ReportSection>

        <ReportSection
          id="admin-integrity-orders-heading"
          title={copy.integrityOrdersTitle}
          note={copy.integrityOrdersNote}
          shown={report.unclosedReceivedOrders.rows.length}
          total={report.unclosedReceivedOrders.total}
        >
          <table className={adminTableClass}>
            <thead>
              <tr>
                <th className={adminThClass}>{copy.columnWorkspace}</th>
                <th className={adminThClass}>{copy.columnOrder}</th>
                <th className={adminThClass}>{copy.columnSupplier}</th>
                <th className={adminThClass}>{copy.columnStatus}</th>
                <th className={`${adminThClass} ${adminNumericClass}`}>{copy.columnItems}</th>
              </tr>
            </thead>
            <tbody>
              {report.unclosedReceivedOrders.rows.map((row) => (
                <tr key={row.orderId}>
                  <td className={adminTdClass}>{row.workspaceName}</td>
                  <td className={adminTdClass}>{row.orderNumber ?? copy.noOrderNumber}</td>
                  <td className={adminTdClass}>{row.supplierName}</td>
                  <td className={adminTdClass}>{copy.orderStatus[row.status] ?? row.status}</td>
                  <td className={`${adminTdClass} ${adminNumericClass}`}>{row.itemCount}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </ReportSection>

        <ReportSection
          id="admin-integrity-nan-heading"
          title={copy.integrityNotANumberTitle}
          note={copy.integrityNotANumberNote}
          shown={report.notANumber.rows.length}
          total={report.notANumber.total}
        >
          <table className={adminTableClass}>
            <thead>
              <tr>
                <th className={adminThClass}>{copy.columnWorkspace}</th>
                <th className={adminThClass}>{copy.columnTable}</th>
                <th className={adminThClass}>{copy.columnRecord}</th>
                <th className={adminThClass}>{copy.columnField}</th>
              </tr>
            </thead>
            <tbody>
              {report.notANumber.rows.map((row) => (
                <tr key={`${row.record}:${row.recordId}:${row.field}`}>
                  <td className={adminTdClass}>{row.workspaceName}</td>
                  <td className={adminTdClass}>{row.record}</td>
                  <td className={adminTdClass}>{row.recordId}</td>
                  <td className={adminTdClass}>{row.field}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </ReportSection>

        <ReportSection
          id="admin-integrity-over-reserved-heading"
          title={copy.integrityOverReservedTitle}
          note={copy.integrityOverReservedNote}
          shown={report.overReservedLocations.rows.length}
          total={report.overReservedLocations.total}
        >
          <table className={adminTableClass}>
            <thead>
              <tr>
                <th className={adminThClass}>{copy.columnWorkspace}</th>
                <th className={adminThClass}>{copy.columnPart}</th>
                <th className={adminThClass}>{copy.columnLocation}</th>
                <th className={`${adminThClass} ${adminNumericClass}`}>{copy.columnReserved}</th>
                <th className={`${adminThClass} ${adminNumericClass}`}>{copy.columnStored}</th>
              </tr>
            </thead>
            <tbody>
              {report.overReservedLocations.rows.map((row) => (
                <tr key={`${row.partId}:${row.locationId}`}>
                  <td className={adminTdClass}>{row.workspaceName}</td>
                  <td className={adminTdClass}>
                    <PartCell catalogNumber={row.catalogNumber} manufacturerName={row.manufacturerName} />
                  </td>
                  <td className={adminTdClass}>{row.locationName}</td>
                  <td className={`${adminTdClass} ${adminNumericClass}`}>{row.reserved}</td>
                  <td className={`${adminTdClass} ${adminNumericClass}`}>{row.stored}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </ReportSection>

        <ReportSection
          id="admin-integrity-unlocated-heading"
          title={copy.integrityUnlocatedTitle}
          note={copy.integrityUnlocatedNote}
          shown={report.unlocatedReservations.rows.length}
          total={report.unlocatedReservations.total}
        >
          <table className={adminTableClass}>
            <thead>
              <tr>
                <th className={adminThClass}>{copy.columnWorkspace}</th>
                <th className={adminThClass}>{copy.columnPart}</th>
                <th className={adminThClass}>{copy.columnBuild}</th>
                <th className={`${adminThClass} ${adminNumericClass}`}>{copy.columnReserved}</th>
              </tr>
            </thead>
            <tbody>
              {report.unlocatedReservations.rows.map((row) => (
                <tr key={`${row.buildId}:${row.partId}`}>
                  <td className={adminTdClass}>{row.workspaceName}</td>
                  <td className={adminTdClass}>
                    <PartCell catalogNumber={row.catalogNumber} manufacturerName={row.manufacturerName} />
                  </td>
                  <td className={adminTdClass}>{row.buildId}</td>
                  <td className={`${adminTdClass} ${adminNumericClass}`}>{row.reserved}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </ReportSection>

        <ReportSection
          id="admin-integrity-order-items-heading"
          title={copy.integrityOrderItemsTitle}
          note={copy.integrityOrderItemsNote}
          shown={report.orderItemReceipts.rows.length}
          total={report.orderItemReceipts.total}
        >
          <table className={adminTableClass}>
            <thead>
              <tr>
                <th className={adminThClass}>{copy.columnWorkspace}</th>
                <th className={adminThClass}>{copy.columnOrder}</th>
                <th className={adminThClass}>{copy.columnPart}</th>
                <th className={`${adminThClass} ${adminNumericClass}`}>{copy.columnReceived}</th>
                <th className={`${adminThClass} ${adminNumericClass}`}>{copy.columnBooked}</th>
              </tr>
            </thead>
            <tbody>
              {report.orderItemReceipts.rows.map((row) => (
                <tr key={row.itemId}>
                  <td className={adminTdClass}>{row.workspaceName}</td>
                  <td className={adminTdClass}>{row.orderNumber ?? copy.noOrderNumber}</td>
                  <td className={adminTdClass}>
                    <PartCell catalogNumber={row.catalogNumber} manufacturerName={row.manufacturerName} />
                  </td>
                  <td className={`${adminTdClass} ${adminNumericClass}`}>{row.received}</td>
                  <td className={`${adminTdClass} ${adminNumericClass}`}>{row.booked}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </ReportSection>
      </div>
    </main>
  );
}
