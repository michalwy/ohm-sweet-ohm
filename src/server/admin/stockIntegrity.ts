import "server-only";

import { Prisma } from "@/generated/prisma/client";
import { prisma } from "@/server/db/prisma";

/**
 * The stock integrity report of the admin panel (#422). Every stored quantity is kept by the
 * mutations that change it, and nothing else checks it; this report recomputes each one from what
 * it is derived from and lists only the rows where the two differ. It reads and never writes: a
 * repair is not part of it.
 *
 * What each stored quantity should equal (the definitions the mutations keep, ADRs 0014, 0021,
 * 0025 and 0034):
 *
 * - `Part.currentStock` — the sum of the part's movements: receipts and adjustments add their
 *   (signed) quantity, issues subtract it, transfers do not change it.
 * - `PartLocationStock.quantity` — the same movements per location: receipts and adjustments at
 *   their destination, issues at their source, transfers out of the source and into the destination.
 * - `Part.onOrderQty` — what is still to come on ordered purchase orders: per item of an `ORDERED`
 *   order, its quantity minus what was received, never below zero.
 * - `Part.plannedQty` — what is planned but not ordered: shopping list items not yet put on an
 *   order, items of `DRAFT` purchase orders, and the target quantity of `ALLOCATING` builds of a
 *   design that has the part as its output.
 * - `Part.allocatedQty` — allocation entries of `ALLOCATING` builds.
 * - `Part.reservedQty` — designator rows not yet assembled in `STARTED` or `IN_PROGRESS` builds,
 *   each holding its own quantity (the line's quantity per designator, #418).
 * - `Part.inProductionQty` — the target quantity of `STARTED` or `IN_PROGRESS` builds of a design
 *   that has the part as its output, less the units already received (#419).
 *
 * It also lists negative stored per-location balances, and purchase orders whose items are all
 * received while the order is not `RECEIVED`.
 */

/** The most rows a section returns; its `total` still counts every row. */
export const STOCK_INTEGRITY_ROW_LIMIT = 500;

export const PART_QUANTITY_FIELDS = [
  "currentStock",
  "onOrderQty",
  "plannedQty",
  "allocatedQty",
  "reservedQty",
  "inProductionQty"
] as const;

export type PartQuantityField = (typeof PART_QUANTITY_FIELDS)[number];

type WorkspaceRef = { workspaceId: string; workspaceName: string; workspaceSlug: string };
type PartRef = WorkspaceRef & { partId: string; catalogNumber: string; manufacturerName: string };

export type PartQuantityDrift = PartRef & { field: PartQuantityField; stored: string; expected: string };
export type LocationStockDrift = PartRef & {
  locationId: string;
  locationName: string;
  stored: string;
  expected: string;
};
export type NegativeLocationBalance = PartRef & { locationId: string; locationName: string; quantity: string };
export type UnclosedReceivedOrder = WorkspaceRef & {
  orderId: string;
  orderNumber: string | null;
  supplierName: string;
  status: string;
  itemCount: number;
};

type Section<T> = { rows: T[]; total: number };

export type StockIntegrityReport = {
  partQuantities: Section<PartQuantityDrift>;
  locationStock: Section<LocationStockDrift>;
  negativeLocationBalances: Section<NegativeLocationBalance>;
  unclosedReceivedOrders: Section<UnclosedReceivedOrder>;
  /** True when every section is empty. */
  consistent: boolean;
};

/** Decimal text as the database prints it (`10.000000000000000000000000000000`) → `10`. */
function decimalText(value: string): string {
  return new Prisma.Decimal(value).toString();
}

function section<T extends { total: bigint }, R>(rows: T[], map: (row: Omit<T, "total">) => R): Section<R> {
  return {
    rows: rows.map((row) => {
      const rest: Partial<T> = { ...row };
      delete rest.total;
      return map(rest as Omit<T, "total">);
    }),
    total: rows.length === 0 ? 0 : Number(rows[0]!.total)
  };
}

/**
 * The report for the whole instance, or for one workspace (`workspaceId`). Callers check that the
 * user is the instance administrator first.
 */
