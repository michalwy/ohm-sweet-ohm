import { retryableErrorCode } from "./db/retryableErrors";
import { stockRuleErrorCode } from "./db/stockRules";
import { reportError } from "@/server/telemetry/telemetry";

/**
 * The error code an action hands back for something it threw (#379). Domain code throws
 * `new Error("<code>")`, a fixed kebab-case code (some older ones carry an underscore, passed on in
 * kebab case as the actions always did); that code is returned. Anything else — a database error,
 * an expired transaction, a bug — carries text that can name source files, queries or data, so it
 * is logged on the server and the caller gets `fallback` instead. A route handler gives its `place`, as
 * `reportError` finds the one of an action only.
 *
 * Pure apart from the log, so unit tests can load it. The REST and MCP adapters do the same in
 * `toOperationFailure` (`src/server/api/execute.ts`).
 */
export function toActionErrorCode(error: unknown, fallback: string, place?: { route: string }): string {
  const databaseCode = stockRuleErrorCode(error) ?? retryableErrorCode(error);

  if (databaseCode) {
    return databaseCode;
  }

  if (error instanceof Error && actionErrorCode.test(error.message)) {
    return error.message.replaceAll("_", "-");
  }

  console.error("Unexpected error in an action", error);
  reportError(error, place);
  return fallback;
}

const actionErrorCode = /^[a-z0-9]+([_-][a-z0-9]+)*$/;
