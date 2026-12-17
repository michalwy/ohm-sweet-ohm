import "@/server/db/decimalConfig";

import { Prisma } from "@/generated/prisma/client";
import { readPlainDecimal } from "@/lib/plainDecimal";

/**
 * Decimal places of a quantity, rate or amount column without a scale of its own: Prisma's `Decimal`
 * is PostgreSQL's `DECIMAL(65,30)`. A value is rounded to it here, as the database would round it, so
 * a caller's "greater than zero" sees what will be stored: a quantity too small to keep is zero.
 */
export const STORED_DECIMAL_PLACES = 30;

/**
 * Parses a number the application takes — a quantity, price, amount, rate or count (#456). Only a
 * plain decimal is accepted (`readPlainDecimal`); anything else throws `errorCode`, the field's own
 * error. The value is rounded to `decimalPlaces` (the stored scale unless the field keeps fewer).
 * Sign and zero rules stay with the caller, which runs them on the rounded value.
 */
export function parseDecimalInput(
  raw: string,
  errorCode: string,
  decimalPlaces: number = STORED_DECIMAL_PLACES
): Prisma.Decimal {
  const text = readPlainDecimal(raw);

  if (text === null) {
    throw new Error(errorCode);
  }

  return new Prisma.Decimal(text).toDecimalPlaces(decimalPlaces);
}