export async function getStockIntegrityReport(
  options: { workspaceId?: string } = {}
): Promise<StockIntegrityReport> {
  const limit = STOCK_INTEGRITY_ROW_LIMIT;
  const inWorkspace = (column: Prisma.Sql) =>
    options.workspaceId ? Prisma.sql`AND ${column} = ${options.workspaceId}` : Prisma.empty;

  const [partRows, locationRows, negativeRows, orderRows] = await Promise.all([
    prisma.$queryRaw<
      Array<{
        workspaceId: string;
        workspaceName: string;
        workspaceSlug: string;
        partId: string;
        catalogNumber: string;
        manufacturerName: string;
        field: PartQuantityField;
        stored: string;
        expected: string;
        total: bigint;
      }>
    >`
      WITH stock AS (
        SELECT e."partId",
               SUM(CASE e."entryType"
                     WHEN 'RECEIPT' THEN e."quantity"
                     WHEN 'ADJUSTMENT' THEN e."quantity"
                     WHEN 'ISSUE' THEN -e."quantity"
                     ELSE 0
                   END) AS q
        FROM "InventoryEntry" e
        WHERE TRUE ${inWorkspace(Prisma.sql`e."workspaceId"`)}
        GROUP BY e."partId"
      ),
      on_order AS (
        SELECT i."partId", SUM(GREATEST(i."quantity" - i."receivedQuantity", 0)) AS q
        FROM "PurchaseOrderItem" i
        JOIN "PurchaseOrder" o ON o."id" = i."purchaseOrderId"
        WHERE o."status" = 'ORDERED' AND i."partId" IS NOT NULL ${inWorkspace(Prisma.sql`o."workspaceId"`)}
        GROUP BY i."partId"
      ),
      planned AS (
        SELECT x."partId", SUM(x.q) AS q
        FROM (
          SELECT s."partId", s."quantity" AS q
          FROM "ShoppingListItem" s
          JOIN "ShoppingList" l ON l."id" = s."shoppingListId"
          WHERE NOT EXISTS (
            SELECT 1 FROM "PurchaseOrderItem" i WHERE i."sourceShoppingListItemId" = s."id"
          ) ${inWorkspace(Prisma.sql`l."workspaceId"`)}
          UNION ALL
          SELECT i."partId", i."quantity"
          FROM "PurchaseOrderItem" i
          JOIN "PurchaseOrder" o ON o."id" = i."purchaseOrderId"
          WHERE o."status" = 'DRAFT' AND i."partId" IS NOT NULL ${inWorkspace(Prisma.sql`o."workspaceId"`)}
          UNION ALL
          SELECT d."outputPartId", b."targetQuantity"
          FROM "Build" b
          JOIN "DesignRevision" r ON r."id" = b."designRevisionId"
          JOIN "Design" d ON d."id" = r."designId"
          WHERE b."state" = 'ALLOCATING' ${inWorkspace(Prisma.sql`b."workspaceId"`)}
        ) x
        GROUP BY x."partId"
      ),
      allocated AS (
        SELECT a."partId", SUM(a."quantity") AS q
        FROM "BuildLineAllocation" a
        JOIN "BuildLineItem" li ON li."id" = a."buildLineItemId"
        JOIN "Build" b ON b."id" = li."buildId"
        WHERE b."state" = 'ALLOCATING' ${inWorkspace(Prisma.sql`b."workspaceId"`)}
        GROUP BY a."partId"
      ),
      reserved AS (
        SELECT a."partId", SUM(a."quantity") AS q
        FROM "BuildDesignatorAssignment" a
        JOIN "BuildLineItem" li ON li."id" = a."buildLineItemId"
        JOIN "Build" b ON b."id" = li."buildId"
        WHERE b."state" IN ('STARTED', 'IN_PROGRESS') AND NOT a."assembled" AND a."partId" IS NOT NULL
          ${inWorkspace(Prisma.sql`b."workspaceId"`)}
        GROUP BY a."partId"
      ),
      in_production AS (
        SELECT d."outputPartId" AS "partId",
               SUM(b."targetQuantity" - (SELECT COUNT(*) FROM "BuildUnitReceipt" u WHERE u."buildId" = b."id")) AS q
        FROM "Build" b
        JOIN "DesignRevision" r ON r."id" = b."designRevisionId"
        JOIN "Design" d ON d."id" = r."designId"
        WHERE b."state" IN ('STARTED', 'IN_PROGRESS') ${inWorkspace(Prisma.sql`b."workspaceId"`)}
        GROUP BY d."outputPartId"
      ),
      drift AS (
        SELECT p."workspaceId", p."id" AS "partId", p."catalogNumber", p."manufacturerId", v.field, v.stored, v.expected
        FROM "Part" p
        LEFT JOIN stock ON stock."partId" = p."id"
        LEFT JOIN on_order ON on_order."partId" = p."id"
        LEFT JOIN planned ON planned."partId" = p."id"
        LEFT JOIN allocated ON allocated."partId" = p."id"
        LEFT JOIN reserved ON reserved."partId" = p."id"
        LEFT JOIN in_production ON in_production."partId" = p."id"
        CROSS JOIN LATERAL (VALUES
          (1, 'currentStock', p."currentStock", COALESCE(stock.q, 0)),
          (2, 'onOrderQty', p."onOrderQty", COALESCE(on_order.q, 0)),
          (3, 'plannedQty', p."plannedQty", COALESCE(planned.q, 0)),
          (4, 'allocatedQty', p."allocatedQty", COALESCE(allocated.q, 0)),
          (5, 'reservedQty', p."reservedQty", COALESCE(reserved.q, 0)),
          (6, 'inProductionQty', p."inProductionQty", COALESCE(in_production.q, 0))
        ) AS v(position, field, stored, expected)
        WHERE v.stored <> v.expected ${inWorkspace(Prisma.sql`p."workspaceId"`)}
      )
      SELECT w."id" AS "workspaceId", w."name" AS "workspaceName", w."slug" AS "workspaceSlug",
             drift."partId", drift."catalogNumber", m."name" AS "manufacturerName",
             drift.field, drift.stored::text AS stored, drift.expected::text AS expected,
             COUNT(*) OVER () AS total
      FROM drift
      JOIN "Workspace" w ON w."id" = drift."workspaceId"
      JOIN "Organization" m ON m."id" = drift."manufacturerId"
      ORDER BY w."name", w."id", drift."catalogNumber", drift."partId", drift.field
      LIMIT ${limit}`,

    prisma.$queryRaw<
      Array<{
        workspaceId: string;
        workspaceName: string;
        workspaceSlug: string;
        partId: string;
        catalogNumber: string;
        manufacturerName: string;
        locationId: string;
        locationName: string;
        stored: string;
        expected: string;
        total: bigint;
      }>
    >`
      WITH deltas AS (
        SELECT e."partId", e."toLocationId" AS "locationId", e."quantity" AS delta
        FROM "InventoryEntry" e
        WHERE e."entryType" IN ('RECEIPT', 'ADJUSTMENT', 'TRANSFER') AND e."toLocationId" IS NOT NULL
          AND (e."entryType" <> 'TRANSFER' OR e."fromLocationId" IS NOT NULL)
          ${inWorkspace(Prisma.sql`e."workspaceId"`)}
        UNION ALL
        SELECT e."partId", e."fromLocationId", -e."quantity"
        FROM "InventoryEntry" e
        WHERE e."entryType" IN ('ISSUE', 'TRANSFER') AND e."fromLocationId" IS NOT NULL
          AND (e."entryType" <> 'TRANSFER' OR e."toLocationId" IS NOT NULL)
          ${inWorkspace(Prisma.sql`e."workspaceId"`)}
      ),
      expected AS (
        SELECT "partId", "locationId", SUM(delta) AS q FROM deltas GROUP BY "partId", "locationId"
      ),
      stored AS (
        SELECT s."partId", s."locationId", s."quantity" AS q
        FROM "PartLocationStock" s
        WHERE TRUE ${inWorkspace(Prisma.sql`s."workspaceId"`)}
      ),
      drift AS (
        SELECT COALESCE(stored."partId", expected."partId") AS "partId",
               COALESCE(stored."locationId", expected."locationId") AS "locationId",
               COALESCE(stored.q, 0) AS stored, COALESCE(expected.q, 0) AS expected
        FROM stored
        FULL OUTER JOIN expected
          ON expected."partId" = stored."partId" AND expected."locationId" = stored."locationId"
        WHERE COALESCE(stored.q, 0) <> COALESCE(expected.q, 0)
      )
      SELECT w."id" AS "workspaceId", w."name" AS "workspaceName", w."slug" AS "workspaceSlug",
             p."id" AS "partId", p."catalogNumber", m."name" AS "manufacturerName",
             loc."id" AS "locationId", loc."name" AS "locationName",
             drift.stored::text AS stored, drift.expected::text AS expected,
             COUNT(*) OVER () AS total
      FROM drift
      JOIN "Part" p ON p."id" = drift."partId"
      JOIN "Workspace" w ON w."id" = p."workspaceId"
      JOIN "Organization" m ON m."id" = p."manufacturerId"
      JOIN "StorageLocation" loc ON loc."id" = drift."locationId"
      ORDER BY w."name", w."id", p."catalogNumber", p."id", loc."name", loc."id"
      LIMIT ${limit}`,

    prisma.$queryRaw<
      Array<{
        workspaceId: string;
        workspaceName: string;
        workspaceSlug: string;
        partId: string;
        catalogNumber: string;
        manufacturerName: string;
        locationId: string;
        locationName: string;
        quantity: string;
        total: bigint;
      }>
    >`
      SELECT w."id" AS "workspaceId", w."name" AS "workspaceName", w."slug" AS "workspaceSlug",
             p."id" AS "partId", p."catalogNumber", m."name" AS "manufacturerName",
             loc."id" AS "locationId", loc."name" AS "locationName",
             s."quantity"::text AS quantity,
             COUNT(*) OVER () AS total
      FROM "PartLocationStock" s
      JOIN "Part" p ON p."id" = s."partId"
      JOIN "Workspace" w ON w."id" = s."workspaceId"
      JOIN "Organization" m ON m."id" = p."manufacturerId"
      JOIN "StorageLocation" loc ON loc."id" = s."locationId"
      WHERE s."quantity" < 0 ${inWorkspace(Prisma.sql`s."workspaceId"`)}
      ORDER BY w."name", w."id", p."catalogNumber", p."id", loc."name", loc."id"
      LIMIT ${limit}`,

    // Draft and ordered orders only: those are the statuses a fully received order should have
    // left (a status added later is not assumed to be one of them).
    prisma.$queryRaw<
      Array<{
        workspaceId: string;
        workspaceName: string;
        workspaceSlug: string;
        orderId: string;
        orderNumber: string | null;
        supplierName: string;
        status: string;
        itemCount: bigint;
        total: bigint;
      }>
    >`
      SELECT w."id" AS "workspaceId", w."name" AS "workspaceName", w."slug" AS "workspaceSlug",
             o."id" AS "orderId", o."orderNumber", s."name" AS "supplierName", o."status"::text AS status,
             (SELECT COUNT(*) FROM "PurchaseOrderItem" i WHERE i."purchaseOrderId" = o."id") AS "itemCount",
             COUNT(*) OVER () AS total
      FROM "PurchaseOrder" o
      JOIN "Workspace" w ON w."id" = o."workspaceId"
      JOIN "Organization" s ON s."id" = o."supplierId"
      WHERE o."status"::text IN ('DRAFT', 'ORDERED')
        AND EXISTS (SELECT 1 FROM "PurchaseOrderItem" i WHERE i."purchaseOrderId" = o."id")
        AND NOT EXISTS (
          SELECT 1 FROM "PurchaseOrderItem" i
          WHERE i."purchaseOrderId" = o."id" AND i."receivedQuantity" < i."quantity"
        )
        ${inWorkspace(Prisma.sql`o."workspaceId"`)}
      ORDER BY w."name", w."id", o."createdAt", o."id"
      LIMIT ${limit}`
  ]);

  const partQuantities = section(partRows, ({ stored, expected, ...row }) => ({
    ...row,
    stored: decimalText(stored),
    expected: decimalText(expected)
  }));
  const locationStock = section(locationRows, ({ stored, expected, ...row }) => ({
    ...row,
    stored: decimalText(stored),
    expected: decimalText(expected)
  }));
  const negativeLocationBalances = section(negativeRows, ({ quantity, ...row }) => ({
    ...row,
    quantity: decimalText(quantity)
  }));
  const unclosedReceivedOrders = section(orderRows, ({ itemCount, ...row }) => ({
    ...row,
    itemCount: Number(itemCount)
  }));

  return {
    partQuantities,
    locationStock,
    negativeLocationBalances,
    unclosedReceivedOrders,
    consistent:
      partQuantities.total +
        locationStock.total +
        negativeLocationBalances.total +
        unclosedReceivedOrders.total ===
      0
  };
}
