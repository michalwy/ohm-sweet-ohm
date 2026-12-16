import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "@/generated/prisma/client";

const connectionString =
  process.env.DATABASE_URL ??
  "postgresql://oso:oso_dev_password@localhost:5432/ohm_sweet_ohm?schema=public";

const adapter = new PrismaPg({ connectionString });

const globalForPrisma = globalThis as unknown as {
  prisma?: PrismaClient;
};

export const prisma = globalForPrisma.prisma ?? new PrismaClient({ adapter });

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
