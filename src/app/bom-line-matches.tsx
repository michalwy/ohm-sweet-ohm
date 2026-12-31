"use client";

import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { useState } from "react";

import { tableBarButtonClassName } from "@/app/detail-tab-content";
import { partHref } from "@/app/entity-links";
import { Tooltip } from "@/app/floating";
import { EmptyCell, OneLineCell } from "@/app/list-table-cell";
import { getLineMatchesAction } from "@/server/designs/bomActions";
import type { BomLineItemSummary } from "@/server/designs/bomLineItems";
import type { LineMatches } from "@/server/designs/lineMatches";

// The parts that match a line of the BOM tab, under the line (#873). They are read when the line is opened.

export type BomLineMatchesCopy = {
  lineMatches: string;
  showLineMatches: string;
  hideLineMatches: string;
  /** After the count, for a screen reader; `{designators}` is filled in. */
  lineMatchesOf: string;
  /** `{values}` is filled in: what the line's parameters stand for. */
  lineMatchesAtDefaults: string;
  noLineMatches: string;
  pinnedPartArchived: string;
  loadingLineMatches: string;
  lineMatchesError: string;
  /** `{count}` is filled in: how many parts are not listed yet. */
  moreLineMatches: string;
  matchCatalogNumber: string;
  matchAvailable: string;
  matchManufacturer: string;
  matchDescription: string;
};

/** How many parts are listed first, and how many each "Show more" adds. */
const FIRST_MATCHES = 10;
const MORE_MATCHES = 100;

/** How many parts match a line; it opens and closes the list of them. */
export function BomMatchesButton({
  controls,
  copy,
  count,
  designators,
  isOpen,
  onToggle
}: {
  /** The id of what it opens. */
  controls: string;
  copy: BomLineMatchesCopy;
  count: number;
  designators: string;
  isOpen: boolean;
  onToggle: () => void;
}) {
  return (
    <Tooltip label={isOpen ? copy.hideLineMatches : copy.showLineMatches}>
      <button
        aria-controls={isOpen ? controls : undefined}
        aria-expanded={isOpen}
        className={`inline-flex min-h-7 min-w-16 items-center justify-between gap-1.5 rounded border border-[var(--color-border-strong)] bg-[var(--color-bg-elevated)] px-2 text-sm tabular-nums transition hover:border-[var(--color-border-hover)] hover:bg-[var(--color-bg-hover)] ${
          count === 0 ? "font-semibold text-[var(--color-error)]" : "text-[var(--color-text-secondary)]"
        }`}
        type="button"
        onClick={onToggle}
      >
        <span>
          {count}
          <span className="sr-only"> {copy.lineMatchesOf.replace("{designators}", () => designators)}</span>
        </span>
        <svg
          aria-hidden="true"
          className={`h-4 w-4 shrink-0 text-[var(--color-text-muted)] transition ${isOpen ? "rotate-180" : ""}`}
          fill="none"
          viewBox="0 0 20 20"
        >
          <path d="m6 8 4 4 4-4" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" strokeWidth="1.5" />
        </svg>
      </button>
    </Tooltip>
  );
}

/** Reads the parts that match a line and lists them. Mounted only while the line is open. */
export function BomLineMatches({
  atDefaults,
  copy,
  line,
  workspaceSlug
}: {
  /** The default values the parts are matched at; null for a line without parameters. */
  atDefaults: string | null;
  copy: BomLineMatchesCopy;
  line: Pick<BomLineItemSummary, "id" | "pinnedPart">;
  workspaceSlug: string;
}) {
  const [limit, setLimit] = useState(FIRST_MATCHES);
  // Under the key of the lines, so that whatever has them read again has these read again too.
  const { data, isError } = useQuery({
    queryKey: ["bom-line-items", workspaceSlug, "matches", line.id, limit],
    queryFn: async () => {
      const result = await getLineMatchesAction({ workspaceSlug, lineItemId: line.id, limit });
      if (!result.ok) throw new Error(result.error);
      return result.data;
    },
    placeholderData: keepPreviousData
  });

  return (
    <section aria-label={copy.lineMatches} className="grid gap-2">
      {atDefaults ? (
        <p className="text-xs text-[var(--color-text-muted)]">
          {copy.lineMatchesAtDefaults.replace("{values}", () => atDefaults)}
        </p>
      ) : null}
      {data && !isError && data.count > 0 ? (
        <MatchTable
          copy={copy}
          matches={data}
          workspaceSlug={workspaceSlug}
          onShowMore={() => setLimit(data.parts.length + MORE_MATCHES)}
        />
      ) : (
        <p className="text-sm text-[var(--color-text-secondary)]">
          {isError
            ? copy.lineMatchesError
            : !data
              ? copy.loadingLineMatches
              : line.pinnedPart?.isArchived
                ? copy.pinnedPartArchived
                : copy.noLineMatches}
        </p>
      )}
    </section>
  );
}

const headClassName = "whitespace-nowrap px-3 py-1.5 text-left font-medium";

export function MatchTable({
  copy,
  matches: { count, parts },
  workspaceSlug,
  onShowMore
}: {
  copy: BomLineMatchesCopy;
  matches: LineMatches;
  workspaceSlug: string;
  onShowMore: () => void;
}) {
  // Whoever may not read the stock gets no column for it.
  const hasStock = parts.some((part) => part.available);

  return (
    <div className="overflow-hidden rounded border border-[var(--color-border)] bg-[var(--color-bg-elevated)]">
      <table className="w-full border-collapse text-sm">
        <thead data-plain-header className="text-xs text-[var(--color-text-muted)]">
          <tr className="border-b border-[var(--color-border)]">
            <th className={headClassName}>{copy.matchCatalogNumber}</th>
            {hasStock ? <th className={`${headClassName} text-right`}>{copy.matchAvailable}</th> : null}
            <th className={headClassName}>{copy.matchManufacturer}</th>
            <th className={`${headClassName} w-full`}>{copy.matchDescription}</th>
          </tr>
        </thead>
        <tbody>
          {parts.map((part) => (
            <tr key={part.id} className="border-b border-[var(--color-border)] last:border-b-0">
              <td className="whitespace-nowrap px-3 py-1.5 font-mono">
                <a
                  className="text-[var(--color-accent)] underline-offset-2 hover:underline"
                  href={partHref(workspaceSlug, part.id)}
                >
                  {part.catalogNumber}
                </a>
              </td>
              {hasStock ? (
                <td className="whitespace-nowrap px-3 py-1.5 text-right tabular-nums">
                  <AvailableQuantity available={part.available} />
                </td>
              ) : null}
              <td className="whitespace-nowrap px-3 py-1.5 text-[var(--color-text-secondary)]">{part.manufacturerName}</td>
              {/* As wide as what is left, so that a long description does not push the others together. */}
              <td className="w-full max-w-0 px-3 py-1.5">
                <OneLineCell value={part.description} />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      {count > parts.length ? (
        <div className="border-t border-[var(--color-border)] px-3 py-2">
          <button className={tableBarButtonClassName} type="button" onClick={onShowMore}>
            {copy.moreLineMatches.replace("{count}", String(count - parts.length))}
          </button>
        </div>
      ) : null}
    </div>
  );
}

function AvailableQuantity({ available }: { available: LineMatches["parts"][number]["available"] }) {
  if (!available) return <EmptyCell />;
  const isNone = !(Number(available.quantity) > 0);
  return (
    <span className={isNone ? "text-[var(--color-text-placeholder)]" : "font-medium text-[var(--color-text-primary)]"}>
      {available.quantity} {available.unitSymbol}
    </span>
  );
}
