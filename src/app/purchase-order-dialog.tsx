"use client";

import { useState, type ReactNode } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { CURRENCIES } from "@/app/currencies";
import { tableBarButtonClassName } from "@/app/detail-tab-content";
import { LabelWithError } from "@/app/dialog-shell";
import {
  focusLineField,
  LineEditRow,
  LineEditSection,
  LineNameCell,
  LineSelectCell,
  LineTextCell,
  type LineColumn,
  type LineReason
} from "@/app/line-edit-table";
import { MultiAddToPODialog, type MultiAddToPOCopy } from "@/app/multi-add-to-po-dialog";
import { PartPickerCombobox } from "@/app/part-picker-combobox";
import { PurchaseOrderPlatformInput } from "@/app/purchase-order-platform-input";
import { recordEditCopy } from "@/app/record-edit-copy";
import { describeOrderProblem, problemsLeft, type PurchaseOrderProblemCopy } from "@/app/purchase-order-problems";
import {
  RecordEditDialog,
  RecordFixedField,
  RecordNotesField,
  RecordSelectField,
  RecordTextField
} from "@/app/record-edit-dialog";
import { SupplierPickerCombobox } from "@/app/supplier-picker-combobox";
import { supplierPickerCopy } from "@/app/supplier-picker-copy";
import {
  addCost,
  addItem,
  addParts,
  fillDefaults,
  fillSupplierDefaults,
  hasOwnRate,
  isGrossOrder,
  isOrderOpen,
  newOrderForm,
  openOrderForm,
  orderCurrency,
  orderFormTotals,
  placeRefusals,
  readOrderForm,
  rebaseOrderForm,
  setCostField,
  setItemField,
  setOrderField,
  setOrderSupplier,
  shownItemTexts,
  storedText,
  type CostField,
  type CostLine,
  type ItemField,
  type ItemLine,
  type NewOrderDefaults,
  type OrderField,
  type OrderForm
} from "@/lib/purchaseOrderForm";
import { keepLine, removeLine, withoutProblemsAt, type EditProblem } from "@/lib/recordEdit";
import { setSupplierDefaultPlatformForWorkspace } from "@/server/organizations/organizationActions";
import {
  getNextOrderNumberForWorkspace,
  getPurchaseOrderDetailForWorkspace,
  savePurchaseOrderForWorkspace
} from "@/server/purchase-orders/purchaseOrderActions";
import type { PurchaseOrderDetail } from "@/server/purchase-orders/purchaseOrderMutations";

export type PurchaseOrderDialogCopy = PurchaseOrderProblemCopy & {
  editOrder: string;
  saveOrder: string;
  newOrderTitle: string;
  createOrder: string;
  close: string;
  loadError: string;
  supplier: string;
  chooseSupplier: string;
  noSuppliers: string;
  loadingSuppliers: string;
  orderNumber: string;
  orderNumberPlaceholder: string;
  supplierOrderNumber: string;
  supplierOrderNumberPlaceholder: string;
  platform: string;
  platformPlaceholder: string;
  currency: string;
  chooseCurrency: string;
  priceEntryMode: string;
  priceEntryModeNet: string;
  priceEntryModeGross: string;
  taxRate: string;
  taxRatePlaceholder: string;
  orderedAt: string;
  notes: string;
  notesPlaceholder: string;
  orderLockedFieldsNotice: string;
  // Items
  items: string;
  noItemsToEdit: string;
  part: string;
  supplierSku: string;
  quantity: string;
  unitPrice: string;
  grossUnitPrice: string;
  taxRateShort: string;
  lineTotal: string;
  grossLineTotal: string;
  note: string;
  addPartPlaceholder: string;
  loadingParts: string;
  noMatchingParts: string;
  addOtherItem: string;
  addMultipleItems: string;
  multiAdd: MultiAddToPOCopy;
  nonInventoryItem: string;
  itemDescription: string;
  itemDescriptionPlaceholder: string;
  removeItem: string;
  priceEstimated: string;
  priceEstimatedHelp: string;
  // Costs
  additionalCosts: string;
  additionalCostsEmpty: string;
  addAdditionalCost: string;
  removeCost: string;
  costLabel: string;
  costLabelPlaceholder: string;
  costAmount: string;
  costAmountGross: string;
  costRateDay: string;
  costRateDayToday: string;
  costRateDayKept: string;
  // Totals
  totalNetValue: string;
  totalGrossValue: string;
  noAttribute: string;
  /** `{count}` is filled in. */
  costsLeftOut: string;
};

