"use client";

import { useEffect, useRef, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";

import { closeDialog, DialogActions, DialogBody, DialogShell, openDialog } from "@/app/dialog-shell";
import { orderEquipmentCopy } from "@/app/order-equipment-copy";
import { STOCK_CONDITION_LABELS } from "@/app/stock-condition-copy";
import { isStockCondition } from "@/lib/stockConditions";
import type { UndoActionResult } from "@/server/purchase-orders/purchaseOrderActions";

export type UndoCopy = {
  /** Before the date and the person. */
  undone: string;
  undo: string;
  confirmTitle: string;
  confirmBody: string;
  confirm: string;
  /**
   * Why it stays, by error code. `{item}`, `{cost}`, `{location}`, `{condition}`, `{needed}`, `{held}`
   * and `{builds}` are filled in where the code has them.
   */
  refusals: Record<string, string>;
};

type Refusal = { error: string; details: Record<string, string> };

/**
 * Asks before undoing a delivery (#713, ADR 0052) or a return (#748, ADR 0050). Whether one can be
 * undone is known only when it is tried, since the part's stock changes elsewhere; the answer stands in
 * the dialog.
 */
export function UndoDialog({
  closeLabel,
  copy,
  getErrorMessage,
  lines,
  onClose,
  onUndone,
  undo,
  workspaceSlug
}: {
  closeLabel: string;
  copy: UndoCopy;
  /** The page's message for an error that is not about undoing itself. */
  getErrorMessage: (error: string) => string;
  /** What is undone. */
  lines: string[];
  onClose: () => void;
  onUndone: () => void;
  undo: () => Promise<UndoActionResult>;
  workspaceSlug: string;
}) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const queryClient = useQueryClient();
  const [refusal, setRefusal] = useState<Refusal | null>(null);

  useEffect(() => {
    openDialog(dialogRef.current);
  }, []);

  const undoMutation = useMutation({
    mutationFn: undo,
    onSuccess: (result) => {
      if (!result.ok) {
        setRefusal(result);
        return;
      }
      void queryClient.invalidateQueries({ queryKey: ["part-balances", workspaceSlug] });
      void queryClient.invalidateQueries({ queryKey: ["part-inventory-history", workspaceSlug] });
      void queryClient.invalidateQueries({ queryKey: ["equipment", workspaceSlug] });
      onUndone();
      closeDialog(dialogRef.current);
    }
  });

  return (
    <DialogShell
      ref={dialogRef}
      closeLabel={closeLabel}
      title={copy.confirmTitle}
      titleId="undo-dialog-title"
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
              {describeRefusal({ ...orderEquipmentCopy.refusals, ...copy.refusals }, refusal) ?? getErrorMessage(refusal.error)}
            </p>
          ) : null}
        </DialogBody>
        <DialogActions
          actionLabel={copy.confirm}
          disabled={undoMutation.isPending}
          variant="destructive"
          onAction={() => undoMutation.mutate()}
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
    equipment: details.equipment,
    location: details.locationName,
    condition: condition && isStockCondition(condition) ? STOCK_CONDITION_LABELS[condition] : undefined,
    needed: details.neededQuantity,
    held: details.heldQuantity,
    builds: details.builds
  };
  return text.replace(/\{(\w+)\}/g, (_placeholder, name: string) => values[name] ?? "");
}
