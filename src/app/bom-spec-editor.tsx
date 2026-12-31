"use client";

import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";

import { describeBomCode, type BomProblemCopy } from "@/app/bom-problems";
import { LabelWithError } from "@/app/dialog-shell";
import { PartPickerCombobox } from "@/app/part-picker-combobox";
import { buildCategoryTree, CategoryTreeSelect, type CategoryTreeSelectCopy } from "@/app/parts-category-tree-select";
import type { BomMatches } from "@/app/use-bom-matches";
import {
  addMatcher,
  isSpecEmpty,
  matcherField,
  parametersOfAttribute,
  readySpec,
  removeMatcher,
  setMatcher,
  setMatcherAttribute,
  setSpecCategory,
  SPEC,
  specFields,
  usesParameters,
  type BomMatcherRow,
  type BomSpec
} from "@/lib/bomForm";
import { MATCHER_OPERATOR_SYMBOLS, MATCHER_OPERATORS_BY_TYPE, type MatcherOperator } from "@/lib/bomMatcherOperators";
import { describeDefaults } from "@/lib/designParameterValues";
import { getBomCategoryAttributesAction, getBomDialogDataAction } from "@/server/designs/bomActions";
import type { DesignParameterSummary } from "@/server/designs/designParameters";
import type { AttributeListItem } from "@/server/parts/attributeMutations";
import type { PartCategoryListItem } from "@/server/parts/categories";

export type BomSpecEditorCopy = CategoryTreeSelectCopy &
  BomProblemCopy & {
    category: string;
    noCategory: string;
    pinnedPart: string;
    pinnedPartPlaceholder: string;
    pinnedPartHint: string;
    clearPinnedPart: string;
    loadingParts: string;
    noMatchingParts: string;
    matchers: string;
    matchersNeedCategory: string;
    addMatcher: string;
    removeMatcher: string;
    matcherAttribute: string;
    matcherOperator: string;
    matcherValue: string;
    chooseAttribute: string;
    matcherCompareWith: string;
    fixedValue: string;
    /** `{symbol}`, `{name}` and `{value}` are filled in. */
    parameterValue: string;
    yes: string;
    no: string;
    matchingParts: string;
    noPartsMatch: string;
    morePartsMatch: string;
    nothingToMatch: string;
    loadingMatches: string;
    /** `{values}` is filled in: what a parameter stands for in the count and the list. */
    matchesAtDefaults: string;
  };

type BomSpecEditorProps = {
  copy: BomSpecEditorCopy;
  /** The line's key, for the names of its fields. */
  line: string;
  spec: BomSpec;
  /** The design's: what a matcher may compare with (#829). */
  parameters: DesignParameterSummary[];
  /** The quantity as it is typed: a formula goes by the parameters as well. */
  quantity: string;
  matches: BomMatches | undefined;
  /** The fields that were refused. */
  invalidFields: ReadonlySet<string>;
  workspaceSlug: string;
  onChange: (spec: BomSpec, fields: string[]) => void;
};

const inputClassName =
  "min-h-8 w-full min-w-0 rounded border bg-[var(--color-bg-elevated)] px-2 py-1 text-sm text-[var(--color-text-primary)] outline-none transition placeholder:text-[var(--color-text-placeholder)] hover:border-[var(--color-border-hover)] focus:border-[var(--color-border-hover)] focus:ring-2 focus:ring-[var(--color-ring)] disabled:bg-[var(--color-bg-subtle)]";

const buttonClassName =
  "min-h-8 shrink-0 rounded border border-[var(--color-border-strong)] bg-[var(--color-bg-elevated)] px-2.5 py-1 text-xs font-medium text-[var(--color-text-secondary)] transition hover:border-[var(--color-border-hover)] hover:bg-[var(--color-bg-hover)]";

/**
 * What a BOM line is matched by, under the line in the BOM dialog (#809): a pinned part, or a category with
 * attribute matchers, and beside it the parts that match as it is being typed.
 */
export function BomSpecEditor(props: BomSpecEditorProps) {
  return (
    <div className="grid grid-cols-[minmax(0,3fr)_minmax(0,2fr)] gap-6">
      <SpecFields {...props} />
      <MatchingParts {...props} />
    </div>
  );
}

const NO_CATEGORIES: PartCategoryListItem[] = [];

