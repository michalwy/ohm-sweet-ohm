"use client";

import { useEffect, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { CURRENCIES } from "@/app/currencies";
import { DateTimeDisplay } from "@/app/date-display";
import { DialogActions, DialogBody, DialogShell, closeDialog, openDialog } from "@/app/dialog-shell";
import { SupplierPickerCombobox } from "@/app/supplier-picker-combobox";
import {
  getPartPricesOnOpenForWorkspace,
  setPartPriceForWorkspace
} from "@/server/parts/supplierPriceActions";
import type {
  PartSupplierPriceEntry,
  PartSupplierPrices as PartSupplierPricesData,
  PriceBreak
} from "@/server/parts/supplierPrices";

/**
 * The part details panel's supplier price list (#421, #483). Opening the part asks DigiKey and TME
 * for its prices, each when set up and not asked for this part within 24 hours; "Refresh prices"
 * does the same on demand. Prices can be typed in by hand per supplier.
 */

const copy = {
  heading: "Supplier prices",
  loading: "Loading prices…",
  error: "Prices cannot be shown right now.",
  none: "No prices recorded yet.",
  supplier: "Supplier",
  breaks: "Price breaks",
  recorded: "Recorded",
  refresh: "Refresh prices",
  refreshHint: "DigiKey and TME are each asked at most once a day per part.",
  checked: "DigiKey checked",
  tmeChecked: "TME checked",
  add: "Add price",
  edit: "Edit",
  manual: "typed in",
  dialogTitle: "Supplier price",
  currency: "Currency",
  supplierSku: "Supplier's catalog number",
  fromQuantity: "From quantity",
  unitPrice: "Unit price (net)",
  addBreak: "Add break",
  removeBreak: "Remove",
  removeHint: "Remove every break to delete this supplier's price.",
  save: "Save",
  cancel: "Cancel",
  chooseSupplier: "Choose a supplier.",
  invalidBreak: "Each break needs a distinct quantity above 0 and a price of 0 or more.",
  saveError: "The price could not be saved.",
  supplierPlaceholder: "Search suppliers",
  noSuppliers: "No suppliers",
  loadingSuppliers: "Loading…"
};

function breakLabel(entry: PartSupplierPriceEntry) {
  return entry.breaks.map((row) => `${row.minQuantity}+ ${row.unitPrice}`).join(" · ");
}

export function PartSupplierPrices({
  workspaceSlug,
  partId,
  canWrite
}: {
  workspaceSlug: string;
  partId: string;
  canWrite: boolean;
}) {
  const queryClient = useQueryClient();
  const queryKey = ["part-supplier-prices", workspaceSlug, partId];
  const [editing, setEditing] = useState<PartSupplierPriceEntry | "new" | null>(null);

  const query = useQuery({
    queryKey,
    queryFn: async () => {
      const result = await getPartPricesOnOpenForWorkspace({ workspaceSlug, partId });
      if (!result.ok) throw new Error(result.error);

      if (result.data.lifecycleStatusFilled) {
        // DigiKey's answer filled in the part's empty lifecycle status (#630): show it.
        void queryClient.invalidateQueries({ queryKey: ["parts-list", workspaceSlug] });
        void queryClient.invalidateQueries({ queryKey: ["part-detail", workspaceSlug, partId] });
      }

      return result.data;
    }
  });

  return (
    <section className="grid gap-2">
      <div className="flex items-center justify-between gap-2">
        <h3 className="text-sm font-semibold text-[var(--color-text-primary)]">{copy.heading}</h3>
        <div className="flex gap-3 text-sm">
          <button
            className="text-[var(--color-action-primary)] hover:underline disabled:opacity-50"
            disabled={query.isFetching}
            title={copy.refreshHint}
            type="button"
            onClick={() => void query.refetch()}
          >
            {copy.refresh}
          </button>
          {canWrite ? (
            <button
              className="text-[var(--color-action-primary)] hover:underline"
              type="button"
              onClick={() => setEditing("new")}
            >
              {copy.add}
            </button>
          ) : null}
        </div>
      </div>
      {query.isLoading ? (
        <p className="text-sm text-[var(--color-text-secondary)]">{copy.loading}</p>
      ) : query.isError || !query.data ? (
        <p className="text-sm text-[var(--color-text-secondary)]">{copy.error}</p>
      ) : query.data.prices.length === 0 ? (
        <p className="rounded-md border border-[var(--color-border)] bg-[var(--color-bg-subtle)] px-3 py-2 text-sm text-[var(--color-text-secondary)]">
          {copy.none}
        </p>
      ) : (
        <div className="overflow-hidden rounded-md border border-[var(--color-border)]">
          <table className="w-full table-fixed text-left text-sm">
            <thead className="bg-[var(--color-bg-subtle)] text-[var(--color-text-secondary)]">
              <tr>
                <th className="px-3 py-2 font-semibold">{copy.supplier}</th>
                <th className="px-3 py-2 font-semibold">{copy.breaks}</th>
                <th className="px-3 py-2 font-semibold">{copy.recorded}</th>
              </tr>
            </thead>
            <tbody>
              {query.data.prices.map((entry) => (
                <tr className="border-t border-[var(--color-border)] align-top" key={entry.id}>
                  <td className="px-3 py-2 text-[var(--color-text-secondary)]">
                    {entry.supplierName}
                    {entry.supplierSku ? (
                      <span className="block text-xs text-[var(--color-text-muted)]">{entry.supplierSku}</span>
                    ) : null}
                    {canWrite ? (
                      <button
                        className="block text-xs text-[var(--color-action-primary)] hover:underline"
                        type="button"
                        onClick={() => setEditing(entry)}
                      >
                        {copy.edit}
                      </button>
                    ) : null}
                  </td>
                  <td className="px-3 py-2 text-[var(--color-text-primary)]">
                    {breakLabel(entry)} {entry.currency}
                  </td>
                  <td className="px-3 py-2 text-[var(--color-text-secondary)]">
                    <DateTimeDisplay relative value={entry.recordedAt} />
                    {entry.source === "MANUAL" ? (
                      <span className="block text-xs text-[var(--color-text-muted)]">{copy.manual}</span>
                    ) : null}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {query.data?.digikeyCheckedAt ? (
        <p className="text-xs text-[var(--color-text-muted)]">
          {copy.checked} <DateTimeDisplay relative value={query.data.digikeyCheckedAt} />
        </p>
      ) : null}
      {query.data?.tmeCheckedAt ? (
        <p className="text-xs text-[var(--color-text-muted)]">
          {copy.tmeChecked} <DateTimeDisplay relative value={query.data.tmeCheckedAt} />
        </p>
      ) : null}
      <PriceDialog
        entry={editing}
        partId={partId}
        workspaceSlug={workspaceSlug}
        onClose={() => setEditing(null)}
        onSaved={(data) => {
          queryClient.setQueryData(queryKey, { ...data, asked: false, lifecycleStatusFilled: false });
          setEditing(null);
        }}
      />
    </section>
  );
}

type Row = { minQuantity: string; unitPrice: string };

function PriceDialog({
  entry,
  partId,
  workspaceSlug,
  onClose,
  onSaved
}: {
  entry: PartSupplierPriceEntry | "new" | null;
  partId: string;
  workspaceSlug: string;
  onClose: () => void;
  onSaved: (data: PartSupplierPricesData) => void;
}) {
  const open = entry !== null;
  const existing = entry && entry !== "new" ? entry : null;
  const dialogRef = useRef<HTMLDialogElement>(null);
  const [supplier, setSupplier] = useState<{ id: string; name: string } | null>(null);
  const [currency, setCurrency] = useState("EUR");
  const [supplierSku, setSupplierSku] = useState("");
  const [rows, setRows] = useState<Row[]>([{ minQuantity: "1", unitPrice: "" }]);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) {
      closeDialog(dialogRef.current);
      return;
    }
    /* eslint-disable react-hooks/set-state-in-effect -- the form is reseeded when the dialog opens */
    setSupplier(existing ? { id: existing.supplierId, name: existing.supplierName } : null);
    setCurrency(existing?.currency ?? "EUR");
    setSupplierSku(existing?.supplierSku ?? "");
    setRows(existing ? existing.breaks.map((row) => ({ ...row })) : [{ minQuantity: "1", unitPrice: "" }]);
    setError(null);
    /* eslint-enable react-hooks/set-state-in-effect */
    openDialog(dialogRef.current);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- reseeded only when the dialog opens
  }, [open]);

  const mutation = useMutation({
    mutationFn: async () => {
      if (!supplier) return { ok: false as const, error: copy.chooseSupplier };
      const breaks: PriceBreak[] = rows
        .filter((row) => row.minQuantity.trim() || row.unitPrice.trim())
        .map((row) => ({ minQuantity: row.minQuantity.trim(), unitPrice: row.unitPrice.trim() }));
      const result = await setPartPriceForWorkspace({
        workspaceSlug,
        partId,
        supplierId: supplier.id,
        currency,
        supplierSku: supplierSku.trim() || null,
        breaks
      });
      return result.ok
        ? result
        : {
            ok: false as const,
            error: result.error === "invalid-price-break" ? copy.invalidBreak : copy.saveError
          };
    },
    onSuccess: (result) => {
      if (!result.ok) {
        setError(result.error);
        return;
      }
      onSaved(result.data);
    },
    onError: () => setError(copy.saveError)
  });

  const inputClass =
    "min-h-8 w-full rounded border border-[var(--color-border-strong)] bg-[var(--color-bg-elevated)] px-2 py-1 text-sm text-[var(--color-text-primary)]";

  return (
    <DialogShell
      ref={dialogRef}
      closeLabel={copy.cancel}
      title={copy.dialogTitle}
      titleId="part-supplier-price-dialog-title"
      widthClassName="w-[min(36rem,calc(100vw-3rem))]"
      onClose={onClose}
      onCloseClick={onClose}
    >
      <form
        className="flex min-h-0 flex-1 flex-col overflow-hidden"
        onSubmit={(event) => {
          event.preventDefault();
          mutation.mutate();
        }}
      >
        <DialogBody className="grid gap-3">
          {existing ? (
            <p className="text-sm font-medium text-[var(--color-text-primary)]">{existing.supplierName}</p>
          ) : (
            <SupplierPickerCombobox
              inputId="part-supplier-price-supplier"
              loadingLabel={copy.loadingSuppliers}
              noItemsLabel={copy.noSuppliers}
              placeholder={copy.supplierPlaceholder}
              workspaceSlug={workspaceSlug}
              onSupplierSelect={(option) => {
                setSupplier({ id: option.id, name: option.name });
                if (option.currency) setCurrency(option.currency);
              }}
            />
          )}
          <div className="grid grid-cols-2 gap-3">
            <label className="grid gap-1 text-sm text-[var(--color-text-secondary)]">
              {copy.currency}
              <select className={inputClass} value={currency} onChange={(event) => setCurrency(event.currentTarget.value)}>
                {CURRENCIES.map((option) => (
                  <option key={option.code} value={option.code}>
                    {option.label}
                  </option>
                ))}
              </select>
            </label>
            <label className="grid gap-1 text-sm text-[var(--color-text-secondary)]">
              {copy.supplierSku}
              <input className={inputClass} value={supplierSku} onChange={(event) => setSupplierSku(event.currentTarget.value)} />
            </label>
          </div>
          <table className="w-full text-sm">
            <thead>
              <tr className="text-left text-[var(--color-text-secondary)]">
                <th className="pb-1 pr-2 font-medium">{copy.fromQuantity}</th>
                <th className="pb-1 pr-2 font-medium">{copy.unitPrice}</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {rows.map((row, index) => (
                <tr key={index}>
                  <td className="py-1 pr-2">
                    <input
                      aria-label={copy.fromQuantity}
                      className={inputClass}
                      inputMode="decimal"
                      value={row.minQuantity}
                      onChange={(event) => {
                        const value = event.currentTarget.value;
                        setRows((current) => current.map((r, i) => (i === index ? { ...r, minQuantity: value } : r)));
                      }}
                    />
                  </td>
                  <td className="py-1 pr-2">
                    <input
                      aria-label={copy.unitPrice}
                      className={inputClass}
                      inputMode="decimal"
                      value={row.unitPrice}
                      onChange={(event) => {
                        const value = event.currentTarget.value;
                        setRows((current) => current.map((r, i) => (i === index ? { ...r, unitPrice: value } : r)));
                      }}
                    />
                  </td>
                  <td className="py-1">
                    <button
                      className="text-xs text-[var(--color-action-primary)] hover:underline"
                      type="button"
                      onClick={() => setRows((current) => current.filter((_, i) => i !== index))}
                    >
                      {copy.removeBreak}
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          <div className="flex items-center justify-between">
            <button
              className="text-sm text-[var(--color-action-primary)] hover:underline"
              type="button"
              onClick={() => setRows((current) => [...current, { minQuantity: "", unitPrice: "" }])}
            >
              {copy.addBreak}
            </button>
            {existing ? <span className="text-xs text-[var(--color-text-muted)]">{copy.removeHint}</span> : null}
          </div>
        </DialogBody>
        <DialogActions
          actionLabel={copy.save}
          cancelLabel={copy.cancel}
          onCancel={onClose}
          disabled={mutation.isPending}
          error={error}
        />
      </form>
    </DialogShell>
  );
}
