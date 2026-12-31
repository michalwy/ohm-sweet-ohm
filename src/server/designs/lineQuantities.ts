import "server-only";

import { Prisma } from "@/generated/prisma/client";
import { readPlainDecimal } from "@/lib/plainDecimal";
import { evaluateFormula, formulaSymbols, parseFormula, type Formula, type FormulaValues } from "@/lib/quantityFormula";
import { DesignRuleError } from "@/server/designs/designRuleError";
import { STORED_DECIMAL_PLACES } from "@/server/numbers";

/**
 * How much of its part each designator of a BOM line takes: a number (#418), or a formula over the design's
 * parameters (#826, ADR 0055).
 *
 * **Work it out with `getLineQuantity`, never from `quantityPerDesignator` alone.** Beside a formula that
 * column holds the result for the default values, or 1 when that is no amount. It is for what is asked of a
 * line without any values (whether only divisible parts fit it), and for the release before formulas, which
 * reads nothing else.
 */

const ONE = new Prisma.Decimal(1);
const NOT_READABLE = "invalid-quantity-per-designator";

/** What a line stores. */
export type LineQuantity = { quantityPerDesignator: Prisma.Decimal; quantityFormula: string | null };

export const lineQuantitySelect = { quantityPerDesignator: true, quantityFormula: true } as const satisfies
  Prisma.BomLineItemSelect;

/** As it was typed: the formula, or the number. */
export const showLineQuantity = ({ quantityPerDesignator, quantityFormula }: LineQuantity) =>
  quantityFormula ?? quantityPerDesignator.toString();

/** Whether a text is meant as a formula: anything that is not a number, and not nothing. */
export const isFormulaText = (text: string | null | undefined) =>
  Boolean(text?.trim()) && readPlainDecimal(text!) === null;

/**
 * Reads what was typed: 1 for nothing, a number above zero, or a formula over the parameters that `defaults`
 * has. Throws `invalid-quantity-per-designator`, or `formula-symbol-unknown` naming the symbol.
 */
export function readLineQuantity(text: string | null | undefined, defaults: FormulaValues): LineQuantity {
  if (!text?.trim()) return { quantityPerDesignator: ONE, quantityFormula: null };
  // A plain decimal only (#456); one too small to be stored is zero.
  const number = readPlainDecimal(text);
  if (number !== null) {
    const quantityPerDesignator = new Prisma.Decimal(number).toDecimalPlaces(STORED_DECIMAL_PLACES);
    if (quantityPerDesignator.lessThanOrEqualTo(0)) throw new Error(NOT_READABLE);
    return { quantityPerDesignator, quantityFormula: null };
  }

  const formula = parseFormula(text);
  if (!formula) throw new Error(NOT_READABLE);
  const unknown = [...formulaSymbols(formula)].find((symbol) => !defaults.has(symbol));
  if (unknown !== undefined) throw new DesignRuleError("formula-symbol-unknown", { symbol: unknown });
  return { quantityPerDesignator: defaultLineQuantity(formula, defaults), quantityFormula: text.trim() };
}

/** A formula's result for the default values, or 1 when that is no amount to build with. */
export function defaultLineQuantity(formula: Formula | null, defaults: FormulaValues): Prisma.Decimal {
  try {
    const quantity = new Prisma.Decimal(evaluateFormula(formula!, defaults, STORED_DECIMAL_PLACES));
    return quantity.isZero() ? ONE : quantity;
  } catch {
    return ONE;
  }
}

/**
 * How much each designator takes for these values; null when the formula comes to 0, so that what is built
 * with them does not have the line. Refuses, naming the line, a result below zero
 * (`formula-result-negative`), a division by zero (`formula-division-by-zero`), a result too large to store
 * (`formula-result-too-large`), and a fraction of a pinned part that is not divisible
 * (`fractional-quantity-not-allowed`). An unpinned line then matches divisible parts only, as with a number.
 */
export function getLineQuantity(
  line: LineQuantity & { id: string; designators: string; pinnedPart: { divisible: boolean } | null },
  values: FormulaValues
): Prisma.Decimal | null {
  if (line.quantityFormula === null) return line.quantityPerDesignator;
  const refuse = (code: string) => new DesignRuleError(code, { lineItemId: line.id, designators: line.designators });
  let quantity: Prisma.Decimal;
  try {
    quantity = new Prisma.Decimal(evaluateFormula(parseFormula(line.quantityFormula)!, values, STORED_DECIMAL_PLACES));
  } catch (error) {
    throw refuse((error as Error).message);
  }
  if (quantity.isZero()) return null;
  if (line.pinnedPart?.divisible === false && !quantity.isInteger()) throw refuse("fractional-quantity-not-allowed");
  return quantity;
}
