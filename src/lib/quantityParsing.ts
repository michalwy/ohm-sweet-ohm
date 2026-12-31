// Isomorphic quantity and number parsing — safe to import from both client and server components.

import { MAX_NUMBER_LENGTH, withoutTrailingZeros } from "@/lib/plainDecimal";

export type ParseQuantityResult =
  | { ok: true; baseValue: string; displayValue: string }
  | { ok: false; error: string };

export type ParseNumberResult =
  | { ok: true; value: string; displayValue: string }
  | { ok: false; error: string };

// ─── SI prefix tables ─────────────────────────────────────────────────────────

const SI_PREFIX_EXPONENTS = new Map([
  ["p", -12],
  ["n", -9],
  ["µ", -6], // U+00B5, the micro sign, which the app writes
  ["μ", -6], // U+03BC, the Greek letter
  ["u", -6],
  ["m", -3],
  ["", 0],
  ["k", 3],
  ["K", 3],
  ["M", 6],
  ["G", 9]
]);

const CANONICAL_PREFIXES = new Map([
  ["μ", "µ"],
  ["u", "µ"],
  ["K", "k"]
]);

/** What a value per ms, µs or ns is multiplied by when the attribute's unit is per second. */
const PER_SECOND_EXPONENTS = new Map([
  ["ms", 3],
  ["µs", 6],
  ["us", 6],
  ["ns", 9]
]);

/**
 * How suppliers mark a direct or alternating voltage or current ("50V DC"). It is read past for
 * these two units and not stored (#692).
 */
const DC_AC_UNITS = new Set(["V", "A"]);
const DC_AC_SUFFIX = /\s*(?:dc|ac)$/i;

const NORMALIZABLE_PREFIX_EXPONENTS = [-12, -9, -6, -3, 0, 3, 6, 9];

const EXPONENT_PREFIXES = new Map(
  NORMALIZABLE_PREFIX_EXPONENTS.map((exponent) => [
    exponent,
    exponent === -6
      ? "µ"
      : ([...SI_PREFIX_EXPONENTS.entries()].find(([, value]) => value === exponent)?.[0] ?? "")
  ])
);

// ─── Public utilities ─────────────────────────────────────────────────────────

export function normalizeWhitespace(value: string) {
  return value.trim().replace(/\s+/g, " ");
}

export function normalizeDecimalString(value: string) {
  const match =
    value.length <= MAX_NUMBER_LENGTH ? value.match(/^([+-]?)(?:(\d+)(?:\.(\d*))?|\.(\d+))$/) : null;

  if (!match) {
    throw new Error("invalid-number-value");
  }

  const sign = match[1] === "-" ? "-" : "";
  const integerPart = trimLeadingZeroes(match[2] ?? "0");
  const fractionPart = match[3] ?? match[4] ?? "";
  const normalized = fractionPart ? `${integerPart}.${fractionPart}` : integerPart;

  if (isZeroDecimal(normalized)) {
    return fractionPart ? `0.${fractionPart}` : "0";
  }

  return `${sign}${normalized}`;
}

// ─── Exported parsers (Result API) ────────────────────────────────────────────

/**
 * Parse a quantity string (e.g. "1mV", "100 µF", "10kΩ") into a base-unit
 * decimal string and a normalized display string.
 *
 * The display string always parses back to the same base value: the part dialog sends stored
 * values back as they are displayed (#623). So the unit itself wins over a prefix it looks like:
 * with the base unit "m", "5m" is five metres.
 *
 * `baseUnitSymbol` must be provided (e.g. "V", "Ω", "F"). `displayUnitSymbol` is the attribute's
 * display unit (#625), one that `normalizeDisplayUnitSymbol` accepted; it changes only the display
 * string, and a number typed alone still counts base units.
 *
 * A text of more than `MAX_NUMBER_LENGTH` characters, unit included, is not a quantity.
 */
export function parseQuantityValue({
  rawValue,
  baseUnitSymbol,
  displayUnitSymbol
}: {
  rawValue: string;
  baseUnitSymbol: string;
  displayUnitSymbol?: string | null;
}): ParseQuantityResult {
  try {
    const result = parseQuantityValueInternal({ rawValue, baseUnitSymbol, displayUnitSymbol });
    return { ok: true, baseValue: result.quantityBaseValue, displayValue: result.displayValue };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : "invalid-quantity-value" };
  }
}

