"use client";

import { Fragment, useEffect, useRef, useState, type ReactNode } from "react";
import { useQuery, type UseQueryResult } from "@tanstack/react-query";

import { analyzeShortageAction } from "@/server/designs/bomActions";
import type {
  ShortageAnalysis,
  LineShortage,
  LineShortageMatcherFilter,
  ProcurementItem,
  ShortageHolder
} from "@/server/designs/shortageAnalysis";
import {
  DialogBody,
  DialogFooter,
  DialogSecondaryButton,
  DialogShell,
  closeDialog,
  largeDialogHeightClassName,
  largeDialogWidthClassName,
  openDialog
} from "@/app/dialog-shell";
import { Tooltip } from "@/app/floating";
import { EmptyCell } from "@/app/list-table-cell";
import { DetailedRefusal, describeRefusal } from "@/app/parameter-problems";
import { describeRefusedValues, ParameterValueBar } from "@/app/parameter-value-fields";
import { ShortageToShoppingListDialog } from "@/app/shortage-to-sl-dialog";
import { MATCHER_OPERATOR_SYMBOLS } from "@/lib/bomMatcherOperators";
import { readTypedValues, type TypedParameterValues } from "@/lib/designParameterValues";
import type { DesignParameterSummary } from "@/server/designs/designParameters";

const BOM_OP_TO_FILTER_OP: Record<LineShortageMatcherFilter["operator"], string> = {
  EQ: "eq",
  NEQ: "neq",
  LT: "lt",
  LTE: "lte",
  GT: "gt",
  GTE: "gte"
};

function buildPartsListUrl(workspaceSlug: string, line: LineShortage): string {
  const base = `/w/${encodeURIComponent(workspaceSlug)}/parts`;

  if (line.pinnedPartId) {
    return `${base}?selectedPartId=${encodeURIComponent(line.pinnedPartId)}&pinnedId=${encodeURIComponent(line.pinnedPartId)}`;
  }

  const params = new URLSearchParams();

  if (line.categoryId) {
    params.set("categoryId", line.categoryId);
  }

  for (const matcher of line.matchers) {
    const key = `attr_${matcher.attributeId}`;
    const op = BOM_OP_TO_FILTER_OP[matcher.operator];

    switch (matcher.type) {
      case "TEXT":
        // TEXT filter is contains-only; EQ approximated, NEQ cannot be expressed.
        if (matcher.operator === "EQ" && matcher.displayValue) {
          params.set(key, matcher.displayValue);
        }
        break;
      case "NUMBER":
        if (matcher.numberValue !== null) {
          params.set(key, `${op}:${matcher.numberValue}`);
        }
        break;
      case "QUANTITY":
        // displayValue is the human-readable string (e.g. "10kΩ") that parseQuantityValue accepts.
        if (matcher.displayValue !== null) {
          params.set(key, `${op}:${matcher.displayValue}`);
        }
        break;
      case "BOOLEAN":
        if (matcher.booleanValue !== null) {
          // NEQ: flip the value since the filter system has no negation operator.
          const val = matcher.operator === "NEQ" ? !matcher.booleanValue : matcher.booleanValue;
          params.set(key, String(val));
        }
        break;
      case "CHOICE":
        // EQ only; NEQ cannot be expressed in the current choice filter.
        if (matcher.operator === "EQ" && matcher.choiceOptionId !== null) {
          params.set(key, matcher.choiceOptionId);
        }
        break;
    }
  }

  const qs = params.toString();
  return qs ? `${base}?${qs}` : base;
}

export type ShortagePanelCopy = {
  targetQuantity: string;
  selectRevision: string;
  loading: string;
  error: string;
  allInStock: string;
  allInStockViaProduction: string;
  lineShortagesHeading: string;
  /** Beside the heading: how many of the lines on-hand stock does not cover. */
  linesShort: string;
  designators: string;
  /** What a line asks for: its pinned part, or its category and conditions. */
  part: string;
  required: string;
  available: string;
  incoming: string;
  gap: string;
  gapAfterIncoming: string;
  noMatches: string;
  pinnedPartArchived: string;
  procurementHeading: string;
  catalogNumber: string;
  manufacturer: string;
  shortageQty: string;
  /** Under a part listed more than once (#750): which parts can stand in for this row's quantity. */
  substitutes: string;
  noSubstitutes: string;
  moreSubstitutes: string;
  cyclesHeading: string;
  viaSubDesign: string;
  createSubBuild: string;
  createShoppingListFromShortage: string;
  viewMatchingParts: string;
  /** Lead-in for the other builds holding a line's parts (#420). */
  heldByOtherBuilds: string;
  /** A holding build: "{design} rev {revision}". */
  holderBuild: string;
  holderAllocating: string;
  holderReserved: string;
  // Compact status + modal
  statusSelectDesign: string;
  statusFulfillable: string;
  statusInProduction: string;
  statusShortage: string;
  statusPending: string;
  openAnalysis: string;
  modalTitle: string;
  close: string;
};

