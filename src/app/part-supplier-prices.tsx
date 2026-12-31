"use client";

import { useEffect, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { CURRENCIES } from "@/app/currencies";
import { DateTimeDisplay } from "@/app/date-display";
import { DialogActions, DialogBody, DialogShell, closeDialog, openDialog } from "@/app/dialog-shell";
import { SupplierPickerCombobox } from "@/app/supplier-picker-combobox";
import { notAskedAgainMessage, supplierChecksToShow } from "@/app/supplier-price-checks";
import { SupplierPriceTable } from "@/app/supplier-price-table";
import {
  getPartPricesOnOpenForWorkspace,
  refreshPartPricesForWorkspace,
  setPartPriceForWorkspace
} from "@/server/parts/supplierPriceActions";
import type {
  AskedPartSupplierPrices,
  PartSupplierPriceEntry,
  PartSupplierPrices as PartSupplierPricesData,
  PriceBreak
} from "@/server/parts/supplierPrices";

/**
 * The part details panel's supplier price list (#421, #483). Opening the part asks DigiKey and TME
 * for its prices, each when set up and not asked for this part within 24 hours; "Refresh prices"
 * asks them again, unless they were asked within the last minute, which it then says (#871). Prices can be typed in by hand per supplier.
 *
 * A part only passed on the way with the arrow keys (#800) is not one that was opened: the question
 * waits until the part has stayed in the panel for `PRICES_ASKED_AFTER_MS`.
 */

const PRICES_ASKED_AFTER_MS = 1000;

const copy = {
  heading: "Supplier prices",
  loading: "Loading prices…",
  error: "Prices cannot be shown right now.",
  none: "No prices recorded yet.",
  refresh: "Refresh prices",
  refreshing: "Refreshing…",
  refreshHint: "Asks DigiKey and TME for this part's prices now.",
  refreshError: "The prices could not be refreshed.",
  checked: "DigiKey checked",
  tmeChecked: "TME checked",
  add: "Add price",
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

  // The caller gives each part its own instance (`key`), so this starts again with the next part.
  const [hasStayed, setHasStayed] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setHasStayed(true), PRICES_ASKED_AFTER_MS);
    return () => clearTimeout(timer);
  }, []);

  function showFilledLifecycleStatus(data: AskedPartSupplierPrices) {
    if (data.lifecycleStatusFilled) {
      // DigiKey's answer filled in the part's empty lifecycle status (#630): show it.
      void queryClient.invalidateQueries({ queryKey: ["parts-list", workspaceSlug] });
      void queryClient.invalidateQueries({ queryKey: ["part-detail", workspaceSlug, partId] });
    }
  }

  const query = useQuery({
    queryKey,
    enabled: hasStayed,
    queryFn: async () => {
      const result = await getPartPricesOnOpenForWorkspace({ workspaceSlug, partId });
      if (!result.ok) throw new Error(result.error);
      showFilledLifecycleStatus(result.data);
      return result.data;
    }
  });

  const refresh = useMutation({
    mutationFn: async () => {
      const result = await refreshPartPricesForWorkspace({ workspaceSlug, partId });
      if (!result.ok) throw new Error(result.error);
      return result.data;
    },
    onSuccess: async (data) => {
      showFilledLifecycleStatus(data);
      // An answer to the opening that is still on its way is older than this one.
      await queryClient.cancelQueries({ queryKey });
      queryClient.setQueryData(queryKey, data);
    }
  });

  const refreshNote = refresh.isError
    ? copy.refreshError
    : refresh.data
      ? notAskedAgainMessage(refresh.data.notAskedAgain)
      : null;

  const checks = query.data ? supplierChecksToShow(query.data) : null;

  return (
    <section className="grid gap-2">
      <div className="flex items-center justify-between gap-2">
        <h3 className="text-sm font-semibold text-[var(--color-text-primary)]">{copy.heading}</h3>
        <div className="flex gap-3 text-sm">
          <button
            className="text-[var(--color-action-primary)] hover:underline disabled:opacity-50"
            disabled={query.isFetching || refresh.isPending}
            title={copy.refreshHint}
            type="button"
            onClick={() => refresh.mutate()}
          >
            {refresh.isPending ? copy.refreshing : copy.refresh}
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
      {refreshNote ? (
        <p className="text-sm text-[var(--color-text-secondary)]" role="status">
          {refreshNote}
        </p>
      ) : null}
      {query.isPending ? (
        <p className="text-sm text-[var(--color-text-secondary)]">{copy.loading}</p>
      ) : query.isError || !query.data ? (
        <p className="text-sm text-[var(--color-text-secondary)]">{copy.error}</p>
      ) : query.data.prices.length === 0 ? (
        <p className="rounded-md border border-[var(--color-border)] bg-[var(--color-bg-subtle)] px-3 py-2 text-sm text-[var(--color-text-secondary)]">
          {copy.none}
        </p>
      ) : (
        <SupplierPriceTable canWrite={canWrite} prices={query.data.prices} onEdit={setEditing} />
      )}
      {checks?.digikeyCheckedAt ? (
        <p className="text-xs text-[var(--color-text-muted)]">
          {copy.checked} <DateTimeDisplay relative value={checks.digikeyCheckedAt} />
        </p>
      ) : null}
      {checks?.tmeCheckedAt ? (
        <p className="text-xs text-[var(--color-text-muted)]">
          {copy.tmeChecked} <DateTimeDisplay relative value={checks.tmeCheckedAt} />
        </p>
      ) : null}
      <PriceDialog
        entry={editing}
        partId={partId}
        workspaceSlug={workspaceSlug}
        onClose={() => setEditing(null)}
        onSaved={(data) => {
          queryClient.setQueryData(queryKey, {
            ...data,
            asked: false,
            notAskedAgain: [],
            lifecycleStatusFilled: false
          } satisfies AskedPartSupplierPrices);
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
              offersNew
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
            <thead data-plain-header>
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
