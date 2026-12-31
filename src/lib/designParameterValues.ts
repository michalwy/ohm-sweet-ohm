// Isomorphic: the values a design with parameters is built or analyzed with (#828, ADR 0055), as they are
// typed, and what the parameters allow. The server asks the same again (`resolveParameterValues`).

import { readPlainDecimal, subtractPlainDecimals } from "@/lib/plainDecimal";
import type { DesignParameterSummary } from "@/server/designs/designParameters";

/** Typed values by symbol. A parameter that nobody typed a value for is not in it. */
export type TypedParameterValues = Readonly<Record<string, string>>;

export type ParameterLimits = Pick<DesignParameterSummary, "minValue" | "maxValue" | "allowedValues">;

/** Why something was refused, and what it is about: the same codes and details as the server's. */
export type ParameterRefusal = { code: string; details: Record<string, string> };

/** Below zero when `a` is the smaller one, zero when they are equal. Both are plain decimals. */
export function comparePlainDecimals(a: string, b: string): number {
  const difference = subtractPlainDecimals(a, b);
  return difference === "0" ? 0 : difference.startsWith("-") ? -1 : 1;
}

function isAllowed(value: string, { minValue, maxValue, allowedValues }: ParameterLimits): boolean {
  if (allowedValues.length > 0) return allowedValues.some((allowed) => comparePlainDecimals(allowed, value) === 0);
  return (
    !(minValue !== null && comparePlainDecimals(value, minValue) < 0) &&
    !(maxValue !== null && comparePlainDecimals(value, maxValue) > 0)
  );
}

/** Why a parameter does not take this text, or null when it does. */
export function checkParameterValue(
  parameter: ParameterLimits & Pick<DesignParameterSummary, "symbol">,
  text: string
): ParameterRefusal | null {
  const { symbol, minValue, maxValue, allowedValues } = parameter;
  const value = readPlainDecimal(text);
  if (value === null) return { code: "invalid-parameter-value", details: { symbol } };
  if (isAllowed(value, parameter)) return null;
  return {
    code: "parameter-value-not-allowed",
    details: {
      symbol,
      value,
      ...(allowedValues.length > 0
        ? { allowed: allowedValues.join(", ") }
        : { ...(minValue !== null && { min: minValue }), ...(maxValue !== null && { max: maxValue }) })
    }
  };
}

/** What stands in each parameter's field: the value typed, or the default. */
export function shownParameterValues(parameters: DesignParameterSummary[], typed: TypedParameterValues): Record<string, string> {
  return Object.fromEntries(parameters.map(({ symbol, defaultValue }) => [symbol, typed[symbol] ?? defaultValue]));
}

export type ReadParameterValues = {
  /** What is sent: every value as it is shown, nothing for a design without parameters. */
  values: Record<string, string> | undefined;
  /** By symbol. The values are sent only without any. */
  refused: Record<string, ParameterRefusal>;
};

export function readTypedValues(parameters: DesignParameterSummary[], typed: TypedParameterValues): ReadParameterValues {
  const shown = shownParameterValues(parameters, typed);
  return {
    values:
      parameters.length > 0
        ? Object.fromEntries(Object.entries(shown).map(([symbol, text]) => [symbol, text.trim()]))
        : undefined,
    refused: Object.fromEntries(
      parameters.flatMap((parameter) => {
        const refusal = checkParameterValue(parameter, shown[parameter.symbol]!);
        return refusal ? [[parameter.symbol, refusal]] : [];
      })
    )
  };
}

/** Values as the server shows them, `L=2`, put back into fields. */
export function typedFromShown(shown: string[]): Record<string, string> {
  return Object.fromEntries(
    shown.map((text) => {
      const at = text.indexOf("=");
      return [text.slice(0, at), text.slice(at + 1)];
    })
  );
}

/** What a parameter takes, short: `0.1–10`, `≥ 0.1`, `≤ 10`, or its list; empty when any number will do. */
export function describeParameterLimits({ minValue, maxValue, allowedValues }: ParameterLimits): string {
  if (allowedValues.length > 0) return allowedValues.join(", ");
  if (minValue !== null && maxValue !== null) return `${minValue}–${maxValue}`;
  if (minValue !== null) return `≥ ${minValue}`;
  return maxValue === null ? "" : `≤ ${maxValue}`;
}

/** `Length L (m)`: what a parameter's field is called. */
export const parameterLabel = ({ name, symbol, unit }: Pick<DesignParameterSummary, "name" | "symbol" | "unit">) =>
  `${name} ${symbol}${unit ? ` (${unit})` : ""}`;

/** The defaults as the values of a variant are shown: `L=1, N=2`. */
export const describeDefaults = (parameters: Array<Pick<DesignParameterSummary, "symbol" | "defaultValue">>) =>
  parameters.map(({ symbol, defaultValue }) => `${symbol}=${defaultValue}`).join(", ");

/** What a build is called wherever only its name fits: `Cord L=2 r1 ×5`. */
export const describeBuild = (build: {
  designName: string;
  parameterValues: string[];
  revisionNumber: number;
  targetQuantity: number;
}) => [build.designName, ...build.parameterValues, `r${build.revisionNumber}`, `×${build.targetQuantity}`].join(" ");