function SpecFields({ copy, line, spec, parameters, invalidFields, workspaceSlug, onChange }: BomSpecEditorProps) {
  // What is typed to find a part; while one is pinned the field shows that one.
  const [partQuery, setPartQuery] = useState("");
  const { data: categories = NO_CATEGORIES } = useQuery({
    queryKey: ["bom-dialog-data", workspaceSlug],
    queryFn: async () => {
      const result = await getBomDialogDataAction({ workspaceSlug });
      return result.ok ? result.data.categories : NO_CATEGORIES;
    }
  });
  const categoryTree = useMemo(() => buildCategoryTree(categories), [categories]);

  /** Another category or part makes every refusal of the old one void, a fraction that it could not take included. */
  const replace = (next: BomSpec) => onChange(next, [...specFields(spec), "quantityPerDesignator"]);
  const pin = (pinnedPart: BomSpec["pinnedPart"]) => replace({ ...spec, pinnedPart });

  return (
    <div className="grid content-start gap-3">
      <div className="grid grid-cols-2 gap-4">
        <CategoryTreeSelect
          allowOrganizationalCategories
          categories={categories}
          categoryTree={categoryTree}
          copy={copy}
          disabled={false}
          error={invalidFields.has("category") ? copy.categoryGone : undefined}
          label={copy.category}
          name={`bom-category-${line}`}
          noSelectionLabel={copy.noCategory}
          selectedId={spec.category?.id ?? ""}
          onSelectedIdChange={(id) => replace(setSpecCategory(spec, categories.find((category) => category.id === id) ?? null))}
        />
        <div className="grid content-start gap-2">
          <LabelWithError error={invalidFields.has("pinnedPart") ? copy.pinnedPartGone : undefined}>{copy.pinnedPart}</LabelWithError>
          <div className="flex items-center gap-2">
            <div className="min-w-0 flex-1">
              <PartPickerCombobox
                inputValue={spec.pinnedPart?.catalogNumber ?? partQuery}
                loadingLabel={copy.loadingParts}
                noMatchesLabel={copy.noMatchingParts}
                placeholder={copy.pinnedPartPlaceholder}
                selectedPartId={spec.pinnedPart?.id ?? null}
                workspaceSlug={workspaceSlug}
                onInputChange={(value) => {
                  setPartQuery(value);
                  if (spec.pinnedPart) pin(null);
                }}
                onSelect={(part) => {
                  setPartQuery("");
                  // The picker offers no archived part; its status is shown once the line is saved.
                  pin({ id: part.id, catalogNumber: part.catalogNumber, isArchived: false, lifecycleStatus: null });
                }}
              />
            </div>
            {spec.pinnedPart ? (
              <button className={buttonClassName} type="button" onClick={() => pin(null)}>
                {copy.clearPinnedPart}
              </button>
            ) : null}
          </div>
        </div>
      </div>
      {spec.pinnedPart ? (
        <p className="text-xs text-[var(--color-text-muted)]">{copy.pinnedPartHint}</p>
      ) : spec.category || spec.matchers.length > 0 ? (
        <Matchers
          copy={copy}
          invalidFields={invalidFields}
          parameters={parameters}
          spec={spec}
          workspaceSlug={workspaceSlug}
          onChange={onChange}
        />
      ) : (
        <p className="text-xs text-[var(--color-text-muted)]">{copy.matchersNeedCategory}</p>
      )}
    </div>
  );
}

const NO_ATTRIBUTES: AttributeListItem[] = [];

function Matchers({
  copy,
  invalidFields,
  parameters,
  spec,
  workspaceSlug,
  onChange
}: Pick<BomSpecEditorProps, "copy" | "invalidFields" | "parameters" | "spec" | "workspaceSlug" | "onChange">) {
  const categoryId = spec.category?.id;
  const { data: attributes = NO_ATTRIBUTES } = useQuery({
    queryKey: ["bom-category-attributes", workspaceSlug, categoryId],
    queryFn: async () => {
      const result = await getBomCategoryAttributesAction({ workspaceSlug, categoryId: categoryId! });
      return result.ok ? result.data : NO_ATTRIBUTES;
    },
    enabled: Boolean(categoryId)
  });

  return (
    <fieldset className="grid gap-2">
      <legend className="mb-1 text-sm font-medium text-[var(--color-text-secondary)]">{copy.matchers}</legend>
      {spec.matchers.map((row) => (
        <MatcherFields
          key={row.key}
          attributes={attributes}
          copy={copy}
          isInvalid={invalidFields.has(matcherField(row.key))}
          parameters={parametersOfAttribute(parameters, row.attributeId)}
          row={row}
          onAttributeChange={(attribute) => onChange(setMatcherAttribute(spec, row.key, attribute), [SPEC, matcherField(row.key)])}
          onChange={(change) => onChange(setMatcher(spec, row.key, change), [SPEC, matcherField(row.key)])}
          onRemove={() => onChange(removeMatcher(spec, row.key), [SPEC, matcherField(row.key)])}
        />
      ))}
      {categoryId ? (
        <button className={`${buttonClassName} justify-self-start`} type="button" onClick={() => onChange(addMatcher(spec), [])}>
          {copy.addMatcher}
        </button>
      ) : null}
    </fieldset>
  );
}

