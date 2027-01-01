"use client";

import { useState } from "react";

import { BomLineSpec, type BomLineSpecCopy } from "@/app/bom-line-spec";
import { describeBomProblem, describeFormulaProblem } from "@/app/bom-problems";
import { BomSpecEditor, type BomSpecEditorCopy } from "@/app/bom-spec-editor";
import { tableBarButtonClassName } from "@/app/detail-tab-content";
import {
  focusLineField,
  LineEditRow,
  LineEditSection,
  LineInfoCell,
  LineOpenCell,
  LineTextCell,
  type LineColumn,
  type LineReason
} from "@/app/line-edit-table";
import { EmptyCell } from "@/app/list-table-cell";
import { RecordEditDialog, RecordNotesField } from "@/app/record-edit-dialog";
import { useBomMatches } from "@/app/use-bom-matches";
import { useRecordEdit, type RecordRules } from "@/app/use-record-edit";
import {
  addBomLine,
  countDesignators,
  describeQuantity,
  describeSpec,
  formulaAtDefaults,
  isMatchCountCurrent,
  isQuantityFormula,
  matcherField,
  openBomForm,
  placeBomRefusals,
  quantityPerUnit,
  readBomForm,
  rebaseBomForm,
  setLineField,
  setLineSpec,
  SPEC,
  specFields,
  storedText,
  type BomForm,
  type BomLine,
  type BomLineField,
  type BomRecord,
  type ReadBomForm
} from "@/lib/bomForm";
import { keepLine, removeLine } from "@/lib/recordEdit";
import { getBomLineItemsAction, saveBomAction } from "@/server/designs/bomActions";
import type { BomSaveRefusal } from "@/server/designs/bomSave";
import { getDesignDetailAction } from "@/server/designs/designActions";
import type { DesignParameterSummary } from "@/server/designs/designParameters";

export type BomDialogCopy = BomSpecEditorCopy &
  BomLineSpecCopy & {
    /** `{design}` and `{revision}` are filled in. */
    title: string;
    save: string;
    close: string;
    loadError: string;
    revisionNotes: string;
    revisionNotesPlaceholder: string;
    lines: string;
    noLinesToEdit: string;
    addLine: string;
    removeLine: string;
    newLine: string;
    designators: string;
    designatorsPlaceholder: string;
    quantityPerDesignator: string;
    quantity: string;
    matchedBy: string;
    matches: string;
    lineNotes: string;
    /** What a formula comes to at the default values; `{quantity}` and `{values}` are filled in. */
    formulaResult: string;
    /** The same for a result of 0. */
    formulaLeavesOut: string;
  };

type BomDialogProps = {
  copy: BomDialogCopy;
  design: { id: string; name: string };
  revision: { id: string; revisionNumber: number };
  workspaceSlug: string;
  /** The page's words for an error that is not about one of the fields here. */
  getErrorMessage: (error: string) => string;
  onClose: () => void;
  onSaved: () => void;
};

const RULES: RecordRules<BomRecord, BomForm, ReadBomForm> = {
  open: openBomForm,
  read: readBomForm,
  rebase: rebaseBomForm,
  lines: ({ lines }) => lines,
  storedText,
  goneCodes: ["line-item-not-found"]
};

/**
 * Edits a whole bill of materials: the notes of its revision and its lines, with one save (#809). What a
 * line is matched by opens under the line. Mount it while it is open. What is typed is kept in one
 * `BomForm`; the rules are in `src/lib/bomForm.ts`.
 */
export function BomDialog({ copy, design, revision, workspaceSlug, getErrorMessage, onClose, onSaved }: BomDialogProps) {
  const edit = useRecordEdit({
    queryKey: ["bom-line-items", workspaceSlug, revision.id, "edit"],
    readRecord: () => readBom(workspaceSlug, design.id, revision.id),
    rules: RULES,
    loadError: copy.loadError,
    describeProblem: (problem, form) => describeBomProblem(problem, { copy, form, getErrorMessage }),
    getErrorMessage,
    onSaved
  });
  const { form, change } = edit;

  return (
    <RecordEditDialog
      {...edit.dialog}
      closeLabel={copy.close}
      fields={
        form ? (
          <RecordNotesField
            error={edit.errorAt("notes")}
            id="bom-revision-notes"
            label={copy.revisionNotes}
            placeholder={copy.revisionNotesPlaceholder}
            value={form.notes}
            onValueChange={(notes) => change({ ...form, notes }, null, ["notes"])}
          />
        ) : null
      }
      saveLabel={copy.save}
      title={copy.title.replace("{design}", () => design.name).replace("{revision}", String(revision.revisionNumber))}
      titleId="bom-dialog-title"
      onClose={onClose}
      onSave={() =>
        edit.save(({ input, places }) => ({
          send: () => saveBomAction({ workspaceSlug, ...input }),
          place: (refusals) => (form ? placeBomRefusals(refusals as BomSaveRefusal[], form, places) : [])
        }))
      }
    >
      {form ? (
        <BomLines
          copy={copy}
          form={form}
          reasons={(line) => edit.reasonsOf(line.key, fieldLabels(copy, line))}
          workspaceSlug={workspaceSlug}
          onChange={change}
        />
      ) : null}
    </RecordEditDialog>
  );
}

