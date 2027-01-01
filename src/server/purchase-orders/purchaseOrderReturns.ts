import "server-only";

import { Prisma } from "@/generated/prisma/client";
import type { StockCondition } from "@/lib/stockConditions";
import { bookOnce, findAppliedRequest, type AppliedRequestKey } from "@/server/db/appliedRequests";
import { createInventoryEntryWithinTx } from "@/server/inventory/entryMutations";
import { readStockStates, storeStockState } from "@/server/inventory/stockState";
import { getGoneByItem, getOrderReturns, getUndelivered, sumReplacements } from "@/server/purchase-orders/orderProgress";
import { returnEquipment } from "@/server/purchase-orders/orderEquipment";
import {
  assertQuantityFitsPart,
  lockOrderParts,
  lockPurchaseOrder,
  normalizeOptionalText,
  parseQuantity
} from "@/server/purchase-orders/purchaseOrderMutations";
import type { OrderBefore } from "@/server/purchase-orders/purchaseOrderReturnUndo";
import { getReceivedCost } from "@/server/purchase-orders/returnedCosts";

export type ReturnItemInput = {
  itemId: string;
  quantity: string;
  /** Where the pieces are now; none for a free-text item, which is not in stock. */
  locationId?: string | null;
  /**
   * The condition the pieces are in now. Left out, the only one held at the location
   * (`stock-condition-required` where there are several).
   */
  condition?: StockCondition | null;
  /**
   * The record the pieces of an equipment line are in (#895). Left out, pieces that have no record, else the
   * only record they can be in (`equipment-record-required` where there are several).
   */
  equipmentId?: string | null;
  /** True when the supplier sends a replacement; else the money comes back. */
  replacement?: boolean | null;
  reason?: string | null;
};

/**
 * Sends received pieces of an order item back to the supplier (the owner, 2026-12-25, #423; ADR
 * 0050). The received quantity stays as it is; the return is recorded beside it, and no more can be
 * returned than was received (`return-exceeds-received`). The pieces leave stock by an issue at the
 * chosen location, under the rules of any issue (what the location holds in that condition, what
 * started builds reserve there), at what they came in at instead of at the average.
 *
 * With `replacement` they are on order again, and a received or closed order is open again until the
 * replacement is received. What an order closed short had left undelivered stays dropped, and so do
 * the replacements that closing it gave up.
 *
 * `undoReturn` (`purchaseOrderReturnUndo.ts`) takes one recorded by mistake back.
 */
