// Isomorphic: the values a design with parameters is built or analyzed with (#828, ADR 0055), as they are
// typed, and what the parameters allow. The server asks the same again (`resolveParameterValues`).

import { readPlainDecimal, subtractPlainDecimals } from "@/lib/plainDecimal";
import { formatQuantityValue, normalizeWhitespace, parseNumberValue, parseQuantityValue } from "@/lib/quantityParsing";
import type { DesignParameterSummary } from "@/server/designs/designParameters";

/** Typed values by symbol. A parameter that nobody typed a value for is not in it. */
export type TypedParameterValues = Readonly<Record<string, string>>;

/** The attribute whose values a parameter's are (#829). A parameter without one is a plain number. */
export type ParameterAttribute = {
  id: string;
  name: string;
  type: ParameterAttributeType;
  baseUnitSymbol: string | null;
  displayUnitSymbol: string | null;
  choiceOptions: Array<{ id: string; label: string }>;
};

/** Not a text and not yes or no: those need nothing worked out, and nobody asked for them. */
export const PARAMETER_ATTRIBUTE_TYPES = ["CHOICE", "NUMBER", "QUANTITY"] as const;
export type ParameterAttributeType = (typeof PARAMETER_ATTRIBUTE_TYPES)[number];

export type ParameterLimits = Pick<DesignParameterSummary, "minValue" | "maxValue" | "allowedValues">;

/** Why something was refused, and what it is about: the same codes and details as the server's. */
export type ParameterRefusal = { code: string; details: Record<string, string> };

// --- A value, read and shown ---

/**
 * A number as it was typed, as a plain decimal: a quantity in the attribute's base unit, in which one typed
 * without a unit counts. Null for a text that is none. Not for a choice (`findChoice`).
 */
export function readParameterNumber(
  attribute: Pick<ParameterAttribute, "type" | "baseUnitSymbol" | "displayUnitSymbol"> | null,
  text: string
): string | null {
  if (attribute === null) return readPlainDecimal(text);
  const read =
    attribute.type === "QUANTITY"
      ? parseQuantityValue({
          rawValue: text,
          baseUnitSymbol: attribute.baseUnitSymbol ?? "",
          displayUnitSymbol: attribute.displayUnitSymbol
        })
      : parseNumberValue({ rawValue: text });
  if (!read.ok) return null;
  return readPlainDecimal("baseValue" in read ? read.baseValue : read.value);
}

/** The option of a choice that a text names, in whatever case. */
export const findChoice = ({ choiceOptions }: Pick<ParameterAttribute, "choiceOptions">, text: string) =>
  choiceOptions.find(({ label }) => foldLabel(label) === foldLabel(text));
const foldLabel = (label: string) => normalizeWhitespace(label).toLocaleLowerCase("en");

/** A stored number as it is shown: a quantity as its attribute shows one, and it reads back as the same. */
export const showParameterNumber = (
  attribute: Pick<ParameterAttribute, "baseUnitSymbol" | "displayUnitSymbol"> | null,
  value: string
): string =>
  attribute?.baseUnitSymbol
    ? formatQuantityValue({ baseValue: value, baseUnitSymbol: attribute.baseUnitSymbol, displayUnitSymbol: attribute.displayUnitSymbol })
    : value;

/** What a refusal of an unreadable value says beside the symbol: the unit of a quantity. */
export const describeExpected = (attribute: Pick<ParameterAttribute, "type" | "baseUnitSymbol"> | null): Record<string, string> =>
  attribute?.type === "QUANTITY" && attribute.baseUnitSymbol ? { unit: attribute.baseUnitSymbol } : {};

/** Below zero when `a` is the smaller one, zero when they are equal. Both are plain decimals. */
export function comparePlainDecimals(a: string, b: string): number {
  const difference = subtractPlainDecimals(a, b);
  return difference === "0" ? 0 : difference.startsWith("-") ? -1 : 1;
}

/** Why a parameter does not take this text, or null when it does. */
export function checkParameterValue(
  parameter: ParameterLimits & Pick<DesignParameterSummary, "symbol" | "attribute">,
  text: string
): ParameterRefusal | null {
  const { symbol, attribute, minValue, maxValue, allowedValues } = parameter;
  if (attribute?.type === "CHOICE") {
    if (findChoice(attribute, text)) return null;
    const allowed = attribute.choiceOptions.map(({ label }) => label).join(", ");
    return { code: "parameter-value-not-allowed", details: { symbol, value: text.trim(), allowed } };
  }

  const value = readParameterNumber(attribute, text);
  if (value === null) return { code: "invalid-parameter-value", details: { symbol, ...describeExpected(attribute) } };
  const compare = (limit: string) => comparePlainDecimals(value, readParameterNumber(attribute, limit)!);
  const isAllowed =
    allowedValues.length > 0
      ? allowedValues.some((allowed) => compare(allowed) === 0)
      : !(minValue !== null && compare(minValue) < 0) && !(maxValue !== null && compare(maxValue) > 0);
  if (isAllowed) return null;
  return {
    code: "parameter-value-not-allowed",
    details: {
      symbol,
      value: showParameterNumber(attribute, value),
      ...(allowedValues.length > 0
        ? { allowed: allowedValues.join(", ") }
        : { ...(minValue !== null && { min: minValue }), ...(maxValue !== null && { max: maxValue }) })
    }
  };
}

/** The default values that a formula can use, by symbol: the numbers, a quantity in its base unit. */
export const defaultNumbers = (
  parameters: Array<Pick<DesignParameterSummary, "symbol" | "defaultValue" | "attribute">>
): Map<string, string> =>
  new Map(
    parameters.flatMap(({ symbol, defaultValue, attribute }) => {
      const number = attribute?.type === "CHOICE" ? null : readParameterNumber(attribute, defaultValue);
      return number === null ? [] : [[symbol, number] as const];
    })
  );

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

/** What a parameter takes, short: `0.1–10`, `≥ 0.1`, `≤ 10`, or its list; empty when any value will do. */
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
