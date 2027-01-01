import "server-only";

import { Prisma } from "@/generated/prisma/client";
import { calendarDay, dayToDate } from "@/server/currency/exchangeRates";
import { workspaceDb } from "@/server/db/prisma";
import { toMovementDate } from "@/server/inventory/movementDate";
import { lastDelivery, type LastDelivery } from "@/server/purchase-orders/orderProgress";
import { assertNotBeforeOrder, lockPurchaseOrder } from "@/server/purchase-orders/purchaseOrderMutations";
import type { OrderBefore } from "@/server/purchase-orders/purchaseOrderReturnUndo";

/**
 * Correcting the day a booked delivery arrived (the owner, 2026-12-31, #850; ADR 0015).
 *
 * Only dates change: the receipt's, its movements' and, where it follows from them, the order's. No cost, rate
 * or quantity depends on them, and everything that asks what came later goes by the order of entry (#788), so
 * it is allowed whatever happened to the pieces since.
 */
export async function changeReceiptDate(input: {
  workspaceId: string;
  orderId: string;
  receiptId: string;
  /** When it arrived. A later time on the day it was entered is when it was entered, as when receiving. */
  receivedAt: Date;
  /** Whose calendar days are compared; UTC without one. */
  timeZone?: string | null;
}): Promise<void> {
  const { workspaceId, orderId, receiptId, timeZone } = input;
  await workspaceDb(workspaceId).$transaction(async (tx) => {
    const order = await lockPurchaseOrder(tx, workspaceId, orderId);
    const receipts = await tx.purchaseOrderReceipt.findMany({
      where: { workspaceId, purchaseOrderId: orderId },
      select: { id: true, receivedAt: true, createdAt: true, undoneAt: true }
    });
    const receipt = receipts.find(({ id }) => id === receiptId);
    if (!receipt) throw new Error("purchase-order-receipt-not-found");
    if (receipt.undoneAt) throw new Error("receipt-already-undone");

    const receivedAt = toMovementDate(input.receivedAt, {
      now: receipt.createdAt,
      timeZone,
      futureCode: "invalid-received-date-after-entry"
    });
    if (receivedAt) assertNotBeforeOrder(order, receivedAt, calendarDay(receivedAt, timeZone));

    await tx.purchaseOrderReceipt.update({ where: { id: receiptId }, data: { receivedAt } });
    await tx.inventoryEntry.updateMany({
      where: { workspaceId, receiptLine: { receiptId } },
      data: { occurredAt: receivedAt }
    });
    // The equipment records it made were bought that day (#895). Their warranty stays as it was entered.
    await tx.equipment.updateMany({
      where: {
        workspaceId,
        orderPieces: { some: { receiptLine: { receiptId }, equipmentBefore: { equals: Prisma.DbNull } } }
      },
      data: { purchasedOn: dayToDate(calendarDay(receivedAt ?? receipt.createdAt, timeZone)) }
    });

    /** The order's date as it was at some moment, with the delivery's new day in it. */
    const corrected = (status: string, date: Date | null, standing: typeof receipts) =>
      correctOrderDate(
        { status, receivedAt: date },
        lastDelivery(standing),
        lastDelivery(standing.map((row) => (row.id === receiptId ? { ...row, receivedAt } : row)))
      );

    const standing = receipts.filter(({ undoneAt }) => undoneAt === null);
    await tx.purchaseOrder.update({
      where: { id: orderId },
      data: { receivedAt: corrected(order.status, order.receivedAt, standing) }
    });

    // Undoing a return that opened the order again brings back the date the order had before it (#748).
    const returns = await tx.purchaseOrderReturn.findMany({
      where: {
        workspaceId,
        purchaseOrderItem: { purchaseOrderId: orderId },
        undoneAt: null,
        createdAt: { gte: receipt.createdAt }
      },
      select: { id: true, createdAt: true, orderBefore: true }
    });
    for (const row of returns) {
      const before = row.orderBefore as OrderBefore | null;
      if (!before?.receivedAt) continue;
      const stoodThen = receipts.filter(
        ({ createdAt, undoneAt }) => createdAt <= row.createdAt && (undoneAt === null || undoneAt > row.createdAt)
      );
      const date = corrected(before.status, new Date(before.receivedAt), stoodThen);
      const orderBefore: Prisma.InputJsonObject = { ...before, receivedAt: date?.toISOString() ?? null };
      await tx.purchaseOrderReturn.update({ where: { id: row.id }, data: { orderBefore } });
    }
  });
}

/**
 * An order's received date once one of its deliveries has another day: its latest delivery's. One closed short
 * keeps the day it was closed as long as its latest delivery carries no day given by hand (#788). That day is
 * not kept apart, so an order whose date was a delivery's goes on following its deliveries.
 */
function correctOrderDate(
  order: { status: string; receivedAt: Date | null },
  before: LastDelivery | null,
  after: LastDelivery | null
): Date | null {
  if (!order.receivedAt || !after) return order.receivedAt;
  const isClosingDay = order.status === "CLOSED" && order.receivedAt.getTime() !== before?.date.getTime();
  return isClosingDay && !after.isDateGiven ? order.receivedAt : after.date;
}
