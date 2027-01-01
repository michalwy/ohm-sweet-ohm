"use client";

import { useState } from "react";

import { tableBarButtonClassName, tableBarFieldClassName } from "@/app/detail-tab-content";
import { sortableNumber } from "@/app/inner-list-layout";
import {
  focusLineField,
  LineEditRow,
  LineEditSection,
  LineInfoCell,
  LinePartCell,
  LineTextCell,
  type LineColumn,
  type LineReason
} from "@/app/line-edit-table";
import { MultiAddPartsDialog, type MultiAddPartsCopy } from "@/app/multi-add-parts-dialog";
import { PartPickerCombobox } from "@/app/part-picker-combobox";
import { RecordEditDialog, RecordNotesField, RecordTextField } from "@/app/record-edit-dialog";
import { ItemEstimate, ItemOrderBadge, type ShoppingListItemCellsCopy } from "@/app/shopping-list-item-cells";
import { describeListProblem, type ShoppingListProblemCopy } from "@/app/shopping-list-problems";
import { useRecordEdit, type RecordRules } from "@/app/use-record-edit";
import { keepLine, placeRefusals, removeLine, type LinePart } from "@/lib/recordEdit";
import {
  addListItem,
  addListParts,
  isEstimateCurrent,
  isTotalCurrent,
  newShoppingListForm,
  openShoppingListForm,
  ORDERED,
  partsOnList,
  readShoppingListForm,
  rebaseShoppingListForm,
  setListField,
  setListItemField,
  storedText,
  type ListField,
  type ListItemField,
  type ListItemLine,
  type ReadShoppingListForm,
  type ShoppingListForm
} from "@/lib/shoppingListForm";
import {
  getShoppingListDetailForWorkspace,
  saveShoppingListForWorkspace
} from "@/server/shopping-lists/shoppingListActions";
import type { ShoppingListDetail } from "@/server/shopping-lists/shoppingListMutations";

export type ShoppingListDialogCopy = ShoppingListItemCellsCopy &
  ShoppingListProblemCopy & {
    newListTitle: string;
    editListTitle: string;
    createList: string;
    saveList: string;
    close: string;
    loadError: string;
    name: string;
    namePlaceholder: string;
    description: string;
    descriptionPlaceholder: string;
    // Items
    listItems: string;
    noItemsToEdit: string;
    part: string;
    quantity: string;
    estimate: string;
    addPartPlaceholder: string;
    loadingParts: string;
    noMatchingParts: string;
    addMultipleItems: string;
    multiAdd: MultiAddPartsCopy;
    removeItem: string;
    // Estimate
    estimatedTotal: string;
    linesWithoutPrice: string;
    estimatedOnSave: string;
    estimateOnSave: string;
  };

type ShoppingListDialogProps = {
  copy: ShoppingListDialogCopy;
  /** What the page knows of the list already, shown until it is read; null for a new one. */
  list: Pick<ShoppingListDetail, "id" | "name"> | null;
  workspaceSlug: string;
  /** The page's words for an error that is not about one of the fields here. */
  getErrorMessage: (error: string) => string;
  onClose: () => void;
  onSaved: (listId: string) => void;
};

const RULES: RecordRules<ShoppingListDetail, ShoppingListForm, ReadShoppingListForm> = {
  open: openShoppingListForm,
  read: readShoppingListForm,
  rebase: rebaseShoppingListForm,
  lines: ({ items }) => items,
  storedText,
  goneCodes: ["shopping-list-item-not-found"]
};

/**
 * Edits a whole shopping list: its name, its notes and its items, with one save (#808). A new list is the
 * same dialog, empty. Mount it while it is open. What is typed is kept in one `ShoppingListForm`; the rules
 * are in `src/lib/shoppingListForm.ts`.
 */