export const DEFAULT_SHORTAGE_COPY: ShortagePanelCopy = {
  targetQuantity: "Target quantity",
  selectRevision: "Select a revision to analyze shortages.",
  loading: "Analyzing…",
  error: "Failed to analyze shortages.",
  allInStock: "All components can be fulfilled from available stock.",
  allInStockViaProduction: "All components can be fulfilled once incoming stock (on order or from another build) arrives, but not from stock on hand yet.",
  lineShortagesHeading: "Line shortages",
  linesShort: "{short} of {total} short now",
  designators: "Designators",
  part: "Part",
  required: "Required",
  available: "Available",
  incoming: "Incoming",
  gap: "Short now",
  gapAfterIncoming: "Short after delivery",
  noMatches: "No matching part",
  pinnedPartArchived: "Pinned part is archived",
  procurementHeading: "To acquire",
  catalogNumber: "Catalog #",
  manufacturer: "Manufacturer",
  shortageQty: "Shortage",
  substitutes: "Substitutes: {parts}",
  noSubstitutes: "No substitute fits",
  moreSubstitutes: "{parts} and {count} more",
  cyclesHeading: "Design cycles detected",
  viewMatchingParts: "View matching parts",
  heldByOtherBuilds: "Held by other builds:",
  holderBuild: "{design} rev {revision}",
  holderAllocating: "{quantity} allocated",
  holderReserved: "{quantity} reserved",
  viaSubDesign: "via",
  createSubBuild: "Create build",
  createShoppingListFromShortage: "Create shopping list",
  statusSelectDesign: "Select a design and revision to check stock.",
  statusFulfillable: "This build can be made from available stock.",
  statusInProduction: "This build relies on incoming stock (on order or from another build).",
  statusShortage: "This build cannot be fully made from available stock.",
  statusPending: "Checking stock…",
  openAnalysis: "Shortage analysis",
  modalTitle: "Shortage analysis",
  close: "Close"
};

function formatQty(value: number): string {
  return Number.isInteger(value) ? String(value) : value.toFixed(2).replace(/\.?0+$/, "");
}

function formatHolder(copy: ShortagePanelCopy, holder: ShortageHolder): string {
  const build = copy.holderBuild
    .replace("{design}", holder.designName)
    .replace("{revision}", String(holder.revisionNumber));
  const held = (holder.state === "ALLOCATING" ? copy.holderAllocating : copy.holderReserved).replace(
    "{quantity}",
    formatQty(holder.heldQty)
  );
  return `${build} (${held})`;
}

const SUBSTITUTES_NAMED = 3;

/** The parts that can stand in for a "To acquire" row, the first few by name. */
function formatSubstitutes(copy: ShortagePanelCopy, item: ProcurementItem): string {
  const names = item.candidates
    .filter((candidate) => candidate.partId !== item.partId)
    .map((candidate) => candidate.catalogNumber);
  if (names.length === 0) return copy.noSubstitutes;
  const named = names.slice(0, SUBSTITUTES_NAMED).join(", ");
  const rest = names.length - SUBSTITUTES_NAMED;
  return copy.substitutes.replace("{parts}", () =>
    rest > 0
      ? copy.moreSubstitutes.replace("{count}", String(rest)).replace("{parts}", () => named)
      : named
  );
}

/**
 * A revision is fully fulfillable when nothing is short after delivery, unmatched, missing, or
 * cyclic; `requiresIncoming` then says whether it waits for incoming stock.
 */
export function isFulfillable(data: ShortageAnalysis): boolean {
  return (
    !data.lines.some((line) => line.gapAfterIncomingQty > 0 || line.matchCount === 0) &&
    data.procurement.length === 0 &&
    data.cycles.length === 0
  );
}

