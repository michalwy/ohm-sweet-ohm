"use client";

import { DetailMessage, type DetailPanelTab } from "@/app/detail-panel";
import {
  DetailFact,
  DetailTableBar,
  getRowsTab,
  ProductionBuildsTable,
  tableBarButtonClassName,
  type Loaded,
  type ProductionBuildsCopy
} from "@/app/detail-tab-content";
import { Tooltip } from "@/app/floating";
import { EmptyCell } from "@/app/list-table-cell";
import { PartLifecycleBadge, type PartLifecycleCopy } from "@/app/part-lifecycle-badge";
import { ShortagePanel } from "@/app/shortage-panel";
import type { PartProductionBuildItem } from "@/server/builds/builds";
import type { BomLineItemSummary } from "@/server/designs/bomLineItems";
import type { DesignDetail, DesignRevisionSummary, DesignSummary } from "@/server/designs/designs";

// The tabs of the designs' details panel (#803). The page keeps the revision chosen, which the bill of
// materials and the shortage analysis share, and the dialogs.

export type DesignDetailTabsCopy = PartLifecycleCopy &
  ProductionBuildsCopy & {
    actions: string;
    addLineItem: string;
    addRevision: string;
    bomTab: string;
    buildsTab: string;
    deleteLineItem: string;
    description: string;
    edit: string;
    editNotes: string;
    lineItemDesignators: string;
    lineItemMatches: string;
    lineItemQuantity: string;
    lineItemSpec: string;
    loadingDetails: string;
    noLineItems: string;
    noProductionBuilds: string;
    noRevisions: string;
    outputPart: string;
    pinnedLabel: string;
    pinnedPartArchived: string;
    requestFailed: string;
    revisionHint: string;
    revisionNotes: string;
    revisionNumber: string;
    revisionsTab: string;
    shortageTab: string;
  };

export type DesignDetailTabsInput = {
  copy: DesignDetailTabsCopy;
  workspaceSlug: string;
  /** The design as the page has it, there before its revisions are. */
  design: DesignSummary;
  detail: Loaded<DesignDetail | null>;
  /** The revision the bill of materials and the shortage analysis are of. */
  revision: DesignRevisionSummary | null;
  onSelectRevision: (revisionId: string) => void;
  lineItems: Loaded<BomLineItemSummary[]>;
  productionBuilds: Loaded<PartProductionBuildItem[]>;
  canReadBuilds: boolean;
  canWrite: boolean;
  canWriteShoppingLists: boolean;
  shortageTargetQuantity: number;
  onShortageTargetQuantityChange: (quantity: number) => void;
  onAddRevision: () => void;
  onEditRevisionNotes: (revision: DesignRevisionSummary) => void;
  onAddLineItem: () => void;
  onEditLineItem: (lineItem: BomLineItemSummary) => void;
  onDeleteLineItem: (lineItem: BomLineItemSummary) => void;
  onToast: (message: string) => void;
};

/** The revision chosen in this design, or its latest while none is. */
export function getShownRevision<Revision extends { id: string; revisionNumber: number }>(
  revisions: Revision[],
  chosenId: string | null
): Revision | null {
  const chosen = revisions.find((revision) => revision.id === chosenId);
  if (chosen) return chosen;
  return revisions.reduce<Revision | null>(
    (latest, revision) => (latest && latest.revisionNumber > revision.revisionNumber ? latest : revision),
    null
  );
}

export function getDesignDetailTabs(input: DesignDetailTabsInput): DetailPanelTab[] {
  const { copy, detail } = input;
  const tabs: DetailPanelTab[] = [
    {
      id: "bom",
      label: copy.bomTab,
      count: input.revision && !input.lineItems.isError ? input.lineItems.data?.length : undefined,
      content: <DesignBomTab {...input} />
    },
    {
      id: "revisions",
      label: copy.revisionsTab,
      count: detail.isError ? undefined : detail.data?.revisions.length,
      content: <DesignRevisionsTab {...input} />
    }
  ];

  if (input.canReadBuilds) {
    tabs.push({
      id: "builds",
      label: copy.buildsTab,
      ...getRowsTab(copy, input.productionBuilds, copy.noProductionBuilds, (rows) => (
        <ProductionBuildsTable flush copy={copy} rows={rows} />
      ))
    });
  }

  tabs.push({ id: "shortage", label: copy.shortageTab, content: <DesignShortageTab {...input} /> });

  return tabs;
}

