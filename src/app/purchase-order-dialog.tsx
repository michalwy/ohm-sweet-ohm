"use client";

import { useState, type ReactNode } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";

import { CURRENCIES } from "@/app/currencies";
import { tableBarButtonClassName, tableBarFieldClassName } from "@/app/detail-tab-content";
import { LabelWithError } from "@/app/dialog-shell";
import { sortableNumber } from "@/app/inner-list-layout";
import {
  focusLineField,
  LineEditRow,
  LineEditSection,
  LineInfoCell,
  LinePartCell,
  LineSelectCell,
  LineTextCell,
  type LineColumn,
  type LineReason
} from "@/app/line-edit-table";
import { EquipmentRecordSelect } from "@/app/equipment-record-select";
import { MultiAddPartsDialog, type MultiAddPartsCopy } from "@/app/multi-add-parts-dialog";
import { orderEquipmentCopy } from "@/app/order-equipment-copy";
import { ParcelLink } from "@/app/parcel-link";
import { PartPickerCombobox } from "@/app/part-picker-combobox";
import { PurchaseOrderPlatformInput } from "@/app/purchase-order-platform-input";
import type { PurchaseOrderParcelsCopy } from "@/app/purchase-order-parcels";
import { describeOrderProblem, type PurchaseOrderProblemCopy } from "@/app/purchase-order-problems";
import {
  RecordEditDialog,
  RecordFixedField,
  RecordNotesField,
  RecordSelectField,
  RecordTextField
} from "@/app/record-edit-dialog";
import { SupplierPickerCombobox } from "@/app/supplier-picker-combobox";
import { supplierPickerCopy } from "@/app/supplier-picker-copy";
import { useRecordEdit, type RecordRules } from "@/app/use-record-edit";
import { PARCEL_CARRIERS, parcelCarrierName, takesParcels, toParcelCarrier, type ParcelField } from "@/lib/parcels";
import {
  addCost,
  addEquipment,
  addItem,
  addParcel,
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
  readOrderForm,
  rebaseOrderForm,
  setCostField,
  setItemField,
  setLineEquipment,
  setOrderField,
  setOrderSupplier,
  setParcelField,
  shownItemTexts,
  showsParcels,
  storedText,
  typedParcelLink,
  type CostField,
  type CostLine,
  type ItemField,
  type ItemLine,
  type NewOrderDefaults,
  type OrderField,
  type OrderForm,
  type ParcelLine,
  type ReadOrderForm
} from "@/lib/purchaseOrderForm";
import { keepLine, placeRefusals, removeLine } from "@/lib/recordEdit";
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
  multiAdd: MultiAddPartsCopy;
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
  parcels: PurchaseOrderParcelsCopy;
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

const RULES: Omit<RecordRules<PurchaseOrderDetail, OrderForm, ReadOrderForm>, "open"> = {
  read: readOrderForm,
  rebase: rebaseOrderForm,
  lines: ({ items, costs, parcels }) => [...items, ...costs, ...parcels],
  storedText,
  goneCodes: ["purchase-order-item-not-found", "additional-cost-not-found", "parcel-not-found"],
  canRebase: (form, now) => isOrderOpen(now) === isOrderOpen(form.stored)
};

