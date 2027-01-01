import "server-only";

import type { Prisma } from "@/generated/prisma/client";
import { formatUnitDecimal } from "@/server/currency/unitAmounts";
import { getPieceCosts } from "@/server/purchase-orders/pieceCost";

/**
 * What equipment cost that came on purchase orders (#895, ADR 0056). Worked out from the order each time it is
 * read, so a cost added to the order later is in it. One piece costs what it would as a part: its price with its
 * share of the order's additional costs, in the primary currency at the rate of the day it arrived.
 */
export type OrderPurchase = {
  purchaseOrderId: string;
  orderNumber: string | null;
  supplierName: string;
  receivedAt: string | null;
  /** How many pieces of the record came with it. */
  quantity: number;
  /** They came for returned pieces. */
  isReplacement: boolean;
  netPrice: string | null;
  grossPrice: string | null;
  currency: string | null;
  netPricePrimary: string | null;
  grossPricePrimary: string | null;
};

/** By record, what came on orders, oldest first; `madeIt` is the delivery that the record was made for. */
export type OrderPurchases = Map<string, { all: OrderPurchase[]; madeIt: OrderPurchase | null }>;

type PiecesRow = {
  equipmentId: string;
  quantity: number;
  isMadeForThem: boolean;
  exchangeRate: Prisma.Decimal | null;
  priceShare: Prisma.Decimal;
  itemId: string;
  isReplacement: boolean;
  receivedAt: Date | null;
  orderId: string;
  orderNumber: string | null;
  currency: string | null;
  taxRate: Prisma.Decimal | null;
  supplierName: string;
  primaryCurrency: string;
};

/** Three reads however many records and orders there are: a page of the list waits for them (#579). */
export async function readOrderPurchases(
  db: Prisma.TransactionClient,
  workspaceId: string,
  equipmentIds: string[]
): Promise<OrderPurchases> {
  const purchases: OrderPurchases = new Map();
  if (equipmentIds.length === 0) return purchases;
  const rows = await db.$queryRaw<PiecesRow[]>`
    SELECT
      pieces."equipmentId",
      pieces."quantity",
      pieces."equipmentBefore" IS NULL AS "isMadeForThem",
      pieces."exchangeRate",
      pieces."priceShare",
      item."id" AS "itemId",
      line."purchaseOrderReturnId" IS NOT NULL AS "isReplacement",
      CASE WHEN line."id" IS NULL THEN ord."receivedAt" ELSE COALESCE(receipt."receivedAt", receipt."createdAt") END AS "receivedAt",
      ord."id" AS "orderId",
      ord."orderNumber",
      ord."currency",
      ord."taxRate",
      supplier."name" AS "supplierName",
      workspace."primaryCurrency"
    FROM "PurchaseOrderEquipment" pieces
    JOIN "PurchaseOrderItem" item ON item."id" = pieces."purchaseOrderItemId"
    JOIN "PurchaseOrder" ord ON ord."id" = item."purchaseOrderId"
    JOIN "Organization" supplier ON supplier."id" = ord."supplierId"
    JOIN "Workspace" workspace ON workspace."id" = ord."workspaceId"
    LEFT JOIN "PurchaseOrderReceiptLine" line ON line."id" = pieces."receiptLineId"
    LEFT JOIN "PurchaseOrderReceipt" receipt ON receipt."id" = line."receiptId"
    WHERE pieces."workspaceId" = ${workspaceId} AND pieces."equipmentId" = ANY(${equipmentIds})
    ORDER BY pieces."createdAt", pieces."id"
  `;
  if (rows.length === 0) return purchases;

  const ofOrders = { where: { purchaseOrderId: { in: [...new Set(rows.map(({ orderId }) => orderId))] } } };
  const items = await db.purchaseOrderItem.findMany({
    ...ofOrders,
    select: {
      id: true,
      purchaseOrderId: true,
      quantity: true,
      unitPrice: true,
      unitGrossPrice: true,
      lineNetValue: true,
      lineGrossValue: true,
      currency: true,
      taxRate: true
    }
  });
  const additionalCosts = await db.purchaseOrderAdditionalCost.findMany(ofOrders);
  const costsByOrder = new Map<string, ReturnType<typeof getPieceCosts>>();

  for (const row of rows) {
    const { itemId, orderId, primaryCurrency } = row;
    const isOfOrder = ({ purchaseOrderId }: { purchaseOrderId: string }) => purchaseOrderId === orderId;
    const costs =
      costsByOrder.get(orderId) ??
      getPieceCosts({ ...row, items: items.filter(isOfOrder), costs: additionalCosts.filter(isOfOrder) });
    costsByOrder.set(orderId, costs);
    const currency = costs.currencyOf(itemId);
    const cost = costs.costOf(itemId, row.exchangeRate);
    // Without a rate for another currency nothing is known in the primary one.
    const isConverted = currency === primaryCurrency || row.exchangeRate !== null;
    const price = (amount: Prisma.Decimal | null) => amount && formatUnitDecimal(amount.mul(row.priceShare));
    const purchase: OrderPurchase = {
      purchaseOrderId: orderId,
      orderNumber: row.orderNumber,
      supplierName: row.supplierName,
      receivedAt: row.receivedAt?.toISOString() ?? null,
      quantity: row.quantity,
      isReplacement: row.isReplacement,
      netPrice: price(cost.unitCost),
      grossPrice: price(cost.unitGrossCost),
      currency,
      netPricePrimary: isConverted ? price(cost.unitCostPrimary) : null,
      grossPricePrimary: isConverted ? price(cost.unitGrossCostPrimary) : null
    };
    const known = purchases.get(row.equipmentId) ?? { all: [], madeIt: null };
    known.all.push(purchase);
    if (row.isMadeForThem) known.madeIt ??= purchase;
    purchases.set(row.equipmentId, known);
  }
  return purchases;
}