async function readBom(workspaceSlug: string, designId: string, revisionId: string): Promise<BomRecord | null> {
  const [design, lines] = await Promise.all([
    getDesignDetailAction({ workspaceSlug, designId }),
    getBomLineItemsAction({ workspaceSlug, revisionId })
  ]);
  if (!design.ok) throw new Error(design.error);
  if (!lines.ok) throw new Error(lines.error);
  const revision = design.data?.revisions.find(({ id }) => id === revisionId);
  return revision ? { revision, parameters: design.data!.parameters, lines: lines.data } : null;
}

const fieldLabels = (copy: BomDialogCopy, line: BomLine): Record<string, string> => ({
  designators: copy.designators,
  quantityPerDesignator: copy.quantityPerDesignator,
  notes: copy.lineNotes,
  [SPEC]: copy.matchedBy,
  category: copy.category,
  pinnedPart: copy.pinnedPart,
  ...Object.fromEntries(line.spec.matchers.map((row) => [matcherField(row.key), row.attributeName]))
});

type OnChange = (form: BomForm, line: string | null, fields: string[]) => void;

function BomLines({
  copy,
  form,
  reasons,
  workspaceSlug,
  onChange
}: {
  copy: BomDialogCopy;
  form: BomForm;
  reasons: (line: BomLine) => LineReason[];
  workspaceSlug: string;
  onChange: OnChange;
}) {
  // One at a time, so that the lines stay a table.
  const [openLine, setOpenLine] = useState<string | null>(null);
  const columns: LineColumn<BomLine>[] = [
    {
      id: "designators",
      label: copy.designators,
      isAlwaysShown: true,
      defaultWidth: 220,
      sortBy: (line) => line.text.designators
    },
    {
      id: "quantityPerDesignator",
      label: copy.quantityPerDesignator,
      isAlwaysShown: true,
      align: "right",
      defaultWidth: 190,
      sortBy: (line) => line.text.quantityPerDesignator
    },
    {
      id: "quantity",
      label: copy.quantity,
      align: "right",
      defaultWidth: 140,
      sortBy: (line) => countDesignators(line.text.designators)
    },
    {
      id: "spec",
      label: copy.matchedBy,
      isAlwaysShown: true,
      grows: true,
      defaultWidth: 260,
      sortBy: (line) => describeSpec(line.spec)
    },
    // As it was saved: what the typed lines match is counted row by row.
    { id: "matches", label: copy.matches, align: "right", defaultWidth: 96, sortBy: (line) => line.stored?.matchCount },
    { id: "notes", label: copy.lineNotes, grows: true, defaultWidth: 190, sortBy: (line) => line.text.notes }
  ];

  function add() {
    const added = addBomLine(form);
    onChange(added.form, added.key, []);
    setOpenLine(added.key);
    focusLineField(added.key, "designators");
  }

  return (
    <LineEditSection
      columns={columns}
      controls={
        <button className={`${tableBarButtonClassName} ml-auto`} data-line-add="" type="button" onClick={add}>
          {copy.addLine}
        </button>
      }
      emptyText={copy.noLinesToEdit}
      lines={form.lines}
      listKey="design-edit-bom"
      renderLine={(line) => (
        <LineRow
          copy={copy}
          form={form}
          isOpen={openLine === line.key}
          line={line}
          reasons={reasons(line)}
          workspaceSlug={workspaceSlug}
          onChange={onChange}
          onToggle={() => setOpenLine(openLine === line.key ? null : line.key)}
        />
      )}
      title={copy.lines}
    />
  );
}

