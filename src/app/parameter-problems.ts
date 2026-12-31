import type { ParameterRefusal } from "@/lib/designParameterValues";

// Why a design cannot be built or analyzed with the values given, in words (#828): in the shortage analysis, in New
// build and for a new variant. The server refuses with the same codes.

export const parameterCopy = {
  notANumber: "Enter {symbol} as a number, for example 1.5.",
  notAQuantity: "Enter {symbol} as a quantity in {unit}, for example 1.5 {unit}.",
  oneOf: "{symbol} takes one of these: {allowed}.",
  between: "{symbol} goes from {min} to {max}.",
  atLeast: "{symbol} is {min} or more.",
  atMost: "{symbol} is {max} or less.",
  gone: "This design has no parameter {symbol} any more. Reload the page.",
  negative: "{designators}: the formula gives less than zero for these values.",
  dividesByZero: "{designators}: the formula divides by zero for these values.",
  tooLarge: "{designators}: the formula gives too large a number for these values.",
  fraction: "{designators}: these values need a fraction of a part that is not divisible.",
  noParameters: "This design has no parameters any more. Reload the page."
};

function chooseText(code: string, details: Record<string, string>): string | undefined {
  switch (code) {
    case "invalid-parameter-value":
      return details.unit ? parameterCopy.notAQuantity : parameterCopy.notANumber;
    case "parameter-value-not-allowed":
      if (details.allowed) return parameterCopy.oneOf;
      if (details.min && details.max) return parameterCopy.between;
      return details.min ? parameterCopy.atLeast : parameterCopy.atMost;
    case "parameter-not-found":
      return parameterCopy.gone;
    case "design-has-no-parameters":
      return parameterCopy.noParameters;
    case "formula-result-negative":
      return parameterCopy.negative;
    case "formula-division-by-zero":
      return parameterCopy.dividesByZero;
    case "formula-result-too-large":
      return parameterCopy.tooLarge;
    case "fractional-quantity-not-allowed":
      return parameterCopy.fraction;
    default:
      return undefined;
  }
}

/** Undefined for a code about something else, or one that does not say which parameter or line it is about. */
export function describeParameterProblem(code: string, details: ParameterRefusal["details"] = {}): string | undefined {
  const text = chooseText(code, details);
  if (!text) return undefined;
  const names = [...text.matchAll(/\{(\w+)\}/g)].map(([, name]) => name!);
  if (names.some((name) => !details[name])) return undefined;
  return text.replace(/\{(\w+)\}/g, (_, name: string) => details[name]!);
}

/** An action's refusal with what it is about, for a query or a mutation to throw. */
export class DetailedRefusal extends Error {
  constructor(
    code: string,
    readonly details?: Record<string, string>
  ) {
    super(code);
  }
}

export const describeRefusal = (error: unknown): string | undefined =>
  error instanceof DetailedRefusal ? describeParameterProblem(error.message, error.details) : undefined;
