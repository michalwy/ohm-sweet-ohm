"use client";

import { useState } from "react";

import { DateDisplay } from "@/app/date-display";
import { EquipmentLink } from "@/app/entity-links";
import { orderEquipmentCopy } from "@/app/order-equipment-copy";
import { UndoDialog, type UndoCopy } from "@/app/purchase-order-undo-dialog";
import { STOCK_CONDITION_LABELS } from "@/app/stock-condition-copy";
import { getReturnState, type ReturnState } from "@/lib/purchaseOrderReturns";
import { undoReturnForWorkspace } from "@/server/purchase-orders/purchaseOrderActions";
import type { PurchaseOrderItem, PurchaseOrderReturnRecord } from "@/server/purchase-orders/purchaseOrderMutations";

export type PurchaseOrderReturnsCopy = {
  /** `{quantity}` and `{item}` are filled in. */
  summary: string;
  /** `{location}` and `{condition}` are filled in. */
  source: string;
  /** `{awaited}`, `{replaced}` and `{quantity}` are filled in. */
  states: Record<ReturnState, string>;
} & UndoCopy;

/**
 * What went back to the supplier (#423, ADR 0050), each return with **Undo** (#748). One recorded before
 * returns could be undone has no such button.
 */
export function PurchaseOrderReturns({
  canWrite,
  closeLabel,
  copy,
  getErrorMessage,
  items,
  onUndone,
  orderId,
  returns,
  workspaceSlug
}: {
  canWrite: boolean;
  closeLabel: string;
  copy: PurchaseOrderReturnsCopy;
  /** The page's message for an error that is not about undoing itself. */
  getErrorMessage: (error: string) => string;
  items: PurchaseOrderItem[];
  onUndone: () => void;
  orderId: string;
  returns: PurchaseOrderReturnRecord[];
  workspaceSlug: string;
}) {
  const [returnToUndo, setReturnToUndo] = useState<PurchaseOrderReturnRecord | null>(null);
  const describe = (row: PurchaseOrderReturnRecord) => {
    const item = items.find((candidate) => candidate.id === row.itemId);
    return copy.summary
      .replace("{quantity}", row.quantity)
      .replace("{item}", () => item?.partCatalogNumber ?? item?.description ?? "");
  };
  const describeRecord = ({ equipmentName }: PurchaseOrderReturnRecord) =>
    equipmentName ? [orderEquipmentCopy.undo.restores.replace("{name}", () => equipmentName)] : [];
  const details = (row: PurchaseOrderReturnRecord) =>
    [
      row.locationName && row.condition
        ? copy.source
            .replace("{location}", () => row.locationName ?? "")
            .replace("{condition}", STOCK_CONDITION_LABELS[row.condition])
        : null,
      row.authorName,
      row.reason
    ]
      .filter(Boolean)
      .join(" · ");

  return (
    <>
      <ul className="grid grid-cols-[repeat(auto-fill,minmax(min(24rem,100%),1fr))] items-start gap-3 text-sm">
        {returns.map((row) => (
          <li key={row.id} className="rounded-md border border-[var(--color-border)] bg-[var(--color-bg-subtle)] px-3 py-2.5">
            <div className="flex items-baseline justify-between gap-4">
              <span
                className={row.undoneAt ? "text-[var(--color-text-muted)] line-through" : "text-[var(--color-text-primary)]"}
              >
                {describe(row)}
              </span>
              <span className="flex items-baseline gap-3">
                <DateDisplay
                  value={row.createdAt}
                  className="whitespace-nowrap text-xs text-[var(--color-text-muted)]"
                />
                {canWrite && row.undoable ? (
                  <button
                    type="button"
                    aria-label={`${copy.undo}: ${describe(row)}`}
                    className="text-xs font-medium text-[var(--color-accent)] hover:underline"
                    onClick={() => setReturnToUndo(row)}
                  >
                    {copy.undo}
                  </button>
                ) : null}
              </span>
            </div>
            <div className="text-xs text-[var(--color-text-secondary)]">
              {row.undoneAt ? (
                <>
                  {copy.undone} <DateDisplay value={row.undoneAt} className="whitespace-nowrap" />
                  {row.undoneByName ? ` · ${row.undoneByName}` : ""}
                </>
              ) : (
                copy.states[getReturnState(row)]
                  .replace("{awaited}", row.awaitedQuantity)
                  .replace("{replaced}", row.replacedQuantity)
                  .replace("{quantity}", row.quantity)
              )}
            </div>
            {row.equipmentId && row.equipmentName ? (
              <div className="group text-xs text-[var(--color-text-secondary)]">
                {orderEquipmentCopy.equipment}: <EquipmentLink equipmentId={row.equipmentId} name={row.equipmentName} />
              </div>
            ) : null}
            <div className="text-xs text-[var(--color-text-muted)]">{details(row)}</div>
          </li>
        ))}
      </ul>
      {returnToUndo ? (
        <UndoDialog
          key={returnToUndo.id}
          closeLabel={closeLabel}
          copy={copy}
          getErrorMessage={getErrorMessage}
          lines={[describe(returnToUndo), ...describeRecord(returnToUndo)]}
          onClose={() => setReturnToUndo(null)}
          onUndone={onUndone}
          undo={() => undoReturnForWorkspace({ workspaceSlug, orderId, returnId: returnToUndo.id })}
          workspaceSlug={workspaceSlug}
        />
      ) : null}
    </>
  );
}
