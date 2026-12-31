// Isomorphic: safe to import from both client and server components.

/**
 * The most digits a quantity, price, amount or rate may have before its decimal point (#456).
 * Fifteen digits (below a quadrillion) is far beyond any workshop figure, and keeps every sum and
 * product the application stores (a line total is quantity × price, converted at a rate) inside the
 * database's columns, so an oversized number is refused as invalid input instead of failing on write.
 */
export const MAX_INTEGER_DIGITS = 15;

/**
 * The most characters a typed number may have altogether, zeros and decimals included. The database
 * keeps 65 digits of one, and the application calculates with 100.
 */
export const MAX_NUMBER_LENGTH = 200;

const PLAIN_DECIMAL_PATTERN = /^-?(?:(\d+)(?:\.\d*)?|\.\d+)$/;

/**
 * Reads a **plain decimal number** (#456): digits with an optional decimal part (`10`, `2.5`, `.5`,
 * `5.`), optionally preceded by a minus; surrounding spaces are ignored. Everything else — `NaN`,
 * `Infinity`, exponent notation (`1e3`), other bases (`0x10`), a plus sign, a decimal comma, more
 * than {@link MAX_INTEGER_DIGITS} digits before the point, or more than {@link MAX_NUMBER_LENGTH}
 * characters — is not a plain decimal, and the answer is `null`. Whether a minus or zero is
 * acceptable is the caller's rule.
 *
 * The decimal library the server parses numbers with takes all of those forms, and `NaN` then passes
 * every comparison with zero, so every number the application takes is read through this first.
 */
export function readPlainDecimal(raw: string): string | null {
  const text = raw.trim();

  if (text.length > MAX_NUMBER_LENGTH) {
    return null;
  }

  const match = PLAIN_DECIMAL_PATTERN.exec(text);

  if (!match) {
    return null;
  }

  const integerDigits = (match[1] ?? "").replace(/^0+/, "");

  if (integerDigits.length > MAX_INTEGER_DIGITS) {
    return null;
  }

  return text;
}

/** The decimals of a number without the zeros at their end; empty when there is nothing else. */
export function withoutTrailingZeros(decimals: string): string {
  let end = decimals.length;
  while (end > 0 && decimals[end - 1] === "0") end -= 1;
  return decimals.slice(0, end);
}

/**
 * `minuend - subtrahend`, exactly (#593): both are plain decimal strings, as the server sends them,
 * and so is the answer (`1` minus `0.9` is `0.1`, where numbers give 0.09999999999999998). The answer
 * has no trailing zeros, so nothing left is `"0"`, and a negative one starts with a minus.
 */
export function subtractPlainDecimals(minuend: string, subtrahend: string): string {
  const [a, b] = [minuend, subtrahend].map(toScaledInteger) as [ScaledInteger, ScaledInteger];
  const scale = Math.max(a.scale, b.scale);
  const difference = a.digits * 10n ** BigInt(scale - a.scale) - b.digits * 10n ** BigInt(scale - b.scale);
  const digits = (difference < 0n ? -difference : difference).toString().padStart(scale + 1, "0");
  const fraction = withoutTrailingZeros(digits.slice(digits.length - scale));
  const text = digits.slice(0, digits.length - scale) + (scale > 0 && fraction ? `.${fraction}` : "");
  return difference < 0n ? `-${text}` : text;
}

/** Two typed quantities together, or null when one of them cannot be read. */
export function addTypedQuantities(typed: string, more: string): string | null {
  const [a, b] = [readPlainDecimal(typed), readPlainDecimal(more)];
  return a === null || b === null ? null : subtractPlainDecimals(a, subtractPlainDecimals("0", b));
}

export type ScaledInteger = { digits: bigint; scale: number };

/** A plain decimal as a whole number and how many of its digits are decimals, for exact sums and products. */
export function toScaledInteger(value: string): ScaledInteger {
  const text = readPlainDecimal(value);
  if (text === null) throw new Error("invalid-number-value");
  const [integer = "", fraction = ""] = text.replace("-", "").split(".");
  const digits = BigInt(integer + fraction);
  return { digits: text.startsWith("-") ? -digits : digits, scale: fraction.length };
}