/**
 * A stored base value (a plain decimal string) as the app shows it: always in the display unit
 * when the attribute has one ("13 V/µs", never "13 MV/s"), else with the automatic prefix.
 */
export function formatQuantityValue({
  baseValue,
  baseUnitSymbol,
  displayUnitSymbol
}: {
  baseValue: string;
  baseUnitSymbol: string;
  displayUnitSymbol?: string | null;
}): string {
  const unitSymbol = normalizeWhitespace(baseUnitSymbol);

  if (displayUnitSymbol) {
    const exponent = getDisplayUnitExponent({ displayUnitSymbol, baseUnitSymbol: unitSymbol });
    return `${multiplyDecimalByPowerOfTen(baseValue, -exponent)} ${displayUnitSymbol}`;
  }

  return getNormalizedQuantityDisplay({
    baseValue,
    baseUnitSymbol: unitSymbol,
    preserveBaseUnit: unitSymbol === "%"
  });
}

/**
 * A display unit as it is stored, or an `invalid-display-unit` error. It has to be a unit a value
 * of the attribute can be typed in ("V/µs" for "V/s", "mm" for "m"), so that a value shown in it
 * reads back as the same value; a prefix alone ("k") is not one.
 */
export function normalizeDisplayUnitSymbol({
  displayUnitSymbol,
  baseUnitSymbol
}: {
  displayUnitSymbol: string;
  baseUnitSymbol: string;
}): string {
  const normalized = normalizeWhitespace(displayUnitSymbol).replaceAll("μ", "µ");

  getDisplayUnitExponent({ displayUnitSymbol: normalized, baseUnitSymbol });
  return normalized;
}

/**
 * Parse a plain number string (e.g. "100", "1.5", "-10") into a normalized
 * decimal string. No SI prefix or unit handling.
 */
export function parseNumberValue({ rawValue }: { rawValue: string }): ParseNumberResult {
  try {
    const displayValue = normalizeDecimalString(
      normalizeWhitespace(rawValue).replace(",", ".")
    );
    return { ok: true, value: displayValue, displayValue };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : "invalid-number-value" };
  }
}

// ─── Internal quantity parsing (throws on error) ──────────────────────────────

function parseQuantityValueInternal({
  rawValue,
  baseUnitSymbol,
  displayUnitSymbol
}: {
  rawValue: string;
  baseUnitSymbol: string;
  displayUnitSymbol?: string | null;
}): { quantityBaseValue: string; displayValue: string } {
  const unitSymbol = normalizeWhitespace(baseUnitSymbol);

  if (!unitSymbol) {
    throw new Error("quantity-unit-required");
  }

  const isPercentUnit = unitSymbol === "%";
  const compactValue = normalizePercentSignInput({
    value: normalizeWhitespace(rawValue),
    isPercentUnit
  });
  const match =
    compactValue.length <= MAX_NUMBER_LENGTH
      ? compactValue.match(/^([+-]?(?:\d+(?:[.,]\d*)?|[.,]\d+))\s*(.*)$/)
      : null;

  if (!match) {
    throw new Error("invalid-quantity-value");
  }

  const quantityBaseValue = multiplyDecimalByPowerOfTen(
    normalizeDecimalString((match[1] ?? "").replace(",", ".")),
    parseTypedSuffixExponent({ typed: match[2] ?? "", unit: normalizeUnitSpelling(unitSymbol) })
  );

  return {
    quantityBaseValue,
    displayValue: formatQuantityValue({
      baseValue: quantityBaseValue,
      baseUnitSymbol: unitSymbol,
      displayUnitSymbol
    })
  };
}

