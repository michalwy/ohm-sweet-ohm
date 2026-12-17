import "@/server/db/decimalConfig";

import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "@/generated/prisma/client";
import { toRetryableError } from "@/server/db/retryableErrors";
import { toStockRuleError } from "@/server/db/stockRules";

const connectionString =
  process.env.DATABASE_URL ??
  "postgresql://oso:oso_dev_password@localhost:5432/ohm_sweet_ohm?schema=public";

const adapter = new PrismaPg({ connectionString });

/**
 * The client, with every query's failure passed through the stock rules (#381): a write that
 * breaks one of the database's stock rules fails with that rule's fixed error code
 * (`stockRules.ts`), wherever it was made, in a transaction or not; a query the database aborted
 * as a deadlock or serialization failure fails with `concurrent-change-try-again`
 * (`retryableErrors.ts`, #463).
 *
 * A query extension changes no method or result type, so the client keeps the plain
 * `PrismaClient` type the code base is written against (`Prisma.TransactionClient` parameters);
 * at run time the transaction clients it hands out carry the extension too.
 */
function createClient(): PrismaClient {
  const client = new PrismaClient({ adapter }).$extends({
    query: {
      async $allOperations({ args, query }) {
        try {
          return await query(args);
        } catch (error) {
          throw toRetryableError(toStockRuleError(error));
        }
      }
    }
  });

  return client as unknown as PrismaClient;
}

const globalForPrisma = globalThis as unknown as {
  prisma?: PrismaClient;
};

export const prisma = globalForPrisma.prisma ?? createClient();

if (process.env.NODE_ENV !== "production") {
  globalForPrisma.prisma = prisma;
}

/**
 * Options for the few transactions whose work grows with what the user hands them — starting and
 * assembling a build, receiving a purchase order (#379). Prisma's default limit is 5 s; the work is
 * batched so it no longer grows by statements per row, and this longer limit is the margin for
 * slower hardware (a Raspberry Pi) and very large builds or deliveries.
 */
export const LARGE_TRANSACTION_OPTIONS = { timeout: 30_000 } as const;
