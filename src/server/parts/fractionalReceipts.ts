import "server-only";

import { Prisma } from "@/generated/prisma/client";
import { takesPiecesOut } from "@/server/inventory/stockState";
import { getPartEvents } from "@/server/purchase-orders/averageReplay";

/**
 * Whether undoing a delivery (#713, ADR 0052) could still put a fraction of a part back somewhere
 * (#738): take it out of stock, or leave an order waiting for it. A delivery that can never be undone
 * any more does not count. Read under the part's lock, which every delivery takes too.
 */
export async function couldUndoBringBackFraction(
  tx: Prisma.TransactionClient,
  workspaceId: string,
  partId: string
): Promise<boolean> {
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
              returns: { where: { replacement: true }, select: { id: true, quantity: true, replacedQuantity: true } }
            }
          }
        }
      },
      lines: {
        select: {
          purchaseOrderItemId: true,
          purchaseOrderReturnId: true,
          quantity: true,
          coveredQuantity: true,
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

type Receipt = {
  createdAt: Date;
  purchaseOrder: {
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
  if (own.some((line) => fraction(line.quantity) || fraction(line.coveredQuantity))) return true;

  return receipt.purchaseOrder.items.some((item) => {
    const lines = receipt.lines.filter((line) => line.purchaseOrderItemId === item.id);
    const receivedAfter = item.receivedQuantity.minus(sum(lines.map((line) => line.quantity)));
    const replacedAfter = item.returns.map((row) => ({
      quantity: row.quantity,
      replaced: row.replacedQuantity.minus(
        sum(lines.filter((line) => line.purchaseOrderReturnId === row.id).map((line) => line.coveredQuantity))
      )
    }));
    const ordered = Prisma.Decimal.max(
      item.quantity
        .minus(receivedAfter)
        .plus(sum(replacedAfter.map((row) => row.replaced)))
        .minus(item.undeliveredQuantity),
      zero
    );
    // A closed order gave up the replacements it still waited for; they are awaited again.
    return fraction(ordered) || replacedAfter.some((row) => fraction(row.quantity.minus(row.replaced)));
  });
}

/**
 * False only for what `undoReceipt` will refuse from now on: pieces of one of its parts were taken out
 * of stock since, or some of its items' pieces were sent back. Its other refusals pass again once
 * something else is undone or moved back.
 */
async function canStillBeUndone(tx: Prisma.TransactionClient, workspaceId: string, receipt: Receipt): Promise<boolean> {
  const sentBack = await tx.purchaseOrderReturn.findFirst({
    where: {
      workspaceId,
      purchaseOrderItemId: { in: receipt.lines.map((line) => line.purchaseOrderItemId) },
      createdAt: { gt: receipt.createdAt }
    },
    select: { id: true }
  });
  if (sentBack) return false;

  const partIds = new Set(receipt.lines.flatMap((line) => line.purchaseOrderItem.partId ?? []));
  for (const partId of partIds) {
    const entries = receipt.lines
      .filter((line) => line.purchaseOrderItem.partId === partId)
      .map((line) => line.inventoryEntry);
    // Without its movement a delivery cannot be undone.
    if (entries.some((entry) => entry === null)) return false;
    const booked = entries.flatMap((entry) => entry ?? []);
    const from = new Date(Math.min(...booked.map((entry) => entry.createdAt.getTime())));
    const { movements } = await getPartEvents(tx, {
      workspaceId,
      partId,
      from,
      exceptEntryIds: booked.map((entry) => entry.id)
    });
    if (movements.some(takesPiecesOut)) return false;
  }
  return true;
}