/** What an analysis is of. */
type ShortageSubject = {
  workspaceSlug: string;
  revisionId: string | null;
  targetQuantity: number;
  /** The existing build the analysis is for; its own allocations stay available to it (#420), and it has its values. */
  buildId?: string;
  /** The parameters of the design, for one that is not built yet, and what was typed for them (#828). */
  parameters?: DesignParameterSummary[];
  parameterValues?: TypedParameterValues;
};

export function useShortageAnalysis({
  workspaceSlug,
  revisionId,
  targetQuantity,
  buildId,
  parameters = [],
  parameterValues: typed = {}
}: ShortageSubject): UseQueryResult<ShortageAnalysis | null> {
  const { values: parameterValues, refused } = readTypedValues(parameters, typed);
  const enabled =
    Boolean(revisionId) &&
    Number.isInteger(targetQuantity) &&
    targetQuantity >= 1 &&
    Object.keys(refused).length === 0;

  return useQuery<ShortageAnalysis | null>({
    queryKey: ["shortage", workspaceSlug, revisionId, targetQuantity, buildId ?? null, parameterValues ?? null],
    queryFn: async () => {
      if (!revisionId) return null;
      const result = await analyzeShortageAction({ workspaceSlug, revisionId, targetQuantity, buildId, parameterValues });
      if (!result.ok) throw new DetailedRefusal(result.error, result.errorDetails);
      return result.data;
    },
    enabled
  });
}

// --- Result tables (shared by the inline design panel and the modal) ---

export type SubBuildPrefill = {
  designId: string;
  revisionId: string;
  targetQuantity: number;
  /** The values of the variant that is short, `SYMBOL=value` (#828). */
  parameterValues: string[];
};

/** What a line asks for, with the values the analysis is made with; empty when it asks for nothing. */
export function describeShortageLine(
  line: Pick<LineShortage, "categoryName" | "matchers" | "pinnedPartCatalogNumber">
): string {
  if (line.pinnedPartCatalogNumber) return line.pinnedPartCatalogNumber;
  return [
    ...(line.categoryName ? [line.categoryName] : []),
    ...line.matchers.map(
      (matcher) => `${matcher.attributeName} ${MATCHER_OPERATOR_SYMBOLS[matcher.operator]} ${matcher.displayValue ?? ""}`
    )
  ].join(" · ");
}

/** Whether a line is short also after delivery, waits for incoming stock only, or is covered from stock on hand. */
export function getShortageTone(
  line: Pick<LineShortage, "gapQty" | "gapAfterIncomingQty" | "matchCount">
): "short" | "waiting" | "covered" {
  if (line.gapAfterIncomingQty > 0 || line.matchCount === 0) return "short";
  return line.gapQty > 0 ? "waiting" : "covered";
}

/** The mark at the start of a row, by its tone. A shadow, so that it moves nothing. */
const ROW_MARK_CLASS = {
  short: "shadow-[inset_3px_0_0_var(--color-error)]",
  waiting: "shadow-[inset_3px_0_0_var(--color-warning)]",
  covered: ""
};

const badgeClassName = "whitespace-nowrap rounded px-1.5 py-0.5 text-xs";
const warningBadgeClassName = `${badgeClassName} bg-[var(--color-warning-soft)] text-[var(--color-warning)]`;

/** A quantity of a line. Zero is said quietly, what is missing loudly. */
function QuantityCell({ value, missing }: { value: number; missing?: "error" | "warning" }) {
  const toneClassName =
    value <= 0
      ? "text-[var(--color-text-placeholder)]"
      : missing === "error"
        ? "font-semibold text-[var(--color-error)]"
        : missing === "warning"
          ? "font-semibold text-[var(--color-warning)]"
          : "text-[var(--color-text-primary)]";
  return <td className={`px-3 py-2 text-right tabular-nums ${toneClassName}`}>{formatQty(value)}</td>;
}

