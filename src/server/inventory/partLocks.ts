import "server-only";

import { Prisma } from "@/generated/prisma/client";

/**
 * Locks parts' rows, in id order, until the transaction ends (#463). Every request that changes
 * the quantities of several parts takes all their locks here, in one statement and one order,
 * before it updates any of them; two such requests on the same parts then wait for each other
 * instead of each holding one part the other needs (a deadlock the database aborts).
 *
 * That includes the first row written that refers to a part (an allocation, an order item): its
 * foreign key takes a share of the part's lock, so the locks are taken here before it (#596).
 *
 * Lock order across the application: the record a request acts on (a purchase order, a build, a
 * stock-take's location), then shopping lists and their items, then parts. Taking a part's lock
 * again later in the same transaction (a single movement does) is free.
 */
export async function lockPartsInIdOrder(
  tx: Prisma.TransactionClient,
  workspaceId: string,
  partIds: Iterable<string | null>
): Promise<void> {
  const ids = [...new Set([...partIds].filter((id): id is string => id !== null))].sort();
  if (ids.length === 0) return;
  await tx.$queryRaw`
    SELECT id FROM "Part"
    WHERE "workspaceId" = ${workspaceId} AND id IN (${Prisma.join(ids)})
    ORDER BY id
    FOR UPDATE
  `;
}