/** What a tab of one revision says while there is none to show, or null when there is. */
function getRevisionMessage({ copy, detail, revision }: DesignDetailTabsInput): string | null {
  if (detail.isError) return copy.requestFailed;
  if (!detail.data) return copy.loadingDetails;
  return revision ? null : copy.noRevisions;
}

/** Names the revision a tab is of, and changes it. */
function RevisionSelect({ copy, detail, revision, onSelectRevision }: DesignDetailTabsInput) {
  if (!detail.data || !revision) return null;

  return (
    <label className="flex min-w-0 items-center gap-2 text-sm font-medium text-[var(--color-text-secondary)]">
      {copy.revisionNumber}
      <select
        className="min-h-8 min-w-0 max-w-md rounded-md border border-[var(--color-border-strong)] bg-[var(--color-bg-elevated)] px-2 py-1 text-sm text-[var(--color-text-primary)] outline-none focus:border-[var(--color-border-hover)] focus:ring-2 focus:ring-[var(--color-ring)]"
        value={revision.id}
        onChange={(event) => onSelectRevision(event.target.value)}
      >
        {detail.data.revisions.map((option) => (
          <option key={option.id} value={option.id}>
            v{option.revisionNumber}
            {option.notes ? ` · ${option.notes}` : ""}
          </option>
        ))}
      </select>
    </label>
  );
}

function DesignBomTab(input: DesignDetailTabsInput) {
  const { copy, canWrite, lineItems } = input;
  const revisionMessage = getRevisionMessage(input);

  if (revisionMessage) {
    return <DetailMessage>{revisionMessage}</DetailMessage>;
  }

  return (
    <>
      <DetailTableBar
        actions={
          canWrite ? (
            <button className={tableBarButtonClassName} type="button" onClick={input.onAddLineItem}>
              {copy.addLineItem}
            </button>
          ) : null
        }
      >
        <RevisionSelect {...input} />
      </DetailTableBar>
      {lineItems.isError ? (
        <DetailMessage>{copy.requestFailed}</DetailMessage>
      ) : !lineItems.data ? (
        <DetailMessage>{copy.loadingDetails}</DetailMessage>
      ) : lineItems.data.length === 0 ? (
        <DetailMessage>{copy.noLineItems}</DetailMessage>
      ) : (
        <BomTable {...input} lineItems={lineItems.data} />
      )}
    </>
  );
}

function DesignShortageTab(input: DesignDetailTabsInput) {
  const { revision } = input;
  const revisionMessage = getRevisionMessage(input);

  if (revisionMessage || !revision) {
    return <DetailMessage>{revisionMessage}</DetailMessage>;
  }

  return (
    <ShortagePanel
      canWriteShoppingLists={input.canWriteShoppingLists}
      revisionId={revision.id}
      revisionSelect={<RevisionSelect {...input} />}
      targetQuantity={input.shortageTargetQuantity}
      workspaceSlug={input.workspaceSlug}
      onTargetQuantityChange={input.onShortageTargetQuantityChange}
      onToast={input.onToast}
    />
  );
}

function DesignRevisionsTab(input: DesignDetailTabsInput) {
  const { copy, canWrite, design, detail } = input;
  const revisions = detail.isError ? undefined : detail.data?.revisions;

  return (
    <>
      {design.description ? <DetailFact label={copy.description}>{design.description}</DetailFact> : null}
      <DetailFact label={copy.outputPart}>
        <span className="font-mono">{design.outputPart.catalogNumber}</span>
      </DetailFact>
      <DetailTableBar
        actions={
          canWrite ? (
            <button className={tableBarButtonClassName} type="button" onClick={input.onAddRevision}>
              {copy.addRevision}
            </button>
          ) : null
        }
      >
        <p className="text-sm text-[var(--color-text-muted)]">{copy.revisionHint}</p>
      </DetailTableBar>
      {detail.isError ? (
        <DetailMessage>{copy.requestFailed}</DetailMessage>
      ) : !revisions ? (
        <DetailMessage>{copy.loadingDetails}</DetailMessage>
      ) : revisions.length === 0 ? (
        <DetailMessage>{copy.noRevisions}</DetailMessage>
      ) : (
        <RevisionsTable {...input} revisions={revisions} />
      )}
    </>
  );
}

