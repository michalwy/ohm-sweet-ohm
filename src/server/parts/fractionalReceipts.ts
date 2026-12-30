import "server-only";

import { Prisma } from "@/generated/prisma/client";

/**
 * Whether undoing a delivery (#713, ADR 0052) or a return (#748, ADR 0050) could still put a fraction of
 * a part back somewhere (#738): into or out of stock, or leave an order waiting for it. One that can
 * never be undone any more does not count. Read under the part's lock, which every delivery and every
 * return takes too.
 */
export async function couldUndoBringBackFraction(
  tx: Prisma.TransactionClient,
  workspaceId: string,
  partId: string
): Promise<boolean> {
  const returns = await tx.purchaseOrderReturn.findMany({
    where: { workspaceId, ...UNDOABLE_RETURN, purchaseOrderItem: { partId } },
    select: { quantity: true, inventoryEntries: { select: { id: true, createdAt: true } } }
  });
  for (const row of returns) {
    if (!row.quantity.isInteger() && !(await wereTakenOutSince(tx, workspaceId, partId, row.inventoryEntries))) return true;
  }

  // A cancelled order has nothing received, so every delivery of it is undone already.
  const receipts = await tx.purchaseOrderReceipt.findMany({
    where: { workspaceId, undoneAt: null, purchaseOrder: { status: { not: "CANCELLED" }, items: { some: { partId } } } },
    select: {
      createdAt: true,
      purchaseOrder: {
        select: {
          items: {
            where: { partId },
            select: {
              id: true,
              quantity: true,
              receivedQuantity: true,
              undeliveredQuantity: true,
              returns: {
                where: { replacement: true, undoneAt: null },
                select: { id: true, quantity: true, replacedQuantity: true }
              }
            }
          },
          // Undoing a return can bring back what a closed order had dropped before it (`orderBefore`).
          _count: { select: { items: { where: { returns: { some: UNDOABLE_RETURN } } } } }
        }
      },
      lines: {
        select: {
          purchaseOrderItemId: true,
          purchaseOrderReturnId: true,
          quantity: true,
          coveredQuantity: true,
          goneQuantity: true,
          purchaseOrderItem: { select: { partId: true } },
          inventoryEntry: { select: { id: true, createdAt: true } }
        }
      }
    }
  });

  for (const receipt of receipts) {
    if (bringsFraction(receipt, partId) && (await canStillBeUndone(tx, workspaceId, receipt))) return true;
  }
  return false;
}

/** A return that was not undone and has what undoing it needs. */
const UNDOABLE_RETURN = {
  undoneAt: null,
  orderBefore: { not: Prisma.DbNull }
} satisfies Prisma.PurchaseOrderReturnWhereInput;

type Receipt = {
  createdAt: Date;
  purchaseOrder: {
    _count: { items: number };
    items: Array<{
      id: string;
      quantity: Prisma.Decimal;
      receivedQuantity: Prisma.Decimal;
      undeliveredQuantity: Prisma.Decimal;
      returns: Array<{ id: string; quantity: Prisma.Decimal; replacedQuantity: Prisma.Decimal }>;
    }>;
  };
  lines: Array<{
    purchaseOrderItemId: string;
    purchaseOrderReturnId: string | null;
    quantity: Prisma.Decimal;
    coveredQuantity: Prisma.Decimal;
    goneQuantity: Prisma.Decimal;
    purchaseOrderItem: { partId: string | null };
    inventoryEntry: { id: string; createdAt: Date } | null;
  }>;
};

const zero = new Prisma.Decimal(0);
const sum = (values: Prisma.Decimal[]) => values.reduce((total, value) => total.plus(value), zero);

/**
 * Whether undoing the delivery would move a fraction of the part, or leave its order waiting for one.
 * Undoing opens a received or closed order again, so this covers every line of the part on the order,
 * also one the delivery did not bring.
 */
function bringsFraction(receipt: Receipt, partId: string): boolean {
  const fraction = (value: Prisma.Decimal) => !value.isInteger();
  const own = receipt.lines.filter((line) => line.purchaseOrderItem.partId === partId);
  if (own.some((line) => [line.quantity, line.coveredQuantity, line.goneQuantity].some(fraction))) return true;

  return receipt.purchaseOrder.items.some((item) => {
    const lines = receipt.lines.filter((line) => line.purchaseOrderItemId === item.id);
    const receivedAfter = item.receivedQuantity.minus(sum(lines.map((line) => line.quantity)));
    const replacedAfter = item.returns.map((row) => ({
      quantity: row.quantity,
      replaced: row.replacedQuantity.minus(
        sum(lines.filter((line) => line.purchaseOrderReturnId === row.id).map((line) => line.coveredQuantity))
      )
    }));
    const undelivered = item.quantity.minus(receivedAfter).plus(sum(replacedAfter.map((row) => row.replaced)));
    const dropped = receipt.purchaseOrder._count.items > 0 ? [item.undeliveredQuantity, zero] : [item.undeliveredQuantity];
    const waitsForFraction = dropped.some((quantity) => fraction(Prisma.Decimal.max(undelivered.minus(quantity), zero)));
    // A closed order gave up the replacements it still waited for; they are awaited again.
    return waitsForFraction || replacedAfter.some((row) => fraction(row.quantity.minus(row.replaced)));
  });
}

/**
 * False only for what `undoReceipt` will refuse from now on: pieces of one of its parts were taken out
 * of stock since, or some of its items' pieces were sent back, by a return that cannot be undone. Its
 * other refusals pass again once something else is undone or moved back.
 */
async function canStillBeUndone(tx: Prisma.TransactionClient, workspaceId: string, receipt: Receipt): Promise<boolean> {
  // For a line whose pieces were all gone, nothing that left stock since matters (#789).
  const lines = receipt.lines.filter((line) => !line.goneQuantity.equals(line.quantity));
  const sentBack = await tx.purchaseOrderReturn.findFirst({
    where: {
      workspaceId,
      purchaseOrderItemId: { in: lines.map((line) => line.purchaseOrderItemId) },
      createdAt: { gt: receipt.createdAt },
      orderBefore: { equals: Prisma.DbNull }
    },
    select: { id: true }
  });
  if (sentBack) return false;

  const partIds = new Set(lines.flatMap((line) => line.purchaseOrderItem.partId ?? []));
  for (const partId of partIds) {
    const entries = lines
      .filter((line) => line.purchaseOrderItem.partId === partId)
      .map((line) => line.inventoryEntry);
    // Without its movement a delivery cannot be undone.
    if (entries.some((entry) => entry === null)) return false;
    if (await wereTakenOutSince(tx, workspaceId, partId, entries.flatMap((entry) => entry ?? []))) return false;
  }
  return true;
}

/** Whether pieces of the part left stock after `entries` for good: not by a return that can be undone. */
async function wereTakenOutSince(
  tx: Prisma.TransactionClient,
  workspaceId: string,
  partId: string,
  entries: Array<{ id: string; createdAt: Date }>
): Promise<boolean> {
  const taken = await tx.inventoryEntry.findFirst({
    where: {
      workspaceId,
      partId,
      createdAt: { gte: new Date(Math.min(...entries.map((entry) => entry.createdAt.getTime()))) },
      id: { notIn: entries.map((entry) => entry.id) },
      undoesEntryId: null,
      undoneByEntry: { is: null },
      OR: [{ entryType: "ISSUE" }, { entryType: "ADJUSTMENT", quantity: { lt: 0 } }],
      NOT: { purchaseOrderReturn: { is: UNDOABLE_RETURN } }
    },
    select: { id: true }
  });
  return taken !== null;
}
