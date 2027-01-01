"use client";

import { useEffect, useRef, useState, type HTMLInputTypeAttribute, type ReactNode } from "react";
import { useMutation } from "@tanstack/react-query";

import { CURRENCIES } from "@/app/currencies";
import {
  dialogFieldGridClassName,
  DialogActions,
  DialogBody,
  DialogShell,
  getFieldInputClassName,
  LabelWithError,
  openDialog,
  submitForm
} from "@/app/dialog-shell";
import { describeEquipmentRefusal, equipmentCopy } from "@/app/equipment-copy";
import { formLocationSelectButtonClassName, LocationTreeSelect, type LocationTreeItem } from "@/app/location-tree-select";
import { SupplierPickerCombobox } from "@/app/supplier-picker-combobox";
import { isEquipmentGone } from "@/lib/equipment";
import {
  changeEquipmentForm,
  fillPriceDefaults,
  findEquipmentProblems,
  movesOrCounts,
  openEquipmentForm,
  readEquipmentChanges,
  readNewEquipment,
  type EquipmentForm,
  type EquipmentProblem,
  type PriceDefaults
} from "@/lib/equipmentForm";
import { addEquipmentAction, saveEquipmentAction } from "@/server/equipment/equipmentActions";
import type { EquipmentRecord } from "@/server/equipment/equipment";
import type { StorageLocationListItem } from "@/server/inventory/locationMutations";

const copy = equipmentCopy;

const problemTexts: Record<EquipmentProblem, { field: keyof EquipmentForm; text: string }> = {
  name: { field: "name", text: "Enter a name." },
  quantity: { field: "quantity", text: "Whole number ≥ 1." },
  priceMode: { field: "priceMode", text: "Choose net or gross." },
  warrantyMonths: { field: "warrantyMonths", text: "1 to 600 months." },
  warrantyMonthsDay: { field: "purchasedOn", text: "Needed to count the warranty." }
};

// As high as the location's button, so that a row is one line.
const controlClassName =
  "mt-1 h-10 w-full rounded-md border border-[var(--color-border-strong)] bg-[var(--color-bg-elevated)] px-3 text-sm text-[var(--color-text-primary)] outline-none transition placeholder:text-[var(--color-text-placeholder)] hover:border-[var(--color-border-hover)] focus:border-[var(--color-border-hover)] focus:ring-2 focus:ring-[var(--color-ring)]";

/** One field of the page's two windows. */
export function EquipmentField({
  children,
  error,
  id,
  label,
  wide
}: {
  children: ReactNode;
  error?: string;
  id: string;
  label: string;
  /** Over two of the three columns, or all of them. */
  wide?: "two" | "all";
}) {
  return (
    <div className={wide === "two" ? "sm:col-span-2" : wide === "all" ? "sm:col-span-full" : ""}>
      <LabelWithError error={error} htmlFor={id}>
        {label}
      </LabelWithError>
      {children}
    </div>
  );
}

export function EquipmentInput({
  hasError = false,
  id,
  onChange,
  suggestions,
  ...input
}: {
  hasError?: boolean;
  id: string;
  inputMode?: "decimal" | "numeric" | "url";
  onChange: (value: string) => void;
  placeholder?: string;
  suggestions?: string[];
  type?: HTMLInputTypeAttribute;
  value: string;
}) {
  return (
    <>
      <input
        {...input}
        aria-invalid={hasError || undefined}
        autoComplete="off"
        className={getFieldInputClassName(controlClassName, hasError)}
        id={id}
        list={suggestions && `${id}-suggestions`}
        onChange={(event) => onChange(event.target.value)}
      />
      {suggestions ? (
        <datalist id={`${id}-suggestions`}>
          {suggestions.map((suggestion) => (
            <option key={suggestion} value={suggestion} />
          ))}
        </datalist>
      ) : null}
    </>
  );
}

export function EquipmentTextarea({ id, value, onChange }: { id: string; value: string; onChange: (value: string) => void }) {
  return (
    <textarea
      className={`${controlClassName} h-auto min-h-20 py-2`}
      id={id}
      rows={3}
      value={value}
      onChange={(event) => onChange(event.target.value)}
    />
  );
}

export const equipmentSelectClassName = controlClassName;

function Section({ children, heading }: { children: ReactNode; heading: string }) {
  return (
    <fieldset className="mt-5 border-t border-[var(--color-border)] pt-3">
      <legend className="sr-only">{heading}</legend>
      <p aria-hidden="true" className="mb-3 text-sm font-semibold text-[var(--color-text-primary)]">
        {heading}
      </p>
      <div className={dialogFieldGridClassName}>{children}</div>
    </fieldset>
  );
}

