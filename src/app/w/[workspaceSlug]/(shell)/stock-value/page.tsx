import Link from "next/link";
import { notFound, redirect } from "next/navigation";

import { actorHasPermission } from "@/server/access-control/actor";
import {
  getCurrentSession,
  getCurrentWorkspaceContextBySlug
} from "@/server/auth/currentContext";
import {
  getStockValueReport,
  type StockValuePart,
  type StockValueReport
} from "@/server/inventory/stockValue";
import { requestFailedText } from "@/app/request-failed-copy";
import { STOCK_CONDITION_LABELS } from "@/app/stock-condition-copy";

export const dynamic = "force-dynamic";

/** The stock value report (#413): total, by primary category and by storage location. */

const copy = {
  total: "Total value",
  costedParts: "Parts counted",
  partsWithoutCostCount: "Parts without cost",
  byCategory: "By category",
  byLocation: "By location",
  noCategory: "No category",
  category: "Category",
  location: "Location",
  parts: "Parts",
  value: "Value",
  part: "Part",
  manufacturer: "Manufacturer",
  condition: "Condition",
  quantity: "Quantity",
  unitCost: "Avg. net cost",
  noStock: "No stock has an average cost yet.",
  partsWithoutCost: "Parts with stock but no cost",
  partsWithoutCostIntro:
    "These pieces are in stock but have no average cost, for example because they were received without a price. Each condition of a part has its own cost. They are not counted in any value above.",
  noPermission: "You do not have permission to read inventory in this workspace.",
  requestFailed: requestFailedText
};

type StockValuePageProps = {
  params: Promise<{ workspaceSlug: string }>;
};

export default async function StockValuePage({ params }: StockValuePageProps) {
  const { workspaceSlug } = await params;
  const session = await getCurrentSession();

  if (!session) {
    redirect("/sign-in");
  }

  const context = await getCurrentWorkspaceContextBySlug(workspaceSlug);

  if (!context) {
    notFound();
  }

  const canReadInventory = actorHasPermission(context, "inventory:read");
  let report: StockValueReport | null = null;
  let isDatabaseAvailable = true;

  if (canReadInventory) {
    try {
      report = await getStockValueReport({ workspaceId: context.workspace.id, includeParts: true });
    } catch {
      isDatabaseAvailable = false;
    }
  }

  return (
    <>
      {!canReadInventory ? (
        <p className="text-sm text-[var(--color-text-muted)]">{copy.noPermission}</p>
      ) : !isDatabaseAvailable || !report ? (
        <p className="rounded-md border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-900">
          {copy.requestFailed}
        </p>
      ) : (
        <StockValueView report={report} workspaceSlug={workspaceSlug} />
      )}
    </>
  );
}

