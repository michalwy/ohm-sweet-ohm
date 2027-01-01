"use client";

import { useId, useState } from "react";

import { DateDisplay } from "@/app/date-display";
import { DetailMessage, type DetailPanelTab } from "@/app/detail-panel";
import {
  DetailFact,
  DetailField,
  DetailFields,
  DetailTableBar,
  getRowsTab,
  ProductionBuildsTable,
  tableBarButtonClassName,
  type Loaded,
  type ProductionBuildsCopy
} from "@/app/detail-tab-content";
import { Tooltip } from "@/app/floating";
import { BomLineMatches, BomMatchesButton, useMatchListSettings, type BomLineMatchesCopy } from "@/app/bom-line-matches";
import { BomLineSpec, type BomLineSpecCopy } from "@/app/bom-line-spec";
import { InnerList, type InnerListColumn } from "@/app/inner-list";
import { sortableNumber } from "@/app/inner-list-layout";
import { EmptyCell } from "@/app/list-table-cell";
import { describeFormulaProblem, type FormulaCopy } from "@/app/bom-problems";
import { PartLink } from "@/app/entity-links";
import { describeQuantity, formulaAtDefaults, openLineSpec, usesParameters } from "@/lib/bomForm";
import { describeDefaults, describeParameterLimits, parameterLabel, type TypedParameterValues } from "@/lib/designParameterValues";
import { ShortagePanel } from "@/app/shortage-panel";
import type { PartProductionBuildItem } from "@/server/builds/builds";
import type { BomLineItemSummary } from "@/server/designs/bomLineItems";
import type { DesignParameterSummary } from "@/server/designs/designParameters";
import type { DesignDetail, DesignRevisionSummary, DesignSummary } from "@/server/designs/designs";
import type { DesignVariantSummary } from "@/server/designs/designVariants";
import type { AttributeColumn } from "@/server/parts/attributeMutations";

// The tabs of the designs' details panel (#803). The page keeps the revision chosen, which the bill of
// materials and the shortage analysis share, and the dialogs.

export type DesignDetailTabsCopy = BomLineSpecCopy &
  BomLineMatchesCopy &
  FormulaCopy &
  ProductionBuildsCopy & {
    actions: string;
    addRevision: string;
    addVariant: string;
    bomTab: string;
    buildsTab: string;
    createBuild: string;
    createdAt: string;
    description: string;
    detailsTab: string;
    editRevision: string;
    /** Over a BOM with formulas; `{values}` is filled in. */
    linesAtDefaults: string;
    lineItemDesignators: string;
    lineItemMatches: string;
    lineItemQuantity: string;
    lineItemSpec: string;
    loadingDetails: string;
    noLineItems: string;
    noProductionBuilds: string;
    noRevisions: string;
    outputPart: string;
    parameters: string;
    requestFailed: string;
    revisionHint: string;
    revisionNotes: string;
    revisionNumber: string;
    revisionsTab: string;
    shortageTab: string;
    variantPart: string;
    variantStock: string;
    variantValues: string;
    variantsTab: string;
  };

