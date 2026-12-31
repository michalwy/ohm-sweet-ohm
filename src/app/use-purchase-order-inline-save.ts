"use client";

import { useRef } from "react";
import { useQueryClient } from "@tanstack/react-query";

import { describeOrderProblem, type PurchaseOrderProblemCopy } from "@/app/purchase-order-problems";
import { recordEditCopy } from "@/app/record-edit-copy";
import { openOrderForm } from "@/lib/purchaseOrderForm";
import { placeInlineRefusal, readInlineEdit, type InlinePlace } from "@/lib/purchaseOrderInline";
import type { EditProblem } from "@/lib/recordEdit";
import { savePurchaseOrderForWorkspace } from "@/server/purchase-orders/purchaseOrderActions";
import type { PurchaseOrderDetail } from "@/server/purchase-orders/purchaseOrderMutations";

export type SaveInline = (
  orderId: string,
  place: InlinePlace,
  text: string,
  saveAgain: () => void
) => Promise<string | null>;

/**
 * Saves one value of an order from its preview (#807), through the save of a whole order, and answers why it
 * was refused. One at a time: the next value is judged against the order as the last save left it.
 */
export function usePurchaseOrderInlineSave({
  copy,
  primaryCurrency,
  workspaceSlug,
  getErrorMessage,
  readAgain,
  onRateRequired,
  onSaved
}: {
  copy: PurchaseOrderProblemCopy;
  primaryCurrency: string;
  workspaceSlug: string;
  getErrorMessage: (error: string) => string;
  /** Reads the order into the preview. */
  readAgain: (orderId: string) => Promise<void>;
  onRateRequired: (details: { from: string; to: string; date: string }, saveAgain: () => void) => void;
  onSaved: (place: InlinePlace) => void;
}): SaveInline {
  const queryClient = useQueryClient();
  const last = useRef<Promise<unknown>>(Promise.resolve());

  return (orderId, place, text, saveAgain) => {
    const saved = last.current.then(() => save(orderId, place, text, saveAgain)).catch(() => getErrorMessage("database-unavailable"));
    last.current = saved;
    return saved;
  };

  async function save(orderId: string, place: InlinePlace, text: string, saveAgain: () => void): Promise<string | null> {
    const detailKey = ["purchase-order-detail", workspaceSlug, orderId];
    const readNow = () => queryClient.getQueryData<PurchaseOrderDetail | null>(detailKey);
    const order = readNow();
    if (!order) return getErrorMessage("database-unavailable");
    const edit = readInlineEdit(order, place, text);
    if (edit.kind === "unchanged") return null;
    if (edit.kind === "refused") return describe(edit.problem, order);

    const result = await savePurchaseOrderForWorkspace({
      workspaceSlug,
      timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
      ...edit.input
    });
    if (result.ok) onSaved(place);
    // Refused, it may be because the order is no longer what the preview shows.
    await readAgain(orderId).catch(() => queryClient.invalidateQueries({ queryKey: detailKey }));
    if (result.ok) return null;

    const [refusal] = result.refusals;
    if (!refusal) return getErrorMessage(result.error);
    const { from, to, date } = refusal.details ?? {};
    if (refusal.code === "exchange-rate-unavailable" && from && to && date) onRateRequired({ from, to, date }, saveAgain);
    return describe(placeInlineRefusal(refusal, place), readNow() ?? order);
  }

  function describe(problem: EditProblem, order: PurchaseOrderDetail): string {
    // The dialog's own words say that saving adds it again; here it is gone.
    if (problem.code === "purchase-order-item-not-found") return recordEditCopy.lineChangedMeanwhile;
    return describeOrderProblem(problem, { copy, form: openOrderForm(order, primaryCurrency), getErrorMessage });
  }
}