export async function returnItem(
  input: {
    workspaceId: string;
    orderId: string;
    createdByUserId: string;
    /** The caller's request id: a return already booked under it is not booked again (#469). */
    once?: Omit<AppliedRequestKey, "workspaceId">;
  } & ReturnItemInput
): Promise<{ returnId: string }> {
  const onceKey: AppliedRequestKey = {
    workspaceId: input.workspaceId,
    operation: input.once?.operation ?? "return",
    requestId: input.once?.requestId ?? null,
    request: input.once?.request ?? null
  };
  const applied = await findAppliedRequest<{ returnId: string }>(onceKey);
  if (applied) return applied.result;

  const quantity = parseQuantity(input.quantity);
  const replacement = input.replacement ?? false;
  const reason = normalizeOptionalText(input.reason);

  return bookOnce(onceKey, async (tx) => {
    const order = await lockPurchaseOrder(tx, input.workspaceId, input.orderId);
    if (order.status === "DRAFT") throw new Error("order-not-ordered");
    if (order.status === "CANCELLED") throw new Error("order-cancelled");
    await lockOrderParts(tx, input.workspaceId, input.orderId);

    const items = await tx.purchaseOrderItem.findMany({
      where: { purchaseOrderId: input.orderId },
      select: {
        id: true,
        partId: true,
        isEquipment: true,
        quantity: true,
        receivedQuantity: true,
        undeliveredQuantity: true,
        part: { select: { divisible: true } }
      }
    });
    const item = items.find((candidate) => candidate.id === input.itemId);
    if (!item) throw new Error("purchase-order-item-not-found");
    assertQuantityFitsPart(quantity, item.part);

    const returns = await getOrderReturns(tx, input);
    const returnedBefore = returns
      .filter((row) => row.purchaseOrderItemId === item.id)
      .reduce((sum, row) => sum.plus(row.quantity), new Prisma.Decimal(0));
    // Pieces that were gone when their delivery was entered cannot go back (#789).
    const gone = (await getGoneByItem(tx, input)).get(item.id) ?? 0;
    const returnable = item.receivedQuantity.minus(gone).minus(returnedBefore);
    if (quantity.greaterThan(returnable)) throw new Error("return-exceeds-received");
    if (input.equipmentId && !item.isEquipment) throw new Error("item-not-equipment");

    // What this return changes of the order's record when it opens a closed one again (#423).
    const opensClosed = replacement && order.status === "CLOSED";
    const replacementsByItem = sumReplacements(returns);
    const dropped = opensClosed
      ? items
          .map((row) => ({ ...row, undelivered: getUndelivered(row, replacementsByItem.get(row.id)?.replaced) }))
          .filter((row) => !row.undelivered.equals(row.undeliveredQuantity))
      : [];
    const givenUp = opensClosed ? returns.filter((row) => row.replacement) : [];

    // What the part and the order are now, so that the return can be undone (#748).
    const orderBefore: OrderBefore = {
      status: order.status,
      receivedAt: order.receivedAt?.toISOString() ?? null,
      undelivered: Object.fromEntries(dropped.map((row) => [row.id, row.undeliveredQuantity.toFixed()])),
      givenUp: Object.fromEntries(givenUp.map((row) => [row.id, row.givenUpQuantity?.toFixed() ?? null]))
    };
    const partIds = item.partId === null ? [] : [item.partId];
    const [stockBefore] = (await readStockStates(tx, { ...input, partIds })).values();

    const fromRecord = item.isEquipment
      ? await returnEquipment(tx, {
          workspaceId: input.workspaceId,
          userId: input.createdByUserId,
          itemId: item.id,
          quantity,
          returnable,
          equipmentId: input.equipmentId || null,
          reason
        })
      : null;
    const cost = item.partId === null ? null : await getReceivedCost(tx, { ...input, quantity });
    const created = await tx.purchaseOrderReturn.create({
      data: {
        workspaceId: input.workspaceId,
        purchaseOrderItemId: item.id,
        quantity,
        replacement,
        awaitedQuantity: replacement ? quantity : 0,
        reason,
        createdByUserId: input.createdByUserId,
        orderBefore,
        ...fromRecord,
        ...(stockBefore && { stockBefore: storeStockState(stockBefore) })
      },
      select: { id: true }
    });

    if (item.partId !== null) {
      await createInventoryEntryWithinTx(tx, {
        workspaceId: input.workspaceId,
        partId: item.partId,
        entryType: "ISSUE",
        quantity: quantity.toFixed(),
        fromLocationId: input.locationId,
        condition: input.condition,
        note: reason,
        createdByUserId: input.createdByUserId,
        ...cost,
        purchaseOrderReturnId: created.id
      });
    }

    if (replacement) {
      for (const { id, undelivered } of dropped) {
        await tx.purchaseOrderItem.update({ where: { id }, data: { undeliveredQuantity: undelivered } });
      }
      await tx.purchaseOrderReturn.updateMany({
        where: { id: { in: givenUp.map((row) => row.id) } },
        data: { givenUpQuantity: 0 }
      });
      if (order.status !== "ORDERED") {
        await tx.purchaseOrder.update({
          where: { id: input.orderId },
          data: { status: "ORDERED", receivedAt: null }
        });
      }
      if (item.partId !== null) {
        await tx.part.update({ where: { id: item.partId }, data: { onOrderQty: { increment: quantity } } });
      }
    }

    return { returnId: created.id };
  });
}