export function ShoppingListDialog({
  copy,
  list,
  workspaceSlug,
  getErrorMessage,
  onClose,
  onSaved
}: ShoppingListDialogProps) {
  // Null until it is asked for the first time: its list of parts is not read for nothing.
  const [isAddingSeveral, setIsAddingSeveral] = useState<boolean | null>(null);

  const edit = useRecordEdit({
    queryKey: ["shopping-list-detail", workspaceSlug, list?.id, "edit"],
    readRecord: list ? () => readList(workspaceSlug, list.id) : null,
    startForm: newShoppingListForm,
    rules: RULES,
    loadError: copy.loadError,
    describeProblem: (problem, form) => describeListProblem(problem, { copy, form, getErrorMessage }),
    getErrorMessage,
    onSaved: ({ listId }: { listId: string }) => onSaved(listId)
  });
  const { form, setForm, change } = edit;

  const field = (current: ShoppingListForm, name: ListField) => ({
    error: edit.errorAt(name),
    value: current.text[name],
    onValueChange: (value: string) => change(setListField(current, name, value), null, [name])
  });

  return (
    <>
      <RecordEditDialog
        {...edit.dialog}
        closeLabel={copy.close}
        fields={
          form ? (
            <div className="grid grid-cols-[minmax(0,1fr)_minmax(0,2fr)] gap-x-4">
              <RecordTextField
                {...field(form, "name")}
                id="shopping-list-name"
                label={copy.name}
                placeholder={copy.namePlaceholder}
              />
              <RecordNotesField
                startsAsOneLine
                {...field(form, "description")}
                id="shopping-list-description"
                label={copy.description}
                placeholder={copy.descriptionPlaceholder}
              />
            </div>
          ) : null
        }
        figures={form ? <ListFigures copy={copy} form={form} /> : null}
        saveLabel={list ? copy.saveList : copy.createList}
        title={list ? `${copy.editListTitle} ${list.name}` : copy.newListTitle}
        titleId="shopping-list-dialog-title"
        onClose={onClose}
        onSave={() =>
          edit.save(({ input, places }) => ({
            send: () => saveShoppingListForWorkspace({ workspaceSlug, ...input }),
            place: (refusals) => placeRefusals(refusals, places)
          }))
        }
      >
        {form ? (
          <ListItems
            copy={copy}
            form={form}
            reasons={(line) => edit.reasonsOf(line, { ...itemFieldLabels(copy), [ORDERED]: copy.orderedBadge })}
            workspaceSlug={workspaceSlug}
            onAddSeveral={() => setIsAddingSeveral(true)}
            onChange={change}
          />
        ) : null}
      </RecordEditDialog>

      {form && isAddingSeveral !== null ? (
        <MultiAddPartsDialog
          contextKey="add-to-sl"
          copy={copy.multiAdd}
          existingParts={partsOnList(form)}
          open={isAddingSeveral}
          workspaceSlug={workspaceSlug}
          onAdd={(added) => setForm((current) => current && addListParts(current, added))}
          onClose={() => setIsAddingSeveral(false)}
        />
      ) : null}
    </>
  );
}

async function readList(workspaceSlug: string, listId: string) {
  const result = await getShoppingListDetailForWorkspace({ workspaceSlug, listId });
  if (!result.ok) throw new Error(result.error);
  return result.data;
}

const itemFieldLabels = (copy: ShoppingListDialogCopy): Record<ListItemField, string> => ({
  quantity: copy.quantity,
  description: copy.description
});

type OnChange = (form: ShoppingListForm, line: string | null, fields: string[]) => void;