function RevisionsTable({
  canWrite,
  copy,
  revision,
  revisions,
  onEditRevisionNotes,
  onSelectRevision
}: DesignDetailTabsInput & { revisions: DesignRevisionSummary[] }) {
  return (
    <div className="overflow-hidden rounded-md border border-[var(--color-border)]">
      <table className="w-full border-collapse text-sm">
        <thead>
          <tr className="border-b border-[var(--color-border)]">
            <th className="px-3 py-2 text-left text-xs font-semibold uppercase tracking-wide text-[var(--color-text-muted)]">
              {copy.revisionNumber}
            </th>
            <th className="px-3 py-2 text-left text-xs font-semibold uppercase tracking-wide text-[var(--color-text-muted)]">
              {copy.revisionNotes}
            </th>
            {canWrite && (
              <th className="px-3 py-2 text-left text-xs font-semibold uppercase tracking-wide text-[var(--color-text-muted)]">
                {copy.actions}
              </th>
            )}
          </tr>
        </thead>
        <tbody>
          {revisions.map((rev) => {
            const isSelected = revision?.id === rev.id;
            return (
              <tr
                key={rev.id}
                aria-selected={isSelected}
                className={`cursor-pointer border-b border-[var(--color-border)] last:border-b-0 ${
                  isSelected
                    ? "bg-[var(--color-accent-soft)]"
                    : "hover:bg-[var(--color-bg-subtle)]"
                }`}
                onClick={() => onSelectRevision(rev.id)}
              >
                <td
                  className={`py-2 pr-3 font-medium ${
                    isSelected
                      ? "border-l-2 border-[var(--color-accent)] pl-2.5 text-[var(--color-accent)]"
                      : "border-l-2 border-transparent pl-3 text-[var(--color-text-primary)]"
                  }`}
                >
                  v{rev.revisionNumber}
                </td>
                <td className="px-3 py-2">
                  {rev.notes ? (
                    <span className="text-[var(--color-text-secondary)]">{rev.notes}</span>
                  ) : (
                    <EmptyCell />
                  )}
                </td>
                {canWrite && (
                  <td className="px-3 py-2">
                    <Tooltip label={copy.editNotes}>
                      <button
                        aria-label={copy.editNotes}
                        className="rounded p-1 text-[var(--color-text-muted)] hover:bg-[var(--color-bg-subtle)] hover:text-[var(--color-text-secondary)]"
                        type="button"
                        onClick={(event) => {
                          event.stopPropagation();
                          onEditRevisionNotes(rev);
                        }}
                      >
                        <svg aria-hidden="true" className="h-3.5 w-3.5" fill="none" viewBox="0 0 20 20" xmlns="http://www.w3.org/2000/svg">
                          <path d="M13.9 3.3a1.5 1.5 0 0 1 2.1 0l.7.7a1.5 1.5 0 0 1 0 2.1l-8.4 8.4-3.3.8.8-3.3 8.4-8.4Z" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" strokeWidth="1.5" />
                        </svg>
                      </button>
                    </Tooltip>
                  </td>
                )}
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

const OPERATOR_SYMBOLS: Record<string, string> = {
  EQ: "=",
  NEQ: "≠",
  LT: "<",
  LTE: "≤",
  GT: ">",
  GTE: "≥"
};

function BomTable({
  canWrite,
  copy,
  lineItems,
  onDeleteLineItem,
  onEditLineItem
}: Omit<DesignDetailTabsInput, "lineItems"> & { lineItems: BomLineItemSummary[] }) {
  return (
    <div className="overflow-hidden rounded-md border border-[var(--color-border)]">
      <table className="w-full border-collapse text-sm">
        <thead>
          <tr className="border-b border-[var(--color-border)] text-xs font-semibold uppercase tracking-wide text-[var(--color-text-muted)]">
            <th className="px-3 py-2 text-left">{copy.lineItemDesignators}</th>
            <th className="px-3 py-2 text-right">{copy.lineItemQuantity}</th>
            <th className="px-3 py-2 text-left">{copy.lineItemSpec}</th>
            <th className="px-3 py-2 text-right">{copy.lineItemMatches}</th>
            {canWrite && <th className="px-3 py-2 text-left">{copy.actions}</th>}
          </tr>
        </thead>
        <tbody>
          {lineItems.map((item) => (
            <tr key={item.id} className="border-b border-[var(--color-border)] align-top last:border-b-0">
              <td className="px-3 py-2 font-mono text-[var(--color-text-primary)]">
                {item.designators}
              </td>
              <td className="px-3 py-2 text-right text-[var(--color-text-secondary)]">
                {item.quantityPerDesignator === "1"
                  ? item.quantity
                  : `${item.quantity} × ${item.quantityPerDesignator}`}
              </td>
              <td className="px-3 py-2 text-[var(--color-text-secondary)]">
                {item.pinnedPart ? (
                  <span className="inline-flex flex-wrap items-center gap-1.5">
                    <span className="font-mono">
                      {copy.pinnedLabel}: {item.pinnedPart.catalogNumber}
                    </span>
                    <PartLifecycleBadge
                      badgeLabels={copy.lifecycleBadgeLabels}
                      labels={copy.lifecycleStatusLabels}
                      status={item.pinnedPart.lifecycleStatus}
                    />
                    {item.pinnedPart.isArchived ? (
                      <span className="rounded bg-[var(--color-warning-soft)] px-1.5 py-0.5 text-xs text-[var(--color-warning)]">
                        {copy.pinnedPartArchived}
                      </span>
                    ) : null}
                  </span>
                ) : item.matchers.length === 0 ? (
                  <EmptyCell />
                ) : (
                  <span className="flex flex-wrap gap-1">
                    {item.category ? (
                      <span className="rounded bg-[var(--color-bg-subtle)] px-1.5 py-0.5 text-xs">
                        {item.category.name}
                      </span>
                    ) : null}
                    {item.matchers.map((matcher) => (
                      <span
                        key={matcher.id}
                        className="rounded bg-[var(--color-bg-subtle)] px-1.5 py-0.5 text-xs"
                      >
                        {matcher.attributeName} {OPERATOR_SYMBOLS[matcher.operator]}{" "}
                        {matcher.displayValue}
                      </span>
                    ))}
                  </span>
                )}
              </td>
              <td className="px-3 py-2 text-right text-[var(--color-text-secondary)]">
                {item.matchCount}
              </td>
              {canWrite && (
                <td className="px-3 py-2">
                  <div className="flex items-center gap-1">
                    <Tooltip label={copy.edit}>
                      <button
                        aria-label={copy.edit}
                        className="rounded p-1 text-[var(--color-text-muted)] hover:bg-[var(--color-bg-subtle)] hover:text-[var(--color-text-secondary)]"
                        type="button"
                        onClick={() => onEditLineItem(item)}
                      >
                        <svg aria-hidden="true" className="h-3.5 w-3.5" fill="none" viewBox="0 0 20 20" xmlns="http://www.w3.org/2000/svg">
                          <path d="M13.9 3.3a1.5 1.5 0 0 1 2.1 0l.7.7a1.5 1.5 0 0 1 0 2.1l-8.4 8.4-3.3.8.8-3.3 8.4-8.4Z" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" strokeWidth="1.5" />
                        </svg>
                      </button>
                    </Tooltip>
                    <Tooltip label={copy.deleteLineItem}>
                      <button
                        aria-label={copy.deleteLineItem}
                        className="rounded p-1 text-[var(--color-text-muted)] hover:bg-[var(--color-error-soft)] hover:text-[var(--color-error)]"
                        type="button"
                        onClick={() => onDeleteLineItem(item)}
                      >
                        <svg aria-hidden="true" className="h-3.5 w-3.5" fill="none" viewBox="0 0 20 20" xmlns="http://www.w3.org/2000/svg">
                          <path d="M5 6h10M8 6V4h4v2m-5 0v9m6-9v9M6 6l1 11h6l1-11" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" strokeWidth="1.5" />
                        </svg>
                      </button>
                    </Tooltip>
                  </div>
                </td>
              )}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
