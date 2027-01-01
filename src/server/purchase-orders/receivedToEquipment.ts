import "server-only";

import { Prisma } from "@/generated/prisma/client";
import {
  calendarDay,
  ExchangeRateUnavailableError,
  resolveExchangeRate
} from "@/server/currency/exchangeRates";
import { LARGE_TRANSACTION_OPTIONS, workspaceDb } from "@/server/db/prisma";
import { assertReceiptLocations } from "@/server/inventory/entryMutations";
import { MissingLocationError } from "@/server/purchase-orders/missingLocation";
import {
  assertEquipmentQuantity,
  planReceivedEquipment,
  takeBackEquipment,
  writeReceivedEquipment,
  type ReceivedEquipmentInput
} from "@/server/purchase-orders/orderEquipment";
import { getPieceCosts } from "@/server/purchase-orders/pieceCost";
import { lockPurchaseOrder } from "@/server/purchase-orders/purchaseOrderMutations";
import { UndoRefusedError } from "@/server/purchase-orders/undoRefusal";
import { findUnrecordedLots } from "@/server/purchase-orders/unrecordedPieces";

/**
 * Equipment records for pieces that were received without one (#896, ADR 0056): an Other item bought before
 * orders knew equipment, and an equipment line that the release before received. They become what a delivery of
 * an equipment line becomes, with the day and the price of the delivery they came with. Of the order only the
 * line's kind changes.
 */

type Tx = Prisma.TransactionClient;

type OrderItem = { workspaceId: string; orderId: string; itemId: string };

async function readUnrecordedLots(db: Tx, { workspaceId, orderId, itemId }: OrderItem) {
  const item = await db.purchaseOrderItem.findFirst({
    where: { id: itemId, purchaseOrderId: orderId, purchaseOrder: { workspaceId } },
    select: {
      id: true,
      partId: true,
      description: true,
      isEquipment: true,
      equipmentId: true,
      quantity: true,
      receivedQuantity: true,
      purchaseOrder: { select: { receivedAt: true, orderedAt: true, createdAt: true } },
      equipmentPieces: { select: { receiptLineId: true, quantity: true } },
      returns: {
        where: { undoneAt: null, equipmentId: null },
        select: { id: true, quantity: true, createdAt: true }
      },
      receiptLines: {
        where: { receipt: { undoneAt: null } },
        select: {
          id: true,
          purchaseOrderReturnId: true,
          quantity: true,
          coveredQuantity: true,
          goneQuantity: true,
          receipt: { select: { createdAt: true, receivedAt: true } }
        }
      }
    }
  });
  if (!item) throw new Error("purchase-order-item-not-found");
  const { purchaseOrder: order, equipmentPieces: recorded, receiptLines: lines, returns } = item;
  const fallbackDate = order.receivedAt ?? order.orderedAt ?? order.createdAt;
  return { item, lots: findUnrecordedLots({ ...item, fallbackDate, lines, returns, recorded }) };
}

/**
 * Makes records of every received piece of an item that has none, or adds them to one there is. Once they have
 * theirs there is nothing left to do it with (`no-pieces-without-record`), so it cannot be done twice.
 */
export async function addReceivedToEquipment(
  input: OrderItem & {
    userId: string;
    /** Where new records are. */
    locationId: string | null;
    /** Whose calendar day a delivery's day is; UTC without one. */
    timeZone?: string | null;
  } & ReceivedEquipmentInput
): Promise<void> {
  const { workspaceId, orderId, itemId, timeZone } = input;
  const db = workspaceDb(workspaceId);
  const dayOf = (date: Date) => calendarDay(date, timeZone);

  // The rates are looked up before the transaction, which never fetches, and only where the order's pieces
  // are not priced in the primary currency.
  const { primaryCurrency } = await db.workspace.findUniqueOrThrow({
    where: { id: workspaceId },
    select: { primaryCurrency: true }
  });
  const currency = await readPriceCurrency(db, { orderId, itemId, primaryCurrency });
  const needsRate = currency !== null && currency !== primaryCurrency;
  const rates = new Map<string, Prisma.Decimal | null>();
  if (needsRate) {
    const { lots } = await readUnrecordedLots(db, input);
    const typed = await readBookedRates(db, { workspaceId, orderId, currency });
    for (const { pricedAt } of lots) {
      const day = dayOf(pricedAt);
      if (rates.has(day)) continue;
      const rate = typed.get(pricedAt.getTime()) ?? (await resolveExchangeRate(workspaceId, currency, primaryCurrency, day))?.rate;
      rates.set(day, rate ?? null);
    }
  }

  await db.$transaction(async (tx) => {
    const order = await lockPurchaseOrder(tx, workspaceId, orderId);
    if (order.status === "DRAFT") throw new Error("order-not-ordered");
    if (order.status === "CANCELLED") throw new Error("order-cancelled");
    const { item, lots } = await readUnrecordedLots(tx, input);
    if (item.partId !== null) throw new Error("invalid-equipment-item");
    if (lots.length === 0) throw new Error("no-pieces-without-record");
    // What is still to come has to be whole too: it is equipment from now on.
    for (const quantity of [item.quantity, ...lots.map(({ free }) => free)]) assertEquipmentQuantity(quantity);

    const plan = await planReceivedEquipment(tx, {
      workspaceId,
      order,
      items: [
        {
          item,
          input,
          locationId: input.locationId,
          addedLater: true,
          lots: lots.map((lot) => ({
            ...lot,
            gone: lot.quantity.minus(lot.free),
            day: dayOf(lot.arrivedAt),
            getRate: () => {
              if (!needsRate) return null;
              const day = dayOf(lot.pricedAt);
              const rate = rates.get(day);
              if (!rate) throw new ExchangeRateUnavailableError(currency, primaryCurrency, day);
              return rate;
            }
          }))
        }
      ]
    });
    if (plan.unplacedItemIds.length > 0) {
      throw new MissingLocationError([
        { path: "locationId", message: "Send locationId: the storage location where the new equipment records are kept." }
      ]);
    }
    await assertReceiptLocations(tx, { workspaceId, locationIds: plan.locationIds });
    await writeReceivedEquipment(tx, input, plan);
    if (!item.isEquipment) {
      await tx.purchaseOrderItem.update({
        where: { id: item.id },
        data: { isEquipment: true, becameEquipmentAt: new Date() }
      });
    }
  }, LARGE_TRANSACTION_OPTIONS);
}

