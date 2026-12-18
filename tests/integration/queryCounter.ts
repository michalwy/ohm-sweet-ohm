/**
 * Counts the SQL statements the app's Prisma client sends (#380).
 *
 * Import this module FIRST in a test file, before anything that imports `src/server/db/prisma`:
 * it installs a client that emits query events where that module looks for a cached one, so the
 * code under test runs on it unchanged. Each test file runs in its own process.
 */
import { PrismaPg } from "@prisma/adapter-pg";

import { PrismaClient } from "../../src/generated/prisma/client";
import { getAppDatabaseUrl } from "../../src/server/db/databaseRoles";

// The app's own connection: its restricted role (#554), as `src/server/db/prisma` would connect.
const adapter = new PrismaPg({ connectionString: getAppDatabaseUrl() });

export const queryCountingPrisma = new PrismaClient({
  adapter,
  log: [{ emit: "event", level: "query" }]
});

let queries = 0;
queryCountingPrisma.$on("query", () => {
  queries += 1;
});

(globalThis as unknown as { prisma?: PrismaClient }).prisma = queryCountingPrisma;

/** Runs `fn` and returns how many SQL statements it sent, transaction control included. */
export async function countQueries<T>(fn: () => Promise<T>): Promise<{ result: T; queries: number }> {
  const before = queries;
  const result = await fn();
  return { result, queries: queries - before };
}