function StockValueView({
  report,
  workspaceSlug
}: {
  report: StockValueReport;
  workspaceSlug: string;
}) {
  const money = (value: string) => `${value} ${report.currency}`;

  return (
    <div className="grid gap-8">
      <dl className="grid grid-cols-3 gap-4">
        <Summary label={copy.total} value={money(report.totalValue)} />
        <Summary label={copy.costedParts} value={String(report.partCount)} />
        <Summary label={copy.partsWithoutCostCount} value={String(new Set(report.partsWithoutCost.map((part) => part.partId)).size)} />
      </dl>

      {report.partCount === 0 ? (
        <p className="text-sm text-[var(--color-text-muted)]">{copy.noStock}</p>
      ) : (
        <>
          <GroupSection
            heading={copy.byCategory}
            groupLabel={copy.category}
            groups={report.categories.map((group) => ({
              key: group.categoryId ?? "none",
              label: group.categoryPath ?? copy.noCategory,
              value: group.value,
              partCount: group.partCount,
              parts: group.parts ?? []
            }))}
            money={money}
            workspaceSlug={workspaceSlug}
          />
          <GroupSection
            heading={copy.byLocation}
            groupLabel={copy.location}
            groups={report.locations.map((group) => ({
              key: group.locationId,
              label: group.locationPath,
              value: group.value,
              partCount: group.partCount,
              parts: group.parts ?? []
            }))}
            money={money}
            workspaceSlug={workspaceSlug}
          />
        </>
      )}

      {report.partsWithoutCost.length > 0 ? (
        <section>
          <h2 className="mb-1 text-base font-semibold text-[var(--color-text-primary)]">
            {copy.partsWithoutCost}
          </h2>
          <p className="mb-3 text-sm text-[var(--color-text-muted)]">{copy.partsWithoutCostIntro}</p>
          <table className="flush-table w-full border-collapse text-sm">
            <thead>
              <tr className="border-b border-[var(--color-border-strong)] text-left text-xs uppercase tracking-wide text-[var(--color-text-muted)]">
                <th className="py-1 pr-2">{copy.part}</th>
                <th className="py-1 pr-2">{copy.manufacturer}</th>
                <th className="py-1 pr-2">{copy.condition}</th>
                <th className="py-1 pr-2 text-right">{copy.quantity}</th>
              </tr>
            </thead>
            <tbody>
              {report.partsWithoutCost.map((part) => (
                <tr className="border-b border-[var(--color-border)]" key={`${part.partId}:${part.condition}`}>
                  <td className="py-2 pr-2">
                    <PartLink part={part} workspaceSlug={workspaceSlug} />
                  </td>
                  <td className="py-2 pr-2">{part.manufacturerName}</td>
                  <td className="py-2 pr-2">{STOCK_CONDITION_LABELS[part.condition]}</td>
                  <td className="py-2 pr-2 text-right">{part.quantity}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      ) : null}
    </div>
  );
}

function Summary({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-md border border-[var(--color-border)] px-4 py-3">
      <dt className="text-xs uppercase tracking-wide text-[var(--color-text-muted)]">{label}</dt>
      <dd className="mt-1 text-lg font-semibold text-[var(--color-text-primary)]">{value}</dd>
    </div>
  );
}

type GroupRow = {
  key: string;
  label: string;
  value: string;
  partCount: number;
  parts: StockValuePart[];
};

function GroupSection({
  heading,
  groupLabel,
  groups,
  money,
  workspaceSlug
}: {
  heading: string;
  groupLabel: string;
  groups: GroupRow[];
  money: (value: string) => string;
  workspaceSlug: string;
}) {
  return (
    <section>
      <h2 className="mb-2 text-base font-semibold text-[var(--color-text-primary)]">{heading}</h2>
      <div className="table-header-row flex border-b border-[var(--color-border-strong)] py-1 pr-2 text-xs uppercase tracking-wide">
        <span className="flex-1 pl-5">{groupLabel}</span>
        <span className="w-24 text-right">{copy.parts}</span>
        <span className="w-40 text-right">{copy.value}</span>
      </div>
      {groups.map((group) => (
        <details className="border-b border-[var(--color-border)]" key={group.key}>
          <summary className="flex cursor-pointer py-2 pr-2 text-sm">
            <span className="flex-1 text-[var(--color-text-primary)]">{group.label}</span>
            <span className="w-24 text-right">{group.partCount}</span>
            <span className="w-40 text-right font-medium">{money(group.value)}</span>
          </summary>
          <table className="flush-table mb-3 ml-5 w-[calc(100%-1.25rem)] border-collapse text-sm">
            <thead>
              <tr className="border-b border-[var(--color-border)] text-left text-xs uppercase tracking-wide text-[var(--color-text-muted)]">
                <th className="py-1 pr-2">{copy.part}</th>
                <th className="py-1 pr-2">{copy.manufacturer}</th>
                <th className="py-1 pr-2">{copy.condition}</th>
                <th className="py-1 pr-2 text-right">{copy.quantity}</th>
                <th className="py-1 pr-2 text-right">{copy.unitCost}</th>
                <th className="py-1 text-right">{copy.value}</th>
              </tr>
            </thead>
            <tbody>
              {group.parts.map((part) => (
                <tr key={`${part.partId}:${part.condition}`}>
                  <td className="py-1 pr-2">
                    <PartLink part={part} workspaceSlug={workspaceSlug} />
                  </td>
                  <td className="py-1 pr-2">{part.manufacturerName}</td>
                  <td className="py-1 pr-2">{STOCK_CONDITION_LABELS[part.condition]}</td>
                  <td className="py-1 pr-2 text-right">{part.quantity}</td>
                  <td className="py-1 pr-2 text-right">{money(part.unitCost)}</td>
                  <td className="py-1 text-right">{money(part.value)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </details>
      ))}
    </section>
  );
}

function PartLink({
  part,
  workspaceSlug
}: {
  part: { partId: string; catalogNumber: string };
  workspaceSlug: string;
}) {
  return (
    <Link
      className="font-medium text-[var(--color-text-primary)] hover:underline"
      href={`/w/${encodeURIComponent(workspaceSlug)}/parts?selectedPartId=${part.partId}&pinnedId=${part.partId}`}
    >
      {part.catalogNumber}
    </Link>
  );
}
