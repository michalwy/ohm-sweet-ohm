import assert from "node:assert/strict";

import { getEquipmentWithHistory } from "../../src/server/equipment/equipment";
import {
  addAdditionalCost,
  addOrderItem,
  createPurchaseOrder,
  markOrdered,
  receiveItems,
  type ReceiveItemInput
} from "../../src/server/purchase-orders/purchaseOrderMutations";
import { returnItem } from "../../src/server/purchase-orders/purchaseOrderReturns";
import { prisma } from "./ownerPrisma";
import { assertConsistent, detail, stock, undo, undoSentBack, type Scope } from "./receiptFixtures";

/** Orders with equipment and the records they become (#895, #896, ADR 0056), for the suites of both. */

export type Ordered = { orderId: string; orderNumber: string; items: Record<string, string> };
export type Line = { name: string; quantity: string; price?: string | null; partId?: string; isEquipment?: boolean; equipmentId?: string };

let orderCount = 0;

/** An ordered order; its items by the name they were given. */
export async function buy(scope: Scope, lines: Line[], options: { currency?: string; taxRate?: string; shipping?: string } = {}) {
  const ref = { workspaceId: scope.workspaceId };
  const { currency = "EUR", taxRate = "23", shipping } = options;
  const orderNumber = `PO-${++orderCount}`;
  const { id: orderId } = await createPurchaseOrder({ ...ref, supplierId: scope.supplierId, currency, taxRate, orderNumber });
  const items: Record<string, string> = {};
  for (const { name, price, ...line } of lines) {
    const item = await addOrderItem({
      ...ref,
      orderId,
      ...line,
      description: line.partId ? undefined : name,
      unitPrice: price
    });
    items[name] = item.id;
  }
  if (shipping) await addAdditionalCost({ ...ref, orderId, label: "Shipping", amount: shipping });
  await markOrdered({ ...ref, orderId });
  return { orderId, orderNumber, items } satisfies Ordered;
}

export const scope1 = { name: "Scope", quantity: "2", price: "100", isEquipment: true };
export const probes = { name: "Probe", quantity: "10", price: "3", isEquipment: true };

/** The names of the records that were made without a location (#908). */
type Unplaced = { unplaced?: string[] };

export type Received = Partial<Omit<ReceiveItemInput, "itemId">> & { quantity: string };

/** Receives by item name and answers the delivery's id. */
export async function take(
  scope: Scope,
  order: Ordered,
  items: Record<string, Received>,
  { unplaced, ...options }: Partial<Pick<Parameters<typeof receiveItems>[0], "receivedAt" | "once">> & Unplaced = {}
) {
  await receiveItems({
    workspaceId: scope.workspaceId,
    orderId: order.orderId,
    createdByUserId: scope.userId,
    items: Object.entries(items).map(([name, item]) => ({ itemId: order.items[name]!, locationId: scope.a, ...item })),
    ...options
  });
  await assertAgree(scope, { unplaced });
  return (await read(scope, order)).receipts.at(-1)!.id;
}

export type SentBack = { equipmentId?: string; replacement?: boolean };

export async function giveBack(scope: Scope, order: Ordered, name: string, quantity: string, options: SentBack = {}) {
  const { returnId } = await returnItem({
    workspaceId: scope.workspaceId,
    orderId: order.orderId,
    itemId: order.items[name]!,
    createdByUserId: scope.userId,
    quantity,
    ...options
  });
  await assertAgree(scope);
  return returnId;
}

export const bought = (order: Ordered) => ({ orderId: order.orderId, itemId: "" });
export const read = (scope: Scope, order: Ordered) => detail(scope, bought(order));
export const undoDelivery = async (scope: Scope, order: Ordered, receiptId: string) => {
  await undo(scope, bought(order), receiptId);
  await assertAgree(scope);
};
export const undoReturned = async (scope: Scope, order: Ordered, returnId: string) => {
  await undoSentBack(scope, bought(order), returnId);
  await assertAgree(scope);
};

export const records = (scope: Scope) =>
  prisma.equipment.findMany({ where: { workspaceId: scope.workspaceId }, orderBy: [{ createdAt: "asc" }, { id: "asc" }] });

