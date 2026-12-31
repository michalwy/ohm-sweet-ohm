import { recordEditCopy } from "@/app/record-edit-copy";
import { storedText, type BomForm } from "@/lib/bomForm";
import type { EditProblem } from "@/lib/recordEdit";

// Why a bill of materials could not be saved, in the words of its dialog (#809).

/** What is said of a formula, in the dialog and in the design's BOM tab (#828). */
export type FormulaCopy = {
  quantityPerDesignatorInvalid: string;
  /** `{symbol}` is filled in. */
  formulaSymbolUnknown: string;
  formulaNegative: string;
  formulaDividesByZero: string;
  formulaTooLarge: string;
};

export type BomProblemCopy = FormulaCopy & {
  designatorsRequired: string;
  designatorInvalid: string;
  rangeInvalid: string;
  designatorTwice: string;
  tooManyDesignators: string;
  fractionNeedsDivisible: string;
  categoryGone: string;
  pinnedPartGone: string;
  attributeGone: string;
  attributeTwice: string;
  matcherValueRequired: string;
  matcherValueInvalid: string;
  matcherUnitInvalid: string;
  matcherChoiceInvalid: string;
  matcherParameterGone: string;
  revisionGone: string;
};

const FIELD_REASONS: Record<string, keyof BomProblemCopy> = {
  "designators-required": "designatorsRequired",
  "invalid-designator": "designatorInvalid",
  "invalid-range": "rangeInvalid",
  "duplicate-designator": "designatorTwice",
  "too-many-designators": "tooManyDesignators",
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
  "parameter-not-found": "matcherParameterGone",
  "parameter-attribute-differs": "matcherParameterGone",
  "revision-not-found": "revisionGone"
};

const FORMULA_REASONS: Record<string, keyof FormulaCopy> = {
  "invalid-quantity-per-designator": "quantityPerDesignatorInvalid",
  "formula-symbol-unknown": "formulaSymbolUnknown",
  "formula-result-negative": "formulaNegative",
  "formula-division-by-zero": "formulaDividesByZero",
  "formula-result-too-large": "formulaTooLarge"
};

/** What is wrong with a formula, or undefined when the code is not about one. */
export function describeFormulaProblem(
  { code, details }: Pick<EditProblem, "code" | "details">,
  copy: FormulaCopy
): string | undefined {
  // The list of matching parts only knows that the formula cannot be used.
  if (code === "formula-symbol-unknown" && !details?.symbol) return copy.quantityPerDesignatorInvalid;
  const key = FORMULA_REASONS[code];
  return key && copy[key].replace("{symbol}", () => details?.symbol ?? "");
}

/** What a code of a BOM's fields says, or undefined when it is not about one. */
export function describeBomCode(
  code: string,
  copy: BomProblemCopy,
  details?: Record<string, string>
): string | undefined {
  const key = FIELD_REASONS[code];
  return key ? copy[key] : describeFormulaProblem({ code, details }, copy);
}

/** One problem in words: what its field needs, or what somebody else made of it meanwhile. */
export function describeBomProblem(
  { line, fields: [field], code, details }: EditProblem,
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
  return describeBomCode(code, copy, details) ?? getErrorMessage(code);
}
