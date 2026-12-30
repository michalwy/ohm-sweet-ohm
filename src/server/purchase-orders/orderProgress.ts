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