/** What the records are, in the order they were made. */
export const shelf = async (scope: Scope) =>
  (await records(scope)).map(({ name, serialNumber, quantity, state }) => ({ name, serialNumber, quantity, state }));

export const open = async (scope: Scope, id: string) => getEquipmentWithHistory({ workspaceId: scope.workspaceId, id });

/** Everything there is of the orders and records, as it is stored. */
export async function everything(scope: Scope) {
  const where = { workspaceId: scope.workspaceId };
  const byId = { orderBy: { id: "asc" as const } };
  return JSON.parse(
    JSON.stringify({
      equipment: await prisma.equipment.findMany({ where, omit: { updatedAt: true }, ...byId }),
      pieces: await prisma.purchaseOrderEquipment.findMany({ where, ...byId }),
      items: await prisma.purchaseOrderItem.findMany({ where: { purchaseOrder: where }, omit: { updatedAt: true }, ...byId }),
      orders: await prisma.purchaseOrder.findMany({ where, omit: { updatedAt: true }, ...byId }),
      returns: await prisma.purchaseOrderReturn.findMany({ where: { ...where, undoneAt: null }, ...byId }),
      receipts: await prisma.purchaseOrderReceipt.findMany({ where: { ...where, undoneAt: null }, ...byId }),
      part: await stock(scope)
    })
  ) as unknown;
}

/** Refused with `code` and changes nothing. */
export async function refuses(scope: Scope, code: string, run: () => Promise<unknown>, details?: Record<string, string>) {
  const before = await everything(scope);
  await assert.rejects(run(), (error: Error & { details?: object }) => {
    assert.equal(error.message, code);
    if (details) assert.deepEqual({ ...error.details }, details);
    return true;
  });
  assert.deepEqual(await everything(scope), before);
}

/**
 * The order's view and the records' agree: of each equipment item, the pieces that came and neither went back
 * nor were gone are the pieces in its records; and a record that orders alone filled, and nobody changed, holds
 * exactly its pieces, in a place unless it is `unplaced`. The stock's own counters agree too.
 */
export async function assertAgree(scope: Scope, { unplaced = [] }: Unplaced = {}) {
  const where = { workspaceId: scope.workspaceId };
  const equipment = await records(scope);
  const pieces = await prisma.purchaseOrderEquipment.findMany({ where });
  const returns = await prisma.purchaseOrderReturn.findMany({ where: { ...where, undoneAt: null, equipmentId: { not: null } } });
  const inRecord = (equipmentId: string, itemId?: string) =>
    pieces
      .filter((row) => row.equipmentId === equipmentId && (!itemId || row.purchaseOrderItemId === itemId))
      .reduce((sum, row) => sum + row.quantity, 0) -
    returns
      .filter((row) => row.equipmentId === equipmentId && (!itemId || row.purchaseOrderItemId === itemId))
      .reduce((sum, row) => sum + Number(row.quantity), 0);

  const items = await prisma.purchaseOrderItem.findMany({
    where: { purchaseOrder: where, isEquipment: true },
    include: { receiptLines: { where: { receipt: { undoneAt: null } } }, returns: { where: { undoneAt: null } } }
  });
  for (const item of items) {
    const gone = item.receiptLines.reduce((sum, line) => sum + Number(line.goneQuantity), 0);
    const back = item.returns.reduce((sum, row) => sum + Number(row.quantity), 0);
    assert.equal(
      equipment.reduce((sum, { id }) => sum + inRecord(id, item.id), 0),
      Number(item.receivedQuantity) - gone - back,
      `${item.description}: pieces in records`
    );
  }
  for (const record of equipment) {
    const own = pieces.filter(({ equipmentId }) => equipmentId === record.id);
    const byOrders = own.some(({ equipmentBefore }) => equipmentBefore === null);
    const changes = own.length - 1 + returns.filter(({ equipmentId }) => equipmentId === record.id).length;
    if (!byOrders || record.changeCount !== changes) continue;
    assert.equal(inRecord(record.id), record.state === "RETURNED" ? 0 : record.quantity, `${record.name}: its pieces`);
    const isUnplaced = record.state === "RETURNED" || unplaced.includes(record.name);
    assert.equal(record.locationId === null, isUnplaced, `${record.name}: its place`);
  }
  await assertConsistent(scope);
}
