"use client";

import { useQuery } from "@tanstack/react-query";

import { describeDesignProblem, type DesignProblemCopy } from "@/app/design-problems";
import { tableBarButtonClassName } from "@/app/detail-tab-content";
import { sortableNumber } from "@/app/inner-list-layout";
import {
  focusLineField,
  LineEditRow,
  LineEditSection,
  LineSelectCell,
  LineTextCell,
  type LineColumn,
  type LineReason
} from "@/app/line-edit-table";
import { RecordEditDialog, RecordFixedField, RecordTextField } from "@/app/record-edit-dialog";
import { useRecordEdit, type RecordRules } from "@/app/use-record-edit";
import {
  addParameter,
  fillCatalogNumber,
  isParameterFieldOpen,
  newDesignForm,
  openDesignForm,
  PARAMETER_FIELDS,
  readDesignForm,
  rebaseDesignForm,
  setDesignField,
  setParameterAttribute,
  setParameterField,
  storedText,
  type DesignField,
  type DesignForm,
  type DesignRecord,
  type ParameterField,
  type ParameterLine,
  type ReadDesignForm
} from "@/lib/designForm";
import type { ParameterAttribute } from "@/lib/designParameterValues";
import { keepLine, placeRefusals, removeLine } from "@/lib/recordEdit";
import {
  getDesignDetailAction,
  getNextDesignCatalogNumberAction,
  getParameterAttributesAction,
  saveDesignAction
} from "@/server/designs/designActions";

export type DesignDialogCopy = DesignProblemCopy & {
  newTitle: string;
  /** `{design}` is filled in. */
  editTitle: string;
  create: string;
  save: string;
  close: string;
  loadError: string;
  name: string;
  namePlaceholder: string;
  description: string;
  descriptionPlaceholder: string;
  catalogNumber: string;
  catalogNumberPlaceholder: string;
  outputPart: string;
  parameters: string;
  /** Beside the table's name: what parameters are for, and what a change of them does. */
  parametersHint: string;
  noParameters: string;
  addParameter: string;
  removeParameter: string;
  newParameter: string;
  parameterFields: Record<ParameterField, string>;
  /** In an empty limit: nothing is refused for it. */
  anyValue: string;
  noAttribute: string;
  chooseOption: string;
  /** In place of a list of values, for a choice. */
  everyOption: string;
};

type DesignDialogProps = {
  copy: DesignDialogCopy;
  /** What the page knows of the design already; null for a new one. */
  design: Pick<DesignRecord, "id" | "name"> | null;
  workspaceSlug: string;
  /** The page's words for an error that is not about one of the fields here. */
  getErrorMessage: (error: string) => string;
  onClose: () => void;
  onSaved: () => void;
};

const RULES: RecordRules<DesignRecord, DesignForm, ReadDesignForm> = {
  open: openDesignForm,
  read: readDesignForm,
  rebase: rebaseDesignForm,
  lines: ({ parameters }) => parameters,
  storedText,
  goneCodes: ["parameter-not-found"]
};

/**
 * Edits a design with its parameters, with one save (#828). A new design is the same dialog, empty. Mount it
 * while it is open. What is typed is kept in one `DesignForm`; the rules are in `src/lib/designForm.ts`.
 */
