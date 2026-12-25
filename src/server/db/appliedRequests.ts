import "server-only";

import { createHash } from "node:crypto";

import { Prisma } from "@/generated/prisma/client";
import { workspaceDb } from "@/server/db/prisma";

/**
 * Request ids that make a repeated call harmless (#469). A caller that got no answer (a timeout, a
 * dropped connection) sends its call again; for the calls whose repeat would book stock twice,
 * `create_inventory_entry`, `receive_purchase_order_items` and `return_purchase_order_item`, it may
 * send an id of its own.
 *
 * - The first call with an id claims it in the same transaction that books the call, so the id is
 *   applied exactly when the booking commits.
 * - A later call with the same id and the same request books nothing and answers from what the
 *   first call stored.
 * - Two calls at once with one id: the second waits on the first's claim (the primary key) and then
 *   answers from it; if the first fails, the second books.
 * - The same id with another request, or for another call, is refused with `request-id-reused`.
 *
 * Ids are per workspace, kept for at least 24 hours; a claim prunes the workspace's ids older than
 * {@link APPLIED_REQUEST_RETENTION_DAYS} days.
 */

export const REQUEST_ID_REUSED = "request-id-reused";
export const APPLIED_REQUEST_RETENTION_DAYS = 7;

export type AppliedRequestKey = {
  workspaceId: string;
  /** The caller's id; none means the call is booked as it always was. */
  requestId?: string | null;
  /** The operation's name; an id is bound to one. */
  operation: string;
  /** The call's input without the id: a repeat must send the same. */
  request: unknown;
};

/** JSON with object keys sorted, so the same request always hashes the same. */
function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (value !== null && typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, item]) => item !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([key, item]) => `${JSON.stringify(key)}:${canonicalJson(item)}`).join(",")}}`;
  }
  return JSON.stringify(value ?? null);
}

export function hashRequest(operation: string, request: unknown) {
  return createHash("sha256").update(`${operation}\n${canonicalJson(request)}`).digest("hex");
}

type StoredRequest = { operation: string; requestHash: string; result: Prisma.JsonValue | null };

function replayOf<T>(key: AppliedRequestKey, stored: StoredRequest): T {
  if (stored.operation !== key.operation || stored.requestHash !== hashRequest(key.operation, key.request)) {
    throw new Error(REQUEST_ID_REUSED);
  }
  return stored.result as T;
}

/**
 * The stored answer of a call already applied under `key.requestId`, or null when there is none
 * (or no id). Lets a caller skip checks a repeat would fail now that the first call is applied
 * (an order the first call fully received can no longer be received). Refuses a reused id.
 */
export async function findAppliedRequest<T>(key: AppliedRequestKey): Promise<{ result: T } | null> {
  if (!key.requestId) return null;
  const stored = await workspaceDb(key.workspaceId).appliedRequest.findFirst({
    where: {
      workspaceId: key.workspaceId,
      requestId: key.requestId,
      createdAt: { gte: new Date(Date.now() - APPLIED_REQUEST_RETENTION_DAYS * 24 * 60 * 60 * 1000) }
    },
    select: { operation: true, requestHash: true, result: true }
  });
  return stored ? { result: replayOf<T>(key, stored) } : null;
}

/**
 * Runs `book` in a transaction, once per request id: with an id already applied, it returns that
 * call's stored result instead. `book`'s result is what a repeat gets, so it must be plain JSON.
 */
export async function bookOnce<T extends Prisma.InputJsonValue>(
  key: AppliedRequestKey,
  book: (tx: Prisma.TransactionClient) => Promise<T>,
  options?: { maxWait?: number; timeout?: number }
): Promise<T> {
  const requestId = key.requestId;
  if (!requestId) return workspaceDb(key.workspaceId).$transaction(book, options);

  const requestHash = hashRequest(key.operation, key.request);
  return workspaceDb(key.workspaceId).$transaction(async (tx) => {
    // Expired ids first, so an id older than the retention is claimed afresh.
    await tx.$executeRaw`
      DELETE FROM "AppliedRequest"
      WHERE "workspaceId" = ${key.workspaceId}
        AND "createdAt" < now() - make_interval(days => ${APPLIED_REQUEST_RETENTION_DAYS})
    `;

    // Waits while another transaction holds the same id, then claims it unless that one committed.
    const claimed = await tx.$queryRaw<Array<{ requestId: string }>>`
      INSERT INTO "AppliedRequest" ("workspaceId", "requestId", "operation", "requestHash")
      VALUES (${key.workspaceId}, ${requestId}, ${key.operation}, ${requestHash})
      ON CONFLICT ("workspaceId", "requestId") DO NOTHING
      RETURNING "requestId"
    `;

    if (claimed.length === 0) {
      const stored = await tx.appliedRequest.findUniqueOrThrow({
        where: { workspaceId_requestId: { workspaceId: key.workspaceId, requestId } },
        select: { operation: true, requestHash: true, result: true }
      });
      return replayOf<T>(key, stored);
    }

    const result = await book(tx);
    await tx.appliedRequest.update({
      where: { workspaceId_requestId: { workspaceId: key.workspaceId, requestId } },
      data: { result }
    });
    return result;
  }, options);
}
