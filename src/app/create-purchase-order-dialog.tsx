"use client";

import { useCallback, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import {
  createPurchaseOrderForWorkspace,
  getNextOrderNumberForWorkspace,
} from "@/server/purchase-orders/purchaseOrderActions";
import {
  closeDialog,
  DialogActions,
  DialogBody,
  DialogShell,
  LabelWithError,
  submitForm
} from "@/app/dialog-shell";
import { setSupplierDefaultPlatformForWorkspace } from "@/server/organizations/organizationActions";
import { supplierPickerCopy } from "@/app/supplier-picker-copy";
import { SupplierPickerCombobox } from "@/app/supplier-picker-combobox";
import { CURRENCIES } from "@/app/currencies";
import { PurchaseOrderPlatformInput } from "@/app/purchase-order-platform-input";

export type CreatePurchaseOrderDialogCopy = {
  title: string;
  supplier: string;
  chooseSupplier: string;
  noSuppliers: string;
  orderNumber: string;
  orderNumberPlaceholder: string;
  currency: string;
  chooseCurrency: string;
  taxRate: string;
  taxRatePlaceholder: string;
  taxRateHelp: string;
  priceEntryMode: string;
  priceEntryModeNet: string;
  priceEntryModeGross: string;
  platform: string;
  platformPlaceholder: string;
  notes: string;
  notesPlaceholder: string;
  createOrder: string;
  cancel: string;
  close: string;
  supplierRequired: string;
  permissionDenied: string;
  requestFailed: string;
  invalidInput: string;
  orderNumberTaken: string;
  loadingSuppliers: string;
};

type CreatePurchaseOrderDialogProps = {
  dialogRef: React.RefObject<HTMLDialogElement | null>;
  isOpen: boolean;
  workspaceSlug: string;
  primaryCurrency?: string;
  workspaceDefaultPriceEntryMode?: "net" | "gross";
  workspaceDefaultTaxRate?: string | null;
  copy: CreatePurchaseOrderDialogCopy;
  onClose: () => void;
  onSuccess: (newOrderId: string) => void;
};

function getErrorMsg(copy: CreatePurchaseOrderDialogCopy, error: string) {
  if (error === "workspace-permission-denied") return copy.permissionDenied;
  if (error === "database-unavailable") return copy.requestFailed;
  if (error === "duplicate-order-number") return copy.orderNumberTaken;
  return copy.invalidInput;
}

function getString(formData: FormData, name: string) {
  const v = formData.get(name);
  return typeof v === "string" ? v.trim() : "";
}

export function CreatePurchaseOrderDialog({
  dialogRef,
  isOpen,
  workspaceSlug,
  primaryCurrency = "",
  workspaceDefaultPriceEntryMode = "net",
  workspaceDefaultTaxRate = null,
  copy,
  onClose,
  onSuccess,
}: CreatePurchaseOrderDialogProps) {
  const [formErrors, setFormErrors] = useState<Record<string, string>>({});
  const [formKey, setFormKey] = useState(0);
  const [currency, setCurrency] = useState(primaryCurrency);
  const [priceEntryMode, setPriceEntryMode] = useState<"net" | "gross">(workspaceDefaultPriceEntryMode);
  const [taxRate, setTaxRate] = useState(workspaceDefaultTaxRate ?? "");

  const [platform, setPlatform] = useState("");
  // Typed by hand, so no supplier's default replaces it.
  const [platformTyped, setPlatformTyped] = useState(false);
  const [addedSupplier, setAddedSupplier] = useState<{ id: string; name: string } | null>(null);
  const [rememberPlatform, setRememberPlatform] = useState(false);
  const queryClient = useQueryClient();

  const handleSupplierSelect = useCallback(
    (supplier: { id: string; name: string; currency: string | null; defaultPriceEntryMode: string | null; defaultTaxRate: string | null; defaultPlatform: string | null }, added: boolean) => {
      setFormErrors({});
      if (!platformTyped) setPlatform(supplier.defaultPlatform ?? "");
      setAddedSupplier(added && !supplier.defaultPlatform ? { id: supplier.id, name: supplier.name } : null);
      setRememberPlatform(false);
      if (added) {
        // A supplier added from here says only what it has a default for; the rest stays as typed.
        if (supplier.currency) setCurrency(supplier.currency);
        if (supplier.defaultPriceEntryMode === "net" || supplier.defaultPriceEntryMode === "gross") {
          setPriceEntryMode(supplier.defaultPriceEntryMode);
        }
        if (supplier.defaultTaxRate) setTaxRate(supplier.defaultTaxRate);
        return;
      }
      setCurrency(supplier.currency ?? primaryCurrency);
      setPriceEntryMode(
        (supplier.defaultPriceEntryMode === "gross" ? "gross" : supplier.defaultPriceEntryMode === "net" ? "net" : null)
        ?? workspaceDefaultPriceEntryMode
      );
      setTaxRate(supplier.defaultTaxRate ?? workspaceDefaultTaxRate ?? "");
    },
    [platformTyped, primaryCurrency, workspaceDefaultPriceEntryMode, workspaceDefaultTaxRate]
  );

  const orderNumberQuery = useQuery({
    queryKey: ["next-order-number", workspaceSlug, formKey],
    queryFn: async () => {
      const result = await getNextOrderNumberForWorkspace({ workspaceSlug });
      return result.ok ? result.data.orderNumber : "";
    },
    enabled: isOpen,
    staleTime: 0,
  });

  const createMutation = useMutation({
    mutationFn: async ({
      platformToRemember,
      ...order
    }: Parameters<typeof createPurchaseOrderForWorkspace>[0] & { platformToRemember: string | null }) => {
      // Before the order: refused, it leaves no order behind, and saving again repeats it safely.
      if (platformToRemember) {
        const { workspaceSlug, supplierId: id } = order;
        const saved = await setSupplierDefaultPlatformForWorkspace({
          workspaceSlug,
          id,
          defaultPlatform: platformToRemember
        });
        if (!saved.ok) return saved;
        void queryClient.invalidateQueries({ queryKey: ["supplier-search", workspaceSlug] });
        void queryClient.invalidateQueries({ queryKey: ["organizations", workspaceSlug] });
      }
      return createPurchaseOrderForWorkspace(order);
    },
    onSuccess: (result) => {
      if (!result.ok) {
        setFormErrors({ submit: getErrorMsg(copy, result.error) });
        return;
      }
      setFormErrors({});
      setFormKey((k) => k + 1);
      onSuccess(result.data.orderId);
    },
  });

  function handleClose() {
    closeDialog(dialogRef.current);
    setFormErrors({});
    setCurrency(primaryCurrency);
    setPriceEntryMode(workspaceDefaultPriceEntryMode);
    setTaxRate(workspaceDefaultTaxRate ?? "");
    setPlatform("");
    setPlatformTyped(false);
    setAddedSupplier(null);
    setRememberPlatform(false);
    onClose();
  }

  function handleSubmit(formData: FormData) {
    const supplierId = getString(formData, "supplierId");
    if (!supplierId) {
      setFormErrors({ supplier: copy.supplierRequired });
      return;
    }
    createMutation.mutate({
      workspaceSlug,
      supplierId,
      orderNumber: getString(formData, "orderNumber") || null,
      currency: getString(formData, "currency") || null,
      taxRate: taxRate || null,
      priceEntryMode,
      platform: platform.trim() || null,
      platformToRemember: rememberPlatform && supplierId === addedSupplier?.id ? platform.trim() || null : null,
      notes: getString(formData, "notes") || null,
    });
  }

  return (
    <DialogShell
      ref={dialogRef}
      closeLabel={copy.close}
      title={copy.title}
      titleId="create-purchase-order-dialog-title"
      widthClassName="w-[min(32rem,calc(100vw-3rem))]"
      onClose={handleClose}
    >
      {isOpen ? (
        <form
          key={formKey}
          onSubmit={submitForm(handleSubmit)}
          className="flex min-h-0 flex-1 flex-col overflow-hidden"
        >
          <DialogBody className="grid gap-4">
            <div className="grid gap-2">
              <LabelWithError
                error={formErrors.supplier}
                htmlFor="create-po-supplier"
              >
                {copy.supplier}
              </LabelWithError>
              <SupplierPickerCombobox
                workspaceSlug={workspaceSlug}
                inputId="create-po-supplier"
                placeholder={copy.chooseSupplier}
                noItemsLabel={copy.noSuppliers}
                loadingLabel={copy.loadingSuppliers}
                offersNew
                onSupplierSelect={handleSupplierSelect}
              />
            </div>
            <div className="grid gap-2">
              <label
                className="text-sm font-medium text-[var(--color-text-secondary)]"
                htmlFor="create-po-order-number"
              >
                {copy.orderNumber}
              </label>
              <input
                id="create-po-order-number"
                name="orderNumber"
                placeholder={orderNumberQuery.isFetching ? "…" : copy.orderNumberPlaceholder}
                defaultValue={orderNumberQuery.data ?? ""}
                key={`order-num-${formKey}-${orderNumberQuery.data ?? "loading"}`}
                className="min-h-10 rounded-md border border-[var(--color-border-strong)] bg-[var(--color-bg-elevated)] px-3 py-1.5 text-sm text-[var(--color-text-primary)] outline-none transition hover:border-[var(--color-border-hover)] focus:border-[var(--color-border-hover)] focus:ring-2 focus:ring-[var(--color-ring)]"
              />
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div className="grid gap-2">
                <label className="text-sm font-medium text-[var(--color-text-secondary)]" htmlFor="create-po-currency">
                  {copy.currency}
                </label>
                <select
                  id="create-po-currency"
                  name="currency"
                  value={currency}
                  onChange={(e) => setCurrency(e.target.value)}
                  className="min-h-10 rounded-md border border-[var(--color-border-strong)] bg-[var(--color-bg-elevated)] px-3 py-1.5 text-sm text-[var(--color-text-primary)] outline-none transition hover:border-[var(--color-border-hover)] focus:border-[var(--color-border-hover)] focus:ring-2 focus:ring-[var(--color-ring)]"
                >
                  <option value="">{copy.chooseCurrency}</option>
                  {CURRENCIES.map((c) => (
                    <option key={c.code} value={c.code}>{c.code}</option>
                  ))}
                </select>
              </div>
              <div className="grid gap-2">
                <label className="text-sm font-medium text-[var(--color-text-secondary)]" htmlFor="create-po-tax-rate">
                  {copy.taxRate}
                </label>
                <input
                  id="create-po-tax-rate"
                  type="text"
                  inputMode="decimal"
                  placeholder={copy.taxRatePlaceholder}
                  value={taxRate}
                  onChange={(e) => setTaxRate(e.target.value)}
                  className="min-h-10 rounded-md border border-[var(--color-border-strong)] bg-[var(--color-bg-elevated)] px-3 py-1.5 text-sm text-[var(--color-text-primary)] outline-none transition hover:border-[var(--color-border-hover)] focus:border-[var(--color-border-hover)] focus:ring-2 focus:ring-[var(--color-ring)]"
                />
              </div>
            </div>
            <div className="grid gap-2">
              <label className="text-sm font-medium text-[var(--color-text-secondary)]">
                {copy.priceEntryMode}
              </label>
              <div className="flex gap-4">
                <label className="flex cursor-pointer items-center gap-2 text-sm text-[var(--color-text-secondary)]">
                  <input
                    type="radio"
                    value="net"
                    checked={priceEntryMode === "net"}
                    onChange={() => setPriceEntryMode("net")}
                    className="accent-[var(--color-accent)]"
                  />
                  {copy.priceEntryModeNet}
                </label>
                <label className="flex cursor-pointer items-center gap-2 text-sm text-[var(--color-text-secondary)]">
                  <input
                    type="radio"
                    value="gross"
                    checked={priceEntryMode === "gross"}
                    onChange={() => setPriceEntryMode("gross")}
                    className="accent-[var(--color-accent)]"
                  />
                  {copy.priceEntryModeGross}
                </label>
              </div>
            </div>
            <PurchaseOrderPlatformInput
              workspaceSlug={workspaceSlug}
              id="create-po-platform"
              label={copy.platform}
              placeholder={copy.platformPlaceholder}
              value={platform}
              onValueChange={(value) => {
                setPlatform(value);
                setPlatformTyped(value.trim() !== "");
              }}
            />
            {addedSupplier && platform.trim() ? (
              <label className="flex cursor-pointer items-center gap-2 text-sm text-[var(--color-text-secondary)]">
                <input
                  type="checkbox"
                  checked={rememberPlatform}
                  onChange={(event) => setRememberPlatform(event.target.checked)}
                  className="h-4 w-4 accent-[var(--color-accent)]"
                />
                {supplierPickerCopy.rememberPlatform
                  .replace("{platform}", () => platform.trim())
                  .replace("{name}", () => addedSupplier.name)}
              </label>
            ) : null}
            <div className="grid gap-2">
              <label
                className="text-sm font-medium text-[var(--color-text-secondary)]"
                htmlFor="create-po-notes"
              >
                {copy.notes}
              </label>
              <textarea
                id="create-po-notes"
                name="notes"
                rows={3}
                placeholder={copy.notesPlaceholder}
                className="rounded-md border border-[var(--color-border-strong)] bg-[var(--color-bg-elevated)] px-3 py-1.5 text-sm text-[var(--color-text-primary)] outline-none transition hover:border-[var(--color-border-hover)] focus:border-[var(--color-border-hover)] focus:ring-2 focus:ring-[var(--color-ring)] resize-none"
              />
            </div>
          </DialogBody>
          <DialogActions
            actionLabel={copy.createOrder}
            disabled={createMutation.isPending}
            error={formErrors.submit}
          />
        </form>
      ) : null}
    </DialogShell>
  );
}