/**
 * Edits a whole purchase order: its fields, items, additional costs and parcels, with one save (#805).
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
  // Null until it is asked for the first time: its list of parts is not read for nothing.
  const [isAddingSeveral, setIsAddingSeveral] = useState<boolean | null>(null);
  // What the supplier field starts with; it keeps the text that is typed in it to itself.
  const [startSupplier, setStartSupplier] = useState<{ id: string; name: string } | null>(null);

  // Of a supplier added from here for a new order: whether its orders start with the platform (#782).
  const [addedSupplier, setAddedSupplier] = useState<{ id: string; name: string } | null>(null);
  const [remembersPlatform, setRemembersPlatform] = useState(false);
  const queryClient = useQueryClient();

  const edit = useRecordEdit({
    queryKey: ["purchase-order-detail", workspaceSlug, order?.id, "edit"],
    readRecord: order ? () => readOrder(workspaceSlug, order.id) : null,
    startForm: () => newOrderForm(defaults),
    rules: { ...RULES, open: (stored) => openOrderForm(stored, defaults.primaryCurrency) },
    loadError: copy.loadError,
    describeProblem: (problem, current) => describeOrderProblem(problem, { copy, form: current, getErrorMessage }),
    getErrorMessage,
    onShow: (next) => setStartSupplier({ id: next.text.supplierId, name: next.supplierName }),
    onRefused: (refusals, saveAgain) => {
      const { from, to, date } = refusals.find(({ code }) => code === "exchange-rate-unavailable")?.details ?? {};
      if (!from || !to || !date) return false;
      onRateRequired({ from, to, date }, saveAgain);
      return true;
    },
    onSaved: ({ orderId }: { orderId: string }) => onSaved(orderId)
  });
  const { form, setForm, change } = edit;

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

  function save() {
    const platform = form?.text.platform.trim();
    const supplierPlatform =
      remembersPlatform && platform && addedSupplier ? { id: addedSupplier.id, defaultPlatform: platform } : null;
    edit.save(({ input, places }) => ({
      send: async () => {
        // Before the order: refused, it leaves no order behind, and saving again repeats it safely.
        if (supplierPlatform) {
          const remembered = await setSupplierDefaultPlatformForWorkspace({ workspaceSlug, ...supplierPlatform });
          if (!remembered.ok) return { ok: false, error: remembered.error, refusals: [] };
          void queryClient.invalidateQueries({ queryKey: ["supplier-search", workspaceSlug] });
          void queryClient.invalidateQueries({ queryKey: ["organizations", workspaceSlug] });
        }
        const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
        return savePurchaseOrderForWorkspace({ workspaceSlug, timeZone, ...input });
      },
      place: (refusals) => placeRefusals(refusals, places)
    }));
  }

  const title = order ? [copy.editOrder, order.orderNumber ?? order.supplierName].join(" ") : copy.newOrderTitle;

  return (
    <>
      <RecordEditDialog
        {...edit.dialog}
        closeLabel={copy.close}
        fields={form ? renderFields(form) : null}
        figures={form ? <OrderFigures copy={copy} form={form} /> : null}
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
              reasons={(line) => edit.reasonsOf(line, { ...itemFieldLabels(copy, form), equipmentId: orderEquipmentCopy.target })}
              workspaceSlug={workspaceSlug}
              onAddSeveral={() => setIsAddingSeveral(true)}
              onChange={change}
            />
            <OrderCosts
              copy={copy}
              form={form}
              reasons={(line) => edit.reasonsOf(line, costFieldLabels(copy, form))}
              onChange={change}
            />
            {showsParcels(form) ? (
              <OrderParcels
                copy={copy}
                form={form}
                reasons={(line) => edit.reasonsOf(line, parcelFieldLabels(copy))}
                onChange={change}
              />
            ) : null}
          </>
        ) : null}
      </RecordEditDialog>

      {form && isAddingSeveral !== null ? (
        <MultiAddPartsDialog
          contextKey="add-to-po"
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

  function renderFields(current: OrderForm) {
    const isOpen = isOrderOpen(current.stored);
    const field = (name: OrderField) => ({
      error: edit.errorAt(name),
      value: current.text[name],
      onValueChange: (value: string) => change(setOrderField(current, name, value), null, [name])
    });

    return (
      <div className="grid gap-3">
        {isOpen ? null : <p className="text-sm text-[var(--color-text-secondary)]">{copy.orderLockedFieldsNotice}</p>}
        <div className="grid grid-cols-[repeat(4,minmax(0,1fr))_minmax(0,1.4fr)] gap-x-4 gap-y-3">
          <div className="grid grid-cols-1 content-start gap-2">
            <LabelWithError error={edit.errorAt("supplierId")} htmlFor="po-edit-supplier">
              {copy.supplier}
            </LabelWithError>
            <SupplierPickerCombobox
              offersNew
              disabled={!isOpen}
              initialValue={startSupplier}
              inputId="po-edit-supplier"
              isInvalid={edit.errorAt("supplierId") !== undefined}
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
                edit.clearProblems(null, ["supplierId", "currency", "taxRate"]);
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
          <div className="grid grid-cols-1 content-start gap-1.5">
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

async function readOrder(workspaceSlug: string, orderId: string) {
  const result = await getPurchaseOrderDetailForWorkspace({ workspaceSlug, orderId });
  if (!result.ok) throw new Error(result.error);
  return result.data;
}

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

const parcelFieldLabels = ({ parcels }: PurchaseOrderDialogCopy): Record<ParcelField, string> => ({
  carrier: parcels.carrier,
  trackingNumber: parcels.trackingNumber,
  trackingUrl: parcels.trackingLink
});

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
  const textOf = (field: ItemField) => (line: ItemLine) => shownItemTexts(form, line)[field];
  const numberOf = (field: ItemField) => (line: ItemLine) => sortableNumber(shownItemTexts(form, line)[field]);
  const columns: LineColumn<ItemLine>[] = [
    {
      id: "part",
      label: copy.part,
      isAlwaysShown: true,
      grows: true,
      defaultWidth: 260,
      sortBy: (line) => line.part?.catalogNumber ?? line.text.description
    },
    { id: "supplierSku", label: labels.supplierSku, defaultWidth: 160, sortBy: textOf("supplierSku") },
    { id: "quantity", label: labels.quantity, isAlwaysShown: true, align: "right", defaultWidth: 104, sortBy: numberOf("quantity") },
    { id: "unitPrice", label: labels.unitPrice, align: "right", defaultWidth: 136, sortBy: numberOf("unitPrice") },
    { id: "taxRate", label: labels.taxRate, align: "right", defaultWidth: 92, sortBy: numberOf("taxRate") },
    { id: "lineTotal", label: labels.lineTotal, align: "right", defaultWidth: 136, sortBy: numberOf("lineTotal") },
    { id: "notes", label: labels.notes, grows: true, defaultWidth: 180, sortBy: textOf("notes") }
  ];

  function add(added: ReturnType<typeof addItem>, field: ItemField) {
    onChange(added.form, added.key, []);
    focusLineField(added.key, field);
  }

  return (
    <LineEditSection
      columns={columns}
      controls={
        isOpen ? (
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
                  add(addItem(form, part), "quantity");
                }}
              />
            </div>
            <button
              className={tableBarButtonClassName}
              type="button"
              onClick={() => add(addEquipment(form), "description")}
            >
              {orderEquipmentCopy.equipment}
            </button>
            <button
              className={tableBarButtonClassName}
              type="button"
              onClick={() => add(addItem(form, null), "description")}
            >
              {copy.addOtherItem}
            </button>
            <button className={`${tableBarButtonClassName} ml-auto`} type="button" onClick={onAddSeveral}>
              {copy.addMultipleItems}
            </button>
          </>
        ) : null
      }
      emptyText={copy.noItemsToEdit}
      lines={form.items}
      listKey="purchase-order-edit-items"
      renderLine={(line) => (
        <ItemRow
          copy={copy}
          form={form}
          isOpen={isOpen}
          labels={labels}
          line={line}
          reasons={reasons(line.key)}
          workspaceSlug={workspaceSlug}
          onChange={onChange}
        />
      )}
      title={copy.items}
    />
  );
}

const PRICE_FIELDS: ItemField[] = ["quantity", "unitPrice", "lineTotal"];

function ItemRow({
  copy,
  form,
  isOpen,
  labels,
  line,
  reasons,
  workspaceSlug,
  onChange
}: Omit<LinesProps, "reasons"> & {
  isOpen: boolean;
  labels: Record<ItemField, string>;
  line: ItemLine;
  reasons: LineReason[];
  workspaceSlug: string;
}) {
  const { equipment, key, part, stored } = line;
  const kind = equipment ? orderEquipmentCopy.equipment : copy.nonInventoryItem;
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
      isReadOnly={!isOpen}
      isRemoved={line.isRemoved}
      line={key}
      name={part ? part.catalogNumber : text.description || kind}
      reasons={reasons}
      removeLabel={copy.removeItem}
      onKeep={() => onChange({ ...form, items: keepLine(form.items, key) }, key, [])}
      onRemove={() => onChange({ ...form, items: removeLine(form.items, key) }, key, [])}
      cells={{
        part: part ? (
          <LinePartCell part={part} />
        ) : (
          <LineTextCell
            {...cell("description")}
            placeholder={
              isOpen ? (equipment ? orderEquipmentCopy.namePlaceholder : copy.itemDescriptionPlaceholder) : undefined
            }
          >
            {equipment && !stored ? (
              // What a line buys is fixed once it is saved.
              <>
                <span id={`${key}-equipment-label`} className="sr-only">
                  {orderEquipmentCopy.target}
                </span>
                <EquipmentRecordSelect
                  known={equipment.record}
                  name={`${key}-equipment`}
                  none={orderEquipmentCopy.newEquipment}
                  selectedId={equipment.record?.id ?? ""}
                  workspaceSlug={workspaceSlug}
                  onSelect={(record) => onChange(setLineEquipment(form, key, record), key, ["description", "equipmentId"])}
                />
              </>
            ) : (
              <span className="text-xs text-[var(--color-text-muted)]">
                {equipment?.record
                  ? orderEquipmentCopy.moreOf.replace("{name}", () => equipment.record!.name)
                  : kind}
              </span>
            )}
          </LineTextCell>
        ),
        supplierSku: <LineTextCell {...cell("supplierSku")} />,
        quantity: <LineTextCell {...cell("quantity")} align="right" inputMode="decimal" />,
        unitPrice: (
          <LineTextCell {...cell("unitPrice")} align="right" inputMode="decimal">
            {isPriceKept && stored.priceEstimated ? (
              <span className="text-xs text-[var(--color-warning)]" title={copy.priceEstimatedHelp}>
                {copy.priceEstimated}
              </span>
            ) : null}
          </LineTextCell>
        ),
        taxRate: (
          <LineTextCell {...cell("taxRate")} align="right" inputMode="decimal" placeholder={form.text.taxRate.trim() || "0"} />
        ),
        lineTotal: <LineTextCell {...cell("lineTotal")} align="right" inputMode="decimal" />,
        notes: <LineTextCell {...cell("notes")} />
      }}
    />
  );
}

function OrderCosts({ copy, form, reasons, onChange }: LinesProps) {
  const isOpen = isOrderOpen(form.stored);
  const labels = costFieldLabels(copy, form);
  const textOf = (field: CostField) => (line: CostLine) => line.text[field];
  const columns: LineColumn<CostLine>[] = [
    { id: "label", label: labels.label, isAlwaysShown: true, grows: true, defaultWidth: 260, sortBy: textOf("label") },
    {
      id: "taxRate",
      label: labels.taxRate,
      align: "right",
      defaultWidth: 92,
      sortBy: (line) => sortableNumber(line.text.taxRate)
    },
    { id: "currency", label: labels.currency, defaultWidth: 112, sortBy: textOf("currency") },
    { id: "rateDate", label: labels.rateDate, defaultWidth: 224 },
    {
      id: "amount",
      label: labels.amount,
      isAlwaysShown: true,
      align: "right",
      defaultWidth: 144,
      sortBy: (line) => sortableNumber(line.text.amount)
    }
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
      emptyText={copy.additionalCostsEmpty}
      lines={form.costs}
      listKey="purchase-order-edit-costs"
      renderLine={(line) => (
        <CostRow
          copy={copy}
          form={form}
          isOpen={isOpen}
          labels={labels}
          line={line}
          reasons={reasons(line.key)}
          onChange={onChange}
        />
      )}
      title={copy.additionalCosts}
    />
  );
}

function CostRow({
  copy,
  form,
  isOpen,
  labels,
  line,
  reasons,
  onChange
}: Omit<LinesProps, "reasons"> & {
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
      isReadOnly={!isOpen}
      isRemoved={line.isRemoved}
      line={key}
      name={text.label || copy.costLabel}
      reasons={reasons}
      removeLabel={copy.removeCost}
      onKeep={() => onChange({ ...form, costs: keepLine(form.costs, key) }, key, [])}
      onRemove={() => onChange({ ...form, costs: removeLine(form.costs, key) }, key, [])}
      cells={{
        label: <LineTextCell {...cell("label")} placeholder={isOpen ? copy.costLabelPlaceholder : undefined} />,
        taxRate: (
          <LineTextCell {...cell("taxRate")} align="right" inputMode="decimal" placeholder={form.text.taxRate.trim() || "0"} />
        ),
        // The order's and the cost's own may be codes the list does not have.
        currency: (
          <LineSelectCell
            {...cell("currency")}
            options={[...new Set([orderCurrency(form), text.currency, ...CURRENCIES.map(({ code }) => code)])]}
          />
        ),
        rateDate:
          isOpen && hasOwnRate(form, text.currency) ? (
            <LineTextCell {...cell("rateDate")} type="date">
              <span className="text-xs text-[var(--color-text-muted)]">
                {keepsRate ? copy.costRateDayKept : copy.costRateDayToday}
              </span>
            </LineTextCell>
          ) : null,
        amount: <LineTextCell {...cell("amount")} align="right" inputMode="decimal" />
      }}
    />
  );
}

/** The parcels the order comes in (#851). Unlike items and costs they can change after a receipt too. */
function OrderParcels({ copy, form, reasons, onChange }: LinesProps) {
  const canChange = form.stored !== null && takesParcels(form.stored.status);
  const labels = parcelFieldLabels(copy);
  const columns: LineColumn<ParcelLine>[] = [
    {
      id: "carrier",
      label: labels.carrier,
      isAlwaysShown: true,
      defaultWidth: 240,
      sortBy: (line) => parcelCarrierName(toParcelCarrier(line.text.carrier))
    },
    {
      id: "trackingNumber",
      label: labels.trackingNumber,
      isAlwaysShown: true,
      defaultWidth: 320,
      sortBy: (line) => line.text.trackingNumber
    },
    { id: "trackingUrl", label: labels.trackingUrl, grows: true, defaultWidth: 240 }
  ];

  return (
    <LineEditSection
      columns={columns}
      controls={
        canChange ? (
          <button
            className={tableBarButtonClassName}
            data-line-add=""
            type="button"
            onClick={() => {
              const added = addParcel(form);
              onChange(added.form, added.key, []);
              focusLineField(added.key, "trackingNumber");
            }}
          >
            {copy.parcels.add}
          </button>
        ) : null
      }
      emptyText={copy.parcels.none}
      lines={form.parcels}
      listKey="purchase-order-edit-parcels"
      renderLine={(line) => (
        <ParcelRow
          copy={copy}
          form={form}
          isOpen={canChange}
          labels={labels}
          line={line}
          reasons={reasons(line.key)}
          onChange={onChange}
        />
      )}
      title={copy.parcels.title}
    />
  );
}