type PurchaseOrderDialogProps = {
  copy: PurchaseOrderDialogCopy;
  /** What the list or the preview knows of the order already, shown until it is read; null for a new one. */
  order: Pick<PurchaseOrderDetail, "id" | "orderNumber" | "supplierName"> | null;
  /** What the workspace starts a new order with. */
  defaults: NewOrderDefaults;
  /** The order's state, as the page shows it. */
  state?: ReactNode;
  workspaceSlug: string;
  /** The page's words for an error that is not about one of the fields here. */
  getErrorMessage: (error: string) => string;
  onClose: () => void;
  /** No rate for a day: the page asks for it and then saves again. */
  onRateRequired: (details: { from: string; to: string; date: string }, saveAgain: () => void) => void;
  onSaved: (orderId: string) => void;
};

type SaveOrderInput = Parameters<typeof savePurchaseOrderForWorkspace>[0];

/** Refused because the order is no longer what the dialog was opened with. */
const CHANGED_CODES = ["changed-meanwhile", "purchase-order-item-not-found", "additional-cost-not-found"];

/**
 * Edits a whole purchase order: its fields, its items and its additional costs, with one save (#805).
 * A new order is the same dialog, empty, and is created with them or not at all (#806).
 * Mount it while it is open. What is typed is kept in one `OrderForm`; the rules are in
 * `src/lib/purchaseOrderForm.ts`.
 */
