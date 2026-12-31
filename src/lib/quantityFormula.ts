// Isomorphic: a quantity written as a formula over a design's parameters (#826, ADR 0055), such as `L + 0.02`
// or `ceil(L / 0.5)`. Read by the small parser below and worked out in whole-number fractions, so nothing is
// rounded on the way, and never run as code.

import { MAX_INTEGER_DIGITS, readPlainDecimal, toScaledInteger } from "@/lib/plainDecimal";

/** Long enough for any quantity, and short enough that no formula takes long to work out. */
export const MAX_FORMULA_LENGTH = 200;

/** Rounding up, the one function there is. */
const ROUND_UP = "ceil";

/** What a parameter may be called in a formula. */
export const isParameterSymbol = (text: string) =>
  /^[A-Za-z][A-Za-z0-9_]{0,19}$/.test(text) && text.toLowerCase() !== ROUND_UP;

type Fraction = { over: bigint; under: bigint };

type Operator = "+" | "-" | "*" | "/";

export type Formula =
  | { kind: "number"; value: Fraction }
  | { kind: "symbol"; name: string }
  | { kind: "minus"; of: Formula }
  | { kind: "ceil"; of: Formula }
  | { kind: "operation"; operator: Operator; left: Formula; right: Formula };

/** Values by symbol, each a plain decimal. */
export type FormulaValues = ReadonlyMap<string, string>;

const TOKEN = /\s*(?:(\d+\.?\d*|\.\d+)|([A-Za-z][A-Za-z0-9_]*)|([-+*/()]))/y;

type Token = { kind: "number" | "name" | "sign"; text: string };

function readTokens(text: string): Token[] | null {
  const tokens: Token[] = [];
  const end = text.trimEnd().length;
  TOKEN.lastIndex = 0;
  while (TOKEN.lastIndex < end) {
    const match = TOKEN.exec(text);
    if (!match) return null;
    const [, number, name, sign] = match;
    if (number !== undefined) tokens.push({ kind: "number", text: number });
    else if (name !== undefined) tokens.push({ kind: "name", text: name });
    else tokens.push({ kind: "sign", text: sign! });
  }
  return tokens;
}

/**
 * Reads a formula: numbers with a decimal point, parameters, `+ - * /`, brackets and `ceil(…)`. Null for
 * anything else. Which parameters there are is not asked here.
 */
export function parseFormula(text: string): Formula | null {
  const tokens = text.length <= MAX_FORMULA_LENGTH ? readTokens(text) : null;
  if (!tokens) return null;
  let position = 0;

  const isNext = (...signs: string[]) => tokens[position]?.kind === "sign" && signs.includes(tokens[position]!.text);

  function readSum(): Formula | null {
    return readOperations(["+", "-"], () => readOperations(["*", "/"], readValue));
  }

  function readOperations(operators: Operator[], readOperand: () => Formula | null): Formula | null {
    let left = readOperand();
    while (left && isNext(...operators)) {
      const operator = tokens![position++]!.text as Operator;
      const right = readOperand();
      left = right && { kind: "operation", operator, left, right };
    }
    return left;
  }

  function readValue(): Formula | null {
    if (isNext("-")) {
      position += 1;
      const of = readValue();
      return of && { kind: "minus", of };
    }
    if (isNext("(")) return readBrackets();
    const token = tokens![position++];
    if (token?.kind === "number") {
      return readPlainDecimal(token.text) === null ? null : { kind: "number", value: toFraction(token.text) };
    }
    if (token?.kind !== "name") return null;
    if (token.text.toLowerCase() !== ROUND_UP) return { kind: "symbol", name: token.text };
    const of = isNext("(") ? readBrackets() : null;
    return of && { kind: "ceil", of };
  }

  function readBrackets(): Formula | null {
    position += 1;
    const inside = readSum();
    if (!inside || !isNext(")")) return null;
    position += 1;
    return inside;
  }

  const formula = readSum();
  return position === tokens.length ? formula : null;
}

/** The parameters a formula uses. */
export function formulaSymbols(formula: Formula): Set<string> {
  switch (formula.kind) {
    case "number":
      return new Set();
    case "symbol":
      return new Set([formula.name]);
    case "minus":
    case "ceil":
      return formulaSymbols(formula.of);
    case "operation":
      return new Set([...formulaSymbols(formula.left), ...formulaSymbols(formula.right)]);
  }
}

/**
 * What a formula comes to for these values: a plain decimal of zero or more, rounded once, at the end, to
 * `decimalPlaces`. Throws `formula-symbol-unknown`, `formula-division-by-zero`, `formula-result-negative` or
 * `formula-result-too-large`.
 */
export function evaluateFormula(formula: Formula, values: FormulaValues, decimalPlaces: number): string {
  const result = toDecimal(workOut(formula, values), decimalPlaces);
  if (result.startsWith("-")) throw new Error("formula-result-negative");
  if (result.split(".")[0]!.length > MAX_INTEGER_DIGITS) throw new Error("formula-result-too-large");
  return result;
}

function workOut(formula: Formula, values: FormulaValues): Fraction {
  switch (formula.kind) {
    case "number":
      return formula.value;
    case "symbol": {
      const value = values.get(formula.name);
      if (value === undefined) throw new Error("formula-symbol-unknown");
      return toFraction(value);
    }
    case "minus": {
      const { over, under } = workOut(formula.of, values);
      return { over: -over, under };
    }
    case "ceil": {
      const { over, under } = workOut(formula.of, values);
      // Whole-number division drops the rest towards zero, which is up for a negative number already.
      const whole = over / under;
      return { over: over > 0n && over % under !== 0n ? whole + 1n : whole, under: 1n };
    }
    case "operation":
      return combine(formula.operator, workOut(formula.left, values), workOut(formula.right, values));
  }
}

function combine(operator: Operator, a: Fraction, b: Fraction): Fraction {
  switch (operator) {
    case "+":
      return { over: a.over * b.under + b.over * a.under, under: a.under * b.under };
    case "-":
      return { over: a.over * b.under - b.over * a.under, under: a.under * b.under };
    case "*":
      return { over: a.over * b.over, under: a.under * b.under };
    case "/": {
      if (b.over === 0n) throw new Error("formula-division-by-zero");
      const sign = b.over < 0n ? -1n : 1n;
      return { over: sign * a.over * b.under, under: sign * a.under * b.over };
    }
  }
}

function toFraction(value: string): Fraction {
  const { digits, scale } = toScaledInteger(value);
  return { over: digits, under: 10n ** BigInt(scale) };
}

/** Rounded half up, without zeros at the end. */
function toDecimal({ over, under }: Fraction, decimalPlaces: number): string {
  const isNegative = over < 0n;
  const scaled = (2n * (isNegative ? -over : over) * 10n ** BigInt(decimalPlaces) + under) / (2n * under);
  const digits = scaled.toString().padStart(decimalPlaces + 1, "0");
  const whole = digits.slice(0, digits.length - decimalPlaces);
  const decimals = digits.slice(digits.length - decimalPlaces).replace(/0+$/, "");
  return `${isNegative && scaled > 0n ? "-" : ""}${whole}${decimals && `.${decimals}`}`;
}
