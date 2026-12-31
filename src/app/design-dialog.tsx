"use client";

import { useQuery } from "@tanstack/react-query";

import { describeDesignProblem, type DesignProblemCopy } from "@/app/design-problems";
import { tableBarButtonClassName } from "@/app/detail-tab-content";
import {
  focusLineField,
  LineEditRow,
  LineEditSection,
  LineTextCell,
  type LineColumn,
  type LineReason
} from "@/app/line-edit-table";
import { RecordEditDialog, RecordFixedField, RecordTextField } from "@/app/record-edit-dialog";
import { useRecordEdit, type RecordRules } from "@/app/use-record-edit";
import {
  addParameter,
  fillCatalogNumber,
  newDesignForm,
  openDesignForm,
  PARAMETER_FIELDS,
  readDesignForm,
  rebaseDesignForm,
  setDesignField,
  setParameterField,
  storedText,
  type DesignField,
  type DesignForm,
  type DesignRecord,
  type ParameterField,
  type ReadDesignForm
} from "@/lib/designForm";
import { keepLine, placeRefusals, removeLine } from "@/lib/recordEdit";
import { getDesignDetailAction, getNextDesignCatalogNumberAction, saveDesignAction } from "@/server/designs/designActions";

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
      <div className="grid grid-cols-[minmax(0,1fr)_minmax(0,2fr)_minmax(0,1fr)] gap-x-4 gap-y-2">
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

const COLUMN_WIDTHS: Partial<Record<ParameterField, string>> = {
  symbol: "w-28",
  unit: "w-28",
  defaultValue: "w-32",
  minValue: "w-32",
  maxValue: "w-32"
};
const NUMBERS: readonly ParameterField[] = ["defaultValue", "minValue", "maxValue"];
const LIMITS: readonly ParameterField[] = ["minValue", "maxValue", "allowedValues"];
const alignOf = (field: ParameterField) => (NUMBERS.includes(field) ? "right" : undefined);

function DesignParameters({
  copy,
  form,
  reasons,
  onChange
}: {
  copy: DesignDialogCopy;
  form: DesignForm;
  reasons: (line: string) => LineReason[];
  onChange: (form: DesignForm, line: string | null, fields: string[]) => void;
}) {
  const columns = PARAMETER_FIELDS.map(
    (field): LineColumn => ({
      id: field,
      label: copy.parameterFields[field],
      align: alignOf(field),
      className: COLUMN_WIDTHS[field]
    })
  );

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
      count={form.parameters.length}
      emptyText={copy.noParameters}
      title={copy.parameters}
    >
      {form.parameters.map(({ key, isRemoved, text }) => (
        <LineEditRow
          key={key}
          columnCount={columns.length}
          isRemoved={isRemoved}
          line={key}
          name={text.name.trim() || text.symbol.trim() || copy.newParameter}
          reasons={reasons(key)}
          removeLabel={copy.removeParameter}
          onKeep={() => onChange({ ...form, parameters: keepLine(form.parameters, key) }, key, [])}
          onRemove={() => onChange({ ...form, parameters: removeLine(form.parameters, key) }, key, [])}
        >
          {PARAMETER_FIELDS.map((field) => (
            <LineTextCell
              key={field}
              align={alignOf(field)}
              field={field}
              inputMode={alignOf(field) && "decimal"}
              label={copy.parameterFields[field]}
              placeholder={LIMITS.includes(field) ? copy.anyValue : undefined}
              value={text[field]}
              onValueChange={(value) => onChange(setParameterField(form, key, field, value), key, [field])}
            />
          ))}
        </LineEditRow>
      ))}
    </LineEditSection>
  );
}