function ListItems({
  copy,
  form,
  reasons,
  workspaceSlug,
  onAddSeveral,
  onChange
}: {
  copy: ShoppingListDialogCopy;
  form: ShoppingListForm;
  reasons: (line: string) => LineReason[];
  workspaceSlug: string;
  onAddSeveral: () => void;
  onChange: OnChange;
}) {
  const [partQuery, setPartQuery] = useState("");
  const columns: LineColumn<ListItemLine>[] = [
    {
      id: "part",
      label: copy.part,
      isAlwaysShown: true,
      grows: true,
      defaultWidth: 300,
      sortBy: (line) => line.part.catalogNumber
    },
    {
      id: "quantity",
      label: copy.quantity,
      isAlwaysShown: true,
      align: "right",
      defaultWidth: 128,
      sortBy: (line) => sortableNumber(line.text.quantity)
    },
    {
      id: "estimate",
      label: copy.estimate,
      align: "right",
      defaultWidth: 176,
      sortBy: (line) => sortableNumber(line.stored?.estimateLineCost)
    },
    {
      id: "description",
      label: copy.description,
      grows: true,
      defaultWidth: 240,
      sortBy: (line) => line.text.description
    }
  ];

  function add(part: LinePart) {
    const added = addListItem(form, part);
    onChange(added.form, added.key, []);
    focusLineField(added.key, "quantity");
  }

  return (
    <LineEditSection
      columns={columns}
      controls={
        <>
          <div className="w-96 max-w-full" data-line-add="">
            <PartPickerCombobox
              inputClassName={tableBarFieldClassName}
              inputValue={partQuery}
              loadingLabel={copy.loadingParts}
              noMatchesLabel={copy.noMatchingParts}
              placeholder={copy.addPartPlaceholder}
              selectedPartId={null}
              workspaceSlug={workspaceSlug}
              onInputChange={setPartQuery}
              onSelect={(part) => {
                setPartQuery("");
                add(part);
              }}
            />
          </div>
          <button className={`${tableBarButtonClassName} ml-auto`} type="button" onClick={onAddSeveral}>
            {copy.addMultipleItems}
          </button>
        </>
      }
      emptyText={copy.noItemsToEdit}
      lines={form.items}
      listKey="shopping-list-edit-items"
      renderLine={(line) => (
        <ItemRow copy={copy} form={form} line={line} reasons={reasons(line.key)} onChange={onChange} />
      )}
      title={copy.listItems}
    />
  );
}

function ItemRow({
  copy,
  form,
  line,
  reasons,
  onChange
}: {
  copy: ShoppingListDialogCopy;
  form: ShoppingListForm;
  line: ListItemLine;
  reasons: LineReason[];
  onChange: OnChange;
}) {
  const { key, part, stored, text } = line;
  const labels = itemFieldLabels(copy);
  const cell = (field: ListItemField) => ({
    field,
    label: labels[field],
    value: text[field],
    onValueChange: (value: string) => onChange(setListItemField(form, key, field, value), key, [field])
  });

  return (
    <LineEditRow
      isRemoved={line.isRemoved}
      line={key}
      name={part.catalogNumber}
      reasons={reasons}
      removeLabel={copy.removeItem}
      onKeep={() => onChange({ ...form, items: keepLine(form.items, key) }, key, [])}
      onRemove={() => onChange({ ...form, items: removeLine(form.items, key) }, key, [])}
      cells={{
        part: <LinePartCell part={part}>{stored ? <ItemOrderBadge copy={copy} item={stored} /> : null}</LinePartCell>,
        quantity: <LineTextCell {...cell("quantity")} align="right" inputMode="decimal" />,
        estimate: (
          <LineInfoCell align="right">
            {stored && (stored.orderedInPurchaseOrderId || isEstimateCurrent(line)) ? (
              <ItemEstimate copy={copy} item={stored} primaryCurrency={form.stored?.primaryCurrency ?? ""} />
            ) : (
              <span className="text-xs text-[var(--color-text-muted)]">{copy.estimatedOnSave}</span>
            )}
          </LineInfoCell>
        ),
        description: <LineTextCell {...cell("description")} />
      }}
    />
  );
}

/** What the list will cost, as it is saved: a price is looked up by the server, for the saved quantity. */
function ListFigures({ copy, form }: { copy: ShoppingListDialogCopy; form: ShoppingListForm }) {
  const { stored, items } = form;
  if (items.length === 0) return null;

  return (
    <>
      {stored ? (
        <p>
          {copy.estimatedTotal}{" "}
          <span className="font-mono font-semibold text-[var(--color-text-primary)]">
            {stored.estimatedTotal} {stored.primaryCurrency}
          </span>
          {stored.linesWithoutPrice > 0 ? ` · ${stored.linesWithoutPrice} ${copy.linesWithoutPrice}` : ""}
        </p>
      ) : null}
      {isTotalCurrent(form) ? null : (
        <p className="text-xs text-[var(--color-text-muted)]">{copy.estimateOnSave}</p>
      )}
    </>
  );
}