export function DesignDialog({ copy, design, workspaceSlug, getErrorMessage, onClose, onSaved }: DesignDialogProps) {
  const edit = useRecordEdit({
    queryKey: ["design-detail", workspaceSlug, design?.id, "edit"],
    readRecord: design ? () => readDesign(workspaceSlug, design.id) : null,
    startForm: newDesignForm,
    rules: RULES,
    loadError: copy.loadError,
    describeProblem: (problem, form) => describeDesignProblem(problem, { copy, form, getErrorMessage }),
    getErrorMessage,
    onSaved
  });
  const { form, setForm, change } = edit;

  const { data: nextNumber } = useQuery({
    queryKey: ["next-design-number", workspaceSlug],
    queryFn: async () => {
      const result = await getNextDesignCatalogNumberAction({ workspaceSlug });
      return result.ok ? result.data : "";
    },
    enabled: design === null,
    gcTime: 0,
    staleTime: Infinity
  });
  if (nextNumber && form && !form.stored && form.opened.catalogNumber !== nextNumber) {
    setForm(fillCatalogNumber(form, nextNumber));
  }

  function renderFields(current: DesignForm) {
    const field = (name: DesignField) => ({
      id: `design-${name}`,
      error: edit.errorAt(name),
      value: current.text[name],
      onValueChange: (value: string) => change(setDesignField(current, name, value), null, [name])
    });
    return (
      <div className="grid grid-cols-[minmax(0,1fr)_minmax(0,2fr)_minmax(0,1fr)] gap-x-4 gap-y-3">
        <RecordTextField {...field("name")} label={copy.name} placeholder={copy.namePlaceholder} />
        <RecordTextField {...field("description")} label={copy.description} placeholder={copy.descriptionPlaceholder} />
        {current.stored ? (
          <RecordFixedField label={copy.outputPart}>
            <span className="font-mono">{current.stored.outputPart.catalogNumber}</span>
          </RecordFixedField>
        ) : (
          <RecordTextField {...field("catalogNumber")} label={copy.catalogNumber} placeholder={copy.catalogNumberPlaceholder} />
        )}
      </div>
    );
  }

  return (
    <RecordEditDialog
      {...edit.dialog}
      closeLabel={copy.close}
      fields={form ? renderFields(form) : null}
      saveLabel={design ? copy.save : copy.create}
      title={design ? copy.editTitle.replace("{design}", () => design.name) : copy.newTitle}
      titleId="design-dialog-title"
      onClose={onClose}
      onSave={() =>
        edit.save(({ input, places }) => ({
          send: () => saveDesignAction({ workspaceSlug, ...input }),
          place: (refusals) => placeRefusals(refusals, places)
        }))
      }
    >
      {form ? (
        <DesignParameters
          copy={copy}
          form={form}
          workspaceSlug={workspaceSlug}
          reasons={(line) => edit.reasonsOf(line, copy.parameterFields)}
          onChange={change}
        />
      ) : null}
    </RecordEditDialog>
  );
}

async function readDesign(workspaceSlug: string, designId: string): Promise<DesignRecord | null> {
  const result = await getDesignDetailAction({ workspaceSlug, designId });
  if (!result.ok) throw new Error(result.error);
  return result.data;
}

const COLUMN_WIDTHS: Record<ParameterField, number> = {
  name: 180,
  symbol: 96,
  attributeId: 192,
  unit: 112,
  defaultValue: 128,
  minValue: 128,
  maxValue: 128,
  allowedValues: 180
};
const GROWING: readonly ParameterField[] = ["name", "allowedValues"];
/** What a parameter cannot be without. */
const NEEDED: readonly ParameterField[] = ["name", "symbol", "defaultValue"];
const NUMBERS: readonly ParameterField[] = ["defaultValue", "minValue", "maxValue"];
const LIMITS: readonly ParameterField[] = ["minValue", "maxValue", "allowedValues"];
const alignOf = (field: ParameterField) => (NUMBERS.includes(field) ? "right" : undefined);

