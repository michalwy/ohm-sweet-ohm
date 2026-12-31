import "server-only";

import { Prisma } from "@/generated/prisma/client";

/**
 * What of an order is still to come, once pieces can be sent back (#423, ADR 0050). An item keeps
 * its received quantity through a return; a replacement counts as on order until it is received, and
 * is then received like any other piece. So an item waits for two things:
 *
 * - **ordered** pieces: `quantity`, less what will not come (`undeliveredQuantity`), less what was
 *   received of it. Received replacements are part of `receivedQuantity` but not of that;
 * - **replacements**: what its returns still wait for.
 *
 * Whoever changes this changes the stock integrity report's On order with it.
 */

/** Per order item, the replacements received and still awaited over all its returns. */
export type ItemReplacements = { replaced: Prisma.Decimal; awaited: Prisma.Decimal };

type ItemQuantities = {
  quantity: Prisma.Decimal;
  receivedQuantity: Prisma.Decimal;
  undeliveredQuantity: Prisma.Decimal;
};

export type ItemOutstanding = { ordered: Prisma.Decimal; awaited: Prisma.Decimal; total: Prisma.Decimal };

const zero = new Prisma.Decimal(0);

/** Ordered pieces nobody delivered, whether or not they are still expected. */
export function getUndelivered(item: Omit<ItemQuantities, "undeliveredQuantity">, replaced: Prisma.Decimal | undefined) {
  return Prisma.Decimal.max(new Prisma.Decimal(item.quantity).minus(item.receivedQuantity).plus(replaced ?? zero), 0);
}

/** What an item of an ordered order still waits for. */
export function getItemOutstanding(item: ItemQuantities, replacements: ItemReplacements | undefined): ItemOutstanding {
  const ordered = Prisma.Decimal.max(
    getUndelivered(item, replacements?.replaced).minus(item.undeliveredQuantity),
    0
  );
  const awaited = replacements?.awaited ?? zero;
  return { ordered, awaited, total: ordered.plus(awaited) };
}

/** Adds up an order's returns per item; an item without returns is absent. */
export function sumReplacements(
  returns: Array<{ purchaseOrderItemId: string; replacedQuantity: Prisma.Decimal; awaitedQuantity: Prisma.Decimal }>
): Map<string, ItemReplacements> {
  const byItem = new Map<string, ItemReplacements>();
  for (const row of returns) {
    const sum = byItem.get(row.purchaseOrderItemId) ?? { replaced: zero, awaited: zero };
    byItem.set(row.purchaseOrderItemId, {
      replaced: sum.replaced.plus(row.replacedQuantity),
      awaited: sum.awaited.plus(row.awaitedQuantity)
    });
  }
  return byItem;
}

/**
 * An order's returns, oldest first: the order in which their replacements are received. One that was
 * undone (#748) is not among them.
 */
export async function getOrderReturns(tx: Prisma.TransactionClient, input: { workspaceId: string; orderId: string }) {
  return tx.purchaseOrderReturn.findMany({
    where: { workspaceId: input.workspaceId, purchaseOrderItem: { purchaseOrderId: input.orderId }, undoneAt: null },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    select: {
      id: true,
      purchaseOrderItemId: true,
      quantity: true,
      replacement: true,
      awaitedQuantity: true,
      replacedQuantity: true,
      givenUpQuantity: true
    }
  });
}

/**
 * Per order item, how many of its received pieces were no longer there when their delivery was entered
 * (#789): they count as received and never came into stock, so they cannot be sent back and take no share
 * of a later cost there. An item without such pieces is absent.
 */
export async function getGoneByItem(
  tx: Prisma.TransactionClient,
  input: { workspaceId: string; orderId: string }
): Promise<Map<string, Prisma.Decimal>> {
  const lines = await tx.purchaseOrderReceiptLine.findMany({
    where: {
      workspaceId: input.workspaceId,
      goneQuantity: { gt: 0 },
      receipt: { purchaseOrderId: input.orderId, undoneAt: null }
    },
    select: { purchaseOrderItemId: true, goneQuantity: true }
  });
  const byItem = new Map<string, Prisma.Decimal>();
  for (const { purchaseOrderItemId, goneQuantity } of lines) {
    byItem.set(purchaseOrderItemId, goneQuantity.plus(byItem.get(purchaseOrderItemId) ?? 0));
  }
  return byItem;
}

/**
 * The order's last delivery that stands, by the day it arrived, whatever the order they were entered in
 * (#788): when it came, and whether that date was given by hand. Null for an order without one.
 */
export async function getLastDelivery(
  tx: Prisma.TransactionClient,
  input: { workspaceId: string; orderId: string }
): Promise<LastDelivery | null> {
  const receipts = await tx.purchaseOrderReceipt.findMany({
    where: { workspaceId: input.workspaceId, purchaseOrderId: input.orderId, undoneAt: null },
    select: { receivedAt: true, createdAt: true }
  });
  return lastDelivery(receipts);
}

export type LastDelivery = { date: Date; isDateGiven: boolean };

/** The latest of these deliveries, by the day each arrived. */
export function lastDelivery(receipts: Array<{ receivedAt: Date | null; createdAt: Date }>): LastDelivery | null {
  return receipts
    .map(({ receivedAt, createdAt }) => ({ date: receivedAt ?? createdAt, isDateGiven: receivedAt !== null }))
    .reduce<LastDelivery | null>((last, next) => (last && last.date >= next.date ? last : next), null);
}
