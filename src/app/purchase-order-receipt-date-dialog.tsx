"use client";

import { useEffect, useRef, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";

import { useDateFormat } from "@/app/date-display";
import { closeDialog, DialogActions, DialogBody, DialogShell, openDialog, submitForm } from "@/app/dialog-shell";
import { browserTimeZone, fromOrderDateFieldValue, toOrderDateFieldValue } from "@/lib/orderDateField";
import { changeReceiptDateForWorkspace } from "@/server/purchase-orders/purchaseOrderActions";
import type { PurchaseOrderReceiptRecord } from "@/server/purchase-orders/purchaseOrderMutations";

export type ReceiptDateCopy = {
  changeDate: string;
  title: string;
  /** What changes and what does not. `{date}`, when it was entered, is filled in. */
  body: string;
  label: string;
  required: string;
  save: string;
};

/** Corrects the day a booked delivery arrived (#850). A refusal stands under the field. */
export function ReceiptDateDialog({
  closeLabel,
  copy,
  getErrorMessage,
  lines,
  onChanged,
  onClose,
  orderId,
  receipt,
  workspaceSlug
}: {
  closeLabel: string;
  copy: ReceiptDateCopy;
  getErrorMessage: (error: string) => string;
  /** What was delivered. */
  lines: string[];
  onChanged: () => void;
  onClose: () => void;
  orderId: string;
  receipt: PurchaseOrderReceiptRecord;
  workspaceSlug: string;
}) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const queryClient = useQueryClient();
  const formatDate = useDateFormat();
  const [stored] = useState(() => toOrderDateFieldValue(receipt.receivedAt));
  const [value, setValue] = useState(stored);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    openDialog(dialogRef.current);
  }, []);

  const mutation = useMutation({
    mutationFn: (receivedAt: string) =>
      changeReceiptDateForWorkspace({ workspaceSlug, orderId, receiptId: receipt.id, receivedAt, timeZone: browserTimeZone() }),
    onSuccess: (result) => {
      if (!result.ok) {
        setError(getErrorMessage(result.error));
        return;
      }
      void queryClient.invalidateQueries({ queryKey: ["part-inventory-history", workspaceSlug] });
      onChanged();
      closeDialog(dialogRef.current);
    },
    onError: () => setError(getErrorMessage("database-unavailable"))
  });

  function save() {
    const receivedAt = fromOrderDateFieldValue(value);
    if (!receivedAt) {
      setError(copy.required);
      return;
    }
    mutation.mutate(receivedAt);
  }

  return (
    <DialogShell
      ref={dialogRef}
      closeLabel={closeLabel}
      title={copy.title}
      titleId="receipt-date-dialog-title"
      widthClassName="w-[min(30rem,calc(100vw-3rem))]"
      onClose={onClose}
    >
      <form className="flex min-h-0 flex-1 flex-col overflow-hidden" noValidate onSubmit={submitForm(save)}>
        <DialogBody className="grid gap-3 text-sm leading-6 text-[var(--color-text-secondary)]">
          <ul className="text-[var(--color-text-primary)]">
            {lines.map((line, index) => (
              <li key={index}>{line}</li>
            ))}
          </ul>
          <label className="grid gap-1">
            <span className="font-medium">{copy.label}</span>
            <input
              aria-describedby="receipt-date-help"
              aria-invalid={error ? true : undefined}
              className="min-h-10 w-full rounded-md border border-[var(--color-border-strong)] bg-[var(--color-bg-elevated)] px-3 text-sm text-[var(--color-text-primary)] outline-none focus:border-[var(--color-border-hover)] focus:ring-2 focus:ring-[var(--color-ring)]"
              max={toOrderDateFieldValue(receipt.createdAt).slice(0, 10) + "T23:59"}
              type="datetime-local"
              value={value}
              onChange={({ target }) => {
                setValue(target.value);
                setError(null);
              }}
            />
          </label>
          {error ? (
            <p className="text-[var(--color-error)]" role="alert">
              {error}
            </p>
          ) : null}
          <p id="receipt-date-help">{copy.body.replace("{date}", formatDate(receipt.createdAt))}</p>
        </DialogBody>
        <DialogActions actionLabel={copy.save} disabled={mutation.isPending || value === stored} />
      </form>
    </DialogShell>
  );
}
