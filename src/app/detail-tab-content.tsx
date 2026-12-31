import type { ReactNode } from "react";

import { BUILD_STATE_BADGE_CLASS } from "@/app/build-state-badge";
import { DetailMessage, type DetailPanelTab } from "@/app/detail-panel";
import { BuildLink } from "@/app/entity-links";
import { EmptyCell } from "@/app/list-table-cell";
import { describeBuild } from "@/lib/designParameterValues";
import type { PartProductionBuildItem } from "@/server/builds/builds";

// What the tabs of more than one details panel are made of (#803). The panel itself is in
// `detail-panel.tsx`; the tabs of each list are in its own `*-detail-tabs.tsx`.

/** What a tab takes from a query. */
export type Loaded<Data> = { data: Data | undefined; isLoading: boolean; isError: boolean };

export const tableBarButtonClassName =
  "inline-flex min-h-8 items-center whitespace-nowrap rounded-md border border-[var(--color-border-strong)] bg-[var(--color-bg-elevated)] px-3 text-sm font-medium text-[var(--color-text-secondary)] transition hover:border-[var(--color-border-hover)] hover:bg-[var(--color-bg-hover)] disabled:cursor-not-allowed disabled:opacity-60";

/** A field in such a line, as high as the buttons beside it. */
export const tableBarFieldClassName =
  "h-8 w-full rounded-md border border-[var(--color-border-strong)] bg-[var(--color-bg-elevated)] px-3 text-sm text-[var(--color-text-primary)] outline-none transition hover:border-[var(--color-border-hover)] focus:border-[var(--color-border-hover)] focus:ring-2 focus:ring-[var(--color-ring)]";

/** The line over a tab's table: what the table shows on the left, the buttons that add to it on the right. */
export function DetailTableBar({
  actions,
  children,
  flush = false
}: {
  actions?: ReactNode;
  children?: ReactNode;
  /** The table under it reaches the panel's edges. */
  flush?: boolean;
}) {
  return (
    <div
      className={`flex flex-wrap items-center justify-between gap-x-4 gap-y-2 empty:hidden ${
        flush ? "border-b border-[var(--color-border)] px-4 py-2" : ""
      }`}
    >
      {children}
      {actions ? <div className="ml-auto flex items-center gap-2">{actions}</div> : null}
    </div>
  );
}

/** One fact about the record with its name, on a line of its own or beside others. */
export function DetailFact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <p className="text-sm text-[var(--color-text-secondary)]">
      <span className="font-semibold text-[var(--color-text-primary)]">{label}:</span> {children}
    </p>
  );
}

/** The record's fields, name over value, as many in a line as fit. Its children are `DetailField`s. */
export function DetailFields({ children }: { children: ReactNode }) {
  return <dl className="grid grid-cols-[repeat(auto-fill,minmax(13rem,1fr))] gap-x-6 gap-y-4 text-sm">{children}</dl>;
}

/** One field, also when it has no value: then it says so. `wide` gives a long text a line of its own. */
export function DetailField({ children, label, wide }: { children: ReactNode; label: string; wide?: boolean }) {
  return (
    <div className={`min-w-0 ${wide ? "col-span-full" : ""}`}>
      <dt className="text-xs text-[var(--color-text-muted)]">{label}</dt>
      <dd className="mt-0.5 break-words text-[var(--color-text-primary)]">{children || <EmptyCell />}</dd>
    </div>
  );
}

/** A tab that is one table: its number of rows, and what stands there while there is none to show. */
export function getRowsTab<Row>(
  copy: { loadingDetails: string; requestFailed: string },
  query: Loaded<Row[]>,
  emptyMessage: string,
  renderTable: (rows: Row[]) => ReactNode
): Pick<DetailPanelTab, "count" | "flush" | "content"> {
  const rows = query.isError ? undefined : query.data;

  if (rows && rows.length > 0) {
    return { count: rows.length, flush: true, content: renderTable(rows) };
  }

  return {
    count: rows?.length,
    content: (
      <DetailMessage>{query.isError ? copy.requestFailed : rows ? emptyMessage : copy.loadingDetails}</DetailMessage>
    )
  };
}

export type ProductionBuildsCopy = {
  productionBuildsColBuild: string;
  productionBuildsColQty: string;
  productionBuildsColState: string;
  buildStates: Record<string, string>;
};

/** The builds that are making a part, on the part and on its design. */
export function ProductionBuildsTable({
  copy,
  flush = false,
  rows
}: {
  copy: ProductionBuildsCopy;
  /** The table reaches the panel's edges. */
  flush?: boolean;
  rows: PartProductionBuildItem[];
}) {
  const cellClassName = flush ? "px-4 py-2" : "px-3 py-2";

  return (
    <table className="w-full text-left text-sm">
      <thead className="sticky top-0 bg-[var(--color-bg-subtle)] text-[var(--color-text-secondary)]">
        <tr>
          <th className={`${cellClassName} font-semibold`}>{copy.productionBuildsColBuild}</th>
          <th className={`${cellClassName} font-semibold`}>{copy.productionBuildsColState}</th>
          <th className={`${cellClassName} text-right font-semibold`}>{copy.productionBuildsColQty}</th>
        </tr>
      </thead>
      <tbody>
        {rows.map((entry) => (
          <tr key={entry.buildId} className="group border-t border-[var(--color-border)] first:border-t-0">
            <td className={`${cellClassName} align-middle`}>
              <BuildLink
                buildId={entry.buildId}
                label={describeBuild(entry)}
              />
            </td>
            <td className={`${cellClassName} align-middle`}>
              <span
                className={`inline-flex rounded-full px-2 py-0.5 text-xs font-medium ${BUILD_STATE_BADGE_CLASS[entry.state] ?? ""}`}
              >
                {copy.buildStates[entry.state] ?? entry.state}
              </span>
            </td>
            <td className={`${cellClassName} text-right align-middle tabular-nums text-[var(--color-text-primary)]`}>
              {entry.inProductionQty}
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}
