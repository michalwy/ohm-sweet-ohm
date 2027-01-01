"use client";

import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { useState } from "react";

import { BooleanIndicator } from "@/app/boolean-indicator";
import { DateDisplay } from "@/app/date-display";
import { tableBarButtonClassName } from "@/app/detail-tab-content";
import { partHref } from "@/app/entity-links";
import { Tooltip } from "@/app/floating";
import { InnerListTable, useInnerListSettings, type InnerListColumn, type InnerListSettings } from "@/app/inner-list";
import { EmptyCell, OneLineCell } from "@/app/list-table-cell";
import { PartLifecycleBadge, type PartLifecycleCopy } from "@/app/part-lifecycle-badge";
import {
  AssembledBadge,
  buildPartsListColumnDefs,
  nonZeroQuantity,
  PartCategoriesSummary,
  type PartsListCategoriesCopy,
  type PartsListColumnLabels
} from "@/app/parts-list-columns";
import { getLineMatchesAction } from "@/server/designs/bomActions";
import type { BomLineItemSummary } from "@/server/designs/bomLineItems";
import type { LineMatches } from "@/server/designs/lineMatches";
import type { AttributeColumn } from "@/server/parts/attributeMutations";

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
  /** The names that the parts list gives its columns. */
  matchColumns: PartsListColumnLabels & PartsListCategoriesCopy;
} & PartLifecycleCopy;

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
  attributes,
  copy,
  line,
  settings,
  workspaceSlug
}: {
  /** The default values the parts are matched at; null for a line without parameters. */
  atDefaults: string | null;
  attributes: AttributeColumn[];
  copy: BomLineMatchesCopy;
  line: Pick<BomLineItemSummary, "id" | "pinnedPart">;
  settings: InnerListSettings;
  workspaceSlug: string;
}) {
  const [limit, setLimit] = useState(FIRST_MATCHES);
  const [sorting] = settings.sorting;
  const sort = sorting ? { columnId: sorting.id, desc: sorting.desc } : null;
  // Under the key of the lines, so that whatever has them read again has these read again too.
  const { data, isError } = useQuery({
    queryKey: ["bom-line-items", workspaceSlug, "matches", line.id, limit, sort],
    queryFn: async () => {
      const result = await getLineMatchesAction({ workspaceSlug, lineItemId: line.id, limit, sort });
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
          attributes={attributes}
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

/** What is shown until somebody chooses, in this order; the other columns of the parts list follow, hidden. */
const FIRST_COLUMNS = [
  "catalogNumber",
  "availableQuantity",
  "onOrderQuantity",
  "plannedQuantity",
  "manufacturerName",
  "description"
];

/** The columns with a stock figure or a cost, each under the name that the figure has in the match too. */
const STOCK_COLUMNS: ReadonlySet<string> = new Set<keyof Match["stock"]>([
  "currentStock",
  "reservedQuantity",
  "allocatedQuantity",
  "plannedQuantity",
  "onOrderQuantity",
  "inProductionQuantity",
  "balanceQuantity",
  "avgNetCost",
  "avgGrossCost"
]);

/** What the person may see of the matches: for the rest they get no columns. */
type Shown = { available: boolean; stock: ReadonlySet<string>; details: boolean };

/** The columns of the parts list (#886), sorted as it sorts them: on the server, over all the parts that match. */
function getMatchColumns({
  attributes,
  copy,
  shown,
  workspaceSlug
}: {
  attributes: AttributeColumn[];
  copy: BomLineMatchesCopy;
  shown: Shown;
  workspaceSlug: string;
}): InnerListColumn<Match>[] {
  const definitions = buildPartsListColumnDefs({ copy: copy.matchColumns, workspaceAttributes: attributes });
  const inOrder = [
    ...FIRST_COLUMNS.flatMap((id) => definitions.find((definition) => definition.id === id) ?? []),
    ...definitions.filter(({ id }) => !FIRST_COLUMNS.includes(id))
  ];
  const isShown = (id: string) => {
    if (id === "availableQuantity") return shown.available;
    if (STOCK_COLUMNS.has(id)) return shown.stock.has(id);
    return id === "catalogNumber" || id === "manufacturerName" || id === "description" || shown.details;
  };

  return inOrder.map(({ id, label, align, defaultWidth, measuredQuantity, sortable }) => ({
    id,
    label,
    align,
    measuredQuantity,
    defaultVisible: FIRST_COLUMNS.includes(id),
    defaultWidth: id === "description" ? 220 : defaultWidth,
    grows: id === "description",
    isAbsent: !isShown(id),
    // Whoever may not read the parts has them in the list's own order.
    comesSorted: sortable && shown.details,
    cell: (part) => <MatchCell attributes={attributes} columnId={id} copy={copy} part={part} workspaceSlug={workspaceSlug} />
  }));
}

function MatchCell({
  attributes,
  columnId,
  copy,
  part,
  workspaceSlug
}: {
  attributes: AttributeColumn[];
  columnId: string;
  copy: BomLineMatchesCopy;
  part: Match;
  workspaceSlug: string;
}) {
  const { available, details, stock } = part;
  switch (columnId) {
    case "catalogNumber":
      return (
        <span className="inline-flex flex-wrap items-center gap-2">
          <a
            className="font-mono text-[var(--color-accent)] underline-offset-2 hover:underline"
            href={partHref(workspaceSlug, part.id)}
          >
            {part.catalogNumber}
          </a>
          <PartLifecycleBadge
            badgeLabels={copy.lifecycleBadgeLabels}
            labels={copy.lifecycleStatusLabels}
            status={details?.lifecycleStatus ?? null}
          />
        </span>
      );
    case "availableQuantity":
      return <AvailableQuantity available={available} />;
    case "manufacturerName":
      return part.manufacturerName;
    case "description":
      return <OneLineCell value={part.description} />;
    case "avgNetCost":
    case "avgGrossCost":
      return stock[columnId] ? <span className="font-mono">{stock[columnId]}</span> : <EmptyCell />;
    case "valueDisplayValue":
    case "defaultLocationName":
      return details?.[columnId] ?? <EmptyCell />;
    case "categories":
      return details ? <PartCategoriesSummary copy={copy.matchColumns} part={details} /> : <EmptyCell />;
    case "source":
      return details?.isAssembled ? <AssembledBadge /> : <EmptyCell />;
    case "createdAt":
      return details ? <DateDisplay value={details.createdAt} /> : <EmptyCell />;
  }

  if (STOCK_COLUMNS.has(columnId)) {
    const quantity = nonZeroQuantity(stock[columnId as keyof typeof stock] ?? null);
    return quantity ? `${quantity} ${part.unitSymbol}` : <EmptyCell />;
  }

  const attribute = attributes.find(({ id }) => columnId === `attribute:${id}`);
  const value = details?.attributeValues.find(({ attributeId }) => attributeId === attribute?.id)?.displayValue;
  if (!value) return <EmptyCell />;
  return attribute?.type === "BOOLEAN" ? <BooleanIndicator label={value} value={value === "Yes"} /> : value;
}

/** The settings that the matches of all lines of a BOM share. */
export function useMatchListSettings(copy: BomLineMatchesCopy, attributes: AttributeColumn[]): InnerListSettings {
  const shown = { available: true, stock: STOCK_COLUMNS, details: true };
  return useInnerListSettings("bom-line-matches", getMatchColumns({ attributes, copy, shown, workspaceSlug: "" }));
}

export function MatchTable({
  attributes,
  copy,
  matches: { count, parts },
  settings,
  workspaceSlug,
  onShowMore
}: {
  attributes: AttributeColumn[];
  copy: BomLineMatchesCopy;
  matches: LineMatches;
  settings: InnerListSettings;
  workspaceSlug: string;
  onShowMore: () => void;
}) {
  const shown = {
    available: parts.some((part) => part.available),
    stock: new Set(parts.flatMap((part) => Object.keys(part.stock))),
    details: parts.some((part) => part.details)
  };

  return (
    <>
      <InnerListTable
        columns={getMatchColumns({ attributes, copy, shown, workspaceSlug })}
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