function MatcherFields({
  attributes,
  copy,
  isInvalid,
  parameters,
  row,
  onAttributeChange,
  onChange,
  onRemove
}: {
  attributes: AttributeListItem[];
  copy: BomSpecEditorCopy;
  isInvalid: boolean;
  /** Those that this attribute can be compared with. */
  parameters: DesignParameterSummary[];
  row: BomMatcherRow;
  onAttributeChange: (attribute: AttributeListItem | null) => void;
  onChange: (change: Partial<Pick<BomMatcherRow, "operator" | "parameter" | "value">>) => void;
  onRemove: () => void;
}) {
  const attribute = attributes.find(({ id }) => id === row.attributeId);
  const operators: MatcherOperator[] = attribute ? MATCHER_OPERATORS_BY_TYPE[attribute.type] : [row.operator];
  const choices =
    attribute?.type === "CHOICE"
      ? attribute.choiceOptions.map(({ label }) => ({ value: label, label }))
      : attribute?.type === "BOOLEAN"
        ? [{ value: "Yes", label: copy.yes }, { value: "No", label: copy.no }]
        : null;
  const name = row.attributeName || copy.chooseAttribute;
  const valueClassName = `${inputClassName} ${isInvalid ? "border-[var(--color-error)]" : "border-[var(--color-border-strong)]"}`;
  const selectClassName = `${inputClassName} border-[var(--color-border-strong)]`;

  return (
    <div className="grid grid-cols-[minmax(0,1fr)_4.5rem_minmax(0,1fr)_auto] items-start gap-2">
      <select
        aria-label={copy.matcherAttribute}
        className={selectClassName}
        value={row.attributeId}
        onChange={(event) => onAttributeChange(attributes.find(({ id }) => id === event.target.value) ?? null)}
      >
        <option value="">{copy.chooseAttribute}</option>
        {/* One that the category no longer has stays until it is changed. */}
        {row.attributeId && !attribute ? <option value={row.attributeId}>{row.attributeName}</option> : null}
        {attributes.map(({ id, name: label }) => (
          <option key={id} value={id}>
            {label}
          </option>
        ))}
      </select>
      <select
        aria-label={`${copy.matcherOperator}: ${name}`}
        className={`${selectClassName} text-center`}
        value={row.operator}
        onChange={(event) => onChange({ operator: event.target.value as MatcherOperator })}
      >
        {operators.map((operator) => (
          <option key={operator} value={operator}>
            {MATCHER_OPERATOR_SYMBOLS[operator]}
          </option>
        ))}
      </select>
      <div className="grid gap-1">
        {parameters.length > 0 || row.parameter !== null ? (
          <ComparedWith copy={copy} name={name} parameters={parameters} row={row} onChange={onChange} />
        ) : null}
        {row.parameter !== null ? null : choices ? (
          <select
            aria-invalid={isInvalid || undefined}
            aria-label={`${copy.matcherValue}: ${name}`}
            className={valueClassName}
            value={row.value}
            onChange={(event) => onChange({ value: event.target.value })}
          >
            <option value="">{copy.matcherValue}</option>
            {row.value && !choices.some(({ value }) => value === row.value) ? <option value={row.value}>{row.value}</option> : null}
            {choices.map(({ value, label }) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>
        ) : (
          <input
            aria-invalid={isInvalid || undefined}
            aria-label={`${copy.matcherValue}: ${name}`}
            autoComplete="off"
            className={valueClassName}
            disabled={!row.attributeId}
            inputMode={attribute?.type === "NUMBER" || attribute?.type === "QUANTITY" ? "decimal" : undefined}
            placeholder={attribute?.baseUnitSymbol ? `${copy.matcherValue} (${attribute.baseUnitSymbol})` : copy.matcherValue}
            type="text"
            value={row.value}
            onChange={(event) => onChange({ value: event.target.value })}
          />
        )}
      </div>
      <button aria-label={`${copy.removeMatcher}: ${name}`} className={buttonClassName} type="button" onClick={onRemove}>
        ✕
      </button>
    </div>
  );
}

/** Whether a matcher has a value of its own or goes by a parameter of the design (#829). */
function ComparedWith({
  copy,
  name,
  parameters,
  row,
  onChange
}: {
  copy: BomSpecEditorCopy;
  name: string;
  parameters: DesignParameterSummary[];
  row: BomMatcherRow;
  onChange: (change: Pick<BomMatcherRow, "parameter"> & Partial<Pick<BomMatcherRow, "value">>) => void;
}) {
  const chosen = parameters.find(({ symbol }) => symbol === row.parameter);
  return (
    <select
      aria-label={`${copy.matcherCompareWith}: ${name}`}
      className={`${inputClassName} border-[var(--color-border-strong)]`}
      value={row.parameter ?? ""}
      onChange={(event) => {
        const parameter = parameters.find(({ symbol }) => symbol === event.target.value);
        onChange(parameter ? { parameter: parameter.symbol, value: parameter.defaultValue } : { parameter: null });
      }}
    >
      <option value="">{copy.fixedValue}</option>
      {/* One that is not linked to this attribute any more stays until it is changed. */}
      {row.parameter !== null && !chosen ? <option value={row.parameter}>{row.parameter}</option> : null}
      {parameters.map((parameter) => (
        <option key={parameter.symbol} value={parameter.symbol}>
          {copy.parameterValue
            .replace("{name}", () => parameter.name)
            .replace("{symbol}", () => parameter.symbol)
            .replace("{value}", () => parameter.defaultValue)}
        </option>
      ))}
    </select>
  );
}

/** The parts of the workspace that match, the first of them by name. */
function MatchingParts({ copy, matches, parameters, quantity, spec }: BomSpecEditorProps) {
  const isEmpty = isSpecEmpty(readySpec(spec));
  const message = isEmpty
    ? copy.nothingToMatch
    : !matches
      ? copy.loadingMatches
      : matches.error
        ? (describeBomCode(matches.error, copy) ?? copy.noPartsMatch)
        : matches.count === 0
          ? copy.noPartsMatch
          : null;

  return (
    <section aria-label={copy.matchingParts} className="flex min-w-0 flex-col gap-2">
      <h4 className="text-sm font-medium text-[var(--color-text-secondary)]">
        {copy.matchingParts}
        {matches && !matches.error ? <span className="ml-1 font-normal text-[var(--color-text-muted)]">{matches.count}</span> : null}
      </h4>
      {usesParameters(spec, quantity) && parameters.length > 0 ? (
        <p className="text-xs text-[var(--color-text-muted)]">
          {copy.matchesAtDefaults.replace("{values}", () => describeDefaults(parameters))}
        </p>
      ) : null}
      {/* A height of its own, so that the rows under it stay where they are while somebody types. */}
      <div className="h-44 overflow-auto rounded border border-[var(--color-border)] bg-[var(--color-bg-elevated)]">
        {message ? (
          <p className="px-3 py-2 text-xs text-[var(--color-text-muted)]">{message}</p>
        ) : (
          <>
            <ul className="divide-y divide-[var(--color-border)] text-sm">
              {matches?.parts.map((part) => (
                <li key={part.id} className="truncate px-3 py-1.5 hover:bg-[var(--color-bg-hover)]" title={[part.catalogNumber, part.manufacturerName, part.description].filter(Boolean).join(" · ")}>
                  <span className="font-medium text-[var(--color-text-primary)]">{part.catalogNumber}</span>{" "}
                  <span className="text-[var(--color-text-muted)]">
                    {[part.manufacturerName, part.description].filter(Boolean).join(" · ")}
                  </span>
                </li>
              ))}
            </ul>
            {matches && matches.count > matches.parts.length ? (
              <p className="px-3 py-1.5 text-xs text-[var(--color-text-muted)]">
                {copy.morePartsMatch.replace("{count}", String(matches.count - matches.parts.length))}
              </p>
            ) : null}
          </>
        )}
      </div>
    </section>
  );
}
