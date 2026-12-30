"use client";

import { useState } from "react";

import { DateDisplay } from "@/app/date-display";
import { UndoDialog, type UndoCopy } from "@/app/purchase-order-undo-dialog";
import { STOCK_CONDITION_LABELS } from "@/app/stock-condition-copy";
import { getReturnState, type ReturnState } from "@/lib/purchaseOrderReturns";
import { undoReturnForWorkspace } from "@/server/purchase-orders/purchaseOrderActions";
import type { PurchaseOrderItem, PurchaseOrderReturnRecord } from "@/server/purchase-orders/purchaseOrderMutations";

export type PurchaseOrderReturnsCopy = {
  heading: string;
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
    <div className="mt-3 rounded-md border border-[var(--color-border)] bg-[var(--color-bg-subtle)] px-3 py-2.5 grid gap-2 text-sm">
      <p className="text-xs font-semibold uppercase tracking-wide text-[var(--color-text-muted)]">{copy.heading}</p>
      <ul className="grid gap-3">
        {returns.map((row) => (
          <li key={row.id}>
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
          lines={[describe(returnToUndo)]}
          onClose={() => setReturnToUndo(null)}
          onUndone={onUndone}
          undo={() => undoReturnForWorkspace({ workspaceSlug, orderId, returnId: returnToUndo.id })}
          workspaceSlug={workspaceSlug}
        />
      ) : null}
    </div>
  );
}
