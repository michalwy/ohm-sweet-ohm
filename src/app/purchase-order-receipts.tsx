"use client";

import { useEffect, useRef, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";

import { DateDisplay } from "@/app/date-display";
import { closeDialog, DialogActions, DialogBody, DialogShell, openDialog } from "@/app/dialog-shell";
import { STOCK_CONDITION_LABELS } from "@/app/stock-condition-copy";
import { isStockCondition } from "@/lib/stockConditions";
import { undoReceiptForWorkspace } from "@/server/purchase-orders/purchaseOrderActions";
import type { PurchaseOrderItem, PurchaseOrderReceiptRecord } from "@/server/purchase-orders/purchaseOrderMutations";

export type PurchaseOrderReceiptsCopy = {
  heading: string;
  /** `{quantity}` and `{item}` are filled in. */
  line: string;
  /** `{location}` and `{condition}` are filled in. */
  lineTarget: string;
  lineReplacement: string;
  /** Before the date and the person. */
  undone: string;
  undo: string;
  confirmTitle: string;
  confirmBody: string;
  confirm: string;
  /**
   * Why a delivery stays, by error code. `{item}`, `{cost}`, `{location}`, `{condition}`, `{needed}`, `{held}`
   * and `{builds}` are filled in where the code has them.
   */
  refusals: Record<string, string>;
};

type Refusal = { error: string; details: Record<string, string> };

/**
 * What the order received, delivery by delivery, each with **Undo** (#713, ADR 0052). Whether one can
 * be undone is known only when it is tried, since the part's stock changes elsewhere; the answer
 * stands in the dialog.
 */
export function PurchaseOrderReceipts({
  canWrite,
  closeLabel,
  copy,
  getErrorMessage,
  items,
  onUndone,
  orderId,
  receipts,
  workspaceSlug
}: {
  canWrite: boolean;
  closeLabel: string;
  copy: PurchaseOrderReceiptsCopy;
  /** The page's message for an error that is not about undoing itself. */
  getErrorMessage: (error: string) => string;
  items: PurchaseOrderItem[];
  onUndone: () => void;
  orderId: string;
  receipts: PurchaseOrderReceiptRecord[];
  workspaceSlug: string;
}) {
  const [receiptToUndo, setReceiptToUndo] = useState<PurchaseOrderReceiptRecord | null>(null);
  const describe = (line: PurchaseOrderReceiptRecord["lines"][number]) => {
    const item = items.find((candidate) => candidate.id === line.itemId);
    return copy.line
      .replace("{quantity}", line.quantity)
      .replace("{item}", () => item?.partCatalogNumber ?? item?.description ?? "");
  };
  const target = (line: PurchaseOrderReceiptRecord["lines"][number]) =>
    [
      line.locationName && line.condition
        ? copy.lineTarget
            .replace("{location}", () => line.locationName ?? "")
            .replace("{condition}", STOCK_CONDITION_LABELS[line.condition])
        : null,
      line.replacement ? copy.lineReplacement : null
    ]
      .filter(Boolean)
      .join(" · ");

  return (
    <div className="mt-3 rounded-md border border-[var(--color-border)] bg-[var(--color-bg-subtle)] px-3 py-2.5 grid gap-2 text-sm">
      <p className="text-xs font-semibold uppercase tracking-wide text-[var(--color-text-muted)]">{copy.heading}</p>
      <ul className="grid gap-3">
        {receipts.map((receipt) => (
          <li key={receipt.id}>
            <div className="flex items-center justify-between gap-4">
              <span className="text-xs text-[var(--color-text-muted)]">
                <DateDisplay value={receipt.createdAt} className="whitespace-nowrap" />
                {receipt.authorName ? ` · ${receipt.authorName}` : ""}
              </span>
              {canWrite && !receipt.undoneAt ? (
                <button
                  type="button"
                  aria-label={`${copy.undo}: ${receipt.lines.map(describe).join(", ")}`}
                  className="text-xs font-medium text-[var(--color-accent)] hover:underline"
                  onClick={() => setReceiptToUndo(receipt)}
                >
                  {copy.undo}
                </button>
              ) : null}
            </div>
            <ul className={receipt.undoneAt ? "text-[var(--color-text-muted)] line-through" : "text-[var(--color-text-primary)]"}>
              {receipt.lines.map((line, index) => (
                <li key={index}>
                  {describe(line)}
                  <span className="text-xs text-[var(--color-text-muted)]"> {target(line)}</span>
                </li>
              ))}
            </ul>
            {receipt.undoneAt ? (
              <p className="text-xs text-[var(--color-text-secondary)]">
                {copy.undone} <DateDisplay value={receipt.undoneAt} className="whitespace-nowrap" />
                {receipt.undoneByName ? ` · ${receipt.undoneByName}` : ""}
              </p>
            ) : null}
          </li>
        ))}
      </ul>
      {receiptToUndo ? (
        <UndoReceiptDialog
          key={receiptToUndo.id}
          closeLabel={closeLabel}
          copy={copy}
          getErrorMessage={getErrorMessage}
          lines={receiptToUndo.lines.map(describe)}
          onClose={() => setReceiptToUndo(null)}
          onUndone={onUndone}
          orderId={orderId}
          receiptId={receiptToUndo.id}
          workspaceSlug={workspaceSlug}
        />
      ) : null}
    </div>
  );
}

function UndoReceiptDialog({
  closeLabel,
  copy,
  getErrorMessage,
  lines,
  onClose,
  onUndone,
  orderId,
  receiptId,
  workspaceSlug
}: {
  closeLabel: string;
  copy: PurchaseOrderReceiptsCopy;
  getErrorMessage: (error: string) => string;
  lines: string[];
  onClose: () => void;
  onUndone: () => void;
  orderId: string;
  receiptId: string;
  workspaceSlug: string;
}) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const queryClient = useQueryClient();
  const [refusal, setRefusal] = useState<Refusal | null>(null);

  useEffect(() => {
    openDialog(dialogRef.current);
  }, []);

  const undoMutation = useMutation({
    mutationFn: undoReceiptForWorkspace,
    onSuccess: (result) => {
      if (!result.ok) {
        setRefusal(result);
        return;
      }
      void queryClient.invalidateQueries({ queryKey: ["part-balances", workspaceSlug] });
      void queryClient.invalidateQueries({ queryKey: ["part-inventory-history", workspaceSlug] });
      onUndone();
      closeDialog(dialogRef.current);
    }
  });

  return (
    <DialogShell
      ref={dialogRef}
      closeLabel={closeLabel}
      title={copy.confirmTitle}
      titleId="undo-receipt-dialog-title"
      widthClassName="w-[min(30rem,calc(100vw-3rem))]"
      onClose={onClose}
    >
      <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
        <DialogBody className="grid gap-3 text-sm leading-6 text-[var(--color-text-secondary)]">
          <ul className="text-[var(--color-text-primary)]">
            {lines.map((line, index) => (
              <li key={index}>{line}</li>
            ))}
          </ul>
          <p>{copy.confirmBody}</p>
          {refusal ? (
            <p role="alert" className="text-[var(--color-error)]">
              {describeRefusal(copy.refusals, refusal) ?? getErrorMessage(refusal.error)}
            </p>
          ) : null}
        </DialogBody>
        <DialogActions
          actionLabel={copy.confirm}
          disabled={undoMutation.isPending}
          variant="destructive"
          onAction={() => undoMutation.mutate({ workspaceSlug, orderId, receiptId })}
        />
      </div>
    </DialogShell>
  );
}

/** The message for a refusal, filled in; null for an error that is not one of `refusals`. */
export function describeRefusal(refusals: Record<string, string>, { error, details }: Refusal): string | null {
  const text = refusals[error];
  if (!text) return null;
  const { condition } = details;
  const values: Record<string, string | undefined> = {
    item: details.item ?? details.catalogNumber,
    cost: details.cost,
    location: details.locationName,
    condition: condition && isStockCondition(condition) ? STOCK_CONDITION_LABELS[condition] : undefined,
    needed: details.neededQuantity,
    held: details.heldQuantity,
    builds: details.builds
  };
  return text.replace(/\{(\w+)\}/g, (_placeholder, name: string) => values[name] ?? "");
}
