import "server-only";

import { Prisma } from "@/generated/prisma/client";
import { prisma } from "@/server/db/prisma";

/**
 * Fixed-window limits kept in the database (#550, ADR 0046), so that every copy of the app — two web
 * processes behind one address, or the old and the new version during an update — counts the same
 * events. Better Auth keeps its own limits in the database as well (`RateLimit`); this is OSO's.
 *
 * One row per key: the window that started at `windowStart` and how many events it has counted. A
 * call counts one event and answers whether it is allowed: the first event after the window ended
 * starts a new one. Taking and counting is one statement (`INSERT … ON CONFLICT DO UPDATE`), so two
 * copies at the same moment never both take the last place. Times are the database's, so copies on
 * hosts whose clocks differ still agree.
 */

export type RateLimitRule = {
  /** Events allowed per window. */
  limit: number;
  windowMs: number;
};

/** The longest window a rule may have; rows of windows older than this are pruned. */
export const RATE_LIMIT_MAX_WINDOW_MS = 24 * 60 * 60 * 1000;

let namespace = "";

/**
 * Prefixes every key this process uses. Only for tests: each integration test file runs in its own
 * process and gets counters of its own, as it did when the counters lived in a process's memory.
 */
export function setRateLimitNamespace(value: string) {
  namespace = value;
}

/** Counts one event for `key` and answers whether it is within `rule`. */
export async function consumeRateLimit(key: string, rule: RateLimitRule): Promise<boolean> {
  if (!(rule.limit > 0) || !(rule.windowMs > 0) || rule.windowMs > RATE_LIMIT_MAX_WINDOW_MS) {
    throw new Error("invalid-rate-limit-rule");
  }

  const fullKey = `${namespace}${key}`;
  // UTC, as Prisma stores every DateTime; `now()` is the start of this statement's transaction.
  const now = Prisma.sql`(now() AT TIME ZONE 'UTC')`;
  const expired = Prisma.sql`"RateLimitWindow"."windowStart" <= ${now} - make_interval(secs => ${rule.windowMs / 1000}::double precision)`;
  const rows = await prisma.$queryRaw<{ count: number }[]>`
    INSERT INTO "RateLimitWindow" ("key", "windowStart", "count")
    VALUES (${fullKey}, ${now}, 1)
    ON CONFLICT ("key") DO UPDATE SET
      "windowStart" = CASE WHEN ${expired} THEN ${now} ELSE "RateLimitWindow"."windowStart" END,
      "count" = CASE WHEN ${expired} THEN 1 ELSE "RateLimitWindow"."count" + 1 END
    RETURNING "count"`;
  const row = rows[0];

  if (row?.count === 1) {
    // A new window started: a cheap moment to drop windows nobody will read again.
    await prisma.$executeRaw`
      DELETE FROM "RateLimitWindow"
      WHERE "windowStart" < ${now} - make_interval(secs => ${RATE_LIMIT_MAX_WINDOW_MS / 1000}::double precision)`;
  }

  return row !== undefined && row.count <= rule.limit;
}