/** The currency a piece of the item costs something in; null for one without a price. */
async function readPriceCurrency(db: Tx, input: { orderId: string; itemId: string; primaryCurrency: string }) {
  const order = await db.purchaseOrder.findUnique({
    where: { id: input.orderId },
    select: { currency: true, taxRate: true, items: true, additionalCosts: true }
  });
  if (!order?.items.some(({ id }) => id === input.itemId)) return null;
  const { primaryCurrency, itemId } = input;
  return getPieceCosts({ ...order, primaryCurrency, costs: order.additionalCosts }).currencyOf(itemId);
}

/** The rate that each of the order's deliveries was booked at, by when it arrived: one may have been typed. */
async function readBookedRates(db: Tx, input: { workspaceId: string; orderId: string; currency: string }) {
  const lines = await db.purchaseOrderReceiptLine.findMany({
    where: {
      workspaceId: input.workspaceId,
      receipt: { purchaseOrderId: input.orderId, undoneAt: null },
      inventoryEntry: { costCurrency: input.currency, exchangeRate: { not: null } }
    },
    select: {
      receipt: { select: { createdAt: true, receivedAt: true } },
      inventoryEntry: { select: { exchangeRate: true } }
    }
  });
  return new Map(
    lines.map(({ inventoryEntry, receipt }) => [
      (receipt.receivedAt ?? receipt.createdAt).getTime(),
      inventoryEntry!.exchangeRate!
    ])
  );
}

/**
 * Takes {@link addReceivedToEquipment} back: the records it made go, what it added to is as before, and a line
 * that was an Other item is one again. Refused, as undoing a receipt is, once the state or the quantity of any
 * of the records changed, and while the line holds equipment that was received as such since.
 */
export async function undoAddReceivedToEquipment(input: OrderItem & { userId: string }): Promise<void> {
  const { workspaceId, orderId, itemId, userId } = input;
  await workspaceDb(workspaceId).$transaction(async (tx) => {
    await lockPurchaseOrder(tx, workspaceId, orderId);
    const item = await tx.purchaseOrderItem.findFirst({
      where: { id: itemId, purchaseOrderId: orderId },
      select: { description: true, becameEquipmentAt: true, equipmentPieces: { select: { addedLater: true } } }
    });
    if (!item) throw new Error("purchase-order-item-not-found");
    const wasOther = item.becameEquipmentAt !== null;
    if (!wasOther && !item.equipmentPieces.some(({ addedLater }) => addedLater)) {
      throw new Error("nothing-added-to-equipment");
    }
    if (wasOther && item.equipmentPieces.some(({ addedLater }) => !addedLater)) {
      throw new UndoRefusedError("equipment-received-since", { item: item.description ?? "" });
    }
    await takeBackEquipment(tx, {
      workspaceId,
      userId,
      where: { purchaseOrderItemId: itemId, addedLater: true },
      refusal: "added-equipment-changed"
    });
    if (wasOther) {
      await tx.purchaseOrderItem.update({
        where: { id: itemId },
        data: { isEquipment: false, equipmentId: null, becameEquipmentAt: null }
      });
    }
  }, LARGE_TRANSACTION_OPTIONS);
}