function ShortageLineRow({
  copy,
  line,
  workspaceSlug,
  onCreateSubBuild
}: {
  copy: ShortagePanelCopy;
  line: LineShortage;
  workspaceSlug: string;
  onCreateSubBuild?: (prefill: SubBuildPrefill) => void;
}) {
  const tone = getShortageTone(line);
  const unmatched = line.matchCount === 0;
  const hasPartsLink = Boolean(line.pinnedPartId ?? line.categoryId) || line.matchers.length > 0;
  const { sourcingDesignId, sourcingDesignName, sourcingLatestRevisionId } = line;
  const flag = line.pinnedPartArchived ? copy.pinnedPartArchived : unmatched ? copy.noMatches : null;
  const source = !unmatched && sourcingDesignName;

  return (
    <tr className="group border-b border-[var(--color-border)] align-top">
      <td className={`px-3 py-2 font-mono text-[var(--color-text-primary)] ${ROW_MARK_CLASS[tone]}`}>
        <div className="w-max max-w-48 [overflow-wrap:anywhere]">
          {/* A line breaks after a comma, never inside a range. */}
          {line.designators.split(/(?<=,)/).map((range, index) => (
            <Fragment key={index}>
              <wbr />
              <span className="inline-block">{range.trim()}</span>
            </Fragment>
          ))}
        </div>
      </td>
      <td className="min-w-48 px-3 py-2 text-[var(--color-text-secondary)]">
        <div className="flex items-center gap-1">
          <span className={`min-w-0 [overflow-wrap:anywhere] ${line.pinnedPartCatalogNumber ? "font-mono" : ""}`}>
            {describeShortageLine(line) || <EmptyCell />}
          </span>
          {hasPartsLink && (
            <Tooltip label={copy.viewMatchingParts}>
              <a
                href={buildPartsListUrl(workspaceSlug, line)}
                aria-label={copy.viewMatchingParts}
                className="opacity-0 group-hover:opacity-100 transition-opacity text-[var(--color-text-muted)] hover:text-[var(--color-accent)] focus:opacity-100 focus:outline-none"
              >
                <svg
                  aria-hidden="true"
                  className="h-3.5 w-3.5"
                  viewBox="0 0 20 20"
                  fill="currentColor"
                  xmlns="http://www.w3.org/2000/svg"
                >
                  <path d="M11 3a1 1 0 1 0 0 2h2.586l-6.293 6.293a1 1 0 1 0 1.414 1.414L15 6.414V9a1 1 0 1 0 2 0V4a1 1 0 0 0-1-1h-5Z" />
                  <path d="M5 5a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h8a2 2 0 0 0 2-2v-3a1 1 0 1 0-2 0v3H5V7h3a1 1 0 0 0 0-2H5Z" />
                </svg>
              </a>
            </Tooltip>
          )}
        </div>
        {(flag || source) && (
          <div className="mt-1 flex flex-wrap items-center gap-1.5">
            {flag && <span className={warningBadgeClassName}>{flag}</span>}
            {source && (
              <span className={`${badgeClassName} bg-[var(--color-accent-soft)] text-[var(--color-accent)]`}>
                {[copy.viaSubDesign, sourcingDesignName, ...line.sourcingParameterValues].join(" ")}
              </span>
            )}
            {source && onCreateSubBuild && sourcingDesignId && sourcingLatestRevisionId && line.gapAfterIncomingQty > 0 && (
              <button
                type="button"
                className="whitespace-nowrap rounded border border-[var(--color-accent)] px-1.5 py-0.5 text-xs text-[var(--color-accent)] hover:bg-[var(--color-accent-soft)]"
                onClick={() =>
                  onCreateSubBuild({
                    designId: sourcingDesignId,
                    revisionId: sourcingLatestRevisionId,
                    targetQuantity: line.gapAfterIncomingQty,
                    parameterValues: line.sourcingParameterValues
                  })
                }
              >
                {copy.createSubBuild}
              </button>
            )}
          </div>
        )}
        {line.heldByOtherBuilds.length > 0 && (
          <p className="mt-1 text-xs text-[var(--color-text-muted)]">
            {copy.heldByOtherBuilds} {line.heldByOtherBuilds.map((holder) => formatHolder(copy, holder)).join(", ")}
          </p>
        )}
      </td>
      <QuantityCell value={line.requiredQty} />
      <QuantityCell value={line.availableQty} />
      <QuantityCell value={line.incomingQty} />
      <QuantityCell value={line.gapQty} missing={tone === "short" ? "error" : "warning"} />
      <QuantityCell value={line.gapAfterIncomingQty} missing="error" />
    </tr>
  );
}

