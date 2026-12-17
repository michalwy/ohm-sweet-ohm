/**
 * A request the database aborted because it overlapped another one (#463): a deadlock (PostgreSQL
 * `40P01`) or a serialization failure (`40001`), which Prisma may also report as `P2034`. Nothing
 * of the request was written and sending it again is all it takes, so it is answered with a fixed
 * code that says so (HTTP 409 over REST) instead of `internal-error`.
 *
 * Requests that change several parts take their locks in one order (`partLocks.ts`), so this should
 * not happen; the code is the answer if it ever does. Pure, so unit tests can load it.
 */

export const CONCURRENT_CHANGE_TRY_AGAIN = "concurrent-change-try-again";

const RETRYABLE_SQL_STATES = new Set(["40P01", "40001"]);
const RETRYABLE_PRISMA_CODES = new Set(["P2034"]);
const RETRYABLE_MESSAGES = [/deadlock detected/i, /could not serialize access/i];

/** `concurrent-change-try-again` when `error` (or what it wraps) is such an abort, else null. */
export function retryableErrorCode(error: unknown): string | null {
  return isRetryable(error, 0) ? CONCURRENT_CHANGE_TRY_AGAIN : null;
}

/** `error` as the fixed "try again" error when it is such an abort, else `error` itself. */
export function toRetryableError(error: unknown): unknown {
  return retryableErrorCode(error) ? new Error(CONCURRENT_CHANGE_TRY_AGAIN) : error;
}

function isRetryable(value: unknown, depth: number): boolean {
  if (depth > 4 || typeof value !== "object" || value === null) {
    return false;
  }

  const record = value as Record<string, unknown>;
  for (const key of ["code", "originalCode"]) {
    const code = record[key];
    if (typeof code === "string" && (RETRYABLE_SQL_STATES.has(code) || RETRYABLE_PRISMA_CODES.has(code))) {
      return true;
    }
  }
  for (const key of ["message", "originalMessage"]) {
    const message = record[key];
    if (typeof message === "string" && RETRYABLE_MESSAGES.some((pattern) => pattern.test(message))) {
      return true;
    }
  }

  const meta = record.meta as Record<string, unknown> | undefined;
  return isRetryable(record.cause, depth + 1) || isRetryable(meta?.driverAdapterError, depth + 1);
}
