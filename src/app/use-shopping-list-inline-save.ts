"use client";

import { recordEditCopy } from "@/app/record-edit-copy";
import { describeListProblem, type ShoppingListProblemCopy } from "@/app/shopping-list-problems";
import { useInlineSave, type SaveInlineValue } from "@/app/use-inline-save";
import { placeInlineRefusal } from "@/lib/recordEdit";
import { openShoppingListForm, ORDERED, readInlineListEdit, type InlineListPlace } from "@/lib/shoppingListForm";
import { saveShoppingListForWorkspace } from "@/server/shopping-lists/shoppingListActions";
import type { ShoppingListDetail } from "@/server/shopping-lists/shoppingListMutations";

export type SaveListInline = SaveInlineValue<InlineListPlace>;

/** Saves one value of a shopping list from its preview (#808). */
export function useShoppingListInlineSave({
  copy,
  workspaceSlug,
  getErrorMessage,
  readAgain,
  onSaved
}: {
  copy: ShoppingListProblemCopy;
  workspaceSlug: string;
  getErrorMessage: (error: string) => string;
  /** Reads the list into the preview. */
  readAgain: (listId: string) => Promise<unknown>;
  onSaved: (place: InlineListPlace) => void;
}): SaveListInline {
  return useInlineSave({
    detailKey: (listId) => ["shopping-list-detail", workspaceSlug, listId],
    read: readInlineListEdit,
    send: (input) => saveShoppingListForWorkspace({ workspaceSlug, ...input }),
    readAgain,
    placeRefusal: (refusal, { item, field }) =>
      // On an order meanwhile: that says more than that something changed.
      refusal.fields.includes(ORDERED)
        ? { line: item, fields: [ORDERED], code: refusal.code }
        : placeInlineRefusal(refusal, { line: item, field }),
    describe: (problem, list: ShoppingListDetail) =>
      // The dialog's own words say that saving adds it again; here it is gone.
      problem.code === "shopping-list-item-not-found"
        ? recordEditCopy.lineChangedMeanwhile
        : describeListProblem(problem, { copy, form: openShoppingListForm(list), getErrorMessage }),
    getErrorMessage,
    onSaved
  });
}