/** The same for what was typed after the number, which may also end in DC or AC. */
function parseTypedSuffixExponent({ typed, unit }: { typed: string; unit: string }): number {
  const suffix = normalizeUnitSpelling(typed);

  if (!DC_AC_UNITS.has(unit) || !DC_AC_SUFFIX.test(typed)) {
    return parseQuantitySuffixExponent({ suffix, unit });
  }

  const beforeMark = normalizeUnitSpelling(typed.replace(DC_AC_SUFFIX, ""));

  // Only after the unit: "50 DC" and "1k DC" are refused.
  if (!beforeMark || SI_PREFIX_EXPONENTS.has(beforeMark)) {
    throw new Error("invalid-quantity-unit");
  }

  return parseQuantitySuffixExponent({ suffix: beforeMark, unit });
}

/** The power of ten between the display unit and the base unit. */
function getDisplayUnitExponent({
  displayUnitSymbol,
  baseUnitSymbol
}: {
  displayUnitSymbol: string;
  baseUnitSymbol: string;
}): number {
  const suffix = normalizeUnitSpelling(displayUnitSymbol);
  const unit = normalizeUnitSpelling(baseUnitSymbol);

  if (!suffix || (suffix !== unit && SI_PREFIX_EXPONENTS.has(suffix))) {
    throw new Error("invalid-display-unit");
  }

  try {
    return parseQuantitySuffixExponent({ suffix, unit });
  } catch {
    throw new Error("invalid-display-unit");
  }
}

/** The power of ten between a number with this suffix and the base unit. */
function parseQuantitySuffixExponent({ suffix, unit }: { suffix: string; unit: string }): number {
  // The unit exactly as the attribute has it comes first, whatever letter it starts with.
  if (!suffix || suffix === unit) return 0;

  const barePrefixExponent = SI_PREFIX_EXPONENTS.get(suffix);
  if (barePrefixExponent !== undefined) return barePrefixExponent;

  const perTime = suffix.match(/^(.*\/)(ms|µs|us|ns)$/);
  if (perTime && unit.endsWith("/s")) {
    return (
      PER_SECOND_EXPONENTS.get(perTime[2])! +
      parseQuantitySuffixExponent({ suffix: `${perTime[1]}s`, unit })
    );
  }

  const first = suffix.slice(0, 1);
  const prefixExponent = SI_PREFIX_EXPONENTS.get(first);

  if (prefixExponent !== undefined && isUnitAlias(suffix.slice(1), unit)) {
    return prefixExponent;
  }

  // Another spelling of the whole unit. A first letter that is also a prefix keeps its case, or
  // "5 mHz" would be read as 5 MHz.
  if (
    isUnitAlias(suffix, unit) &&
    (prefixExponent === undefined || canonicalPrefix(first) === canonicalPrefix(unit.slice(0, 1)))
  ) {
    return 0;
  }

  throw new Error("invalid-quantity-unit");
}

/** A unit without spaces and with one micro sign, for comparing. */
function normalizeUnitSpelling(value: string) {
  return value.replace(/\s/g, "").replaceAll("μ", "µ");
}

function isUnitAlias(value: string, unit: string) {
  const spelled = foldUnit(value);

  if (unit === "Ω") {
    return ["ω", "ohm", "ohms"].includes(spelled);
  }
  return spelled === foldUnit(unit);
}

function foldUnit(value: string) {
  return value.toLocaleLowerCase("en").replace(/[µμ]/g, "u");
}

function normalizePercentSignInput({
  value,
  isPercentUnit
}: {
  value: string;
  isPercentUnit: boolean;
}) {
  if (!isPercentUnit) return value;
  return value.replace(/^(?:±|\+\/-)\s*/, "");
}

function getNormalizedQuantityDisplay({
  baseValue,
  baseUnitSymbol,
  preserveBaseUnit
}: {
  baseValue: string;
  baseUnitSymbol: string;
  preserveBaseUnit: boolean;
}) {
  if (preserveBaseUnit) {
    return `${multiplyDecimalByPowerOfTen(baseValue, 0)} ${baseUnitSymbol}`;
  }

  if (isZeroDecimal(baseValue)) {
    return `0 ${baseUnitSymbol}`;
  }

  const chosenExponent = chooseBestQuantityExponent(baseValue);
  const chosenPrefix = EXPONENT_PREFIXES.get(chosenExponent) ?? "";

  const scaledValue = multiplyDecimalByPowerOfTen(baseValue, -chosenExponent);
  return `${scaledValue} ${chosenPrefix}${baseUnitSymbol}`;
}

