import { Prisma } from "@/generated/prisma/client";

/** Decimals as one array parameter, for a statement that writes many rows from an `UNNEST`. */
export function numericArray(values: Array<Prisma.Decimal | null>): Prisma.Sql {
  // Plain notation, so that PostgreSQL reads every digit of a very small or very large number.
  return Prisma.sql`${values.map((value) => value?.toFixed() ?? null)}::numeric[]`;
}