function LineRow({
  copy,
  form,
  isOpen,
  line,
  reasons,
  workspaceSlug,
  onChange,
  onToggle
}: {
  copy: BomDialogCopy;
  form: BomForm;
  isOpen: boolean;
  line: BomLine;
  reasons: LineReason[];
  workspaceSlug: string;
  onChange: OnChange;
  onToggle: () => void;
}) {
  const { key, spec, stored, text } = line;
  const parameters = form.stored?.parameters ?? [];
  const isCountCurrent = isMatchCountCurrent(line);
  const matches = useBomMatches(workspaceSlug, form.stored?.revision.id, line, !line.isRemoved && (isOpen || !isCountCurrent));
  const count = isCountCurrent ? stored?.matchCount : matches?.error ? undefined : matches?.count;

  const ofSpec = specFields(spec);
  const isAboutSpec = (field: string) => ofSpec.includes(field);
  const cell = (field: BomLineField, label: string) => ({
    field,
    label,
    value: text[field],
    onValueChange: (value: string) => onChange(setLineField(form, key, field, value), key, [field])
  });

  return (
    <LineEditRow
      details={
        isOpen ? (
          <BomSpecEditor
            copy={copy}
            invalidFields={new Set(reasons.flatMap(({ fields }) => fields))}
            line={key}
            matches={matches}
            parameters={parameters}
            quantity={text.quantityPerDesignator}
            spec={spec}
            workspaceSlug={workspaceSlug}
            onChange={(next, fields) => onChange(setLineSpec(form, key, next), key, fields)}
          />
        ) : null
      }
      isRemoved={line.isRemoved}
      line={key}
      name={text.designators.trim() || copy.newLine}
      // What is wrong inside marks the cell that opens it.
      reasons={reasons.map((reason) => (reason.fields.some(isAboutSpec) ? { ...reason, fields: [...reason.fields, SPEC] } : reason))}
      removeLabel={copy.removeLine}
      onKeep={() => onChange({ ...form, lines: keepLine(form.lines, key) }, key, [])}
      onRemove={() => onChange({ ...form, lines: removeLine(form.lines, key) }, key, [])}
      cells={{
        designators: <LineTextCell {...cell("designators", copy.designators)} placeholder={copy.designatorsPlaceholder} />,
        quantityPerDesignator: (
          <LineTextCell {...cell("quantityPerDesignator", copy.quantityPerDesignator)} align="right">
            {/* A refused save says it under the line. */}
            {line.isRemoved || reasons.some(({ fields }) => fields.includes("quantityPerDesignator")) ? null : (
              <FormulaResult copy={copy} parameters={parameters} typed={text.quantityPerDesignator} />
            )}
          </LineTextCell>
        ),
        quantity: (
          <LineInfoCell align="right">
            <LineQuantity line={line} parameters={parameters} />
          </LineInfoCell>
        ),
        spec: (
          <LineOpenCell
            field={SPEC}
            isOpen={isOpen}
            label={[copy.matchedBy, describeSpec(spec)].filter(Boolean).join(" ")}
            onToggle={onToggle}
          >
            <BomLineSpec copy={copy} spec={spec} />
          </LineOpenCell>
        ),
        matches: <LineInfoCell align="right">{count ?? <EmptyCell />}</LineInfoCell>,
        notes: <LineTextCell {...cell("notes", copy.lineNotes)} />
      }}
    />
  );
}

/** Under a quantity that is a formula: what it comes to at the default values, or what is wrong with it (#828). */
function FormulaResult({ copy, parameters, typed }: { copy: BomDialogCopy; parameters: DesignParameterSummary[]; typed: string }) {
  const result = formulaAtDefaults(typed, parameters);
  if (!result) return null;
  if ("code" in result) {
    return (
      <p className="text-left text-xs text-[var(--color-error)]" role="status">
        {describeFormulaProblem(result, copy)}
      </p>
    );
  }
  const { quantity, values } = result;
  return (
    <p className="text-xs text-[var(--color-text-muted)]" role="status">
      {values
        ? (quantity === "0" ? copy.formulaLeavesOut : copy.formulaResult).replace("{quantity}", quantity).replace("{values}", values)
        : `= ${quantity}`}
    </p>
  );
}

/**
 * How many designators the line has and, where one takes more or less than a piece, how much that is for one
 * unit; for a formula, for a unit built with the default values.
 */
function LineQuantity({ line, parameters }: { line: BomLine; parameters: DesignParameterSummary[] }) {
  const count = countDesignators(line.text.designators);
  const total = quantityPerUnit(line);
  const each = line.text.quantityPerDesignator;
  if (!count) return <EmptyCell />;
  if (isQuantityFormula(each)) return <>{describeQuantity(count, each, parameters)}</>;
  return total === null || total === count ? <>{count}</> : <>{`${describeQuantity(count, each, parameters)} = ${total}`}</>;
}
