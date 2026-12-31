import { recordEditCopy } from "@/app/record-edit-copy";
import type { EditProblem } from "@/lib/recordEdit";
import { ORDERED, storedText, type ShoppingListForm } from "@/lib/shoppingListForm";

// Why a shopping list could not be saved, in the words of its dialog and its preview (#808).

export type ShoppingListProblemCopy = {
  nameRequired: string;
  quantityRequired: string;
  partGone: string;
  listGone: string;
  /** `{order}` is filled in. */
  orderedMeanwhile: string;
  offOrderMeanwhile: string;
};

/** One problem in words: what its field needs, or what somebody else made of it meanwhile. */
export function describeListProblem(
  { line, fields: [field], code }: EditProblem,
  {
    copy,
    form,
    getErrorMessage
  }: {
    copy: ShoppingListProblemCopy;
    form: ShoppingListForm | null;
    /** The page's words for an error that is not about a field here. */
    getErrorMessage: (code: string) => string;
  }
): string {
  switch (code) {
    case "name-required":
      return copy.nameRequired;
    case "missing-required-fields":
    case "invalid-quantity":
      return copy.quantityRequired;
    case "part-not-found":
      return copy.partGone;
    case "shopping-list-not-found":
      return copy.listGone;
    case "shopping-list-item-not-found":
      return recordEditCopy.lineGone;
    case "changed-meanwhile": {
      if (!form || !field) return recordEditCopy.lineChangedMeanwhile;
      const { stored } = storedText(form, line, field);
      if (field === ORDERED) return stored ? copy.orderedMeanwhile.replace("{order}", () => stored) : copy.offOrderMeanwhile;
      return recordEditCopy.changedMeanwhile.replace("{value}", () => stored || recordEditCopy.emptyValue);
    }
    default:
      return getErrorMessage(code);
  }
}
