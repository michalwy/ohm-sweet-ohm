import { recordEditCopy } from "@/app/record-edit-copy";
import { storedText, type BomForm } from "@/lib/bomForm";
import type { EditProblem } from "@/lib/recordEdit";

// Why a bill of materials could not be saved, in the words of its dialog (#809).

export type BomProblemCopy = {
  designatorsRequired: string;
  designatorInvalid: string;
  rangeInvalid: string;
  designatorTwice: string;
  tooManyDesignators: string;
  quantityPerDesignatorInvalid: string;
  formulaSymbolUnknown: string;
  fractionNeedsDivisible: string;
  categoryGone: string;
  pinnedPartGone: string;
  attributeGone: string;
  attributeTwice: string;
  matcherValueRequired: string;
  matcherValueInvalid: string;
  matcherUnitInvalid: string;
  matcherChoiceInvalid: string;
  revisionGone: string;
};

const FIELD_REASONS: Record<string, keyof BomProblemCopy> = {
  "designators-required": "designatorsRequired",
  "invalid-designator": "designatorInvalid",
  "invalid-range": "rangeInvalid",
  "duplicate-designator": "designatorTwice",
  "too-many-designators": "tooManyDesignators",
  "invalid-quantity-per-designator": "quantityPerDesignatorInvalid",
  "formula-symbol-unknown": "formulaSymbolUnknown",
  "fractional-quantity-not-allowed": "fractionNeedsDivisible",
  "category-not-found": "categoryGone",
  "part-not-found": "pinnedPartGone",
  "attribute-not-found": "attributeGone",
  "duplicate-matcher-attribute": "attributeTwice",
  "attribute-value-required": "matcherValueRequired",
  "invalid-quantity-value": "matcherValueInvalid",
  "invalid-number-value": "matcherValueInvalid",
  "invalid-boolean-value": "matcherValueInvalid",
  "invalid-operator-for-type": "matcherValueInvalid",
  "invalid-quantity-unit": "matcherUnitInvalid",
  "invalid-choice-value": "matcherChoiceInvalid",
  "revision-not-found": "revisionGone"
};

/** What a code of a BOM's fields says, or undefined when it is not about one. */
export function describeBomCode(code: string, copy: BomProblemCopy): string | undefined {
  const key = FIELD_REASONS[code];
  return key && copy[key];
}

/** One problem in words: what its field needs, or what somebody else made of it meanwhile. */
export function describeBomProblem(
  { line, fields: [field], code }: EditProblem,
  {
    copy,
    form,
    getErrorMessage
  }: {
    copy: BomProblemCopy;
    form: BomForm | null;
    /** The page's words for an error that is not about a field here. */
    getErrorMessage: (code: string) => string;
  }
): string {
  if (code === "line-item-not-found") return recordEditCopy.lineGone;
  if (code === "changed-meanwhile") {
    if (!form || !field) return recordEditCopy.lineChangedMeanwhile;
    const { stored } = storedText(form, line, field);
    return recordEditCopy.changedMeanwhile.replace("{value}", () => stored || recordEditCopy.emptyValue);
  }
  return describeBomCode(code, copy) ?? getErrorMessage(code);
}
