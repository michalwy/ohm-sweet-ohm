/**
 * Counts the SQL statements the app's Prisma client sends (#380), and the round trips they take (#579).
 *
 * Import this module FIRST in a test file, before anything that imports `src/server/db/prisma`:
 * it installs a client that emits query events where that module looks for a cached one, so the
 * code under test runs on it unchanged. Each test file runs in its own process.
 */
import { PrismaPg } from "@prisma/adapter-pg";

import { PrismaClient } from "../../src/generated/prisma/client";
import { createConnectionPool } from "../../src/server/db/connectionPool";
import { getAppDatabaseUrl } from "../../src/server/db/databaseRoles";
import { countRoundTripsOf, settled } from "./roundTrips";

// The app's own connection: its restricted role (#554), as `src/server/db/prisma` would connect.
const pool = createConnectionPool(getAppDatabaseUrl());
/** The round trips of all connections since the process started. */
export const roundTripsSoFar = countRoundTripsOf(pool);
const adapter = new PrismaPg(pool, { disposeExternalPool: true });

export const queryCountingPrisma = new PrismaClient({
  adapter,
  log: [{ emit: "event", level: "query" }]
});

let queries = 0;
queryCountingPrisma.$on("query", () => {
  queries += 1;
});

(globalThis as unknown as { prisma?: PrismaClient }).prisma = queryCountingPrisma;

/**
 * Runs `fn` and returns how many SQL statements it sent, transaction control included, and how many
 * round trips to the database they took.
 */
export async function countQueries<T>(
  fn: () => Promise<T>
): Promise<{ result: T; queries: number; roundTrips: number }> {
  await settled(pool);

  const before = { queries, roundTrips: roundTripsSoFar() };
  const result = await fn();

  await settled(pool);

  return { result, queries: queries - before.queries, roundTrips: roundTripsSoFar() - before.roundTrips };
}