function ParcelRow({
  copy,
  form,
  isOpen,
  labels,
  line,
  reasons,
  onChange
}: Omit<LinesProps, "reasons"> & {
  isOpen: boolean;
  labels: Record<ParcelField, string>;
  line: ParcelLine;
  reasons: LineReason[];
}) {
  const { key, text } = line;
  const cell = (field: ParcelField) => ({
    field,
    label: labels[field],
    value: text[field],
    // Another carrier needs something else, so the row's reasons no longer hold.
    onValueChange: (value: string) =>
      onChange(setParcelField(form, key, field, value), key, field === "carrier" ? Object.keys(labels) : [field])
  });
  const link = typedParcelLink(text);

  return (
    <LineEditRow
      isReadOnly={!isOpen}
      isRemoved={line.isRemoved}
      line={key}
      name={[parcelCarrierName(toParcelCarrier(text.carrier)), text.trackingNumber].filter(Boolean).join(" ")}
      reasons={reasons}
      removeLabel={copy.parcels.remove}
      onKeep={() => onChange({ ...form, parcels: keepLine(form.parcels, key) }, key, [])}
      onRemove={() => onChange({ ...form, parcels: removeLine(form.parcels, key) }, key, [])}
      cells={{
        carrier: (
          <LineSelectCell
            {...cell("carrier")}
            options={PARCEL_CARRIERS.map((carrier) => ({ value: carrier, label: parcelCarrierName(carrier) }))}
          />
        ),
        trackingNumber: <LineTextCell {...cell("trackingNumber")} />,
        trackingUrl:
          text.carrier === "OTHER" ? (
            <LineTextCell {...cell("trackingUrl")} placeholder={isOpen ? copy.parcels.trackingLinkPlaceholder : undefined} />
          ) : (
            <LineInfoCell>
              {link ? (
                <ParcelLink noNumberLabel="" parcel={{ trackingNumber: copy.parcels.trackingPage, trackingUrl: link }} />
              ) : null}
            </LineInfoCell>
          )
      }}
    />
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