function DesignParameters({
  copy,
  form,
  reasons,
  workspaceSlug,
  onChange
}: {
  copy: DesignDialogCopy;
  form: DesignForm;
  reasons: (line: string) => LineReason[];
  workspaceSlug: string;
  onChange: (form: DesignForm, line: string | null, fields: string[]) => void;
}) {
  const columns = PARAMETER_FIELDS.map(
    (field): LineColumn<ParameterLine> => ({
      id: field,
      label: copy.parameterFields[field],
      align: alignOf(field),
      defaultWidth: COLUMN_WIDTHS[field],
      grows: GROWING.includes(field),
      isAlwaysShown: NEEDED.includes(field),
      // A value may be no number: an option of a choice, or a quantity with its unit.
      sortBy: ({ attribute, text }) =>
        field === "attributeId" ? attribute?.name : NUMBERS.includes(field) ? (sortableNumber(text[field]) ?? text[field]) : text[field]
    })
  );

  const { data: attributes = NO_ATTRIBUTES } = useQuery({
    queryKey: ["parameter-attributes", workspaceSlug],
    queryFn: async () => {
      const result = await getParameterAttributesAction({ workspaceSlug });
      return result.ok ? result.data : NO_ATTRIBUTES;
    }
  });

  function add() {
    const added = addParameter(form);
    onChange(added.form, added.key, []);
    focusLineField(added.key, "name");
  }

  return (
    <LineEditSection
      columns={columns}
      controls={
        <>
          <p className="min-w-0 truncate text-sm text-[var(--color-text-muted)]">{copy.parametersHint}</p>
          <button className={`${tableBarButtonClassName} ml-auto shrink-0`} data-line-add="" type="button" onClick={add}>
            {copy.addParameter}
          </button>
        </>
      }
      emptyText={copy.noParameters}
      lines={form.parameters}
      listKey="design-edit-parameters"
      renderLine={(line) => {
        const { key, isRemoved, text } = line;
        return (
          <LineEditRow
            isRemoved={isRemoved}
            line={key}
            name={text.name.trim() || text.symbol.trim() || copy.newParameter}
            reasons={reasons(key)}
            removeLabel={copy.removeParameter}
            onKeep={() => onChange({ ...form, parameters: keepLine(form.parameters, key) }, key, [])}
            onRemove={() => onChange({ ...form, parameters: removeLine(form.parameters, key) }, key, [])}
            cells={Object.fromEntries(
              PARAMETER_FIELDS.map((field) => [
                field,
                <ParameterCell
                  key={field}
                  attributes={attributes}
                  copy={copy}
                  field={field}
                  line={line}
                  onAttributeChange={(attribute) => onChange(setParameterAttribute(form, key, attribute), key, [...PARAMETER_FIELDS])}
                  onValueChange={(value) => onChange(setParameterField(form, key, field, value), key, [field])}
                />
              ])
            )}
          />
        );
      }}
      title={copy.parameters}
    />
  );
}

const NO_ATTRIBUTES: ParameterAttribute[] = [];

/** One field of a parameter; what can be typed in depends on the attribute whose values it has (#829). */
function ParameterCell({
  attributes,
  copy,
  field,
  line: { text, attribute },
  onAttributeChange,
  onValueChange
}: {
  attributes: ParameterAttribute[];
  copy: DesignDialogCopy;
  field: ParameterField;
  line: ParameterLine;
  onAttributeChange: (attribute: ParameterAttribute | null) => void;
  onValueChange: (value: string) => void;
}) {
  const label = copy.parameterFields[field];
  const value = text[field];

  if (field === "attributeId") {
    // The one it has is there before the list is read.
    const offered = attribute && !attributes.some(({ id }) => id === attribute.id) ? [attribute, ...attributes] : attributes;
    return (
      <LineSelectCell
        field={field}
        label={label}
        options={[{ value: "", label: copy.noAttribute }, ...offered.map(({ id, name }) => ({ value: id, label: name }))]}
        value={value}
        onValueChange={(id) => onAttributeChange(offered.find((one) => one.id === id) ?? null)}
      />
    );
  }

  const isChoice = attribute?.type === "CHOICE";
  if (field === "defaultValue" && isChoice) {
    const labels = attribute.choiceOptions.map((option) => option.label);
    return (
      <LineSelectCell
        field={field}
        label={label}
        options={[...(labels.includes(value) ? [] : [{ value, label: value || copy.chooseOption }]), ...labels]}
        value={value}
        onValueChange={onValueChange}
      />
    );
  }

  const isFixed = !isParameterFieldOpen({ attribute }, field);
  const emptyLimit = field === "allowedValues" && isChoice ? copy.everyOption : isFixed ? undefined : copy.anyValue;
  return (
    <LineTextCell
      align={alignOf(field)}
      field={field}
      // A quantity may have a prefix and its unit, which a keypad of digits does not have.
      inputMode={attribute?.type === "QUANTITY" ? undefined : alignOf(field) && "decimal"}
      isFixed={isFixed}
      label={label}
      placeholder={LIMITS.includes(field) ? emptyLimit : undefined}
      value={value}
      onValueChange={onValueChange}
    />
  );
}