export function ShortageResults({
  data,
  copy,
  workspaceSlug,
  canWriteShoppingLists,
  onToast,
  onCreateSubBuild
}: {
  data: ShortageAnalysis;
  copy: ShortagePanelCopy;
  workspaceSlug: string;
  canWriteShoppingLists: boolean;
  onToast: (msg: string) => void;
  onCreateSubBuild?: (prefill: SubBuildPrefill) => void;
}) {
  const [createSlDialogOpen, setCreateSlDialogOpen] = useState(false);

  return (
    <div className="grid gap-4">
      {data.cycles.length > 0 && (
        <div className="rounded-md border border-[var(--color-warning)] bg-[var(--color-warning-soft)] px-3 py-2 text-sm text-[var(--color-warning)]">
          <p className="font-semibold">{copy.cyclesHeading}</p>
          <ul className="mt-1 list-disc pl-5">
            {data.cycles.map((cycle, index) => (
              <li key={index} className="font-mono text-xs">
                {cycle.path.join(" → ")}
              </li>
            ))}
          </ul>
        </div>
      )}

      {/* Side by side where both fit, so that a wide window shows what to buy without scrolling (#863). */}
      <div className="@container">
        <div
          className={`grid items-start gap-6 ${
            data.procurement.length > 0 ? "@min-[92rem]:grid-cols-[minmax(0,1fr)_34rem]" : ""
          }`}
        >
          <div className="grid gap-1.5">
            <div className="flex items-center justify-between gap-3 @min-[92rem]:min-h-9">
              <p className="text-xs font-semibold uppercase tracking-wide text-[var(--color-text-muted)]">
                {copy.lineShortagesHeading}
              </p>
              <p className="text-xs text-[var(--color-text-muted)]">
                {copy.linesShort
                  .replace("{short}", String(data.lines.filter((line) => getShortageTone(line) !== "covered").length))
                  .replace("{total}", String(data.lines.length))}
              </p>
            </div>
            <table className="w-full border-collapse text-sm">
              <thead>
                <tr className="border-b border-[var(--color-border)] align-bottom text-xs font-semibold uppercase tracking-wide text-[var(--color-text-muted)]">
                  <th className="px-3 py-2 text-left">{copy.designators}</th>
                  <th className="w-full px-3 py-2 text-left">{copy.part}</th>
                  <th className="px-3 py-2 text-right">{copy.required}</th>
                  <th className="px-3 py-2 text-right">{copy.available}</th>
                  <th className="px-3 py-2 text-right">{copy.incoming}</th>
                  <th className="min-w-24 px-3 py-2 text-right">{copy.gap}</th>
                  <th className="min-w-32 px-3 py-2 text-right">{copy.gapAfterIncoming}</th>
                </tr>
              </thead>
              <tbody>
                {data.lines.map((line) => (
                  <ShortageLineRow
                    key={line.lineItemId}
                    copy={copy}
                    line={line}
                    workspaceSlug={workspaceSlug}
                    onCreateSubBuild={onCreateSubBuild}
                  />
                ))}
              </tbody>
            </table>
          </div>

          {data.procurement.length > 0 && (
            <div className="grid gap-1.5">
              <div className="flex items-center justify-between gap-3 @min-[92rem]:min-h-9">
                <p className="text-xs font-semibold uppercase tracking-wide text-[var(--color-text-muted)]">
                  {copy.procurementHeading}
                </p>
                {canWriteShoppingLists && (
                  <DialogSecondaryButton type="button" onClick={() => setCreateSlDialogOpen(true)}>
                    {copy.createShoppingListFromShortage}
                  </DialogSecondaryButton>
                )}
              </div>
              <table className="w-full border-collapse text-sm">
                <thead>
                  <tr className="border-b border-[var(--color-border)] text-xs font-semibold uppercase tracking-wide text-[var(--color-text-muted)]">
                    <th className="px-3 py-2 text-left">{copy.catalogNumber}</th>
                    <th className="px-3 py-2 text-left">{copy.manufacturer}</th>
                    <th className="px-3 py-2 text-right">{copy.shortageQty}</th>
                  </tr>
                </thead>
                <tbody>
                  {data.procurement.map((item) => (
                    <tr key={item.id} className="border-b border-[var(--color-border)]">
                      <td className="px-3 py-2 font-mono text-[var(--color-text-primary)]">
                        {item.catalogNumber}
                        {data.procurement.some((other) => other.partId === item.partId && other.id !== item.id) && (
                          <p className="mt-0.5 font-sans text-xs text-[var(--color-text-muted)]">
                            {formatSubstitutes(copy, item)}
                          </p>
                        )}
                      </td>
                      <td className="px-3 py-2 text-[var(--color-text-secondary)]">
                        {item.manufacturerName}
                      </td>
                      <td className="px-3 py-2 text-right font-semibold tabular-nums text-[var(--color-error)]">
                        {formatQty(item.shortageQty)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </div>

      {canWriteShoppingLists && (
        <ShortageToShoppingListDialog
          open={createSlDialogOpen}
          onClose={() => setCreateSlDialogOpen(false)}
          workspaceSlug={workspaceSlug}
          procurement={data.procurement}
          onSuccess={onToast}
        />
      )}
    </div>
  );
}

function ShortageBody({
  query,
  refusedValues,
  revisionId,
  copy,
  workspaceSlug,
  canWriteShoppingLists,
  onToast,
  onCreateSubBuild
}: {
  query: UseQueryResult<ShortageAnalysis | null>;
  /** Why there is nothing to analyze with the values typed. */
  refusedValues: string | null;
  revisionId: string | null;
  copy: ShortagePanelCopy;
  workspaceSlug: string;
  canWriteShoppingLists: boolean;
  onToast: (msg: string) => void;
  onCreateSubBuild?: (prefill: SubBuildPrefill) => void;
}) {
  const { data, isFetching, isError, error } = query;
  if (!revisionId) {
    return <p className="text-sm text-[var(--color-text-muted)]">{copy.selectRevision}</p>;
  }
  if (refusedValues || isError) {
    return <p className="text-sm text-[var(--color-error)]">{refusedValues ?? describeRefusal(error) ?? copy.error}</p>;
  }
  if (isFetching && !data) {
    return <p className="text-sm text-[var(--color-text-muted)]">{copy.loading}</p>;
  }
  if (!data) return null;
  if (isFulfillable(data) && !data.requiresIncoming) {
    return <p className="text-sm text-[var(--color-success)]">{copy.allInStock}</p>;
  }
  // Covered only once incoming stock arrives: say so, and still show which lines are short now.
  return (
    <div className="grid gap-3">
      {isFulfillable(data) && (
        <p className="text-sm text-[var(--color-warning)]">{copy.allInStockViaProduction}</p>
      )}
      <ShortageResults
        data={data}
        copy={copy}
        workspaceSlug={workspaceSlug}
        canWriteShoppingLists={canWriteShoppingLists}
        onToast={onToast}
        onCreateSubBuild={onCreateSubBuild}
      />
    </div>
  );
}

// --- Inline panel (Design revision details) ---

type ShortagePanelProps = Omit<ShortageSubject, "buildId"> & {
  /** Names the revision analyzed, beside the target quantity, and changes it. */
  revisionSelect?: ReactNode;
  onTargetQuantityChange?: (value: number) => void;
  onParameterValuesChange: (typed: Record<string, string>) => void;
  canWriteShoppingLists: boolean;
  onToast: (msg: string) => void;
  copy?: ShortagePanelCopy;
};

export function ShortagePanel({
  workspaceSlug,
  revisionSelect,
  revisionId,
  targetQuantity,
  parameters = [],
  parameterValues = {},
  onTargetQuantityChange,
  onParameterValuesChange,
  canWriteShoppingLists,
  onToast,
  copy = DEFAULT_SHORTAGE_COPY
}: ShortagePanelProps) {
  const query = useShortageAnalysis({ workspaceSlug, revisionId, targetQuantity, parameters, parameterValues });

  return (
    <section className="grid gap-4">
      <div className="flex flex-wrap items-center gap-x-6 gap-y-2">
        {revisionSelect}
        {onTargetQuantityChange && (
          <label className="flex items-center gap-2 text-sm font-medium text-[var(--color-text-secondary)]">
            {copy.targetQuantity}
            <input
              className="min-h-8 w-20 rounded-md border border-[var(--color-border-strong)] bg-[var(--color-bg)] px-2 py-1 text-right text-sm"
              type="number"
              min={1}
              step={1}
              value={targetQuantity}
              onChange={(event) => {
                const next = Number.parseInt(event.target.value, 10);
                onTargetQuantityChange(Number.isNaN(next) ? 1 : Math.max(1, next));
              }}
            />
          </label>
        )}
        <ParameterValueBar
          idPrefix="shortage"
          parameters={parameters}
          typed={parameterValues}
          onChange={onParameterValuesChange}
        />
      </div>
      <ShortageBody
        query={query}
        refusedValues={describeRefusedValues(parameters, parameterValues)}
        revisionId={revisionId}
        copy={copy}
        workspaceSlug={workspaceSlug}
        canWriteShoppingLists={canWriteShoppingLists}
        onToast={onToast}
      />
    </section>
  );
}

// --- Compact status row (build create dialog) ---

type ShortageStatusProps = ShortageSubject & {
  onOpen: () => void;
  copy?: ShortagePanelCopy;
};

export function ShortageStatus({ onOpen, copy = DEFAULT_SHORTAGE_COPY, ...subject }: ShortageStatusProps) {
  const { revisionId, parameters = [], parameterValues = {} } = subject;
  const { data, isFetching, isError, error } = useShortageAnalysis(subject);
  const refusedValues = describeRefusedValues(parameters, parameterValues);

  let text = copy.statusSelectDesign;
  let toneClass = "text-[var(--color-text-muted)]";
  let dotClass = "bg-[var(--color-text-muted)]";

  if (revisionId) {
    if (refusedValues || isError) {
      text = refusedValues ?? describeRefusal(error) ?? copy.error;
      toneClass = "text-[var(--color-error)]";
      dotClass = "bg-[var(--color-error)]";
    } else if (!data || isFetching) {
      text = copy.statusPending;
    } else if (isFulfillable(data)) {
      if (data.requiresIncoming) {
        text = copy.statusInProduction;
        toneClass = "text-[var(--color-warning)]";
        dotClass = "bg-[var(--color-warning)]";
      } else {
        text = copy.statusFulfillable;
        toneClass = "text-[var(--color-success)]";
        dotClass = "bg-[var(--color-success)]";
      }
    } else {
      text = copy.statusShortage;
      toneClass = "text-[var(--color-error)]";
      dotClass = "bg-[var(--color-error)]";
    }
  }

  const hasShortage =
    Boolean(revisionId) && data != null && !refusedValues && !isError && (!isFulfillable(data) || data.requiresIncoming);

  return (
    <div className="flex h-9 items-center gap-3">
      <span className={`flex min-w-0 items-center gap-2 text-sm ${toneClass}`}>
        <span className={`h-2 w-2 shrink-0 rounded-full ${dotClass}`} aria-hidden="true" />
        <span className="truncate">{text}</span>
      </span>
      {hasShortage && (
        <button
          type="button"
          className="shrink-0 text-sm text-[var(--color-accent)] underline hover:no-underline"
          onClick={onOpen}
        >
          {copy.openAnalysis}
        </button>
      )}
    </div>
  );
}

// --- Full analysis modal ---

type ShortageAnalysisModalProps = ShortageSubject & {
  open: boolean;
  onClose: () => void;
  canWriteShoppingLists: boolean;
  onToast: (msg: string) => void;
  onCreateSubBuild?: (prefill: SubBuildPrefill) => void;
  copy?: ShortagePanelCopy;
};

export function ShortageAnalysisModal({
  open,
  onClose,
  canWriteShoppingLists,
  onToast,
  onCreateSubBuild,
  copy = DEFAULT_SHORTAGE_COPY,
  ...subject
}: ShortageAnalysisModalProps) {
  const { workspaceSlug, revisionId, parameters = [], parameterValues = {} } = subject;
  const dialogRef = useRef<HTMLDialogElement>(null);
  const query = useShortageAnalysis(subject);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (open && !dialog.open) openDialog(dialog);
    else if (!open && dialog.open) closeDialog(dialog);
  }, [open]);

  if (!open) return null;

  return (
    <DialogShell
      ref={dialogRef}
      closeLabel={copy.close}
      title={copy.modalTitle}
      titleId="shortage-analysis-dialog-title"
      widthClassName={largeDialogWidthClassName}
      heightClassName={largeDialogHeightClassName}
      onClose={onClose}
      onCloseClick={onClose}
    >
      <DialogBody className="grow">
        <ShortageBody
          query={query}
          refusedValues={describeRefusedValues(parameters, parameterValues)}
          revisionId={revisionId}
          copy={copy}
          workspaceSlug={workspaceSlug}
          canWriteShoppingLists={canWriteShoppingLists}
          onToast={onToast}
          onCreateSubBuild={onCreateSubBuild}
        />
      </DialogBody>
      <DialogFooter>
        <DialogSecondaryButton type="button" onClick={onClose}>
          {copy.close}
        </DialogSecondaryButton>
      </DialogFooter>
    </DialogShell>
  );
}
