import assert from "node:assert/strict";

import type { StockCondition } from "../../src/lib/stockConditions";
import { createInventoryEntry, type CreateInventoryEntryInput } from "../../src/server/inventory/entryMutations";
import { getStockIntegrityReport } from "../../src/server/inventory/stockIntegrity";
import {
  addAdditionalCost,
  addOrderItem,
  createPurchaseOrder,
  getPurchaseOrderDetail,
  markOrdered,
  receiveItems
} from "../../src/server/purchase-orders/purchaseOrderMutations";
import { undoReceipt } from "../../src/server/purchase-orders/purchaseOrderReceipts";
import { undoReturn } from "../../src/server/purchase-orders/purchaseOrderReturnUndo";
import { returnItem } from "../../src/server/purchase-orders/purchaseOrderReturns";
import { createApiTestWorkspace, uniqueSuffix } from "./apiFixtures";
import { prisma } from "./ownerPrisma";

/**
 * One part, orders of it, and what they leave behind: for undoing a receipt (#713) or a return (#748) and
 * later costs (#714).
 */

export type Scope = Awaited<ReturnType<typeof setup>>;
export type Bought = { orderId: string; itemId: string };

export async function setup(label: string) {
  const { workspace, owner } = await createApiTestWorkspace(label);
  const workspaceId = workspace.id;
  const suffix = uniqueSuffix();
  const unit = await prisma.unit.create({
    data: { workspaceId, name: `pcs-${suffix}`, normalizedName: `pcs-${suffix}`, symbol: "pcs", allowsFraction: true }
  });
  const organization = (role: "manufacturer" | "supplier") =>
    prisma.organization.create({
      data: {
        workspaceId,
        name: `${role} ${suffix}`,
        normalizedName: `${role} ${suffix}`,
        roles: { create: [{ role }] }
      }
    });
  const [maker, supplier] = [await organization("manufacturer"), await organization("supplier")];
  const location = (name: string) =>
    prisma.storageLocation.create({
      data: { workspaceId, name: `${name} ${suffix}`, normalizedName: `${name.toLowerCase()} ${suffix}`, isAssignable: true }
    });
  const [a, b] = [await location("Bin A"), await location("Bin B")];
  const createPart = (name: string) =>
    prisma.part.create({
      data: { workspaceId, unitId: unit.id, manufacturerId: maker.id, catalogNumber: `${name}-${suffix}`, divisible: true }
    });
  const [part, twin] = [await createPart("UNDO"), await createPart("TWIN")];
  return {
    workspaceId,
    userId: owner.id,
    unitId: unit.id,
    supplierId: supplier.id,
    partId: part.id,
    partName: part.catalogNumber,
    /** Goes through the same history without the delivery that is undone. */
    twinId: twin.id,
    a: a.id,
    aName: a.name,
    b: b.id
  };
}

export type OrderOptions = { currency?: string; partId?: string | null; shipping?: string; taxRate?: string };

/** An ordered order of one item. */
export async function order(scope: Scope, quantity: string, unitPrice: string | null, options: OrderOptions = {}) {
  const { currency = "EUR", partId = scope.partId, taxRate = "0" } = options;
  const ref = { workspaceId: scope.workspaceId };
  const created = await createPurchaseOrder({ ...ref, supplierId: scope.supplierId, currency, taxRate });
  const item = await addOrderItem({
    ...ref,
    orderId: created.id,
    ...(partId === null ? { description: "Shipping box" } : { partId }),
    quantity,
    unitPrice
  });
  if (options.shipping) await addAdditionalCost({ ...ref, orderId: created.id, label: "Shipping", amount: options.shipping });
  await markOrdered({ ...ref, orderId: created.id });
  return { orderId: created.id, itemId: item.id };
}

export type ReceiveOptions = { locationId?: string | null; condition?: StockCondition; goneQuantity?: string };

/** Receives `quantity` and answers the delivery's id. */
export async function receive(scope: Scope, bought: Bought, quantity: string, options: ReceiveOptions = {}) {
  await receiveItems({
    workspaceId: scope.workspaceId,
    orderId: bought.orderId,
    createdByUserId: scope.userId,
    items: [{ itemId: bought.itemId, quantity, locationId: scope.a, ...options }]
  });
  return (await detail(scope, bought)).receipts.at(-1)!.id;
}

export const undo = (scope: Scope, bought: Bought, receiptId: string) =>
  undoReceipt({ workspaceId: scope.workspaceId, orderId: bought.orderId, receiptId, undoneByUserId: scope.userId });

export const move = (
  scope: Scope,
  entry: Pick<CreateInventoryEntryInput, "entryType" | "quantity"> & Partial<CreateInventoryEntryInput>
) =>
  createInventoryEntry({
    workspaceId: scope.workspaceId,
    partId: scope.partId,
    createdByUserId: scope.userId,
    ...entry
  });

export const sendBack = (scope: Scope, bought: Bought, quantity: string, replacement = false) =>
  returnItem({
    workspaceId: scope.workspaceId,
    orderId: bought.orderId,
    itemId: bought.itemId,
    createdByUserId: scope.userId,
    quantity,
    locationId: scope.a,
    replacement
  });

export const undoSentBack = (scope: Scope, bought: Bought, returnId: string) =>
  undoReturn({ workspaceId: scope.workspaceId, orderId: bought.orderId, returnId, undoneByUserId: scope.userId });

export async function detail(scope: Scope, bought: Bought) {
  const found = await getPurchaseOrderDetail(scope.workspaceId, bought.orderId);
  assert.ok(found);
  return found;
}

/** What a part holds and costs: everything a delivery changes of it. */
export async function stock(scope: Scope, partId = scope.partId) {
  const row = await prisma.part.findUniqueOrThrow({
    where: { id: partId },
    select: { currentStock: true, onOrderQty: true, avgNetCostPrimary: true, avgGrossCostPrimary: true }
  });
  const balances = await prisma.partLocationStock.findMany({
    where: { partId },
    omit: { partId: true, createdAt: true, updatedAt: true },
    orderBy: { locationId: "asc" }
  });
  const costs = await prisma.partConditionCost.findMany({
    where: { partId },
    select: { condition: true, avgNetCostPrimary: true, avgGrossCostPrimary: true },
    orderBy: { condition: "asc" }
  });
  return JSON.parse(
    JSON.stringify({ ...row, balances: balances.filter((balance) => !balance.quantity.isZero()), costs })
  ) as unknown;
}

export async function assertConsistent(scope: Scope) {
  const report = await getStockIntegrityReport({ workspaceId: scope.workspaceId });
  assert.equal(report.consistent, true, JSON.stringify(report));
}