export function PurchaseOrderDialog({
  copy,
  order,
  defaults,
  state,
  workspaceSlug,
  getErrorMessage,
  onClose,
  onRateRequired,
  onSaved
}: PurchaseOrderDialogProps) {
  const [form, setForm] = useState<OrderForm | null>(() => (order ? null : newOrderForm(defaults)));
  const [problems, setProblems] = useState<EditProblem[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [refusedSaves, setRefusedSaves] = useState(0);
  // Null until it is asked for the first time: its list of parts is not read for nothing.
  const [isAddingSeveral, setIsAddingSeveral] = useState<boolean | null>(null);
  // What the supplier field starts with; it keeps the text that is typed in it to itself.
  const [startSupplier, setStartSupplier] = useState<{ id: string; name: string } | null>(null);

  // Of a supplier added from here for a new order: whether its orders start with the platform (#782).
  const [addedSupplier, setAddedSupplier] = useState<{ id: string; name: string } | null>(null);
  const [remembersPlatform, setRemembersPlatform] = useState(false);
  const queryClient = useQueryClient();

  async function readOrder(orderId: string) {
    const result = await getPurchaseOrderDetailForWorkspace({ workspaceSlug, orderId });
    if (!result.ok) throw new Error(result.error);
    return result.data;
  }

  // Read when it opens, not taken from the preview: what is typed is judged against what was seen.
  const orderQuery = useQuery({
    queryKey: ["purchase-order-detail", workspaceSlug, order?.id, "edit"],
    queryFn: () => readOrder(order!.id),
    enabled: order !== null,
    gcTime: 0,
    staleTime: Infinity
  });
  if (orderQuery.data && !form) show(openOrderForm(orderQuery.data, defaults.primaryCurrency));

  const { data: nextNumber, isFetching: isNumbering } = useQuery({
    queryKey: ["next-order-number", workspaceSlug],
    queryFn: async () => {
      const result = await getNextOrderNumberForWorkspace({ workspaceSlug });
      return result.ok ? (result.data.orderNumber ?? "") : "";
    },
    enabled: order === null,
    gcTime: 0,
    staleTime: Infinity
  });
  if (nextNumber && form && !form.stored && form.opened.orderNumber !== nextNumber) {
    setForm(fillDefaults(form, { orderNumber: nextNumber }));
  }

  const read = form && readOrderForm(form);

  function show(next: OrderForm) {
    setForm(next);
    setStartSupplier({ id: next.text.supplierId, name: next.supplierName });
  }

  function refuse(found: EditProblem[], message: string) {
    setProblems(found);
    setError(message);
    setRefusedSaves((count) => count + 1);
  }

  const saveMutation = useMutation({
    mutationFn: async ({ input, supplierPlatform }: Sent) => {
      // Before the order: refused, it leaves no order behind, and saving again repeats it safely.
      if (supplierPlatform) {
        const remembered = await setSupplierDefaultPlatformForWorkspace({ workspaceSlug, ...supplierPlatform });
        if (!remembered.ok) return { result: { ok: false as const, error: remembered.error, refusals: [] }, now: null };
        void queryClient.invalidateQueries({ queryKey: ["supplier-search", workspaceSlug] });
        void queryClient.invalidateQueries({ queryKey: ["organizations", workspaceSlug] });
      }
      const result = await savePurchaseOrderForWorkspace(input);
      const isChanged = !result.ok && result.refusals.some(({ code }) => CHANGED_CODES.includes(code));
      return { result, now: isChanged && order ? await readOrder(order.id).catch(() => null) : null };
    },
    onSuccess: ({ result, now }, sent) => {
      if (result.ok) {
        onSaved(result.data.orderId);
        return;
      }
      const found = sent.found(result.refusals);
      const missingRate = result.refusals.find(({ code }) => code === "exchange-rate-unavailable")?.details;
      const { from, to, date } = missingRate ?? {};
      // On the order as it is now, unless it can no longer take what was typed.
      if (form && now && isOrderOpen(now) === isOrderOpen(form.stored)) {
        const rebased = rebaseOrderForm(form, now);
        show(rebased);
        refuse(problemsLeft(rebased, found), recordEditCopy.recordChanged);
        return;
      }
      const hasPlace = found.some(({ line, fields }) => line !== null || fields.length > 0);
      refuse(found, hasPlace && !missingRate ? recordEditCopy.checkMarked : describe({ line: null, fields: [], code: result.error }));
      if (from && to && date) onRateRequired({ from, to, date }, () => saveMutation.mutate(sent));
    },
    onError: () => refuse([], getErrorMessage("database-unavailable"))
  });

  function save() {
    if (!read) return;
    if (read.problems.length > 0) {
      refuse(read.problems, recordEditCopy.checkMarked);
      return;
    }
    setProblems([]);
    setError(null);
    const { input, places } = read;
    const platform = form?.text.platform.trim();
    saveMutation.mutate({
      supplierPlatform:
        remembersPlatform && platform && addedSupplier ? { id: addedSupplier.id, defaultPlatform: platform } : null,
      input: { workspaceSlug, timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone, ...input },
      found: (refusals) => placeRefusals(refusals, places)
    });
  }

  function change(next: OrderForm, line: string | null, fields: string[]) {
    setForm(next);
    setProblems((found) => withoutProblemsAt(found, line, fields));
    setError(null);
  }

  const describe = (problem: EditProblem, current: OrderForm | null = form, isCost = false) =>
    describeOrderProblem(problem, { copy, form: current, isCost, getErrorMessage });

  const title = order ? [copy.editOrder, order.orderNumber ?? order.supplierName].join(" ") : copy.newOrderTitle;

  return (
    <>
      <RecordEditDialog
        canSave={read !== null && (order === null || read.count > 0)}
        changeCount={read?.count ?? 0}
        closeLabel={copy.close}
        error={error}
        fields={form ? renderFields(form) : null}
        figures={form ? <OrderFigures copy={copy} form={form} /> : null}
        isSaving={saveMutation.isPending}
        placeholder={form ? undefined : orderQuery.isError ? copy.loadError : recordEditCopy.loading}
        refusedSaves={refusedSaves}
        saveLabel={order ? copy.saveOrder : copy.createOrder}
        state={state}
        title={title}
        titleId="purchase-order-dialog-title"
        onClose={onClose}
        onSave={save}
      >
        {form ? (
          <>
            <OrderItems
              copy={copy}
              form={form}
              reasons={(line) => lineReasons(form, line, itemFieldLabels(copy, form), false)}
              workspaceSlug={workspaceSlug}
              onAddSeveral={() => setIsAddingSeveral(true)}
              onChange={change}
            />
            <OrderCosts
              copy={copy}
              form={form}
              reasons={(line) => lineReasons(form, line, costFieldLabels(copy, form), true)}
              onChange={change}
            />
          </>
        ) : null}
      </RecordEditDialog>

      {form && isAddingSeveral !== null ? (
        <MultiAddToPODialog
          copy={copy.multiAdd}
          existingParts={
            new Map(form.items.flatMap((line) => (line.part && !line.isRemoved ? [[line.part.id, line.text.quantity]] : [])))
          }
          open={isAddingSeveral}
          workspaceSlug={workspaceSlug}
          onAdd={(added) => setForm((current) => current && addParts(current, added))}
          onClose={() => setIsAddingSeveral(false)}
        />
      ) : null}
    </>
  );

  function lineReasons(current: OrderForm, line: string, labels: Record<string, string>, isCost: boolean): LineReason[] {
    return problems
      .filter((problem) => problem.line === line)
      .map((problem) => {
        const names = problem.fields.map((field) => labels[field] ?? field).join(", ");
        const reason = describe(problem, current, isCost);
        return { fields: problem.fields, text: names ? `${names}: ${reason}` : reason };
      });
  }

  function renderFields(current: OrderForm) {
    const isOpen = isOrderOpen(current.stored);
    const errorAt = (field: OrderField) => {
      const problem = problems.find(({ line, fields }) => line === null && fields.includes(field));
      return problem && describe({ ...problem, fields: [field] }, current);
    };
    const field = (name: OrderField) => ({
      error: errorAt(name),
      value: current.text[name],
      onValueChange: (value: string) => change(setOrderField(current, name, value), null, [name])
    });

    return (
      <div className="grid gap-3">
        {isOpen ? null : <p className="text-sm text-[var(--color-text-secondary)]">{copy.orderLockedFieldsNotice}</p>}
        <div className="grid grid-cols-[repeat(4,minmax(0,1fr))_minmax(0,1.4fr)] gap-x-4 gap-y-2">
          <div className="grid content-start gap-2">
            <LabelWithError error={errorAt("supplierId")} htmlFor="po-edit-supplier">
              {copy.supplier}
            </LabelWithError>
            <SupplierPickerCombobox
              offersNew
              disabled={!isOpen}
              initialValue={startSupplier}
              inputId="po-edit-supplier"
              isInvalid={errorAt("supplierId") !== undefined}
              loadingLabel={copy.loadingSuppliers}
              noItemsLabel={copy.noSuppliers}
              placeholder={copy.chooseSupplier}
              workspaceSlug={workspaceSlug}
              onSupplierClear={() => change(setOrderSupplier(current, null), null, ["supplierId"])}
              onSupplierSelect={(supplier, added) => {
                // Adding one takes a moment, in which other fields may be typed in: not on `current`.
                setForm((now) => {
                  if (!now) return now;
                  const chosen = setOrderSupplier(now, supplier);
                  return now.stored ? chosen : fillSupplierDefaults(chosen, supplier, defaults, added);
                });
                setProblems((found) => withoutProblemsAt(found, null, ["supplierId", "currency", "taxRate"]));
                setError(null);
                setAddedSupplier(added && !current.stored && !supplier.defaultPlatform ? supplier : null);
                setRemembersPlatform(false);
              }}
            />
          </div>
          <RecordTextField
            {...field("orderNumber")}
            disabled={!isOpen}
            id="po-edit-number"
            label={copy.orderNumber}
            placeholder={isNumbering ? "…" : copy.orderNumberPlaceholder}
          />
          <RecordTextField
            {...field("supplierOrderNumber")}
            id="po-edit-supplier-number"
            label={copy.supplierOrderNumber}
            placeholder={copy.supplierOrderNumberPlaceholder}
          />
          <div className="grid content-start gap-1.5">
            <PurchaseOrderPlatformInput
              {...field("platform")}
              id="po-edit-platform"
              label={copy.platform}
              placeholder={copy.platformPlaceholder}
              workspaceSlug={workspaceSlug}
            />
            {addedSupplier && current.text.platform.trim() ? (
              <label className="flex cursor-pointer items-center gap-2 text-sm text-[var(--color-text-secondary)]">
                <input
                  checked={remembersPlatform}
                  className="h-4 w-4 shrink-0 accent-[var(--color-accent)]"
                  type="checkbox"
                  onChange={(event) => setRemembersPlatform(event.target.checked)}
                />
                {supplierPickerCopy.rememberPlatform
                  .replace("{platform}", () => current.text.platform.trim())
                  .replace("{name}", () => addedSupplier.name)}
              </label>
            ) : null}
          </div>
          <div className="row-span-2">
            <RecordNotesField {...field("notes")} id="po-edit-notes" label={copy.notes} placeholder={copy.notesPlaceholder} />
          </div>
          {current.stored ? (
            <>
              <RecordFixedField label={copy.currency}>{current.stored.currency ?? copy.noAttribute}</RecordFixedField>
              <RecordFixedField label={copy.priceEntryMode}>
                {isGrossOrder(current) ? copy.priceEntryModeGross : copy.priceEntryModeNet}
              </RecordFixedField>
            </>
          ) : (
            <>
              <RecordSelectField
                {...field("currency")}
                id="po-edit-currency"
                label={copy.currency}
                options={[
                  { value: "", label: copy.chooseCurrency },
                  // A supplier's or the workspace's own may be a code the list does not have.
                  ...[...new Set([current.text.currency, ...CURRENCIES.map(({ code }) => code)])]
                    .filter(Boolean)
                    .map((code) => ({ value: code, label: code }))
                ]}
              />
              <RecordSelectField
                {...field("priceEntryMode")}
                id="po-edit-price-entry-mode"
                label={copy.priceEntryMode}
                options={[
                  { value: "net", label: copy.priceEntryModeNet },
                  { value: "gross", label: copy.priceEntryModeGross }
                ]}
              />
            </>
          )}
          <RecordTextField
            {...field("taxRate")}
            disabled={!isOpen}
            id="po-edit-tax-rate"
            inputMode="decimal"
            label={copy.taxRate}
            placeholder={copy.taxRatePlaceholder}
          />
          {current.stored?.status === "ORDERED" ? (
            <RecordTextField
              {...field("orderedAt")}
              disabled={!isOpen}
              id="po-edit-ordered-at"
              label={copy.orderedAt}
              type="datetime-local"
            />
          ) : null}
        </div>
      </div>
    );
  }
}

/** One save, as it is sent and, once a missing rate was given, sent again. */
type Sent = {
  input: SaveOrderInput;
  found: (refusals: Refusals) => EditProblem[];
  supplierPlatform: { id: string; defaultPlatform: string } | null;
};
type Refusals = Extract<Awaited<ReturnType<typeof savePurchaseOrderForWorkspace>>, { ok: false }>["refusals"];

function itemFieldLabels(copy: PurchaseOrderDialogCopy, form: OrderForm): Record<ItemField, string> {
  const isGross = isGrossOrder(form);
  return {
    description: copy.itemDescription,
    supplierSku: copy.supplierSku,
    quantity: copy.quantity,
    unitPrice: isGross ? copy.grossUnitPrice : copy.unitPrice,
    taxRate: copy.taxRateShort,
    lineTotal: isGross ? copy.grossLineTotal : copy.lineTotal,
    notes: copy.note
  };
}

function costFieldLabels(copy: PurchaseOrderDialogCopy, form: OrderForm): Record<CostField, string> {
  return {
    label: copy.costLabel,
    taxRate: copy.taxRateShort,
    currency: copy.currency,
    rateDate: copy.costRateDay,
    amount: isGrossOrder(form) ? copy.costAmountGross : copy.costAmount
  };
}

type LinesProps = {
  copy: PurchaseOrderDialogCopy;
  form: OrderForm;
  reasons: (line: string) => LineReason[];
  onChange: (form: OrderForm, line: string | null, fields: string[]) => void;
};

function OrderItems({
  copy,
  form,
  reasons,
  workspaceSlug,
  onAddSeveral,
  onChange
}: LinesProps & { workspaceSlug: string; onAddSeveral: () => void }) {
  const [partQuery, setPartQuery] = useState("");
  const isOpen = isOrderOpen(form.stored);
  const labels = itemFieldLabels(copy, form);
  const columns: LineColumn[] = [
    { id: "part", label: copy.part },
    { id: "supplierSku", label: labels.supplierSku, className: "w-44" },
    { id: "quantity", label: labels.quantity, align: "right", className: "w-28" },
    { id: "unitPrice", label: labels.unitPrice, align: "right", className: "w-36" },
    { id: "taxRate", label: labels.taxRate, align: "right", className: "w-24" },
    { id: "lineTotal", label: labels.lineTotal, align: "right", className: "w-36" },
    { id: "notes", label: labels.notes, className: "w-56" }
  ];

  function add(part: Parameters<typeof addItem>[1]) {
    const added = addItem(form, part);
    onChange(added.form, added.key, []);
    focusLineField(added.key, part ? "quantity" : "description");
  }

  return (
    <LineEditSection
      columns={columns}
      controls={
        isOpen ? (
          <>
            <div className="w-96 max-w-full" data-line-add="">
              <PartPickerCombobox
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
            <button className={tableBarButtonClassName} type="button" onClick={() => add(null)}>
              {copy.addOtherItem}
            </button>
            <button className={`${tableBarButtonClassName} ml-auto`} type="button" onClick={onAddSeveral}>
              {copy.addMultipleItems}
            </button>
          </>
        ) : null
      }
      count={form.items.length}
      emptyText={copy.noItemsToEdit}
      title={copy.items}
    >
      {form.items.map((line) => (
        <ItemRow
          key={line.key}
          columnCount={columns.length}
          copy={copy}
          form={form}
          isOpen={isOpen}
          labels={labels}
          line={line}
          reasons={reasons(line.key)}
          onChange={onChange}
        />
      ))}
    </LineEditSection>
  );
}

const PRICE_FIELDS: ItemField[] = ["quantity", "unitPrice", "lineTotal"];

function ItemRow({
  columnCount,
  copy,
  form,
  isOpen,
  labels,
  line,
  reasons,
  onChange
}: Omit<LinesProps, "reasons"> & {
  columnCount: number;
  isOpen: boolean;
  labels: Record<ItemField, string>;
  line: ItemLine;
  reasons: LineReason[];
}) {
  const { key, part, stored } = line;
  const text = shownItemTexts(form, line);
  const cell = (field: ItemField) => ({
    field,
    label: labels[field],
    value: text[field],
    onValueChange: (value: string) =>
      onChange(setItemField(form, key, field, value), key, PRICE_FIELDS.includes(field) ? PRICE_FIELDS : [field])
  });
  const isPriceKept = stored && PRICE_FIELDS.every((field) => !storedText(form, key, field).isChanged);

  return (
    <LineEditRow
      columnCount={columnCount}
      isReadOnly={!isOpen}
      isRemoved={line.isRemoved}
      line={key}
      name={part ? part.catalogNumber : text.description || copy.nonInventoryItem}
      reasons={reasons}
      removeLabel={copy.removeItem}
      onKeep={() => onChange({ ...form, items: keepLine(form.items, key) }, key, [])}
      onRemove={() => onChange({ ...form, items: removeLine(form.items, key) }, key, [])}
    >
      {part ? (
        <LineNameCell>
          <p
            className="truncate py-1.5"
            title={[part.catalogNumber, part.manufacturerName, part.description].filter(Boolean).join(" · ")}
          >
            <span className="font-medium text-[var(--color-text-primary)]">{part.catalogNumber}</span>
            <span className="text-[var(--color-text-muted)]">
              {[" ", part.manufacturerName, part.description && ` · ${part.description}`].filter(Boolean).join("")}
            </span>
          </p>
        </LineNameCell>
      ) : (
        <LineTextCell {...cell("description")} placeholder={isOpen ? copy.itemDescriptionPlaceholder : undefined}>
          <span className="text-xs text-[var(--color-text-muted)]">{copy.nonInventoryItem}</span>
        </LineTextCell>
      )}
      <LineTextCell {...cell("supplierSku")} />
      <LineTextCell {...cell("quantity")} align="right" inputMode="decimal" />
      <LineTextCell {...cell("unitPrice")} align="right" inputMode="decimal">
        {isPriceKept && stored.priceEstimated ? (
          <span className="text-xs text-[var(--color-warning)]" title={copy.priceEstimatedHelp}>
            {copy.priceEstimated}
          </span>
        ) : null}
      </LineTextCell>
      <LineTextCell {...cell("taxRate")} align="right" inputMode="decimal" placeholder={form.text.taxRate.trim() || "0"} />
      <LineTextCell {...cell("lineTotal")} align="right" inputMode="decimal" />
      <LineTextCell {...cell("notes")} />
    </LineEditRow>
  );
}

function OrderCosts({ copy, form, reasons, onChange }: LinesProps) {
  const isOpen = isOrderOpen(form.stored);
  const labels = costFieldLabels(copy, form);
  const columns: LineColumn[] = [
    { id: "label", label: labels.label },
    { id: "taxRate", label: labels.taxRate, align: "right", className: "w-24" },
    { id: "currency", label: labels.currency, className: "w-28" },
    { id: "rateDate", label: labels.rateDate, className: "w-56" },
    { id: "amount", label: labels.amount, align: "right", className: "w-36" }
  ];

  return (
    <LineEditSection
      columns={columns}
      controls={
        isOpen ? (
          <button
            className={tableBarButtonClassName}
            data-line-add=""
            type="button"
            onClick={() => {
              const added = addCost(form);
              onChange(added.form, added.key, []);
              focusLineField(added.key, "label");
            }}
          >
            {copy.addAdditionalCost}
          </button>
        ) : null
      }
      count={form.costs.length}
      emptyText={copy.additionalCostsEmpty}
      title={copy.additionalCosts}
    >
      {form.costs.map((line) => (
        <CostRow
          key={line.key}
          columnCount={columns.length}
          copy={copy}
          form={form}
          isOpen={isOpen}
          labels={labels}
          line={line}
          reasons={reasons(line.key)}
          onChange={onChange}
        />
      ))}
    </LineEditSection>
  );
}

function CostRow({
  columnCount,
  copy,
  form,
  isOpen,
  labels,
  line,
  reasons,
  onChange
}: Omit<LinesProps, "reasons"> & {
  columnCount: number;
  isOpen: boolean;
  labels: Record<CostField, string>;
  line: CostLine;
  reasons: LineReason[];
}) {
  const { key, stored, text } = line;
  const cell = (field: CostField) => ({
    field,
    label: labels[field],
    value: text[field],
    onValueChange: (value: string) =>
      onChange(setCostField(form, key, field, value), key, field === "currency" ? ["currency", "rateDate"] : [field])
  });
  const keepsRate = stored?.exchangeRate && stored.entered?.currency === text.currency;

  return (
    <LineEditRow
      columnCount={columnCount}
      isReadOnly={!isOpen}
      isRemoved={line.isRemoved}
      line={key}
      name={text.label || copy.costLabel}
      reasons={reasons}
      removeLabel={copy.removeCost}
      onKeep={() => onChange({ ...form, costs: keepLine(form.costs, key) }, key, [])}
      onRemove={() => onChange({ ...form, costs: removeLine(form.costs, key) }, key, [])}
    >
      <LineTextCell {...cell("label")} placeholder={isOpen ? copy.costLabelPlaceholder : undefined} />
      <LineTextCell {...cell("taxRate")} align="right" inputMode="decimal" placeholder={form.text.taxRate.trim() || "0"} />
      {/* The order's and the cost's own may be codes the list does not have. */}
      <LineSelectCell
        {...cell("currency")}
        options={[...new Set([orderCurrency(form), text.currency, ...CURRENCIES.map(({ code }) => code)])]}
      />
      {isOpen && hasOwnRate(form, text.currency) ? (
        <LineTextCell {...cell("rateDate")} type="date">
          <span className="text-xs text-[var(--color-text-muted)]">
            {keepsRate ? copy.costRateDayKept : copy.costRateDayToday}
          </span>
        </LineTextCell>
      ) : (
        <td />
      )}
      <LineTextCell {...cell("amount")} align="right" inputMode="decimal" />
    </LineEditRow>
  );
}

/** The order's totals as they are typed. */
function OrderFigures({ copy, form }: { copy: PurchaseOrderDialogCopy; form: OrderForm }) {
  const { net, gross, costsLeftOut } = orderFormTotals(form);
  const amount = (value: string | null) => (value === null ? copy.noAttribute : [value, form.text.currency].filter(Boolean).join(" "));

  return (
    <>
      <p className="flex flex-wrap gap-x-6">
        <span>
          {copy.totalNetValue} <span className="font-mono text-[var(--color-text-primary)]">{amount(net)}</span>
        </span>
        <span>
          {copy.totalGrossValue}{" "}
          <span className="font-mono font-semibold text-[var(--color-text-primary)]">{amount(gross)}</span>
        </span>
      </p>
      {costsLeftOut > 0 ? (
        <p className="text-xs text-[var(--color-text-muted)]">{copy.costsLeftOut.replace("{count}", String(costsLeftOut))}</p>
      ) : null}
    </>
  );
}
