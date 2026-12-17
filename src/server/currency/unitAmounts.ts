import type { Prisma } from "@/generated/prisma/client";
import { UNIT_AMOUNT_DECIMALS, trimUnitAmount } from "@/lib/unitAmount";

/** A unit price or cost as the API returns it: 2 to 4 decimals, as many as it needs (#414). */
export function formatUnitDecimal(value: Prisma.Decimal): string {
  return trimUnitAmount(value.toFixed(UNIT_AMOUNT_DECIMALS));
}