function chooseBestQuantityExponent(baseValue: string) {
  for (const exponent of NORMALIZABLE_PREFIX_EXPONENTS) {
    const scaledValue = multiplyDecimalByPowerOfTen(baseValue, -exponent);
    const absoluteScaled = getAbsoluteDecimal(scaledValue);

    if (
      comparePositiveDecimal(absoluteScaled, "1") >= 0 &&
      comparePositiveDecimal(absoluteScaled, "1000") < 0
    ) {
      return exponent;
    }
  }

  const smallestExponent = NORMALIZABLE_PREFIX_EXPONENTS[0] ?? 0;
  const largestExponent = NORMALIZABLE_PREFIX_EXPONENTS[NORMALIZABLE_PREFIX_EXPONENTS.length - 1] ?? 0;
  const smallestScaled = getAbsoluteDecimal(
    multiplyDecimalByPowerOfTen(baseValue, -smallestExponent)
  );

  if (comparePositiveDecimal(smallestScaled, "1") < 0) {
    return smallestExponent;
  }

  return largestExponent;
}

function getAbsoluteDecimal(value: string) {
  return value.startsWith("-") ? value.slice(1) : value;
}

function comparePositiveDecimal(left: string, right: string) {
  const [leftInteger = "0", leftFraction = ""] = left.split(".");
  const [rightInteger = "0", rightFraction = ""] = right.split(".");
  const normalizedLeftInteger = trimLeadingZeroes(leftInteger);
  const normalizedRightInteger = trimLeadingZeroes(rightInteger);

  if (normalizedLeftInteger.length !== normalizedRightInteger.length) {
    return normalizedLeftInteger.length < normalizedRightInteger.length ? -1 : 1;
  }

  if (normalizedLeftInteger !== normalizedRightInteger) {
    return normalizedLeftInteger < normalizedRightInteger ? -1 : 1;
  }

  const maxFractionLength = Math.max(leftFraction.length, rightFraction.length);
  const normalizedLeftFraction = leftFraction.padEnd(maxFractionLength, "0");
  const normalizedRightFraction = rightFraction.padEnd(maxFractionLength, "0");

  if (normalizedLeftFraction === normalizedRightFraction) return 0;
  return normalizedLeftFraction < normalizedRightFraction ? -1 : 1;
}

function multiplyDecimalByPowerOfTen(value: string, exponent: number) {
  const sign = value.startsWith("-") ? "-" : "";
  const unsignedValue = sign ? value.slice(1) : value;
  const [integerPart = "0", fractionPart = ""] = unsignedValue.split(".");
  const digits = `${integerPart}${fractionPart}`;
  const decimalIndex = integerPart.length + exponent;
  let result: string;

  if (decimalIndex <= 0) {
    result = `0.${"0".repeat(Math.abs(decimalIndex))}${digits}`;
  } else if (decimalIndex >= digits.length) {
    result = `${digits}${"0".repeat(decimalIndex - digits.length)}`;
  } else {
    result = `${digits.slice(0, decimalIndex)}.${digits.slice(decimalIndex)}`;
  }

  result = trimInsignificantZeroes(result);

  if (isZeroDecimal(result)) return "0";
  return `${sign}${result}`;
}

function trimLeadingZeroes(value: string) {
  return value.replace(/^0+(?=\d)/, "") || "0";
}

function trimInsignificantZeroes(value: string) {
  const [integerPart = "0", fractionPart] = value.split(".");
  const normalizedInteger = trimLeadingZeroes(integerPart);

  if (fractionPart === undefined) return normalizedInteger;

  const normalizedFraction = withoutTrailingZeros(fractionPart);
  return normalizedFraction ? `${normalizedInteger}.${normalizedFraction}` : normalizedInteger;
}

function isZeroDecimal(value: string) {
  return /^0(?:\.0*)?$/.test(value);
}

function canonicalPrefix(prefix: string) {
  return CANONICAL_PREFIXES.get(prefix) ?? prefix;
}