/** Adds a record of equipment or changes one; its state has a window of its own. Mount it while it is open. */
export function EquipmentDialog({
  canReadLocations,
  canReadPurchases,
  categories,
  equipment,
  locationTree,
  locations,
  manufacturers,
  priceDefaults,
  workspaceSlug,
  onClose,
  onSaved
}: {
  canReadLocations: boolean;
  /** Without it the form has no purchase, and a save leaves the one there is as it is. */
  canReadPurchases: boolean;
  categories: string[];
  /** Null for a new one. */
  equipment: EquipmentRecord | null;
  locationTree: LocationTreeItem[];
  locations: StorageLocationListItem[];
  manufacturers: string[];
  priceDefaults: PriceDefaults;
  workspaceSlug: string;
  onClose: () => void;
  onSaved: (id: string) => void;
}) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const [opened] = useState(() => openEquipmentForm(equipment, priceDefaults));
  const [form, setForm] = useState(opened);
  // Nothing is marked as wrong before the first try to save.
  const [isChecked, setIsChecked] = useState(false);

  useEffect(() => {
    openDialog(dialogRef.current);
  }, []);

  const mutation = useMutation({
    mutationFn: async () => {
      const result = equipment
        ? await saveEquipmentAction({
            workspaceSlug,
            id: equipment.id,
            ...readEquipmentChanges(opened, form, canReadPurchases)
          })
        : await addEquipmentAction({ workspaceSlug, ...readNewEquipment(form, canReadPurchases) });
      if (!result.ok) throw new Error(result.error);
      return result.data;
    },
    onSuccess: ({ id }) => onSaved(id),
    // The window says itself what went wrong.
    onError: () => undefined
  });

  function change(changed: Partial<EquipmentForm>) {
    setForm((current) => changeEquipmentForm(current, changed));
    // What was refused is no longer what stands in the fields.
    if (mutation.isError) mutation.reset();
  }

  const problems = findEquipmentProblems(form, opened);
  const refusal = mutation.isError ? describeEquipmentRefusal(mutation.error.message) : undefined;
  function errorOf(field: keyof EquipmentForm) {
    const problem = isChecked ? problems.find((candidate) => problemTexts[candidate].field === field) : undefined;
    return problem ? problemTexts[problem].text : refusal?.field === field ? refusal.text : undefined;
  }

  /** The label, the error and the input of a field that is one line of text. */
  function textField(
    field: keyof EquipmentForm,
    label: string,
    {
      wide,
      ...input
    }: Partial<Omit<Parameters<typeof EquipmentInput>[0], "id" | "value" | "onChange">> & { wide?: "two" | "all" } = {}
  ) {
    const id = `equipment-${field}`;
    const error = errorOf(field);
    return (
      <EquipmentField error={error} id={id} label={label} wide={wide}>
        <EquipmentInput
          {...input}
          hasError={Boolean(error)}
          id={id}
          value={form[field]}
          onChange={(value) => change({ [field]: value })}
        />
      </EquipmentField>
    );
  }

  const hasPlace = canReadLocations && !(equipment && isEquipmentGone(equipment.state));
  const purchase = equipment?.purchase ?? null;
  const currencyCodes = [...new Set([form.currency, ...CURRENCIES.map(({ code }) => code)])];

  return (
    <DialogShell
      ref={dialogRef}
      closeLabel={copy.close}
      title={equipment ? copy.form.editTitle : copy.form.addTitle}
      titleId="equipment-dialog-title"
      widthClassName="w-[min(52rem,calc(100vw-2rem))]"
      onClose={onClose}
    >
      <form
        className="flex min-h-0 flex-1 flex-col"
        noValidate
        onSubmit={submitForm(() => {
          setIsChecked(true);
          if (problems.length === 0 && !mutation.isPending) mutation.mutate();
        })}
      >
        <DialogBody>
          <div className={dialogFieldGridClassName}>
            {textField("name", copy.name, { wide: "two" })}
            {textField("category", copy.category, { suggestions: categories, placeholder: copy.categoryPlaceholder })}
            {textField("manufacturerName", copy.manufacturer, { suggestions: manufacturers })}
            {textField("model", copy.model)}
            {textField("serialNumber", copy.serialNumber)}
            {hasPlace ? (
              <EquipmentField
                error={errorOf("locationId")}
                id="equipment-location-button"
                label={copy.location}
                wide="two"
              >
                <LocationTreeSelect
                  buttonClassName={formLocationSelectButtonClassName}
                  className="mt-1 w-full"
                  copy={copy.locationSelect}
                  emptyLabel={copy.noLocation}
                  locationTree={locationTree}
                  locations={locations}
                  name="equipment-location"
                  selectedId={form.locationId}
                  onSelectedIdChange={(locationId) => change({ locationId })}
                />
              </EquipmentField>
            ) : null}
            {textField("quantity", copy.quantity, { inputMode: "numeric", type: "number" })}
            {equipment && movesOrCounts(opened, form)
              ? textField("changeNote", copy.form.changeNote, {
                  wide: "all",
                  placeholder: copy.form.changeNotePlaceholder
                })
              : null}
          </div>

          {canReadPurchases && purchase?.purchaseOrderId ? (
            <Section heading={copy.purchaseHeading}>
              <p className="text-sm text-[var(--color-text-secondary)] sm:col-span-full">
                {copy.form.fromOrder.replace("{order}", () => purchase.orderNumber ?? purchase.supplierName ?? "")}
              </p>
            </Section>
          ) : canReadPurchases ? (
            <Section heading={copy.purchaseHeading}>
              <EquipmentField error={errorOf("supplierId")} id="equipment-supplier" label={copy.supplier} wide="two">
                <div className="mt-1">
                  <SupplierPickerCombobox
                    offersNew
                    initialValue={
                      purchase?.supplierId ? { id: purchase.supplierId, name: purchase.supplierName ?? "" } : null
                    }
                    inputId="equipment-supplier"
                    isInvalid={Boolean(errorOf("supplierId"))}
                    loadingLabel={copy.form.loadingSuppliers}
                    noItemsLabel={copy.form.noSuppliers}
                    placeholder={copy.form.chooseSupplier}
                    workspaceSlug={workspaceSlug}
                    onSupplierClear={() => change({ supplierId: "" })}
                    onSupplierSelect={({ id, currency, defaultPriceEntryMode, defaultTaxRate }) => {
                      change({ supplierId: id });
                      const priceMode =
                        defaultPriceEntryMode === "net" || defaultPriceEntryMode === "gross" ? defaultPriceEntryMode : undefined;
                      setForm((current) =>
                        fillPriceDefaults(current, { currency: currency ?? undefined, priceMode, taxRate: defaultTaxRate })
                      );
                    }}
                  />
                </div>
              </EquipmentField>
              {textField("purchasedOn", copy.purchasedOn, { type: "date" })}
              {textField("price", copy.price, { inputMode: "decimal" })}
              <EquipmentField error={errorOf("priceMode")} id="equipment-priceMode" label={copy.form.priceMode}>
                <select
                  className={getFieldInputClassName(controlClassName, Boolean(errorOf("priceMode")))}
                  id="equipment-priceMode"
                  value={form.priceMode}
                  onChange={(event) => change({ priceMode: event.target.value as EquipmentForm["priceMode"] })}
                >
                  {(["", "net", "gross"] as const)
                    .filter((mode) => mode !== "" || opened.priceMode === "")
                    .map((mode) => (
                      <option key={mode} value={mode}>
                        {copy.form.priceModes[mode]}
                      </option>
                    ))}
                </select>
              </EquipmentField>
              {textField("taxRate", copy.taxRate, { inputMode: "decimal", placeholder: "0" })}
              <EquipmentField error={errorOf("currency")} id="equipment-currency" label={copy.form.currency}>
                <select
                  className={controlClassName}
                  id="equipment-currency"
                  value={form.currency}
                  onChange={(event) => change({ currency: event.target.value })}
                >
                  {currencyCodes.map((code) => (
                    <option key={code}>{code}</option>
                  ))}
                </select>
              </EquipmentField>
              {textField("orderNumber", copy.orderNumber)}
            </Section>
          ) : null}

          <Section heading={copy.form.warrantyHeading}>
            {canReadPurchases
              ? textField("warrantyMonths", copy.form.warrantyMonths, {
                  inputMode: "numeric",
                  placeholder: copy.form.warrantyMonthsPlaceholder
                })
              : null}
            {textField("warrantyEndsOn", copy.warrantyEndsOn, { type: "date" })}
            {textField("manualUrl", copy.form.manualUrl, { inputMode: "url", placeholder: "https://", wide: "all" })}
            <EquipmentField id="equipment-notes" label={copy.notes} wide="all">
              <EquipmentTextarea id="equipment-notes" value={form.notes} onChange={(notes) => change({ notes })} />
            </EquipmentField>
          </Section>
        </DialogBody>
        <DialogActions
          actionLabel={equipment ? copy.form.save : copy.form.create}
          disabled={mutation.isPending}
          error={refusal && !refusal.field ? refusal.text : undefined}
          errorAlign="end"
        />
      </form>
    </DialogShell>
  );
}