export type DesignDetailTabsInput = {
  copy: DesignDetailTabsCopy;
  /** The attributes of the workspace: columns of the parts that match a line (#886). */
  attributes: Loaded<AttributeColumn[]>;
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
  /** What was typed for the design's parameters in the shortage analysis (#828). */
  shortageParameterValues: TypedParameterValues;
  onShortageParameterValuesChange: (typed: Record<string, string>) => void;
  onAddVariant: () => void;
  /** Left out for whoever may not create builds. */
  onBuildVariant?: (variant: DesignVariantSummary) => void;
  onAddRevision: () => void;
  onEditRevision: (revision: DesignRevisionSummary) => void;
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
    { id: "details", label: copy.detailsTab, content: <DesignDetailsTab {...input} /> },
    {
      id: "revisions",
      label: copy.revisionsTab,
      count: detail.isError ? undefined : detail.data?.revisions.length,
      content: <DesignRevisionsTab {...input} />
    }
  ];

  const design = detail.isError ? undefined : detail.data;
  if (design && design.parameters.length > 0) {
    tabs.push({
      id: "variants",
      label: copy.variantsTab,
      count: design.variants.length,
      content: <DesignVariantsTab {...input} parameters={design.parameters} variants={design.variants} />
    });
  }

  if (input.canReadBuilds) {
    tabs.push({
      id: "builds",
      label: copy.buildsTab,
      ...getRowsTab(copy, input.productionBuilds, copy.noProductionBuilds, (rows) => (
        <ProductionBuildsTable flush copy={copy} label={copy.buildsTab} listKey="design-production-builds" rows={rows} />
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

/**
 * Names the revision a tab is of, and changes it. Its notes are under the line that this stands in, whole:
 * an entry of a select has no room for them (#864). Goes into a flex line that wraps.
 */
function RevisionSelect({ copy, detail, revision, onSelectRevision }: DesignDetailTabsInput) {
  if (!detail.data || !revision) return null;

  return (
    <>
      <label className="flex min-w-0 items-center gap-2 text-sm font-medium text-[var(--color-text-secondary)]">
        {copy.revisionNumber}
        <select
          className="min-h-8 min-w-20 rounded-md border border-[var(--color-border-strong)] bg-[var(--color-bg-elevated)] px-2 py-1 text-sm text-[var(--color-text-primary)] outline-none focus:border-[var(--color-border-hover)] focus:ring-2 focus:ring-[var(--color-ring)]"
          value={revision.id}
          onChange={(event) => onSelectRevision(event.target.value)}
        >
          {detail.data.revisions.map((option) => (
            <option key={option.id} value={option.id}>
              v{option.revisionNumber}
            </option>
          ))}
        </select>
      </label>
      {revision.notes ? (
        <div className="order-last min-w-0 basis-full">
          <div className="max-w-5xl whitespace-pre-line break-words">
            <DetailFact label={copy.revisionNotes}>{revision.notes}</DetailFact>
          </div>
        </div>
      ) : null}
    </>
  );
}

const NO_ATTRIBUTES: AttributeColumn[] = [];

function DesignBomTab(input: DesignDetailTabsInput) {
  const { attributes, copy, detail, lineItems } = input;
  const parameters = detail.data?.parameters ?? [];
  const dependsOnValues = lineItems.data?.some((line) => usesParameters(openLineSpec(line), line.quantityPerDesignator)) ?? false;
  const revisionMessage = getRevisionMessage(input);

  if (revisionMessage) {
    return <DetailMessage>{revisionMessage}</DetailMessage>;
  }

  return (
    <>
      <DetailTableBar>
        <RevisionSelect {...input} />
        {dependsOnValues && parameters.length > 0 ? (
          <p className="text-sm text-[var(--color-text-muted)]">
            {copy.linesAtDefaults.replace("{values}", () => describeDefaults(parameters))}
          </p>
        ) : null}
      </DetailTableBar>
      {lineItems.isError ? (
        <DetailMessage>{copy.requestFailed}</DetailMessage>
      ) : !lineItems.data || (!attributes.data && !attributes.isError) ? (
        <DetailMessage>{copy.loadingDetails}</DetailMessage>
      ) : lineItems.data.length === 0 ? (
        <DetailMessage>{copy.noLineItems}</DetailMessage>
      ) : (
        <BomTable
          attributes={attributes.data ?? NO_ATTRIBUTES}
          copy={copy}
          lineItems={lineItems.data}
          parameters={parameters}
          workspaceSlug={input.workspaceSlug}
        />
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
      parameterValues={input.shortageParameterValues}
      parameters={input.detail.data?.parameters}
      revisionId={revision.id}
      revisionSelect={<RevisionSelect {...input} />}
      targetQuantity={input.shortageTargetQuantity}
      workspaceSlug={input.workspaceSlug}
      onParameterValuesChange={input.onShortageParameterValuesChange}
      onTargetQuantityChange={input.onShortageTargetQuantityChange}
      onToast={input.onToast}
    />
  );
}

/** Why a line's formula has no result at the default values. It may have one for others, so it is no error yet. */
function FormulaProblem({
  copy,
  line,
  parameters
}: {
  copy: DesignDetailTabsCopy;
  line: BomLineItemSummary;
  parameters: DesignParameterSummary[];
}) {
  const result = formulaAtDefaults(line.quantityPerDesignator, parameters);
  return result && "code" in result ? (
    <p className="text-xs text-[var(--color-warning)]">{describeFormulaProblem(result, copy)}</p>
  ) : null;
}

/** What the design is built with, and the sets of values that have a part (#828). */
function DesignVariantsTab({
  canWrite,
  copy,
  parameters,
  revision,
  variants,
  onAddVariant,
  onBuildVariant
}: DesignDetailTabsInput & { parameters: DesignParameterSummary[]; variants: DesignVariantSummary[] }) {
  const columns: InnerListColumn<DesignVariantSummary>[] = [
    {
      id: "values",
      label: copy.variantValues,
      grows: true,
      defaultWidth: 200,
      cellClassName: "font-medium text-[var(--color-text-primary)]",
      sortBy: ({ parameterValues }) => parameterValues.join(", "),
      cell: ({ parameterValues }) => parameterValues.join(", ")
    },
    {
      id: "part",
      label: copy.variantPart,
      grows: true,
      defaultWidth: 200,
      cellClassName: "font-mono text-[var(--color-text-primary)]",
      sortBy: ({ outputPart }) => outputPart.catalogNumber,
      cell: ({ outputPart }) => <PartLink name={outputPart.catalogNumber} partId={outputPart.id} />
    },
    {
      id: "stock",
      label: copy.variantStock,
      align: "right",
      defaultWidth: 120,
      cellClassName: "tabular-nums",
      sortBy: ({ outputPart }) => sortableNumber(outputPart.currentStock),
      cell: ({ outputPart }) => outputPart.currentStock
    }
  ];

  return (
    <>
      <DetailFact label={copy.parameters}>
        {parameters
          .map((parameter) => {
            // Not every option of a choice, which can be many.
            const { attribute } = parameter;
            const limits = attribute?.type === "CHOICE" ? attribute.name : describeParameterLimits(parameter);
            return `${parameterLabel(parameter)} = ${parameter.defaultValue}${limits ? ` [${limits}]` : ""}`;
          })
          .join("; ")}
      </DetailFact>
      <DetailTableBar
        actions={
          canWrite ? (
            <button className={tableBarButtonClassName} type="button" onClick={onAddVariant}>
              {copy.addVariant}
            </button>
          ) : null
        }
      />
      <InnerList
        columns={columns}
        end={
          onBuildVariant
            ? {
                width: 130,
                cell: (variant) => (
                  <button
                    className={`${tableBarButtonClassName} whitespace-nowrap`}
                    disabled={!revision}
                    type="button"
                    onClick={() => onBuildVariant(variant)}
                  >
                    {copy.createBuild}
                  </button>
                )
              }
            : undefined
        }
        getRowKey={({ outputPart }) => outputPart.id}
        label={copy.variantsTab}
        listKey="design-variants"
        rows={variants}
      />
    </>
  );
}

function DesignDetailsTab({ copy, design }: DesignDetailTabsInput) {
  return (
    <DetailFields>
      <DetailField wide label={copy.description}>
        {design.description ? <div className="max-w-5xl whitespace-pre-line">{design.description}</div> : null}
      </DetailField>
      <DetailField label={copy.outputPart}>
        <span className="font-mono">{design.outputPart.catalogNumber}</span>
      </DetailField>
      <DetailField label={copy.createdAt}>
        <DateDisplay value={design.createdAt} />
      </DetailField>
    </DetailFields>
  );
}

function DesignRevisionsTab(input: DesignDetailTabsInput) {
  const { copy, canWrite, detail } = input;
  const revisions = detail.isError ? undefined : detail.data?.revisions;

  return (
    <>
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
  onEditRevision,
  onSelectRevision
}: DesignDetailTabsInput & { revisions: DesignRevisionSummary[] }) {
  const columns: InnerListColumn<DesignRevisionSummary>[] = [
    {
      id: "revision",
      label: copy.revisionNumber,
      defaultWidth: 110,
      cellClassName: "font-medium text-[var(--color-text-primary)] group-aria-selected:text-[var(--color-accent)]",
      sortBy: ({ revisionNumber }) => revisionNumber,
      cell: ({ revisionNumber }) => `v${revisionNumber}`
    },
    {
      id: "notes",
      label: copy.revisionNotes,
      grows: true,
      defaultWidth: 240,
      sortBy: ({ notes }) => notes,
      cell: ({ notes }) => (notes ? <span className="whitespace-pre-line">{notes}</span> : <EmptyCell />)
    }
  ];

  return (
    <InnerList
      columns={columns}
      end={
        canWrite
          ? {
              width: 56,
              cell: (rev) => (
                <Tooltip label={copy.editRevision}>
                  <button
                    aria-label={copy.editRevision}
                    className="rounded p-1 text-[var(--color-text-muted)] hover:bg-[var(--color-bg-hover)] hover:text-[var(--color-text-secondary)]"
                    type="button"
                    onClick={(event) => {
                      event.stopPropagation();
                      onEditRevision(rev);
                    }}
                  >
                    <svg aria-hidden="true" className="h-3.5 w-3.5" fill="none" viewBox="0 0 20 20" xmlns="http://www.w3.org/2000/svg">
                      <path d="M13.9 3.3a1.5 1.5 0 0 1 2.1 0l.7.7a1.5 1.5 0 0 1 0 2.1l-8.4 8.4-3.3.8.8-3.3 8.4-8.4Z" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" strokeWidth="1.5" />
                    </svg>
                  </button>
                </Tooltip>
              )
            }
          : undefined
      }
      getRowKey={(rev) => rev.id}
      getRowProps={(rev) => {
        const isSelected = revision?.id === rev.id;
        return {
          // A shadow and not a border, which would take width from the first column of a fixed table.
          className: isSelected ? "bg-[var(--color-accent-soft)] shadow-[inset_2px_0_0_var(--color-accent)]" : "",
          isSelected,
          onClick: () => onSelectRevision(rev.id)
        };
      }}
      label={copy.revisionsTab}
      listKey="design-revisions"
      rows={revisions}
    />
  );
}

function BomTable({
  attributes,
  copy,
  lineItems,
  parameters,
  workspaceSlug
}: {
  attributes: AttributeColumn[];
  copy: DesignDetailTabsCopy;
  lineItems: BomLineItemSummary[];
  parameters: DesignParameterSummary[];
  workspaceSlug: string;
}) {
  const matchesId = useId();
  const [openLineIds, setOpenLineIds] = useState<ReadonlySet<string>>(new Set());
  // One for the matches of every line: set up under one, they are set up under all.
  const matchesSettings = useMatchListSettings(copy, attributes);

  function toggle(lineId: string) {
    const next = new Set(openLineIds);
    if (!next.delete(lineId)) next.add(lineId);
    setOpenLineIds(next);
  }

  const columns: InnerListColumn<BomLineItemSummary>[] = [
    {
      id: "designators",
      label: copy.lineItemDesignators,
      defaultWidth: 220,
      cellClassName: "font-mono text-[var(--color-text-primary)]",
      sortBy: ({ designators }) => designators,
      cell: ({ designators }) => designators
    },
    {
      id: "quantity",
      label: copy.lineItemQuantity,
      align: "right",
      defaultWidth: 130,
      sortBy: ({ quantity }) => quantity,
      cell: (item) => (
        <>
          {item.quantityPerDesignator === "1"
            ? item.quantity
            : describeQuantity(item.quantity, item.quantityPerDesignator, parameters)}
          <FormulaProblem copy={copy} line={item} parameters={parameters} />
        </>
      )
    },
    // Before the spec, which takes the free width: after it the button would be far from what it is about.
    {
      id: "matches",
      label: copy.lineItemMatches,
      defaultWidth: 110,
      sortBy: ({ matchCount }) => matchCount,
      cell: (item) => (
        // As high as the text beside it.
        <div className="-my-1">
          <BomMatchesButton
            controls={`${matchesId}-${item.id}`}
            copy={copy}
            count={item.matchCount}
            designators={item.designators}
            isOpen={openLineIds.has(item.id)}
            onToggle={() => toggle(item.id)}
          />
        </div>
      )
    },
    {
      id: "spec",
      label: copy.lineItemSpec,
      grows: true,
      defaultWidth: 280,
      cell: (item) => <BomLineSpec copy={copy} spec={openLineSpec(item)} />
    }
  ];

  return (
    <InnerList
      alignTop
      columns={columns}
      getRowKey={({ id }) => id}
      label={copy.bomTab}
      listKey="design-bom"
      renderDetails={(item) =>
        openLineIds.has(item.id)
          ? {
              id: `${matchesId}-${item.id}`,
              content: (
                <BomLineMatches
                  atDefaults={
                    parameters.length > 0 && usesParameters(openLineSpec(item), item.quantityPerDesignator)
                      ? describeDefaults(parameters)
                      : null
                  }
                  attributes={attributes}
                  copy={copy}
                  line={item}
                  settings={matchesSettings}
                  workspaceSlug={workspaceSlug}
                />
              )
            }
          : null
      }
      rows={lineItems}
    />
  );
}
