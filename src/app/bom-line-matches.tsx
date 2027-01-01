"use client";

import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { useState } from "react";

import { tableBarButtonClassName } from "@/app/detail-tab-content";
import { partHref } from "@/app/entity-links";
import { Tooltip } from "@/app/floating";
import { InnerListTable, useInnerListSettings, type InnerListColumn, type InnerListSettings } from "@/app/inner-list";
import { sortableNumber } from "@/app/inner-list-layout";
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
  settings,
  workspaceSlug
}: {
  /** The default values the parts are matched at; null for a line without parameters. */
  atDefaults: string | null;
  copy: BomLineMatchesCopy;
  line: Pick<BomLineItemSummary, "id" | "pinnedPart">;
  settings: InnerListSettings;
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
          settings={settings}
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

type Match = LineMatches["parts"][number];

/** `hasStock` is false for whoever may not read the stock: they get no column for it. */
function getMatchColumns(copy: BomLineMatchesCopy, workspaceSlug: string, hasStock: boolean): InnerListColumn<Match>[] {
  return [
    {
      id: "catalogNumber",
      label: copy.matchCatalogNumber,
      defaultWidth: 200,
      cellClassName: "font-mono",
      sortBy: (part) => part.catalogNumber,
      cell: (part) => (
        <a
          className="text-[var(--color-accent)] underline-offset-2 hover:underline"
          href={partHref(workspaceSlug, part.id)}
        >
          {part.catalogNumber}
        </a>
      )
    },
    {
      id: "available",
      label: copy.matchAvailable,
      align: "right",
      defaultWidth: 110,
      isAbsent: !hasStock,
      sortBy: (part) => (part.available ? sortableNumber(part.available.quantity) : null),
      cell: (part) => <AvailableQuantity available={part.available} />
    },
    {
      id: "manufacturer",
      label: copy.matchManufacturer,
      defaultWidth: 160,
      sortBy: (part) => part.manufacturerName,
      cell: (part) => part.manufacturerName ?? <EmptyCell />
    },
    {
      id: "description",
      label: copy.matchDescription,
      grows: true,
      defaultWidth: 220,
      sortBy: (part) => part.description,
      cell: (part) => <OneLineCell value={part.description} />
    }
  ];
}

/** The settings that the matches of all lines of a BOM share. */
export function useMatchListSettings(copy: BomLineMatchesCopy): InnerListSettings {
  return useInnerListSettings("bom-line-matches", getMatchColumns(copy, "", true));
}

export function MatchTable({
  copy,
  matches: { count, parts },
  settings,
  workspaceSlug,
  onShowMore
}: {
  copy: BomLineMatchesCopy;
  matches: LineMatches;
  settings: InnerListSettings;
  workspaceSlug: string;
  onShowMore: () => void;
}) {
  return (
    <>
      <InnerListTable
        columns={getMatchColumns(copy, workspaceSlug, parts.some((part) => part.available))}
        getRowKey={(part) => part.id}
        label={copy.lineMatches}
        rows={parts}
        settings={settings}
      />
      {count > parts.length ? (
        <button className={`${tableBarButtonClassName} justify-self-start`} type="button" onClick={onShowMore}>
          {copy.moreLineMatches.replace("{count}", String(count - parts.length))}
        </button>
      ) : null}
    </>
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
