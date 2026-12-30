"use client";

import { useState } from "react";

import { DateDisplay, useDateFormat } from "@/app/date-display";
import { UndoDialog, type UndoCopy } from "@/app/purchase-order-undo-dialog";
import { STOCK_CONDITION_LABELS } from "@/app/stock-condition-copy";
import { isSameLocalDay } from "@/lib/orderDateField";
import { undoReceiptForWorkspace } from "@/server/purchase-orders/purchaseOrderActions";
import type { PurchaseOrderItem, PurchaseOrderReceiptRecord } from "@/server/purchase-orders/purchaseOrderMutations";

export type PurchaseOrderReceiptsCopy = {
  heading: string;
  /** `{date}` is filled in; said of a delivery that was entered on another day than it arrived (#788). */
  entered: string;
  /** `{quantity}` and `{item}` are filled in. */
  line: string;
  /** `{location}` and `{condition}` are filled in. */
  lineTarget: string;
  lineReplacement: string;
  /** `{quantity}` is filled in; said of pieces that were gone when they were entered (#789). */
  lineGone: string;
} & UndoCopy;

/** What the order received, delivery by delivery, each with **Undo** (#713, ADR 0052). */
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
  const formatDate = useDateFormat();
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
      line.goneQuantity === "0" ? null : copy.lineGone.replace("{quantity}", line.goneQuantity),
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
                <DateDisplay value={receipt.receivedAt} className="whitespace-nowrap" />
                {isSameLocalDay(receipt.receivedAt, receipt.createdAt)
                  ? ""
                  : ` · ${copy.entered.replace("{date}", formatDate(receipt.createdAt))}`}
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
        <UndoDialog
          key={receiptToUndo.id}
          closeLabel={closeLabel}
          copy={copy}
          getErrorMessage={getErrorMessage}
          lines={receiptToUndo.lines.map(describe)}
          onClose={() => setReceiptToUndo(null)}
          onUndone={onUndone}
          undo={() => undoReceiptForWorkspace({ workspaceSlug, orderId, receiptId: receiptToUndo.id })}
          workspaceSlug={workspaceSlug}
        />
      ) : null}
    </div>
  );
}
