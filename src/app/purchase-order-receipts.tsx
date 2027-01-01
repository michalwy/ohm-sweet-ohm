"use client";

import { useState } from "react";

import { DateDisplay, useDateFormat } from "@/app/date-display";
import { EquipmentLink } from "@/app/entity-links";
import { orderEquipmentCopy } from "@/app/order-equipment-copy";
import { ReceiptDateDialog, type ReceiptDateCopy } from "@/app/purchase-order-receipt-date-dialog";
import { UndoDialog, type UndoCopy } from "@/app/purchase-order-undo-dialog";
import { STOCK_CONDITION_LABELS } from "@/app/stock-condition-copy";
import { isSameLocalDay } from "@/lib/orderDateField";
import { undoReceiptForWorkspace } from "@/server/purchase-orders/purchaseOrderActions";
import type {
  PurchaseOrderEquipmentPieces,
  PurchaseOrderItem,
  PurchaseOrderReceiptRecord
} from "@/server/purchase-orders/purchaseOrderMutations";

export type PurchaseOrderReceiptsCopy = {
  /** `{date}` is filled in; said of a delivery that was entered on another day than it arrived (#788). */
  entered: string;
  /** `{quantity}` and `{item}` are filled in. */
  line: string;
  /** `{location}` and `{condition}` are filled in. */
  lineTarget: string;
  lineReplacement: string;
  /** `{quantity}` is filled in; said of pieces that were gone when they were entered (#789). */
  lineGone: string;
  date: ReceiptDateCopy;
} & UndoCopy;

/** What the order received, delivery by delivery, each with **Undo** (#713, ADR 0052) and a day that can be corrected (#850). */
export function PurchaseOrderReceipts({
  canWrite,
  closeLabel,
  copy,
  equipment,
  getErrorMessage,
  items,
  onDateChanged,
  onUndone,
  orderId,
  receipts,
  workspaceSlug
}: {
  canWrite: boolean;
  closeLabel: string;
  copy: PurchaseOrderReceiptsCopy;
  /** What of the order is in which equipment record (#895). */
  equipment: PurchaseOrderEquipmentPieces[];
  /** The page's message for an error that is not about undoing itself. */
  getErrorMessage: (error: string) => string;
  items: PurchaseOrderItem[];
  onDateChanged: () => void;
  onUndone: () => void;
  orderId: string;
  receipts: PurchaseOrderReceiptRecord[];
  workspaceSlug: string;
}) {
  const [receiptToUndo, setReceiptToUndo] = useState<PurchaseOrderReceiptRecord | null>(null);
  const [receiptToDate, setReceiptToDate] = useState<PurchaseOrderReceiptRecord | null>(null);
  const formatDate = useDateFormat();
  const describe = (line: PurchaseOrderReceiptRecord["lines"][number]) => {
    const item = items.find((candidate) => candidate.id === line.itemId);
    return copy.line
      .replace("{quantity}", line.quantity)
      .replace("{item}", () => item?.partCatalogNumber ?? item?.description ?? "");
  };
  const piecesOf = (receipt: PurchaseOrderReceiptRecord) => equipment.filter(({ receiptId }) => receiptId === receipt.id);
  const describeUndo = (receipt: PurchaseOrderReceiptRecord) => [
    ...receipt.lines.map(describe),
    ...piecesOf(receipt).map(({ equipmentName, isNew, quantity }) =>
      (isNew ? orderEquipmentCopy.undo.deletes : orderEquipmentCopy.undo.takesOff)
        .replace("{quantity}", String(quantity))
        .replace("{name}", () => equipmentName)
    )
  ];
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
    <>
      <ul className="grid grid-cols-[repeat(auto-fill,minmax(min(24rem,100%),1fr))] items-start gap-3 text-sm">
        {receipts.map((receipt) => (
          <li key={receipt.id} className="rounded-md border border-[var(--color-border)] bg-[var(--color-bg-subtle)] px-3 py-2.5">
            <div className="flex items-center justify-between gap-4">
              <span className="text-xs text-[var(--color-text-muted)]">
                <DateDisplay value={receipt.receivedAt} className="whitespace-nowrap" />
                {isSameLocalDay(receipt.receivedAt, receipt.createdAt)
                  ? ""
                  : ` · ${copy.entered.replace("{date}", formatDate(receipt.createdAt))}`}
                {receipt.authorName ? ` · ${receipt.authorName}` : ""}
              </span>
              {canWrite && !receipt.undoneAt ? (
                <span className="flex shrink-0 gap-3">
                  {(
                    [
                      [copy.date.changeDate, setReceiptToDate],
                      [copy.undo, setReceiptToUndo]
                    ] as const
                  ).map(([label, open]) => (
                    <button
                      key={label}
                      type="button"
                      aria-label={`${label}: ${receipt.lines.map(describe).join(", ")}`}
                      className="text-xs font-medium text-[var(--color-accent)] hover:underline"
                      onClick={() => open(receipt)}
                    >
                      {label}
                    </button>
                  ))}
                </span>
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
            {piecesOf(receipt).length > 0 ? (
              <ul className="text-xs text-[var(--color-text-secondary)]">
                {piecesOf(receipt).map(({ equipmentId, equipmentName }, index) => (
                  <li className="group" key={index}>
                    {orderEquipmentCopy.equipment}: <EquipmentLink equipmentId={equipmentId} name={equipmentName} />
                  </li>
                ))}
              </ul>
            ) : null}
            {receipt.undoneAt ? (
              <p className="text-xs text-[var(--color-text-secondary)]">
                {copy.undone} <DateDisplay value={receipt.undoneAt} className="whitespace-nowrap" />
                {receipt.undoneByName ? ` · ${receipt.undoneByName}` : ""}
              </p>
            ) : null}
          </li>
        ))}
      </ul>
      {receiptToDate ? (
        <ReceiptDateDialog
          key={receiptToDate.id}
          closeLabel={closeLabel}
          copy={copy.date}
          getErrorMessage={getErrorMessage}
          lines={receiptToDate.lines.map(describe)}
          onChanged={onDateChanged}
          onClose={() => setReceiptToDate(null)}
          orderId={orderId}
          receipt={receiptToDate}
          workspaceSlug={workspaceSlug}
        />
      ) : null}
      {receiptToUndo ? (
        <UndoDialog
          key={receiptToUndo.id}
          closeLabel={closeLabel}
          copy={copy}
          getErrorMessage={getErrorMessage}
          lines={describeUndo(receiptToUndo)}
          onClose={() => setReceiptToUndo(null)}
          onUndone={onUndone}
          undo={() => undoReceiptForWorkspace({ workspaceSlug, orderId, receiptId: receiptToUndo.id })}
          workspaceSlug={workspaceSlug}
        />
      ) : null}
    </>
  );
}
