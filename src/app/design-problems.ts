import { recordEditCopy } from "@/app/record-edit-copy";
import { describeParameterProblem } from "@/app/parameter-problems";
import { storedText, type DesignForm } from "@/lib/designForm";
import type { EditProblem } from "@/lib/recordEdit";

// Why a design could not be saved, in the words of its dialog (#828).

export type DesignProblemCopy = {
  parameterNameRequired: string;
  parameterSymbolInvalid: string;
  parameterSymbolTwice: string;
  parameterNotANumber: string;
  /** `{unit}` is filled in. */
  parameterNotAQuantity: string;
  parameterOptionRequired: string;
  attributeGone: string;
  attributeTypeUnfit: string;
  parameterLimitsInvalid: string;
  /** `{designators}` and `{revision}` are filled in. */
  parameterInUse: string;
  /** `{parts}` is filled in. */
  parameterHasVariants: string;
  designGone: string;
};

/** One problem in words: what its field needs, what stands in the way, or what somebody else made of it meanwhile. */
export function describeDesignProblem(
  { line, fields: [field], code, details = {} }: EditProblem,
  {
    copy,
    form,
    getErrorMessage
  }: {
    copy: DesignProblemCopy;
    form: DesignForm | null;
    /** The page's words for an error that is not about a field here. */
    getErrorMessage: (code: string) => string;
  }
): string {
  switch (code) {
    case "parameter-name-required":
      return copy.parameterNameRequired;
    case "invalid-parameter-symbol":
      return copy.parameterSymbolInvalid;
    case "duplicate-parameter-symbol":
      return copy.parameterSymbolTwice;
    case "invalid-parameter-value":
      return details.unit ? copy.parameterNotAQuantity.replaceAll("{unit}", () => details.unit!) : copy.parameterNotANumber;
    case "parameter-choice-required":
      return copy.parameterOptionRequired;
    case "attribute-not-found":
      return copy.attributeGone;
    case "parameter-attribute-type":
      return copy.attributeTypeUnfit;
    case "invalid-parameter-limits":
      return copy.parameterLimitsInvalid;
    case "parameter-in-use":
      return copy.parameterInUse
        .replace("{designators}", () => details.designators ?? "")
        .replace("{revision}", () => details.revision ?? "");
    case "parameter-has-variants":
      return copy.parameterHasVariants.replace("{parts}", () => details.parts ?? "");
    case "parameter-not-found":
      return recordEditCopy.lineGone;
    case "design-not-found":
      return copy.designGone;
    case "changed-meanwhile": {
      if (!form || !field) return recordEditCopy.lineChangedMeanwhile;
      const { stored } = storedText(form, line, field);
      return recordEditCopy.changedMeanwhile.replace("{value}", () => stored || recordEditCopy.emptyValue);
    }
    default:
      return describeParameterProblem(code, details) ?? getErrorMessage(code);
  }
}
