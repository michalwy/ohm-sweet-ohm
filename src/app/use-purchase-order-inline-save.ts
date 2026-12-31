"use client";

import { describeOrderProblem, type PurchaseOrderProblemCopy } from "@/app/purchase-order-problems";
import { recordEditCopy } from "@/app/record-edit-copy";
import { useInlineSave, type SaveInlineValue } from "@/app/use-inline-save";
import { openOrderForm } from "@/lib/purchaseOrderForm";
import { inlineRefusalPlace, readInlineEdit, type InlinePlace } from "@/lib/purchaseOrderInline";
import { placeInlineRefusal } from "@/lib/recordEdit";
import { savePurchaseOrderForWorkspace } from "@/server/purchase-orders/purchaseOrderActions";
import type { PurchaseOrderDetail } from "@/server/purchase-orders/purchaseOrderMutations";

export type SaveInline = SaveInlineValue<InlinePlace>;

/** Saves one value of an order from its preview (#807). */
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
  return useInlineSave({
    detailKey: (orderId) => ["purchase-order-detail", workspaceSlug, orderId],
    read: readInlineEdit,
    send: (input) =>
      savePurchaseOrderForWorkspace({
        workspaceSlug,
        timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
        ...input
      }),
    readAgain,
    placeRefusal: (refusal, place) => placeInlineRefusal(refusal, inlineRefusalPlace(place)),
    describe: (problem, order: PurchaseOrderDetail) =>
      // The dialog's own words say that saving adds it again; here it is gone.
      problem.code === "purchase-order-item-not-found"
        ? recordEditCopy.lineChangedMeanwhile
        : describeOrderProblem(problem, { copy, form: openOrderForm(order, primaryCurrency), getErrorMessage }),
    getErrorMessage,
    onRefused: ({ code, details }, saveAgain) => {
      const { from, to, date } = details ?? {};
      if (code === "exchange-rate-unavailable" && from && to && date) onRateRequired({ from, to, date }, saveAgain);
    },
    onSaved
  });
}
