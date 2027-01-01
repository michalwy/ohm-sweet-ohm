import "server-only";

import {
  Prisma,
  type PurchaseOrder as PurchaseOrderRow,
  type PurchaseOrderAdditionalCost as PurchaseOrderCostRow,
  type PurchaseOrderItem as PurchaseOrderItemRow
} from "@/generated/prisma/client";
import type { WorkspaceActor } from "@/server/access-control/actor";
import type { InputIssue } from "@/server/api/operations";
import { createAscendingIds } from "@/server/db/ascendingIds";
import { assertReceiptLocations } from "@/server/inventory/entryMutations";
import { MissingLocationError } from "@/server/purchase-orders/missingLocation";
import { receiveQuantitiesWithinTx } from "@/server/inventory/receiveQuantities";
import { LARGE_TRANSACTION_OPTIONS, readWorkspace, workspaceDb } from "@/server/db/prisma";
import { bookOnce, findAppliedRequest, type AppliedRequestKey } from "@/server/db/appliedRequests";
import { formatUnitDecimal } from "@/server/currency/unitAmounts";
import type { EquipmentState } from "@/lib/equipment";
import { toFilterList } from "@/lib/filterChoices";
import { equipmentLabel } from "@/lib/orderEquipment";
import { cleanTrackingNumber, type ParcelInput } from "@/lib/parcels";
import { RECEIVED_CONDITION, type StockCondition } from "@/lib/stockConditions";
import { UNIT_AMOUNT_DECIMALS } from "@/lib/unitAmount";
import { parseDecimalInput } from "@/server/numbers";
import { isRefusal } from "@/server/recordSave";
import { parseNumberValue } from "@/lib/quantityParsing";
import {
  assertDay,
  calendarDay,
  dayToDate,
  ExchangeRateUnavailableError,
  findLatestStoredExchangeRate,
  parsePositiveRate,
  resolveExchangeRate,
  resolveExchangeRateOrThrow,
  type ResolvedExchangeRate
} from "@/server/currency/exchangeRates";
import {
  decodeListCursor,
  encodeListCursor,
  getListPageSize,
  type ListPage
} from "@/server/pagination";
import type { PartLifecycleStatus } from "@/lib/partLifecycle";
import {
  amountFigures,
  assertSentPrices,
  grossUnitPrice,
  isStoredPrice,
  keptPrices,
  lineFigures,
  netUnitPriceSent,
  pricesForEdit,
  retaxedAmounts,
  sameAmount,
  taxFactor,
  typedGrossUnitPrice,
  UNPRICED_LINE,
  type ItemPrices,
  type LineFigures,
  type SentPrices
} from "@/server/purchase-orders/itemPricing";
import { deserializeNumericFilter } from "@/app/numeric-filter-value";
import { deserializeDateRangeFilter, dateRangeToUtcBounds } from "@/app/date-range-filter-value";
import { lockShoppingListItems } from "@/server/shopping-lists/shoppingListLocks";
import { toMovementDate } from "@/server/inventory/movementDate";
import { lockPartsInIdOrder, lockStillDivisible } from "@/server/inventory/partLocks";
import { readStockStates, storeStockState } from "@/server/inventory/stockState";
import { bookLateCost, splitLateCost, takeBackLateCost, type LateCostSplit } from "@/server/purchase-orders/lateCosts";
import { getItemOutstanding, getLastDelivery, getOrderReturns, sumReplacements } from "@/server/purchase-orders/orderProgress";
import {
  assertEquipmentQuantity,
  planReceivedEquipment,
  readEquipmentLine,
  readEquipmentNames,
  writeReceivedEquipment,
  type EquipmentLineInput,
  type ReceivedEquipmentInput
} from "@/server/purchase-orders/orderEquipment";
import { getPieceCosts } from "@/server/purchase-orders/pieceCost";
import { PARCEL_ORDER, parcelAsRead, parcelSelect, replaceParcels, type PurchaseOrderParcel } from "@/server/purchase-orders/purchaseOrderParcels";
import { getReplacementCosts, type ReturnedCost } from "@/server/purchase-orders/returnedCosts";
import { CONCURRENT_CHANGE_TRY_AGAIN } from "@/server/db/retryableErrors";
import { countUse } from "@/server/telemetry/usage";

/**
 * An order's status (#408): DRAFT → ORDERED → RECEIVED (every item in full), or CLOSED (ended after a
 * partial delivery) or CANCELLED (ended with nothing received). RECEIVED, CLOSED and CANCELLED are
 * final: nothing more is received, edited or reverted. Only a return for a replacement opens a
 * RECEIVED or CLOSED order again, until the replacement is received (#423).
 */
export type PurchaseOrderStatusValue = "DRAFT" | "ORDERED" | "RECEIVED" | "CLOSED" | "CANCELLED";

/** The order of an order's items: as they were added. Those of one bulk add share their time (#795). */
export const ITEM_ORDER = [{ createdAt: "asc" }, { id: "asc" }] satisfies Prisma.PurchaseOrderItemOrderByWithRelationInput[];

export type PurchaseOrderItem = {
  id: string;
  partId: string | null;
  partCatalogNumber: string | null;
  partDescription: string | null;
  manufacturerName: string | null;
  /** The part's status now, not when it was added (#634); null for a free-text item too. */
  partLifecycleStatus: PartLifecycleStatus | null;
  description: string | null;
  sourceShoppingListItemId: string | null;
  quantity: string;
  /** Everything that arrived, replacements included; a return does not lower it (#423). */
  receivedQuantity: string;
  returnedQuantity: string;
  /** How many of the received ones were gone when they were entered, so never came into stock (#789). */
  goneQuantity: string;
  /** Still to come, replacements included; `"0"` unless the order is `ORDERED` (#423). */
  outstandingQuantity: string;
  supplierSku: string | null;
  unitPrice: string | null;
  /** The gross unit price: as typed on a gross order, else worked out from the net one (#607). */
  unitGrossPrice: string | null;
  /** Whether that gross price was given, and is not worked out (#794). */
  isPricedGross: boolean;
  /** The price came from a shopping list's estimate and is still to be checked (#712). */
  priceEstimated: boolean;
  lineNetValue: string | null;
  lineGrossValue: string | null;
  lineNetValuePrimary: string | null;
  lineGrossValuePrimary: string | null;
  currency: string | null;
  taxRate: string | null;
  notes: string | null;
  partDefaultLocationId: string | null;
  /** How many of the part are in stock now; null for a free-text item. */
  partCurrentStock: string | null;
  /** Workshop equipment (#895): its name is in `description`, and receiving it makes records. */
  isEquipment: boolean;
  /** The record that more is bought of, and how it is named; null for new ones. */
  equipmentId: string | null;
  equipmentName: string | null;
};

/** Received pieces of an equipment line and the record they are in (#895). */
export type PurchaseOrderEquipmentPieces = {
  itemId: string;
  /** The delivery that brought them; null for one received before deliveries were kept. */
  receiptId: string | null;
  equipmentId: string;
  /** With its serial number, where it has one. */
  equipmentName: string;
  state: EquipmentState;
  quantity: number;
  /** The record was made for them; false: they were added to one that was there. */
  isNew: boolean;
  /** They were received without a record and got it afterwards (#896). */
  addedLater: boolean;
};

/** Received pieces of an item sent back to the supplier (#423). */
export type PurchaseOrderReturnRecord = {
  id: string;
  itemId: string;
  quantity: string;
  /** True when a replacement was agreed, false when the money comes back. */
  replacement: boolean;
  /** Replacements still to come; `"0"` once they came or the order was closed without them. */
  awaitedQuantity: string;
  replacedQuantity: string;
  reason: string | null;
  /** Where the pieces were taken from, and their condition; null for a free-text item. */
  locationName: string | null;
  condition: StockCondition | null;
  createdAt: string;
  authorName: string | null;
  /** When it was undone (#748); null while it stands. */
  undoneAt: string | null;
  undoneByName: string | null;
  /** False for one recorded before #748: nothing says what the stock and the order were before it. */
  undoable: boolean;
  /** The equipment record they were in (#895). */
  equipmentId: string | null;
  equipmentName: string | null;
};

/** One delivery received on an order (#713). One received before deliveries were kept is not listed. */
export type PurchaseOrderReceiptRecord = {
  id: string;
  /** When it arrived: the date given for it (#788), else when it was entered. */
  receivedAt: string;
  createdAt: string;
  authorName: string | null;
  /** When it was undone; null while it stands. */
  undoneAt: string | null;
  undoneByName: string | null;
  lines: Array<{
    itemId: string;
    quantity: string;
    /** How many of them were gone when they were entered, and did not come into stock (#789). */
    goneQuantity: string;
    /** They came for returned pieces (#423), not for ordered ones. */
    replacement: boolean;
    /** Where they were put, and their condition; null for a free-text item and when all are gone. */
    locationName: string | null;
    condition: StockCondition | null;
  }>;
};

export type PurchaseOrderAdditionalCost = {
  id: string;
  label: string;
  amount: string;
  taxRate: string | null;
  grossAmount: string | null;
  amountPrimary: string | null;
  grossAmountPrimary: string | null;
  /** The currency and amounts it was entered in, when that is not the order's currency (#714). */
  entered: { currency: string; amount: string; grossAmount: string } | null;
  /** The rate of its own that converted it into the primary currency; null for the order's rate or none. */
  exchangeRate: { rate: string; source: "PROVIDER" | "MANUAL"; date: string } | null;
  /** For a cost added after a receipt (#714): where it went, net, in the primary currency. */
  afterReceipt: LateCostSplit | null;
};

export type PurchaseOrderDetail = {
  id: string;
  supplierId: string;
  supplierName: string;
  sourceShoppingListId: string | null;
  status: PurchaseOrderStatusValue;
  orderNumber: string | null;
  supplierOrderNumber: string | null;
  /** The marketplace the purchase went through; null when bought directly (#435). */
  platform: string | null;
  currency: string | null;
  taxRate: string | null;
  priceEntryMode: "net" | "gross";
  supplierDefaultTaxRate: string | null;
  supplierDefaultPriceEntryMode: string | null;
  orderedAt: string | null;
  /** When it was received in full or closed. */
  receivedAt: string | null;
  notes: string | null;
  createdByName: string | null;
  createdAt: string;
  updatedAt: string;
  totalNetValue: string | null;
  totalGrossValue: string | null;
  totalNetValuePrimary: string | null;
  totalGrossValuePrimary: string | null;
  additionalCosts: PurchaseOrderAdditionalCost[];
  additionalCostsLocked: boolean;
  /**
   * For an order in another currency than the primary one: the latest stored rate up to its order
   * date (today for a draft), shown as an estimate; receipts are costed at their own day's rate
   * (#411, the owner's decision Q10). Read only, never fetched.
   */
  estimatedExchangeRate: { rate: string; source: "PROVIDER" | "MANUAL"; date: string } | null;
  /**
   * True once anything on the order was received: only its notes and the supplier's order number
   * can change any more (#407).
   */
  lockedAfterReceipt: boolean;
  items: PurchaseOrderItem[];
  /** Oldest first, undone ones included (#713). */
  receipts: PurchaseOrderReceiptRecord[];
  /** Oldest first (#423). */
  returns: PurchaseOrderReturnRecord[];
  /** Which received pieces are in which equipment record, as they came (#895). */
  equipment: PurchaseOrderEquipmentPieces[];
  /** What it comes in, as added (#851). */
  parcels: PurchaseOrderParcel[];
};

export type PurchaseOrderSummary = {
  id: string;
  supplierId: string;
  supplierName: string;
  status: PurchaseOrderStatusValue;
  orderNumber: string | null;
  supplierOrderNumber: string | null;
  /** The marketplace the purchase went through; null when bought directly (#435). */
  platform: string | null;
  currency: string | null;
  taxRate: string | null;
  priceEntryMode: "net" | "gross";
  orderedAt: string | null;
  receivedAt: string | null;
  notes: string | null;
  createdByName: string | null;
  itemCount: number;
  /**
   * True once anything on the order was received: only its notes and the supplier's order number
   * can change any more (#407).
   */
  lockedAfterReceipt: boolean;
  totalNetValue: string | null;
  totalGrossValue: string | null;
  totalNetValuePrimary: string | null;
  totalGrossValuePrimary: string | null;
  /** For the list's column; the API gives them with the whole order (#851). */
  parcels: PurchaseOrderParcel[];
  createdAt: string;
  updatedAt: string;
};

export type PurchaseOrderSortBy =
  | "supplierName"
  | "orderNumber"
  | "status"
  | "itemCount"
  | "createdAt"
  | "totalNetValue"
  | "totalGrossValue"
  | "totalNetValuePrimary"
  | "totalGrossValuePrimary"
  | "orderedAt"
  | "receivedAt";
export type PurchaseOrderSortDirection = "asc" | "desc";

export type PurchaseOrdersPageInput = {
  cursor?: string | null;
  pageSize?: number | null;
  sortBy?: PurchaseOrderSortBy | null;
  sortDirection?: PurchaseOrderSortDirection | null;
  pinnedId?: string | null;
  searchQuery?: string | null;
  /** Orders in any of these statuses (#881); none means all. */
  statusFilter?: PurchaseOrderStatusValue | PurchaseOrderStatusValue[] | null;
  supplierIdFilter?: string | null;
  /** Only orders through this platform, ignoring case (#435). */
  platformFilter?: string | null;
  orderedAtFilter?: string | null;
  receivedAtFilter?: string | null;
  totalNetValueFilter?: string | null;
};

/**
 * The net total filter. One that cannot be read, or whose value is not a number, is refused: dropped
 * or half read it would answer with orders nobody asked for (#740). The negated ones include orders
 * without a total, which the database would leave out of a negation.
 */
function buildTotalNetValueWhere(serialized: string): Prisma.PurchaseOrderWhereInput {
  const refusal = "invalid-total-net-value-filter";
  const parsed = deserializeNumericFilter(serialized);
  if (!parsed) throw new Error(refusal);

  // Read as the filter's field reads it, a decimal comma included.
  function toDecimal(raw: string): Prisma.Decimal {
    const number = parseNumberValue({ rawValue: raw });
    if (!number.ok) throw new Error(refusal);
    return new Prisma.Decimal(number.value);
  }

  const orWithoutTotal = (where: Prisma.PurchaseOrderWhereInput): Prisma.PurchaseOrderWhereInput => ({
    OR: [where, { totalNetValue: null }]
  });

  if ("rawMin" in parsed) {
    const range = { totalNetValue: { gte: toDecimal(parsed.rawMin), lte: toDecimal(parsed.rawMax) } };
    return parsed.op === "between" ? range : orWithoutTotal({ NOT: range });
  }

  const value = toDecimal(parsed.rawValue);
  if (parsed.op === "neq") return orWithoutTotal({ NOT: { totalNetValue: { equals: value } } });
  if (parsed.op === "eq") return { totalNetValue: { equals: value } };
  return { totalNetValue: { [parsed.op]: value } };
}

type SupplierNameCursor = { supplierName: string; id: string };
type OrderNumberCursor = { orderNumber: string | null; id: string };
type CreatedAtCursor = { createdAt: string; id: string };
type OffsetCursor = { offset: number };

const STATUS_RANK: Record<string, number> = { DRAFT: 0, ORDERED: 1, RECEIVED: 2, CLOSED: 3, CANCELLED: 4 };
const TOTAL_SORT_COLS = new Set(["totalNetValue", "totalGrossValue", "totalNetValuePrimary", "totalGrossValuePrimary"]);

const orderSelectShape = {
  id: true,
  status: true,
  orderNumber: true,
  supplierOrderNumber: true,
  platform: true,
  currency: true,
  taxRate: true,
  priceEntryMode: true,
  orderedAt: true,
  receivedAt: true,
  notes: true,
  createdAt: true,
  updatedAt: true,
  totalNetValue: true,
  totalGrossValue: true,
  totalNetValuePrimary: true,
  totalGrossValuePrimary: true,
  supplier: { select: { name: true, id: true } },
  createdByUser: { select: { name: true } },
  _count: { select: { items: true } },
  // One received item is enough to tell whether the order is locked (#407).
  items: { where: { receivedQuantity: { gt: 0 } }, select: { id: true }, take: 1 },
  parcels: { orderBy: PARCEL_ORDER, select: parcelSelect }
} satisfies Prisma.PurchaseOrderSelect;

function toOrderSummary(order: {
  id: string;
  status: PurchaseOrderStatusValue;
  orderNumber: string | null;
  supplierOrderNumber: string | null;
  platform: string | null;
  currency: string | null;
  taxRate: Prisma.Decimal | null;
  priceEntryMode: string;
  orderedAt: Date | null;
  receivedAt: Date | null;
  notes: string | null;
  createdAt: Date;
  updatedAt: Date;
  totalNetValue: Prisma.Decimal | null;
  totalGrossValue: Prisma.Decimal | null;
  totalNetValuePrimary: Prisma.Decimal | null;
  totalGrossValuePrimary: Prisma.Decimal | null;
  supplier: { id: string; name: string };
  createdByUser: { name: string | null } | null;
  _count: { items: number };
  items: Array<{ id: string }>;
  parcels: Array<Parameters<typeof parcelAsRead>[0]>;
}): PurchaseOrderSummary {
  return {
    id: order.id,
    supplierId: order.supplier.id,
    supplierName: order.supplier.name,
    status: order.status,
    orderNumber: order.orderNumber,
    supplierOrderNumber: order.supplierOrderNumber,
    platform: order.platform,
    currency: order.currency,
    taxRate: order.taxRate?.toString() ?? null,
    priceEntryMode: (order.priceEntryMode === "gross" ? "gross" : "net") as "net" | "gross",
    orderedAt: order.orderedAt?.toISOString() ?? null,
    receivedAt: order.receivedAt?.toISOString() ?? null,
    notes: order.notes,
    createdByName: order.createdByUser?.name ?? null,
    itemCount: order._count.items,
    lockedAfterReceipt: order.items.length > 0,
    totalNetValue: order.totalNetValue?.toFixed(2) ?? null,
    totalGrossValue: order.totalGrossValue?.toFixed(2) ?? null,
    totalNetValuePrimary: order.totalNetValuePrimary?.toFixed(2) ?? null,
    totalGrossValuePrimary: order.totalGrossValuePrimary?.toFixed(2) ?? null,
    parcels: order.parcels.map(parcelAsRead),
    createdAt: order.createdAt.toISOString(),
    updatedAt: order.updatedAt.toISOString()
  };
}

export async function getPurchaseOrders(
  workspaceId: string,
  input: PurchaseOrdersPageInput = {}
): Promise<ListPage<PurchaseOrderSummary>> {
  return readWorkspace(workspaceId, (db) => readPurchaseOrders(db, workspaceId, input));
}

async function readPurchaseOrders(
  db: Prisma.TransactionClient,
  workspaceId: string,
  input: PurchaseOrdersPageInput
): Promise<ListPage<PurchaseOrderSummary>> {
  const size = getListPageSize(input.pageSize);
  const sortBy = input.sortBy ?? "createdAt";
  const dir = input.sortDirection ?? (sortBy === "createdAt" ? "desc" : "asc");

  const baseWhere: Prisma.PurchaseOrderWhereInput = { workspaceId };
  const whereClauses: Prisma.PurchaseOrderWhereInput[] = [baseWhere];

  if (input.searchQuery) {
    const trackingNumber = cleanTrackingNumber(input.searchQuery);
    whereClauses.push({
      OR: [
        ...(trackingNumber
          ? [{ parcels: { some: { trackingNumber: { contains: trackingNumber, mode: "insensitive" as const } } } }]
          : []),
        { orderNumber: { contains: input.searchQuery, mode: "insensitive" } },
        { notes: { contains: input.searchQuery, mode: "insensitive" } },
        { platform: { contains: input.searchQuery, mode: "insensitive" } },
        { supplier: { name: { contains: input.searchQuery, mode: "insensitive" } } }
      ]
    });
  }
  const statuses = toFilterList(input.statusFilter);
  if (statuses.length > 0) {
    whereClauses.push({ status: { in: statuses } });
  }
  if (input.supplierIdFilter) {
    whereClauses.push({ supplierId: input.supplierIdFilter });
  }
  const platformFilter = normalizeOptionalText(input.platformFilter);
  if (platformFilter) {
    whereClauses.push({ platform: { equals: platformFilter, mode: "insensitive" } });
  }
  if (input.orderedAtFilter) {
    const parsed = deserializeDateRangeFilter(input.orderedAtFilter);
    if (parsed) whereClauses.push({ orderedAt: dateRangeToUtcBounds(parsed) });
  }
  if (input.receivedAtFilter) {
    const parsed = deserializeDateRangeFilter(input.receivedAtFilter);
    if (parsed) whereClauses.push({ receivedAt: dateRangeToUtcBounds(parsed) });
  }
  if (input.totalNetValueFilter) {
    whereClauses.push(buildTotalNetValueWhere(input.totalNetValueFilter));
  }

  const filteredWhere: Prisma.PurchaseOrderWhereInput =
    whereClauses.length > 1 ? { AND: whereClauses } : baseWhere;
  const hasFilters = whereClauses.length > 1;

  const totalCount = await db.purchaseOrder.count({ where: baseWhere });
  const filteredCount = hasFilters
    ? await db.purchaseOrder.count({ where: filteredWhere })
    : totalCount;

  if (input.pinnedId) {
    const order = await db.purchaseOrder.findFirst({
      where: { id: input.pinnedId, workspaceId },
      select: orderSelectShape
    });
    return {
      items: order ? [toOrderSummary(order)] : [],
      nextCursor: null,
      totalCount,
      filteredCount: order ? 1 : 0
    };
  }

  if (sortBy === "status" || sortBy === "itemCount") {
    const cursor = decodeListCursor<OffsetCursor>(input.cursor);
    const offset = cursor?.offset ?? 0;

    // Read in id order and sorted with id as the tie-break, so every page sees the same order and
    // equal rows neither repeat nor drop out between pages (#464).
    const all = await db.purchaseOrder.findMany({
      where: filteredWhere,
      orderBy: { id: "asc" },
      select: orderSelectShape
    });
    const key = (order: (typeof all)[number]) =>
      sortBy === "status" ? (STATUS_RANK[order.status] ?? 0) : order._count.items;
    all.sort((a, b) => {
      const diff = key(a) - key(b) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
      return dir === "asc" ? diff : -diff;
    });

    const sliced = all.slice(offset, offset + size + 1);
    const hasMore = sliced.length > size;
    const page = sliced.slice(0, size);
    const items = page.map(toOrderSummary);
    const nextCursor = hasMore ? encodeListCursor<OffsetCursor>({ offset: offset + size }) : null;
    return { items, nextCursor, totalCount, filteredCount };
  }

  if (TOTAL_SORT_COLS.has(sortBy)) {
    const cursor = decodeListCursor<OffsetCursor>(input.cursor);
    const offset = cursor?.offset ?? 0;
    const col = sortBy as "totalNetValue" | "totalGrossValue" | "totalNetValuePrimary" | "totalGrossValuePrimary";

    const rows = await db.purchaseOrder.findMany({
      where: filteredWhere,
      orderBy: [{ [col]: { sort: dir === "asc" ? "asc" : "desc", nulls: "last" } }, { id: "asc" }],
      skip: offset,
      take: size + 1,
      select: orderSelectShape
    });

    const hasMore = rows.length > size;
    const page = rows.slice(0, size);
    const items = page.map(toOrderSummary);
    const nextCursor = hasMore ? encodeListCursor<OffsetCursor>({ offset: offset + size }) : null;
    return { items, nextCursor, totalCount, filteredCount };
  }

  if (sortBy === "orderedAt" || sortBy === "receivedAt") {
    const cursor = decodeListCursor<OffsetCursor>(input.cursor);
    const offset = cursor?.offset ?? 0;

    const rows = await db.purchaseOrder.findMany({
      where: filteredWhere,
      orderBy: [{ [sortBy]: { sort: dir === "asc" ? "asc" : "desc", nulls: "last" } }, { id: "asc" }],
      skip: offset,
      take: size + 1,
      select: orderSelectShape
    });

    const hasMore = rows.length > size;
    const page = rows.slice(0, size);
    const items = page.map(toOrderSummary);
    const nextCursor = hasMore ? encodeListCursor<OffsetCursor>({ offset: offset + size }) : null;
    return { items, nextCursor, totalCount, filteredCount };
  }

  if (sortBy === "supplierName") {
    const cursor = decodeListCursor<SupplierNameCursor>(input.cursor);

    const rows = await db.purchaseOrder.findMany({
      where: {
        ...filteredWhere,
        ...(cursor ? {
          OR: [
            { supplier: { name: dir === "asc" ? { gt: cursor.supplierName } : { lt: cursor.supplierName } } },
            { supplier: { name: cursor.supplierName }, id: dir === "asc" ? { gt: cursor.id } : { lt: cursor.id } }
          ]
        } : {})
      },
      orderBy: [{ supplier: { name: dir } }, { id: dir }],
      take: size + 1,
      select: orderSelectShape
    });

    const hasMore = rows.length > size;
    const page = rows.slice(0, size);
    const items = page.map(toOrderSummary);
    const last = items[items.length - 1];
    const nextCursor = hasMore && last
      ? encodeListCursor<SupplierNameCursor>({ supplierName: last.supplierName, id: last.id })
      : null;
    return { items, nextCursor, totalCount, filteredCount };
  }

  if (sortBy === "orderNumber") {
    const cursor = decodeListCursor<OrderNumberCursor>(input.cursor);

    // Orders without a number are listed together: after the numbered ones ascending, before them
    // descending (#464). The cursor continues within its group, then moves to the next one.
    const idAfter = dir === "asc" ? { gt: cursor?.id } : { lt: cursor?.id };
    const after: Prisma.PurchaseOrderWhereInput[] = !cursor
      ? []
      : cursor.orderNumber === null
        ? dir === "asc"
          ? [{ orderNumber: null, id: idAfter }]
          : [{ orderNumber: null, id: idAfter }, { orderNumber: { not: null } }]
        : dir === "asc"
          ? [
              { orderNumber: { gt: cursor.orderNumber } },
              { orderNumber: cursor.orderNumber, id: idAfter },
              { orderNumber: null }
            ]
          : [{ orderNumber: { lt: cursor.orderNumber } }, { orderNumber: cursor.orderNumber, id: idAfter }];

    const rows = await db.purchaseOrder.findMany({
      where: cursor ? { AND: [filteredWhere, { OR: after }] } : filteredWhere,
      orderBy: [{ orderNumber: { sort: dir, nulls: dir === "asc" ? "last" : "first" } }, { id: dir }],
      take: size + 1,
      select: orderSelectShape
    });

    const hasMore = rows.length > size;
    const page = rows.slice(0, size);
    const items = page.map(toOrderSummary);
    const last = items[items.length - 1];
    const nextCursor = hasMore && last
      ? encodeListCursor<OrderNumberCursor>({ orderNumber: last.orderNumber, id: last.id })
      : null;
    return { items, nextCursor, totalCount, filteredCount };
  }

  // Default: createdAt sort
  const cursor = decodeListCursor<CreatedAtCursor>(input.cursor);
  const createdAtDir = dir === "asc" ? "asc" : "desc";

  const rows = await db.purchaseOrder.findMany({
    where: {
      ...filteredWhere,
      ...(cursor ? {
        OR: [
          { createdAt: createdAtDir === "desc" ? { lt: new Date(cursor.createdAt) } : { gt: new Date(cursor.createdAt) } },
          { createdAt: new Date(cursor.createdAt), id: createdAtDir === "desc" ? { lt: cursor.id } : { gt: cursor.id } }
        ]
      } : {})
    },
    // The id breaks ties in the same direction as the cursor reads them (#464).
    orderBy: [{ createdAt: createdAtDir }, { id: createdAtDir }],
    take: size + 1,
    select: orderSelectShape
  });

  const hasMore = rows.length > size;
  const page = rows.slice(0, size);
  const items = page.map(toOrderSummary);
  const last = items[items.length - 1];
  const nextCursor = hasMore && last
    ? encodeListCursor<CreatedAtCursor>({ createdAt: last.createdAt, id: last.id })
    : null;
  return { items, nextCursor, totalCount, filteredCount };
}

/** One order as the list shows it (#793); null when the workspace has none with this id. */
export async function getPurchaseOrderSummary(
  workspaceId: string,
  orderId: string
): Promise<PurchaseOrderSummary | null> {
  const order = await workspaceDb(workspaceId).purchaseOrder.findFirst({
    where: { id: orderId, workspaceId },
    select: orderSelectShape
  });
  return order && toOrderSummary(order);
}

export async function getPurchaseOrderDetail(
  workspaceId: string,
  orderId: string
): Promise<PurchaseOrderDetail | null> {
  const order = await workspaceDb(workspaceId).purchaseOrder.findFirst({
    where: { id: orderId, workspaceId },
    select: {
      id: true,
      sourceShoppingListId: true,
      status: true,
      orderNumber: true,
      supplierOrderNumber: true,
      platform: true,
      currency: true,
      taxRate: true,
      priceEntryMode: true,
      orderedAt: true,
      receivedAt: true,
      rateDay: true,
      notes: true,
      createdByUser: { select: { name: true } },
      createdAt: true,
      updatedAt: true,
      totalNetValue: true,
      totalGrossValue: true,
      totalNetValuePrimary: true,
      totalGrossValuePrimary: true,
      additionalCosts: {
        orderBy: [{ createdAt: "asc" }, { id: "asc" }],
        include: { shares: { select: { quantity: true, unitCostPrimary: true } } }
      },
      parcels: { orderBy: PARCEL_ORDER, select: parcelSelect },
      supplier: {
        select: {
          id: true,
          name: true,
          defaultTaxRate: true,
          defaultPriceEntryMode: true
        }
      },
      receipts: {
        orderBy: [{ createdAt: "asc" }, { id: "asc" }],
        select: {
          id: true,
          receivedAt: true,
          createdAt: true,
          undoneAt: true,
          createdByUser: { select: { name: true } },
          undoneByUser: { select: { name: true } },
          lines: {
            orderBy: { id: "asc" },
            select: {
              purchaseOrderItemId: true,
              purchaseOrderReturnId: true,
              quantity: true,
              coveredQuantity: true,
              goneQuantity: true,
              inventoryEntry: {
                select: { condition: true, unitCostPrimary: true, toLocation: { select: { name: true } } }
              }
            }
          }
        }
      },
      items: {
        orderBy: ITEM_ORDER,
        select: {
          id: true,
          partId: true,
          description: true,
          sourceShoppingListItemId: true,
          isEquipment: true,
          equipment: { select: { id: true, name: true, serialNumber: true } },
          equipmentPieces: {
            orderBy: [{ createdAt: "asc" }, { id: "asc" }],
            select: {
              quantity: true,
              equipmentBefore: true,
              addedLater: true,
              receiptLine: { select: { receiptId: true } },
              equipment: { select: { id: true, name: true, serialNumber: true, state: true } }
            }
          },
          quantity: true,
          receivedQuantity: true,
          undeliveredQuantity: true,
          supplierSku: true,
          unitPrice: true,
          unitGrossPrice: true,
          priceEstimated: true,
          lineNetValue: true,
          lineGrossValue: true,
          lineNetValuePrimary: true,
          lineGrossValuePrimary: true,
          currency: true,
          taxRate: true,
          notes: true,
          part: {
            select: {
              catalogNumber: true,
              description: true,
              defaultLocationId: true,
              currentStock: true,
              lifecycleStatus: true,
              manufacturer: { select: { name: true } }
            }
          },
          returns: {
            select: {
              id: true,
              purchaseOrderItemId: true,
              quantity: true,
              replacement: true,
              awaitedQuantity: true,
              replacedQuantity: true,
              reason: true,
              createdAt: true,
              createdByUser: { select: { name: true } },
              undoneAt: true,
              undoneByUser: { select: { name: true } },
              orderBefore: true,
              equipment: { select: { id: true, name: true, serialNumber: true } },
              inventoryEntries: {
                select: { condition: true, unitCostPrimary: true, fromLocation: { select: { name: true } } }
              }
            }
          }
        }
      }
    }
  });

  if (!order) return null;

  const returns = order.items
    .flatMap((item) => item.returns)
    .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime() || (a.id < b.id ? -1 : 1));
  const standingReturns = returns.filter((row) => row.undoneAt === null);
  const replacementsByItem = sumReplacements(standingReturns);

  const primaryCurrency = await getWorkspacePrimaryCurrency(workspaceId);
  const estimate =
    order.currency && order.currency !== primaryCurrency
      ? await findLatestStoredExchangeRate(
          workspaceId,
          order.currency,
          primaryCurrency,
          orderRateDay(order)
        )
      : null;

  return {
    id: order.id,
    supplierName: order.supplier.name,
    sourceShoppingListId: order.sourceShoppingListId,
    status: order.status,
    ...orderFieldsAsRead({ ...order, supplierId: order.supplier.id }),
    currency: order.currency,
    priceEntryMode: (order.priceEntryMode === "gross" ? "gross" : "net") as "net" | "gross",
    supplierDefaultTaxRate: order.supplier.defaultTaxRate?.toString() ?? null,
    supplierDefaultPriceEntryMode: order.supplier.defaultPriceEntryMode,
    receivedAt: order.receivedAt?.toISOString() ?? null,
    createdByName: order.createdByUser?.name ?? null,
    createdAt: order.createdAt.toISOString(),
    updatedAt: order.updatedAt.toISOString(),
    totalNetValue: order.totalNetValue?.toFixed(2) ?? null,
    totalGrossValue: order.totalGrossValue?.toFixed(2) ?? null,
    totalNetValuePrimary: order.totalNetValuePrimary?.toFixed(2) ?? null,
    totalGrossValuePrimary: order.totalGrossValuePrimary?.toFixed(2) ?? null,
    additionalCosts: order.additionalCosts.map((cost) => ({
      id: cost.id,
      ...costFieldsAsRead(cost),
      amountPrimary: cost.amountPrimary?.toFixed(2) ?? null,
      grossAmountPrimary: cost.grossAmountPrimary?.toFixed(2) ?? null,
      exchangeRate:
        cost.exchangeRate && cost.exchangeRateSource && cost.exchangeRateDate
          ? {
              rate: cost.exchangeRate.toString(),
              source: cost.exchangeRateSource,
              date: cost.exchangeRateDate.toISOString().slice(0, 10)
            }
          : null,
      afterReceipt: cost.addedAfterReceiptAt
        ? splitLateCost({
            cost: { ...cost, addedAfterReceiptAt: cost.addedAfterReceiptAt },
            orderCurrency: order.currency,
            isOpen: order.status === "ORDERED",
            items: order.items,
            returns: standingReturns,
            receipts: order.receipts
          })
        : null
    })),
    additionalCostsLocked: order.items.some((item) =>
      new Prisma.Decimal(item.receivedQuantity).greaterThan(0)
    ),
    estimatedExchangeRate: estimate
      ? { rate: estimate.rate.toString(), source: estimate.source, date: estimate.date }
      : null,
    lockedAfterReceipt: order.items.some((item) =>
      new Prisma.Decimal(item.receivedQuantity).greaterThan(0)
    ),
    items: order.items.map((item) => ({
      id: item.id,
      partId: item.partId,
      partCatalogNumber: item.part?.catalogNumber ?? null,
      partDescription: item.part?.description ?? null,
      manufacturerName: item.part?.manufacturer.name ?? null,
      partLifecycleStatus: item.part?.lifecycleStatus ?? null,
      ...itemFieldsAsRead(item, order),
      sourceShoppingListItemId: item.sourceShoppingListItemId,
      receivedQuantity: item.receivedQuantity.toFixed(),
      returnedQuantity: standingReturns
        .filter((row) => row.purchaseOrderItemId === item.id)
        .reduce((sum, row) => sum.plus(row.quantity), new Prisma.Decimal(0))
        .toFixed(),
      goneQuantity: order.receipts
        .filter((receipt) => receipt.undoneAt === null)
        .flatMap((receipt) => receipt.lines)
        .filter((line) => line.purchaseOrderItemId === item.id)
        .reduce((sum, line) => sum.plus(line.goneQuantity), new Prisma.Decimal(0))
        .toFixed(),
      outstandingQuantity:
        order.status === "ORDERED"
          ? getItemOutstanding(item, replacementsByItem.get(item.id)).total.toFixed()
          : "0",
      priceEstimated: item.priceEstimated,
      lineNetValuePrimary: item.lineNetValuePrimary?.toFixed(2) ?? null,
      lineGrossValuePrimary: item.lineGrossValuePrimary?.toFixed(2) ?? null,
      currency: item.currency,
      partDefaultLocationId: item.part?.defaultLocationId ?? null,
      partCurrentStock: item.part?.currentStock.toFixed() ?? null,
      isEquipment: item.isEquipment,
      equipmentId: item.equipment?.id ?? null,
      equipmentName: item.equipment && equipmentLabel(item.equipment)
    })),
    receipts: order.receipts.map((receipt) => ({
      id: receipt.id,
      receivedAt: (receipt.receivedAt ?? receipt.createdAt).toISOString(),
      createdAt: receipt.createdAt.toISOString(),
      authorName: receipt.createdByUser?.name ?? null,
      undoneAt: receipt.undoneAt?.toISOString() ?? null,
      undoneByName: receipt.undoneByUser?.name ?? null,
      lines: receipt.lines.map((line) => ({
        itemId: line.purchaseOrderItemId,
        quantity: line.quantity.toFixed(),
        goneQuantity: line.goneQuantity.toFixed(),
        replacement: line.purchaseOrderReturnId !== null,
        locationName: line.inventoryEntry?.toLocation?.name ?? null,
        condition: line.inventoryEntry?.condition ?? null
      }))
    })),
    returns: returns.map((row) => ({
      id: row.id,
      itemId: row.purchaseOrderItemId,
      quantity: row.quantity.toFixed(),
      replacement: row.replacement,
      awaitedQuantity: row.awaitedQuantity.toFixed(),
      replacedQuantity: row.replacedQuantity.toFixed(),
      reason: row.reason,
      locationName: row.inventoryEntries[0]?.fromLocation?.name ?? null,
      condition: row.inventoryEntries[0]?.condition ?? null,
      createdAt: row.createdAt.toISOString(),
      authorName: row.createdByUser?.name ?? null,
      undoneAt: row.undoneAt?.toISOString() ?? null,
      undoneByName: row.undoneByUser?.name ?? null,
      undoable: row.undoneAt === null && row.orderBefore !== null,
      equipmentId: row.equipment?.id ?? null,
      equipmentName: row.equipment && equipmentLabel(row.equipment)
    })),
    equipment: order.items.flatMap((item) =>
      item.equipmentPieces.map(({ addedLater, equipment, equipmentBefore, quantity, receiptLine }) => ({
        itemId: item.id,
        receiptId: receiptLine?.receiptId ?? null,
        equipmentId: equipment.id,
        equipmentName: equipmentLabel(equipment),
        state: equipment.state,
        quantity,
        isNew: equipmentBefore === null,
        addedLater
      }))
    ),
    parcels: order.parcels.map(parcelAsRead)
  };
}

type StoredOrderFields = Pick<
  PurchaseOrderRow,
  "supplierId" | "orderNumber" | "supplierOrderNumber" | "platform" | "taxRate" | "orderedAt" | "notes"
>;

/**
 * An order's fields that can be edited, as a read gives them. A save of the whole order compares them
 * with what the person saw (`purchaseOrderSave.ts`), as it does an item's and a cost's.
 */
export function orderFieldsAsRead(order: StoredOrderFields) {
  return {
    supplierId: order.supplierId,
    orderNumber: order.orderNumber,
    supplierOrderNumber: order.supplierOrderNumber,
    platform: order.platform,
    taxRate: order.taxRate?.toString() ?? null,
    orderedAt: order.orderedAt?.toISOString() ?? null,
    notes: order.notes
  };
}

type StoredItemFields = Pick<
  PurchaseOrderItemRow,
  | "description"
  | "quantity"
  | "supplierSku"
  | "unitPrice"
  | "unitGrossPrice"
  | "lineNetValue"
  | "lineGrossValue"
  | "taxRate"
  | "notes"
>;

export function itemFieldsAsRead(item: StoredItemFields, order: { taxRate: Prisma.Decimal | null }) {
  const taxRate = item.taxRate ?? order.taxRate ?? NO_TAX;
  return {
    description: item.description,
    // Plain notation (never 1e-8), so a form that sends it back sends a plain decimal (#456).
    quantity: item.quantity.toFixed(),
    supplierSku: item.supplierSku,
    unitPrice: item.unitPrice?.toString() ?? null,
    unitGrossPrice: formatOptionalUnit(grossUnitPrice(item, taxRate)),
    isPricedGross: typedGrossUnitPrice(item, taxRate) !== null,
    lineNetValue: item.lineNetValue?.toFixed(2) ?? null,
    lineGrossValue: item.lineGrossValue?.toFixed(2) ?? null,
    taxRate: item.taxRate?.toString() ?? null,
    notes: item.notes
  };
}

type StoredCostFields = Pick<
  PurchaseOrderCostRow,
  "label" | "amount" | "grossAmount" | "taxRate" | "enteredCurrency" | "enteredAmount" | "enteredGrossAmount"
>;

export function costFieldsAsRead(cost: StoredCostFields) {
  return {
    label: cost.label,
    amount: cost.amount.toFixed(2),
    grossAmount: cost.grossAmount?.toFixed(2) ?? null,
    taxRate: cost.taxRate?.toString() ?? null,
    entered:
      cost.enteredCurrency && cost.enteredAmount
        ? {
            currency: cost.enteredCurrency,
            amount: cost.enteredAmount.toFixed(2),
            grossAmount: (cost.enteredGrossAmount ?? cost.enteredAmount).toFixed(2)
          }
        : null
  };
}

/**
 * The next free `PO-<year>-<nnn>` of the workspace: one above the highest sequence number of this
 * year's generated numbers, so a deleted order never makes the next one repeat a number still in use
 * (#375). Two orders created at the same moment can read the same highest number; the unique index
 * on (workspaceId, orderNumber) refuses the second, and `withGeneratedOrderNumber` retries it.
 */
export async function generateOrderNumber(workspaceId: string): Promise<string> {
  const year = new Date().getFullYear();
  const prefix = `PO-${year}-`;
  const pattern = `^PO-${year}-[0-9]{1,18}$`;
  const rows = await workspaceDb(workspaceId).$queryRaw<{ max: bigint | null }[]>`
    SELECT MAX(CAST(substring("orderNumber" FROM '([0-9]+)$') AS BIGINT)) AS max
    FROM "PurchaseOrder"
    WHERE "workspaceId" = ${workspaceId} AND "orderNumber" ~ ${pattern}
  `;
  const next = (rows[0]?.max ?? BigInt(0)) + BigInt(1);
  return `${prefix}${String(next).padStart(3, "0")}`;
}

const GENERATED_ORDER_NUMBER_ATTEMPTS = 5;

/** True when a write was refused because the workspace already has an order with that number. */
export function isOrderNumberConflict(error: unknown): boolean {
  if (!(error instanceof Prisma.PrismaClientKnownRequestError) || error.code !== "P2002") {
    return false;
  }
  const target = JSON.stringify(error.meta ?? {});
  return target.includes("orderNumber");
}

/**
 * Creates an order whose number is generated: on a clash with an order created at the same moment,
 * generates the next number and tries again (#375).
 */
export async function withGeneratedOrderNumber<T>(
  workspaceId: string,
  create: (orderNumber: string) => Promise<T>
): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    const orderNumber = await generateOrderNumber(workspaceId);
    try {
      return await create(orderNumber);
    } catch (error) {
      if (isOrderNumberConflict(error) && attempt < GENERATED_ORDER_NUMBER_ATTEMPTS) continue;
      if (isOrderNumberConflict(error)) throw new Error("duplicate-order-number");
      throw error;
    }
  }
}

/** A typed number that another order of the workspace already has is refused (#375). */
async function rethrowOrderNumberConflict<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (error) {
    if (isOrderNumberConflict(error)) throw new Error("duplicate-order-number");
    throw error;
  }
}

/**
 * The platforms the workspace's orders went through, by name (#435): each distinct name once, in
 * the spelling of its most recent order, for the order dialog's suggestions and the list filter.
 */
export async function getPurchaseOrderPlatforms(workspaceId: string): Promise<string[]> {
  const rows = await workspaceDb(workspaceId).purchaseOrder.findMany({
    where: { workspaceId, platform: { not: null } },
    orderBy: { createdAt: "desc" },
    distinct: ["platform"],
    select: { platform: true }
  });
  const byName = new Map<string, string>();

  for (const row of rows) {
    const key = row.platform!.toLocaleLowerCase("en");
    if (!byName.has(key)) byName.set(key, row.platform!);
  }

  return [...byName.values()].sort((a, b) => a.localeCompare(b, "en", { sensitivity: "base" }));
}

export type NewPurchaseOrder = {
  workspaceId: string;
  supplierId: string;
  createdByUserId?: string | null;
  orderNumber?: string | null;
  currency?: string | null;
  taxRate?: string | null;
  priceEntryMode?: "net" | "gross" | null;
  platform?: string | null;
  notes?: string | null;
};

/** What is stored for a new order, all but its number. */
export function newOrderData(input: NewPurchaseOrder) {
  return {
    workspaceId: input.workspaceId,
    supplierId: input.supplierId,
    createdByUserId: input.createdByUserId ?? null,
    currency: parseCurrency(input.currency),
    taxRate: input.taxRate ? parseTaxRate(input.taxRate) : null,
    priceEntryMode: input.priceEntryMode ?? "net",
    platform: normalizeOptionalText(input.platform),
    notes: normalizeOptionalText(input.notes)
  };
}

export async function createPurchaseOrder(input: NewPurchaseOrder) {
  await assertSupplierBelongsToWorkspace(input.workspaceId, input.supplierId);

  const data = newOrderData(input);
  const create = (orderNumber: string) =>
    workspaceDb(input.workspaceId).purchaseOrder.create({ data: { ...data, orderNumber } });

  const typedOrderNumber = normalizeOptionalText(input.orderNumber);
  if (typedOrderNumber) {
    return rethrowOrderNumberConflict(() => create(typedOrderNumber));
  }
  return withGeneratedOrderNumber(input.workspaceId, create);
}

/** What an update may set on an order. A field left out stays as it is; null clears it. */
export type OrderFieldsUpdate = {
  supplierId?: string;
  orderNumber?: string | null;
  supplierOrderNumber?: string | null;
  platform?: string | null;
  currency?: string | null;
  taxRate?: string | null;
  orderedAt?: Date | null;
  /** The caller's IANA time zone, when known: it decides which calendar day a new order date falls on. */
  timeZone?: string | null;
  notes?: string | null;
};

export async function updatePurchaseOrder(input: OrderFieldsUpdate & {
  workspaceId: string;
  orderId: string;
  /** True: the prices carried over from a shopping list are checked, so none is marked any more (#712). */
  pricesChecked?: boolean;
  /** All the order's parcels, in place of those it has (#851). */
  parcels?: ParcelInput[];
}) {
  const order = await assertOrderBelongsToWorkspace(input.workspaceId, input.orderId);
  // Refused here only as cancelled; a received or closed one is checked against the fields below.
  if (order.status === "CANCELLED") assertOrderOpen(order.status);
  // The currency is fixed once the order exists (#502): sending it back unchanged is fine.
  if (input.currency !== undefined && parseCurrency(input.currency) !== order.currency) {
    throw new Error("invalid-currency-change");
  }
  if (input.orderedAt !== undefined && order.status === "ORDERED") {
    assertOrderDate(input.orderedAt);
  }

  if (input.supplierId && input.supplierId !== order.supplierId) {
    await assertSupplierBelongsToWorkspace(input.workspaceId, input.supplierId);
  }

  const newTaxRate = input.taxRate !== undefined ? (input.taxRate ? parseTaxRate(input.taxRate) : null) : undefined;
  assertOrderTakesChange(input, newTaxRate, order);
  const plan = planOrderRepricing(order, input, newTaxRate);

  // Fetch the rate OUTSIDE the transaction to avoid holding a DB connection during an API call.
  let rate: Prisma.Decimal | null = null;
  if (plan.dayMoved || plan.taxRateChanged) {
    const primaryCurrency = await getWorkspacePrimaryCurrency(input.workspaceId);
    // An order date moved to another day prices the order again and needs that day's rate; a tax
    // change alone keeps the order's own day and carries on without a rate when there is none.
    rate = await resolvePrimaryRate(input.workspaceId, order.currency, primaryCurrency, plan.rateDay, !plan.dayMoved);
  }

  return rethrowOrderNumberConflict(() => workspaceDb(input.workspaceId).$transaction(async (tx) => {
    // Under the order's lock, so a tax-rate change cannot overlap a receive that reads the gross
    // values it changes (#370, #374).
    const locked = await lockPurchaseOrder(tx, input.workspaceId, input.orderId);
    assertOrderTakesChange(input, newTaxRate, locked);
    if (input.currency !== undefined && parseCurrency(input.currency) !== locked.currency) {
      throw new Error("invalid-currency-change");
    }
    if (input.orderedAt !== undefined && locked.status === "ORDERED") {
      assertOrderDate(input.orderedAt);
    }
    // The rate above was chosen from a read made before the lock. When the order was marked as
    // ordered, reverted, re-dated or taxed differently in between, that choice no longer holds: the
    // caller sends the update again and it is decided from the order as it is now (#520).
    const lockedPlan = planOrderRepricing(locked, input, newTaxRate);
    assertSameRepricing({ plan, currency: order.currency }, { plan: lockedPlan, currency: locked.currency });
    // Once anything is received only the notes, the supplier's order number and the platform may
    // change; a field
    // sent with the value it already has is not a change, so a caller that sends the whole order
    // back with new notes still works.
    if (changesLockedFields(input, newTaxRate, locked) && (await hasReceivedAnything(tx, input.orderId))) {
      throw new Error("order-locked-after-receipt");
    }

    const updated = await tx.purchaseOrder.update({
      where: { id: input.orderId },
      data: updatedOrderData(input, newTaxRate, locked, lockedPlan)
    });
    if (input.pricesChecked) {
      await tx.purchaseOrderItem.updateMany({
        where: { purchaseOrderId: input.orderId, priceEstimated: true },
        data: { priceEstimated: false }
      });
    }
    if (plan.dayMoved) {
      await applyRateToAllItems(tx, input.orderId, rate);
    }
    if (plan.taxRateChanged) {
      await applyOrderTaxRate(tx, input.orderId, locked, newTaxRate ?? NO_TAX, rate);
    }
    if (input.parcels) {
      const { workspaceId, orderId } = input;
      await replaceParcels(tx, { workspaceId, orderId, status: locked.status }, input.parcels);
    }
    return updated;
  }));
}

/** What an update writes on the order's row. */
export function updatedOrderData(
  input: OrderFieldsUpdate,
  newTaxRate: Prisma.Decimal | null | undefined,
  locked: { status: string },
  plan: OrderRepricing
) {
  return {
    // A field left out stays as it is; null clears it.
    ...(input.supplierId ? { supplierId: input.supplierId } : {}),
    ...(input.orderNumber !== undefined ? { orderNumber: normalizeOptionalText(input.orderNumber) } : {}),
    ...(input.supplierOrderNumber !== undefined
      ? { supplierOrderNumber: normalizeOptionalText(input.supplierOrderNumber) }
      : {}),
    // Like the notes, the platform describes the purchase and stays editable after receipt.
    ...(input.platform !== undefined ? { platform: normalizeOptionalText(input.platform) } : {}),
    ...(newTaxRate !== undefined ? { taxRate: newTaxRate } : {}),
    ...(input.orderedAt !== undefined
      ? {
          orderedAt: input.orderedAt,
          // An ordered order keeps its rate day unless its date moved to another day; the day is
          // written down either way, so an order ordered before the day was kept has it from now on.
          rateDay:
            locked.status === "ORDERED"
              ? dayToDate(plan.rateDay)
              : input.orderedAt
                ? dayToDate(calendarDay(input.orderedAt))
                : null
        }
      : {}),
    ...(input.notes !== undefined ? { notes: normalizeOptionalText(input.notes) } : {})
  };
}

type OrderRepricing = { dayMoved: boolean; taxRateChanged: boolean; rateDay: string };

/** The rate was looked up for what the update meant before the lock; under it, it has to mean the same. */
export function assertSameRepricing(
  before: { plan: OrderRepricing; currency: string | null },
  locked: { plan: OrderRepricing; currency: string | null }
) {
  const { plan } = before;
  if (
    locked.plan.dayMoved !== plan.dayMoved ||
    locked.plan.taxRateChanged !== plan.taxRateChanged ||
    ((plan.dayMoved || plan.taxRateChanged) &&
      (locked.plan.rateDay !== plan.rateDay || locked.currency !== before.currency))
  ) {
    throw new Error(CONCURRENT_CHANGE_TRY_AGAIN);
  }
}

/**
 * What an update means for an order's figures in the primary currency (#501, #520).
 *
 * `dayMoved`: the update gives an ordered order a date on another calendar day than the one it has.
 * Only then does the order's rate day follow the date and are its figures converted again. The two
 * dates are compared in the caller's time zone when it is known (the order dialog sends it) and in
 * UTC otherwise. A date sent back unchanged, or moved within its day, converts nothing: the order
 * keeps the day it was ordered on as the user who marked it saw it.
 *
 * `rateDay`: the order's rate day once the update is applied.
 */
export function planOrderRepricing(
  current: { status: string; taxRate: Prisma.Decimal | null; orderedAt: Date | null; rateDay?: Date | null },
  input: { orderedAt?: Date | null; timeZone?: string | null },
  newTaxRate: Prisma.Decimal | null | undefined
): OrderRepricing {
  const taxRateChanged = newTaxRate !== undefined && !sameAmount(newTaxRate, current.taxRate);
  const newDay = input.orderedAt ? calendarDay(input.orderedAt, input.timeZone) : null;
  const currentDay = current.orderedAt ? calendarDay(current.orderedAt, input.timeZone) : null;
  const dayMoved = current.status === "ORDERED" && newDay !== null && newDay !== currentDay;
  return { dayMoved, taxRateChanged, rateDay: dayMoved && newDay ? newDay : orderRateDay(current) };
}

/**
 * A cancelled order takes no change at all. A received or closed one takes the notes, the supplier's
 * order number and the platform, which change no number (#739); anything else is refused by its
 * status (`order-already-received`, `order-closed`).
 */
function assertOrderTakesChange(
  input: Parameters<typeof changesLockedFields>[0] & { pricesChecked?: boolean },
  newTaxRate: Prisma.Decimal | null | undefined,
  current: Parameters<typeof changesLockedFields>[2] & { status: string }
) {
  if (current.status === "DRAFT" || current.status === "ORDERED") return;
  const isFinished = current.status === "RECEIVED" || current.status === "CLOSED";
  if (!isFinished || input.pricesChecked || changesLockedFields(input, newTaxRate, current)) {
    assertOrderOpen(current.status);
  }
}

/**
 * Whether an update changes a field that is fixed once anything on the order is received: anything
 * but the notes, the supplier's order number and the platform (the owner, 2026-12-16, #407; #435).
 */
function changesLockedFields(...args: Parameters<typeof changedLockedFields>): boolean {
  return changedLockedFields(...args).length > 0;
}

export function changedLockedFields(
  input: {
    supplierId?: string;
    orderNumber?: string | null;
    currency?: string | null;
    orderedAt?: Date | null;
  },
  newTaxRate: Prisma.Decimal | null | undefined,
  current: {
    supplierId: string;
    orderNumber: string | null;
    currency: string | null;
    taxRate: Prisma.Decimal | null;
    orderedAt: Date | null;
  }
): Array<"supplierId" | "orderNumber" | "currency" | "taxRate" | "orderedAt"> {
  const { supplierId, orderNumber, currency, orderedAt } = input;
  const changes = {
    supplierId: Boolean(supplierId) && supplierId !== current.supplierId,
    orderNumber: orderNumber !== undefined && normalizeOptionalText(orderNumber) !== current.orderNumber,
    currency: currency !== undefined && normalizeOptionalText(currency) !== current.currency,
    taxRate: newTaxRate !== undefined && !sameAmount(newTaxRate, current.taxRate),
    orderedAt: orderedAt !== undefined && (orderedAt?.getTime() ?? null) !== (current.orderedAt?.getTime() ?? null)
  };
  return (Object.keys(changes) as Array<keyof typeof changes>).filter((field) => changes[field]);
}

export async function deletePurchaseOrder(input: {
  workspaceId: string;
  orderId: string;
}) {
  const order = await assertOrderBelongsToWorkspace(input.workspaceId, input.orderId);

  if (order.status === "RECEIVED" || order.status === "CLOSED") {
    throw new Error("received-orders-cannot-be-deleted");
  }

  await workspaceDb(input.workspaceId).$transaction(async (tx) => {
    // The status above may be stale: re-read it under the order's lock, so a delete that overlaps
    // a receive, a transition or another delete takes the quantities back exactly once (#370).
    const locked = await lockPurchaseOrder(tx, input.workspaceId, input.orderId);
    if (locked.status === "RECEIVED" || locked.status === "CLOSED") {
      throw new Error("received-orders-cannot-be-deleted");
    }
    await assertNothingReceived(tx, input.orderId);

    const items = await tx.purchaseOrderItem.findMany({
      where: { purchaseOrderId: input.orderId },
      select: { partId: true, quantity: true, sourceShoppingListItemId: true }
    });
    // The list items' locks before any part's row, in the order adding an item takes them (#458).
    await lockShoppingListItems(tx, items.map((item) => item.sourceShoppingListItemId));
    await lockOrderParts(tx, input.workspaceId, input.orderId);

    await tx.purchaseOrder.delete({ where: { id: input.orderId } });

    // A draft order's items count as planned, an ordered one's as on order (nothing of it was
    // received, see above), and a cancelled one's as neither any more (#408). Items made from a
    // shopping list hand their part back to the list item.
    if (locked.status !== "CANCELLED") {
      for (const [partId, delta] of sumQtyByPartId(items)) {
        await tx.part.update({
          where: { id: partId },
          data: locked.status === "DRAFT" ? { plannedQty: { decrement: delta } } : { onOrderQty: { decrement: delta } }
        });
      }
    }
    await restorePlannedForShoppingListItems(
      tx,
      items.map((item) => item.sourceShoppingListItemId)
    );
  });
}

export async function revertOrderToDraft(input: {
  workspaceId: string;
  orderId: string;
}) {
  const order = await assertOrderBelongsToWorkspace(input.workspaceId, input.orderId);

  if (order.status !== "ORDERED") {
    throw new Error("order-not-ordered");
  }

  const primaryCurrency = await getWorkspacePrimaryCurrency(input.workspaceId);
  const now = new Date();
  // Resolved before the transaction: it may call the exchange rate service.
  const rate = await resolvePrimaryRate(input.workspaceId, order.currency, primaryCurrency, calendarDay(now), true);

  await workspaceDb(input.workspaceId).$transaction(async (tx) => {
    // Re-check under the order's lock, so an overlapping revert, receive or delete is refused
    // instead of moving the quantities twice (#370).
    const locked = await lockPurchaseOrder(tx, input.workspaceId, input.orderId);
    if (locked.status !== "ORDERED") {
      throw new Error("order-not-ordered");
    }
    // What was received stays received: only an order with nothing received goes back to draft,
    // so its whole quantity moves from on order back to planned (#407).
    await assertNothingReceived(tx, input.orderId);
    // The currency is fixed once the order exists, so the rate looked up before still applies; no
    // rate is ever fetched inside a transaction (#411).
    const lockedRate = rate;
    await lockOrderParts(tx, input.workspaceId, input.orderId);

    const items = await tx.purchaseOrderItem.findMany({
      where: { purchaseOrderId: input.orderId },
      select: { partId: true, quantity: true }
    });

    await tx.purchaseOrder.update({
      where: { id: input.orderId },
      data: { status: "DRAFT", orderedAt: null, rateDay: null }
    });

    const deltaByPartId = sumQtyByPartId(items.filter((i) => i.partId !== null));
    for (const [partId, delta] of deltaByPartId) {
      await tx.part.update({
        where: { id: partId },
        data: { onOrderQty: { decrement: delta }, plannedQty: { increment: delta } }
      });
    }

    await applyRateToAllItems(tx, input.orderId, lockedRate);
  });
}

export type DraftPurchaseOrderOption = {
  id: string;
  orderNumber: string | null;
  supplierName: string;
  supplierId: string;
  itemCount: number;
};

export async function getDraftPurchaseOrders(workspaceId: string): Promise<DraftPurchaseOrderOption[]> {
  const orders = await workspaceDb(workspaceId).purchaseOrder.findMany({
    where: { workspaceId, status: "DRAFT" },
    orderBy: { createdAt: "desc" },
    select: {
      id: true,
      orderNumber: true,
      supplier: { select: { id: true, name: true } },
      _count: { select: { items: true } }
    }
  });
  return orders.map((o) => ({
    id: o.id,
    orderNumber: o.orderNumber,
    supplierId: o.supplier.id,
    supplierName: o.supplier.name,
    itemCount: o._count.items
  }));
}

export async function addOrderItem(input: {
  workspaceId: string;
  orderId: string;
  partId?: string | null;
  description?: string | null;
  quantity: string;
  supplierSku?: string | null;
  unitPrice?: string | null;
  lineNetTotal?: string | null;
  /** Prices typed gross, instead of the two net ones: stored as they are, the net worked out (#607). */
  unitGrossPrice?: string | null;
  lineGrossTotal?: string | null;
  currency?: string | null;
  taxRate?: string | null;
  notes?: string | null;
  sourceShoppingListItemId?: string | null;
} & EquipmentLineInput) {
  const order = await assertOrderBelongsToWorkspace(input.workspaceId, input.orderId);

  assertOrderOpen(order.status);

  const equipment = readEquipmentLine(
    input,
    await readEquipmentNames(workspaceDb(input.workspaceId), input.workspaceId, [input])
  );
  const { description, quantity, prices, taxRate: itemTaxRate } = parseNewItem(
    { ...input, ...equipment },
    input.partId ? await assertPartBelongsToWorkspace(input.workspaceId, input.partId) : null
  );
  assertItemCurrency(input.currency, order.currency);
  // Looked up before the transaction, which never waits for the rate service (#411).
  const orderRate = isPriced(prices) ? await resolveOrderRate(input.workspaceId, order) : null;

  return workspaceDb(input.workspaceId).$transaction(async (tx) => {
    // Under the order's lock, so the item change and the quantities it moves follow the order's
    // status as it is now, not as it was before an overlapping transition or receive (#370).
    const locked = await lockPurchaseOrder(tx, input.workspaceId, input.orderId);
    assertOrderOpen(locked.status);
    await assertNothingReceived(tx, input.orderId);
    const figures = priceItemLine(locked, orderRate, prices, quantity, itemTaxRate);

    // The list item it is made from stops counting as planned, unless something was made from it
    // already (then it no longer counted). Read under the list item's lock, so two overlapping
    // adds made from it lower the planned quantity once (#458).
    if (input.sourceShoppingListItemId) {
      await lockShoppingListItems(tx, [input.sourceShoppingListItemId]);
    }
    const sourceListItem = input.sourceShoppingListItemId
      ? await tx.shoppingListItem.findFirst({
          where: { id: input.sourceShoppingListItemId, shoppingList: { workspaceId: input.workspaceId } },
          select: { partId: true, quantity: true, _count: { select: { purchaseOrderItems: true } } }
        })
      : null;
    if (input.sourceShoppingListItemId && !sourceListItem) {
      throw new Error("shopping-list-item-not-found");
    }
    // The item's part and the list item's, in one statement, in id order (#463).
    await lockPartsInIdOrder(tx, input.workspaceId, [input.partId ?? null, sourceListItem?.partId ?? null]);
    if (!quantity.isInteger() && !(await lockStillDivisible(tx, input.workspaceId, [input.partId ?? null]))) {
      throw new Error("fractional-quantity-not-allowed");
    }

    const item = await tx.purchaseOrderItem.create({
      data: {
        purchaseOrderId: input.orderId,
        partId: input.partId ?? null,
        isEquipment: equipment.isEquipment,
        equipmentId: equipment.equipmentId,
        description,
        quantity,
        supplierSku: normalizeOptionalText(input.supplierSku),
        ...figures,
        currency: normalizeOptionalText(input.currency),
        taxRate: itemTaxRate,
        notes: normalizeOptionalText(input.notes),
        sourceShoppingListItemId: input.sourceShoppingListItemId ?? null
      }
    });

    // A draft order's items count as planned, an ordered one's as on order (#407).
    if (input.partId) {
      await tx.part.update({
        where: { id: input.partId },
        data: locked.status === "DRAFT" ? { plannedQty: { increment: quantity } } : { onOrderQty: { increment: quantity } }
      });
    }
    if (sourceListItem && sourceListItem._count.purchaseOrderItems === 0) {
      await tx.part.update({
        where: { id: sourceListItem.partId },
        data: { plannedQty: { decrement: sourceListItem.quantity } }
      });
    }

    await recomputeOrderTotalsFromItems(tx, input.orderId);
    return item;
  });
}

export async function updateOrderItem(input: {
  workspaceId: string;
  orderId: string;
  itemId: string;
  quantity: string;
  description?: string | null;
  supplierSku?: string | null;
  unitPrice?: string | null;
  lineNetTotal?: string | null;
  /** Prices typed gross, instead of the two net ones: stored as they are, the net worked out (#607). */
  unitGrossPrice?: string | null;
  lineGrossTotal?: string | null;
  /**
   * The edit leaves the item's price alone: its unit price stays, and with `line` its line total too
   * while the quantity is the same. The prices above are then not read (#746).
   */
  keepPrice?: "unit" | "line";
  currency?: string | null;
  taxRate?: string | null;
  notes?: string | null;
}) {
  const order = await assertOrderBelongsToWorkspace(input.workspaceId, input.orderId);

  assertOrderOpen(order.status);

  const item = await assertItemBelongsToOrder(input.workspaceId, input.orderId, input.itemId);

  // A free-text item is known by its description alone, so an edit cannot clear it (#594).
  if (item.partId === null && input.description !== undefined && !normalizeOptionalText(input.description)) {
    throw new Error("missing-required-fields");
  }

  const newQuantity = parseQuantity(input.quantity);
  const prices = parseItemPrices(input);
  assertItemCurrency(input.currency, order.currency);
  const newTaxRate = input.taxRate !== undefined ? (input.taxRate ? parseTaxRate(input.taxRate) : null) : undefined;

  const oldItem = await workspaceDb(input.workspaceId).purchaseOrderItem.findUnique({
    where: { id: input.itemId },
    select: { quantity: true, unitPrice: true }
  });
  if (!oldItem) throw new Error("purchase-order-item-not-found");
  // A fraction already stored (before #461) may stay while the item's other fields are edited.
  if (!newQuantity.equals(oldItem.quantity)) {
    assertQuantityFitsPart(newQuantity, item.part);
    if (item.isEquipment) assertEquipmentQuantity(newQuantity);
  }

  // Looked up before the transaction, which never waits for the rate service (#411).
  const needsRate = input.keepPrice ? oldItem.unitPrice !== null : isPriced(prices);
  const orderRate = needsRate ? await resolveOrderRate(input.workspaceId, order) : null;

  await workspaceDb(input.workspaceId).$transaction(async (tx) => {
    // Under the order's lock, so the item change and the quantities it moves follow the order's
    // status as it is now, not as it was before an overlapping transition or receive (#370).
    const locked = await lockPurchaseOrder(tx, input.workspaceId, input.orderId);
    assertOrderOpen(locked.status);
    await assertNothingReceived(tx, input.orderId);

    // An item removed at the same moment answers not found, not a server error (#498).
    const currentItem = await tx.purchaseOrderItem.findUnique({
      where: { id: input.itemId },
      select: {
        partId: true,
        quantity: true,
        taxRate: true,
        unitPrice: true,
        unitGrossPrice: true,
        priceEstimated: true,
        lineNetValue: true,
        lineGrossValue: true
      }
    });
    if (!currentItem) throw new Error("purchase-order-item-not-found");
    if (
      !newQuantity.isInteger() &&
      !newQuantity.equals(currentItem.quantity) &&
      !(await lockStillDivisible(tx, input.workspaceId, [currentItem.partId]))
    ) {
      throw new Error("fractional-quantity-not-allowed");
    }
    const figures = editedItemFigures(locked, orderRate, currentItem, {
      quantity: newQuantity,
      taxRate: newTaxRate !== undefined ? newTaxRate : currentItem.taxRate,
      prices: input.keepPrice ?? prices
    });

    await tx.purchaseOrderItem.update({
      where: { id: input.itemId },
      data: {
        quantity: newQuantity,
        description: input.description !== undefined ? normalizeOptionalText(input.description) : undefined,
        // Left out, it stays (#594); null clears it.
        supplierSku: input.supplierSku !== undefined ? normalizeOptionalText(input.supplierSku) : undefined,
        ...figures,
        currency: normalizeOptionalText(input.currency),
        taxRate: newTaxRate,
        notes: normalizeOptionalText(input.notes)
      }
    });

    // The item counts with its own quantity, as planned on a draft order and as on order on an
    // ordered one, also when it was made from a shopping list item (#407).
    const delta = newQuantity.minus(currentItem.quantity);
    if (currentItem.partId !== null && !delta.isZero()) {
      await tx.part.update({
        where: { id: currentItem.partId },
        data: locked.status === "DRAFT" ? { plannedQty: { increment: delta } } : { onOrderQty: { increment: delta } }
      });
    }

    await recomputeOrderTotalsFromItems(tx, input.orderId);
  });
}

/** The figures of an edited item, from the prices sent for it or, with `unit` or `line`, its own (#746). */
export function editedItemFigures(
  locked: Parameters<typeof priceItemLine>[0] & { priceEntryMode: string | null },
  orderRate: OrderRate | null,
  current: Pick<
    PurchaseOrderItemRow,
    "quantity" | "taxRate" | "unitPrice" | "unitGrossPrice" | "priceEstimated" | "lineNetValue" | "lineGrossValue"
  >,
  edit: { quantity: Prisma.Decimal; taxRate: Prisma.Decimal | null; prices: ItemPrices | "unit" | "line" }
): LineFigures & { priceEstimated: boolean } {
  const { quantity, taxRate, prices } = edit;
  const storedRate = current.taxRate ?? locked.taxRate ?? NO_TAX;
  const newRate = taxRate ?? locked.taxRate ?? NO_TAX;
  const keepsPrice = typeof prices === "string";
  let editedPrices: ItemPrices;
  if (keepsPrice) {
    // Priced after the rate was looked up.
    if (current.unitPrice && !orderRate) throw new Error(CONCURRENT_CHANGE_TRY_AGAIN);
    editedPrices = keptPrices(prices, quantity, current, storedRate, newRate, isGrossOrder(locked));
  } else {
    // The prices the item already has are not judged again: a net pair worked out from a gross one
    // carries the rounding of both (#607).
    if (!isStoredPrice(prices, quantity, current)) assertPricesAgree(quantity, prices);
    editedPrices = pricesForEdit(prices, quantity, current, storedRate, newRate);
  }
  const figures = priceItemLine(locked, orderRate, editedPrices, quantity, taxRate);
  return {
    ...figures,
    // An estimate stays one until its unit price is changed or removed (#712).
    priceEstimated: current.priceEstimated && (keepsPrice || sameAmount(figures.unitPrice, current.unitPrice))
  };
}

export async function removeOrderItem(input: {
  workspaceId: string;
  orderId: string;
  itemId: string;
}) {
  const order = await assertOrderBelongsToWorkspace(input.workspaceId, input.orderId);

  assertOrderOpen(order.status);

  await assertItemBelongsToOrder(input.workspaceId, input.orderId, input.itemId);

  await workspaceDb(input.workspaceId).$transaction(async (tx) => {
    // Under the order's lock, so the item change and the quantities it moves follow the order's
    // status as it is now, not as it was before an overlapping transition or receive (#370).
    const locked = await lockPurchaseOrder(tx, input.workspaceId, input.orderId);
    assertOrderOpen(locked.status);
    await assertNothingReceived(tx, input.orderId);

    // An item removed at the same moment answers not found, not a server error (#498).
    const item = await tx.purchaseOrderItem.findUnique({
      where: { id: input.itemId },
      select: { partId: true, quantity: true, sourceShoppingListItemId: true }
    });
    if (!item) throw new Error("purchase-order-item-not-found");
    // The list item's lock before the part's row, in the order adding an item takes them (#458).
    await lockShoppingListItems(tx, [item.sourceShoppingListItemId]);
    const sourceListItem = item.sourceShoppingListItemId
      ? await tx.shoppingListItem.findUnique({ where: { id: item.sourceShoppingListItemId }, select: { partId: true } })
      : null;
    await lockPartsInIdOrder(tx, input.workspaceId, [item.partId, sourceListItem?.partId ?? null]);

    await tx.purchaseOrderItem.delete({ where: { id: input.itemId } });

    if (item.partId !== null) {
      await tx.part.update({
        where: { id: item.partId },
        data:
          locked.status === "DRAFT"
            ? { plannedQty: { decrement: item.quantity } }
            : { onOrderQty: { decrement: item.quantity } }
      });
    }
    await restorePlannedForShoppingListItems(tx, [item.sourceShoppingListItemId]);

    await recomputeOrderTotalsFromItems(tx, input.orderId);
  });
}

type AdditionalCostInput = {
  label: string;
  /** The amount, net or typed gross: one of the two (#607). */
  amount?: string | null;
  grossAmount?: string | null;
  taxRate?: string | null;
  /** What the amount is in, when that is not the order's currency (#714). */
  currency?: string | null;
  /** The user's time zone: its calendar day gives the rate of a cost that needs one of its own. */
  timeZone?: string | null;
  /** The day (YYYY-MM-DD) whose rate a cost with one of its own gets instead of today's (#788). */
  rateDate?: string | null;
};

/**
 * Adds an additional cost. Once something on the order was received it also raises the average cost of
 * the order's pieces that are still in stock (the owner, 2026-12-25, #714; `lateCosts.ts`).
 */
export async function addAdditionalCost(input: { workspaceId: string; orderId: string } & AdditionalCostInput) {
  const { workspaceId, orderId } = input;
  const order = await assertOrderBelongsToWorkspace(workspaceId, orderId);
  const isLate = await hasReceivedAnything(workspaceDb(workspaceId), orderId);
  if (!isLate) assertOrderOpen(order.status);

  const label = normalizeOptionalText(input.label);
  if (!label) throw new Error("missing-required-fields");
  const given = parseAdditionalCostAmount(input);
  const taxRate = input.taxRate ? parseTaxRate(input.taxRate) : null;
  const rateDate = parseRateDate(input.rateDate);

  // Effective tax rate cascade matches PO items: row override → order default → 0.
  // (Supplier/workspace defaults only pre-fill order.taxRate at PO creation time.)
  const effectiveTaxRate = taxRate ?? order.taxRate ?? NO_TAX;
  const rates = await resolveCostRates(workspaceId, order, {
    currency: parseCurrency(input.currency),
    day: rateDate ?? calendarDay(new Date(), input.timeZone),
    needsOwnRate: isLate
  });
  if (rateDate && !rates.own) throw new Error("exchange-rate-not-needed");
  const data = { label, taxRate, ...additionalCostFigures(given, effectiveTaxRate, rates) };

  return workspaceDb(workspaceId).$transaction(async (tx) => {
    if (!isLate) {
      const locked = await lockAdditionalCostsForChange(tx, workspaceId, orderId, order, {
        received: CONCURRENT_CHANGE_TRY_AGAIN
      });
      assertRateNotMissing(locked, rates.toPrimary);
      const cost = await tx.purchaseOrderAdditionalCost.create({ data: { purchaseOrderId: orderId, ...data } });
      await recomputeOrderTotalsFromItems(tx, orderId);
      return cost;
    }

    const locked = await lockPurchaseOrder(tx, workspaceId, orderId);
    // The receipt was undone meanwhile: the cost is one to spread with the next receipt again.
    if (!(await hasReceivedAnything(tx, orderId))) throw new Error(CONCURRENT_CHANGE_TRY_AGAIN);
    assertPricedForOrder(locked, order);
    await lockOrderParts(tx, workspaceId, orderId);
    const cost = await tx.purchaseOrderAdditionalCost.create({
      data: { purchaseOrderId: orderId, ...data, addedAfterReceiptAt: new Date() }
    });
    await bookLateCost(tx, { workspaceId, orderId, orderCurrency: locked.currency, costId: cost.id });
    await recomputeOrderTotalsFromItems(tx, orderId);
    return cost;
  }, LARGE_TRANSACTION_OPTIONS);
}

/** Changes a cost, until anything is received; one added after a receipt is removed and added again. */
export async function updateAdditionalCost(
  // The currency is kept when it is left out; null is the order's. With `keepAmount` the edit leaves
  // the amount alone, and none is read (#746).
  input: { workspaceId: string; orderId: string; costId: string; keepAmount?: boolean } & AdditionalCostInput
) {
  const { workspaceId, orderId, costId } = input;
  const order = await assertOrderBelongsToWorkspace(workspaceId, orderId);
  await assertAdditionalCostsEditable(workspaceId, orderId, order.status);
  const before = await getAdditionalCostOfOrder(workspaceDb(workspaceId), orderId, costId);

  const label = normalizeOptionalText(input.label);
  if (!label) throw new Error("missing-required-fields");
  const sent = input.keepAmount ? null : parseAdditionalCostAmount(input);
  const taxRate = input.taxRate ? parseTaxRate(input.taxRate) : null;
  const rateDate = parseRateDate(input.rateDate);

  const rates = await resolveCostRates(workspaceId, order, {
    currency: input.currency === undefined ? before.enteredCurrency : parseCurrency(input.currency),
    day: rateDate ?? calendarDay(new Date(), input.timeZone),
    needsOwnRate: false,
    // A cost keeps the rate it was entered at, unless another day is asked for.
    known: rateDate ? undefined : before
  });
  if (rateDate && !rates.own) throw new Error("exchange-rate-not-needed");

  await workspaceDb(workspaceId).$transaction(async (tx) => {
    const locked = await lockAdditionalCostsForChange(tx, workspaceId, orderId, order, { costId });
    assertRateNotMissing(locked, rates.toPrimary);
    const current = await tx.purchaseOrderAdditionalCost.findUniqueOrThrow({ where: { id: costId } });
    if (current.enteredCurrency !== before.enteredCurrency) throw new Error(CONCURRENT_CHANGE_TRY_AGAIN);
    await tx.purchaseOrderAdditionalCost.update({
      where: { id: costId },
      data: { label, taxRate, ...editedCostFigures(order, current, { amount: sent, taxRate }, rates) }
    });
    await recomputeOrderTotalsFromItems(tx, orderId);
  });
}

/**
 * The figures of an edited cost, from the amount sent for it or its own. An unchanged net amount at an
 * unchanged rate keeps the gross one, which may have been typed (#607). On a gross order the gross one
 * stays whatever the rate, unless an amount is sent (#746).
 */
export function editedCostFigures(
  order: { taxRate: Prisma.Decimal | null; priceEntryMode: string | null },
  current: PurchaseOrderCostRow,
  edit: { amount: AmountGiven | null; taxRate: Prisma.Decimal | null },
  rates: CostRates
) {
  const effectiveTaxRate = edit.taxRate ?? order.taxRate ?? NO_TAX;
  const [currentNet, currentGross] = current.enteredCurrency
    ? [current.enteredAmount ?? current.amount, current.enteredGrossAmount]
    : [current.amount, current.grossAmount];
  const given: AmountGiven = edit.amount ?? { basis: "net", amount: currentNet };
  const unchanged =
    given.basis === "net" &&
    given.amount.equals(currentNet) &&
    rates.enteredCurrency === current.enteredCurrency &&
    effectiveTaxRate.equals(current.taxRate ?? order.taxRate ?? NO_TAX);
  const keepsGross = unchanged || (!edit.amount && isGrossOrder(order));
  const kept: AmountGiven = keepsGross && currentGross ? { basis: "gross", amount: currentGross } : given;
  return additionalCostFigures(kept, effectiveTaxRate, rates);
}

/**
 * Removes a cost, until anything is received. One added after a receipt can go too, as long as nothing
 * it raised was used and nothing more was received since (#714): the averages go back.
 */
export async function deleteAdditionalCost(input: {
  workspaceId: string;
  orderId: string;
  costId: string;
}) {
  const { workspaceId, orderId, costId } = input;
  const order = await assertOrderBelongsToWorkspace(workspaceId, orderId);
  const { addedAfterReceiptAt } = await getAdditionalCostOfOrder(workspaceDb(workspaceId), orderId, costId);
  if (!addedAfterReceiptAt) await assertAdditionalCostsEditable(workspaceId, orderId, order.status);

  await workspaceDb(workspaceId).$transaction(async (tx) => {
    if (addedAfterReceiptAt) {
      await lockPurchaseOrder(tx, workspaceId, orderId);
      await lockOrderParts(tx, workspaceId, orderId);
      const { label } = await getAdditionalCostOfOrder(tx, orderId, costId);
      await takeBackLateCost(tx, { workspaceId, orderId, cost: { id: costId, label, addedAfterReceiptAt } });
    } else {
      await lockAdditionalCostsForChange(tx, workspaceId, orderId, null, { costId });
    }
    await tx.purchaseOrderAdditionalCost.delete({ where: { id: costId } });
    await recomputeOrderTotalsFromItems(tx, orderId);
  }, LARGE_TRANSACTION_OPTIONS);
}

export async function markOrdered(input: {
  workspaceId: string;
  orderId: string;
  /** When it was placed, for an order entered afterwards (#787); now when left out. */
  orderedAt?: Date | null;
  /** The user's time zone: the calendar day there is the order's day, whose rate prices it (#411). */
  timeZone?: string | null;
}) {
  const now = new Date();
  const orderedAt = input.orderedAt === undefined ? now : assertOrderDate(input.orderedAt);
  const order = await assertOrderBelongsToWorkspace(input.workspaceId, input.orderId);

  if (order.status !== "DRAFT") {
    throw new Error("order-not-in-draft");
  }

  const itemCount = await workspaceDb(input.workspaceId).purchaseOrderItem.count({
    where: { purchaseOrderId: input.orderId }
  });

  if (itemCount === 0) {
    throw new Error("order-has-no-items");
  }

  const primaryCurrency = await getWorkspacePrimaryCurrency(input.workspaceId);
  // Resolved before the transaction: it may call the exchange rate service.
  // The order's rate day: its order day as the user sees it, kept for every later edit (#501).
  const rateDay = calendarDay(orderedAt, input.timeZone);
  const rate = await resolvePrimaryRate(input.workspaceId, order.currency, primaryCurrency, rateDay, false);

  await workspaceDb(input.workspaceId).$transaction(async (tx) => {
    // The checks above ran without a lock. Repeat them under the order's lock, so a second,
    // overlapping "mark as ordered" is refused instead of moving planned to on-order twice (#370).
    const locked = await lockPurchaseOrder(tx, input.workspaceId, input.orderId);
    if (locked.status !== "DRAFT") {
      throw new Error("order-not-in-draft");
    }
    // The currency is fixed once the order exists, so the rate looked up before still applies; no
    // rate is ever fetched inside a transaction (#411).
    const lockedRate = rate;
    await lockOrderParts(tx, input.workspaceId, input.orderId);

    const lockedItems = await tx.purchaseOrderItem.findMany({
      where: { purchaseOrderId: input.orderId },
      select: { partId: true, quantity: true }
    });
    if (lockedItems.length === 0) {
      throw new Error("order-has-no-items");
    }

    await tx.purchaseOrder.update({
      where: { id: input.orderId },
      data: { status: "ORDERED", orderedAt, rateDay: dayToDate(rateDay) }
    });

    const deltaByPartId = sumQtyByPartId(lockedItems.filter((i) => i.partId !== null));
    for (const [partId, delta] of deltaByPartId) {
      await tx.part.update({
        where: { id: partId },
        data: {
          plannedQty: { decrement: delta },
          onOrderQty: { increment: delta }
        }
      });
    }

    await applyRateToAllItems(tx, input.orderId, lockedRate);
  });

  // Sent back to draft and ordered again, it is another order placed.
  countUse("order_placed", { workspaceId: input.workspaceId, work: `${input.orderId} ${now.toISOString()}` });
}

/** One line of a bulk add: what a single item takes, prices in the order's currency. */
export type NewOrderLine = {
  partId?: string | null;
  description?: string | null;
  quantity: string;
  supplierSku?: string | null;
  notes?: string | null;
  taxRate?: string | null;
} & EquipmentLineInput &
  SentPrices;

/** Lines of a bulk add that cannot be taken: all of them, each by its place in the call (#795). */
class OrderLinesRefusedError extends Error {
  /** Passed on by the API. */
  readonly issues: InputIssue[];

  constructor(refused: Array<{ index: number; code: string }>) {
    // The first line's own code, as when one item is added.
    super(refused[0]!.code);
    this.issues = refused.map(({ index, code }) => ({
      path: `items.${index}`,
      code,
      message: `Line ${index + 1}: ${code.replaceAll("-", " ")}.`
    }));
  }
}

/**
 * Adds several lines to an order at once, as the UI's "add to purchase order" bulk action and the
 * parts list's quick-add do with parts and quantities, and the API also with an invoice's lines (#282,
 * #795). A line with only a part and a quantity is added to the part's first item, which keeps its other
 * details (#310), also when that is an earlier line of the same call. A line with anything else (a price,
 * a supplier's number, a tax rate, a note) becomes an item of its own, so that nothing sent is dropped.
 *
 * All lines or none, in one transaction under the order's lock (#489): each quantity is added to what
 * the item holds when it is applied, so overlapping bulk adds each add theirs.
 *
 * @returns the id of each line's item, in the order of the lines.
 */
export async function addOrderItems(input: {
  workspaceId: string;
  orderId: string;
  items: NewOrderLine[];
}): Promise<{ addedCount: number; itemIds: string[] }> {
  const order = await assertOrderBelongsToWorkspace(input.workspaceId, input.orderId);
  assertOrderOpen(order.status);

  // Every line is checked before anything is added, so one bad line adds nothing (#456, #461).
  const lines = await parseOrderLines(input.workspaceId, order, input.items);
  const joiningPartIds = lines.flatMap((line) => (line.joins ? [line.partId!] : []));

  // A new price, and a priced item that grows, needs the order's rate for its primary-currency
  // figures. Resolved before the transaction, which never waits for the rate service (#411); the
  // transaction checks that the order's rate day is still the one it was resolved for.
  const needsRate =
    lines.some((line) => isPriced(line.prices)) ||
    (await workspaceDb(input.workspaceId).purchaseOrderItem.findFirst({
      where: { purchaseOrderId: input.orderId, partId: { in: joiningPartIds }, unitPrice: { not: null } },
      select: { id: true }
    })) !== null;
  const orderRate = needsRate ? await resolveOrderRate(input.workspaceId, order) : null;

  const itemIds = await workspaceDb(input.workspaceId).$transaction(async (tx) => {
    // Under the order's lock, so the items and the quantities they move follow the order as it is
    // now (#370), and an overlapping bulk add runs before or after this one (#489).
    const locked = await lockPurchaseOrder(tx, input.workspaceId, input.orderId);
    assertOrderOpen(locked.status);
    await assertNothingReceived(tx, input.orderId);

    const existing = await tx.purchaseOrderItem.findMany({
      where: { purchaseOrderId: input.orderId, partId: { in: joiningPartIds } },
      orderBy: ITEM_ORDER,
      select: { id: true, partId: true, quantity: true, unitPrice: true, unitGrossPrice: true, currency: true, taxRate: true }
    });
    const sameRateDay = locked.currency === order.currency && orderRateDay(locked) === orderRateDay(order);

    // Every part it changes, in one statement, in id order (#463).
    await lockPartsInIdOrder(tx, input.workspaceId, lines.map((line) => line.partId));
    const fractionIds = lines.flatMap((line) => (line.quantity.isInteger() ? [] : [line.partId]));
    if (!(await lockStillDivisible(tx, input.workspaceId, fractionIds))) {
      throw new Error("fractional-quantity-not-allowed");
    }

    // The item each line goes to: a new one, or its part's first one.
    const grown = new Map<string, Prisma.Decimal>();
    const created: Array<(typeof lines)[number] & { id: string }> = [];
    const firstItemOfPart = new Map<string, { id: string; created?: (typeof created)[number] }>();
    for (const { id, partId } of existing) {
      if (!firstItemOfPart.has(partId!)) firstItemOfPart.set(partId!, { id });
    }
    // The items of one call share their time, and are read by time and then by id.
    const newIds = createAscendingIds(lines.length);
    const lineItemIds = lines.map((line, index) => {
      const first = line.joins ? firstItemOfPart.get(line.partId!) : undefined;
      if (first?.created) {
        const { prices, quantity } = first.created;
        // The longer line is priced by the unit, as an item that is there already.
        const unit = prices.unit ?? prices.lineTotal?.div(quantity).toDecimalPlaces(UNIT_AMOUNT_DECIMALS) ?? null;
        first.created.prices = { ...prices, unit, lineTotal: null };
        first.created.quantity = quantity.plus(line.quantity);
        return first.id;
      }
      if (first) {
        grown.set(first.id, (grown.get(first.id) ?? new Prisma.Decimal(0)).plus(line.quantity));
        return first.id;
      }
      const item = { ...line, id: newIds[index]! };
      created.push(item);
      if (line.partId && !firstItemOfPart.has(line.partId)) firstItemOfPart.set(line.partId, { id: item.id, created: item });
      return item.id;
    });

    for (const item of existing) {
      const added = grown.get(item.id);
      if (!added) continue;
      const newQuantity = item.quantity.plus(added);
      let figures: Partial<LineFigures> = {};
      if (item.unitPrice) {
        const inOrderCurrency = (item.currency ?? locked.currency) === locked.currency;
        if (inOrderCurrency) {
          // Priced after the rate was looked up, or the order was marked as ordered meanwhile.
          if (!orderRate || !sameRateDay) throw new Error(CONCURRENT_CHANGE_TRY_AGAIN);
          assertRateNotMissing(locked, orderRate.rate);
        }
        const effectiveTaxRate = item.taxRate ?? locked.taxRate ?? NO_TAX;
        // From the price as it was typed, gross or net (#607).
        const typedGross = typedGrossUnitPrice(item, effectiveTaxRate);
        figures = lineFigures(
          { basis: typedGross ? "gross" : "net", unit: typedGross ?? item.unitPrice, lineTotal: null },
          newQuantity,
          effectiveTaxRate,
          inOrderCurrency && orderRate ? orderRate.rate : null
        );
      }
      await tx.purchaseOrderItem.update({
        where: { id: item.id },
        data: { quantity: newQuantity, ...figures }
      });
    }

    await tx.purchaseOrderItem.createMany({
      data: created.map(({ id, partId, description, quantity, supplierSku, notes, prices, taxRate, joins, ...line }) => ({
        id,
        purchaseOrderId: input.orderId,
        partId,
        isEquipment: line.isEquipment,
        equipmentId: line.equipmentId,
        description,
        quantity,
        supplierSku,
        notes,
        taxRate,
        currency: joins ? null : locked.currency,
        ...priceItemLine(locked, isPriced(prices) ? orderRate : null, prices, quantity, taxRate)
      }))
    });

    // A draft order's items count as planned, an ordered one's as on order (#407).
    for (const [partId, quantity] of sumQtyByPartId(lines)) {
      await tx.part.update({
        where: { id: partId },
        data: locked.status === "DRAFT" ? { plannedQty: { increment: quantity } } : { onOrderQty: { increment: quantity } }
      });
    }

    await recomputeOrderTotalsFromItems(tx, input.orderId);

    return lineItemIds;
  });

  return { addedCount: input.items.length, itemIds };
}

/** The lines of a bulk add, read and checked: one that cannot be taken refuses the call. */
async function parseOrderLines(
  workspaceId: string,
  order: { priceEntryMode: string | null },
  lines: NewOrderLine[]
) {
  const partIds = [...new Set(lines.flatMap((line) => line.partId || []))];
  const parts = await workspaceDb(workspaceId).part.findMany({
    where: { workspaceId, id: { in: partIds } },
    select: { id: true, divisible: true }
  });
  const partsById = new Map(parts.map((part) => [part.id, part]));
  const equipmentNames = await readEquipmentNames(workspaceDb(workspaceId), workspaceId, lines);

  const refused: Array<{ index: number; code: string }> = [];
  const parsed = lines.flatMap((line, index) => {
    try {
      const partId = line.partId || null;
      const part = partId ? partsById.get(partId) : null;
      if (part === undefined) throw new Error("part-not-found");
      assertSentPrices(order, line);
      const { isEquipment, equipmentId, description } = readEquipmentLine(line, equipmentNames);
      const item = parseNewItem({ ...line, description, isEquipment, unitPrice: netUnitPriceSent(line) }, part);
      const supplierSku = normalizeOptionalText(line.supplierSku);
      const notes = normalizeOptionalText(line.notes);
      const hasDetails = item.description || supplierSku || notes || item.taxRate || item.prices.unit || item.prices.lineTotal;
      return [{ ...item, partId, isEquipment, equipmentId, supplierSku, notes, joins: partId !== null && !hasDetails }];
    } catch (error) {
      // Every check above refuses with a code; anything else is a fault and stays one.
      if (!isRefusal(error)) throw error;
      refused.push({ index, code: error.message });
      return [];
    }
  });

  if (refused.length > 0) throw new OrderLinesRefusedError(refused);
  return parsed;
}

/**
 * What the create-purchase-order dialog pre-fills once a supplier is picked: the supplier's
 * currency, else the workspace's primary currency; the supplier's default tax rate and price entry
 * mode, else the workspace's; the supplier's default platform. The API applies them to fields its caller leaves out (#282).
 */
export async function getPurchaseOrderCreateDefaults(workspaceId: string, supplierId: string) {
  await assertSupplierBelongsToWorkspace(workspaceId, supplierId);

  const [supplier, workspace] = await Promise.all([
    workspaceDb(workspaceId).organization.findUniqueOrThrow({
      where: { id: supplierId },
      select: { currency: true, defaultTaxRate: true, defaultPriceEntryMode: true, defaultPlatform: true }
    }),
    workspaceDb(workspaceId).workspace.findUniqueOrThrow({
      where: { id: workspaceId },
      select: { primaryCurrency: true, defaultTaxRate: true, defaultPriceEntryMode: true }
    })
  ]);
  const supplierMode =
    supplier.defaultPriceEntryMode === "gross" || supplier.defaultPriceEntryMode === "net"
      ? supplier.defaultPriceEntryMode
      : null;

  return {
    currency: supplier.currency ?? workspace.primaryCurrency,
    taxRate: (supplier.defaultTaxRate ?? workspace.defaultTaxRate)?.toString() ?? null,
    priceEntryMode: (supplierMode ?? (workspace.defaultPriceEntryMode === "gross" ? "gross" : "net")) as
      | "net"
      | "gross",
    platform: supplier.defaultPlatform
  };
}

/** A new order's fields: one the caller leaves out takes the default, `null` leaves it empty (#282, #781). */
export async function withCreateDefaults<T extends NewPurchaseOrder>(input: T): Promise<T> {
  const defaults = await getPurchaseOrderCreateDefaults(input.workspaceId, input.supplierId);

  return {
    ...input,
    currency: input.currency === undefined ? defaults.currency : input.currency,
    taxRate: input.taxRate === undefined ? defaults.taxRate : input.taxRate,
    priceEntryMode: input.priceEntryMode === undefined ? defaults.priceEntryMode : input.priceEntryMode,
    platform: input.platform === undefined ? defaults.platform : input.platform
  };
}

export async function createPurchaseOrderWithDefaults(input: NewPurchaseOrder) {
  return createPurchaseOrder(await withCreateDefaults(input));
}

/** An item received beyond its ordered quantity, as a receipt reports it (#408). */
export type OverDelivery = { itemId: string; orderedQuantity: string; receivedQuantity: string };

export type ReceiveItemInput = {
  itemId: string;
  quantity: string;
  /**
   * How many of `quantity` are no longer there (#789; the owner, 2026-12-30): they are received, but
   * change neither the stock nor the average cost, and their price stays on the order. None when left out.
   */
  goneQuantity?: string | null;
  /** Where the pieces go; needed for a part, unless all of them are gone. */
  locationId: string | null;
  /** The condition of the received pieces (#627); new when left out. */
  condition?: StockCondition | null;
  /** What becomes of the pieces of an equipment line (#895); only for one. */
  equipment?: ReceivedEquipmentInput | null;
};

export async function receiveItems(input: {
  workspaceId: string;
  orderId: string;
  createdByUserId: string;
  items: ReceiveItemInput[];
  /** The receiver's time zone: its calendar day is the receipt's day, whose rate applies (#411). */
  timeZone?: string | null;
  /**
   * When the delivery arrived, for one entered afterwards (#788); now when left out. Its day in
   * `timeZone` is the receipt's day. The average costs change from now on, whatever the date.
   */
  receivedAt?: Date | null;
  /** A rate typed by hand for this receipt: 1 of the order's currency in the primary one (#411). */
  exchangeRate?: string | null;
  /**
   * The caller's request id (#469): a receive already applied under it books nothing and answers
   * what it answered, before any check its repeat would now fail (the order may be received).
   */
  once?: Omit<AppliedRequestKey, "workspaceId">;
}): Promise<{ overDeliveries: OverDelivery[] }> {
  const onceKey: AppliedRequestKey = {
    workspaceId: input.workspaceId,
    operation: input.once?.operation ?? "receive",
    requestId: input.once?.requestId ?? null,
    request: input.once?.request ?? null
  };
  const applied = await findAppliedRequest<{ overDeliveries: OverDelivery[] }>(onceKey);
  if (applied) return applied.result;

  if (input.items.length === 0) {
    throw new Error("no-items-to-receive");
  }

  // A quick refusal without a lock; the same checks are repeated under the order's lock below.
  const order = await assertOrderBelongsToWorkspace(input.workspaceId, input.orderId);
  assertOrderReceivable(order.status);

  const primaryCurrency = await getWorkspacePrimaryCurrency(input.workspaceId);

  // The receipt's day governs the cost (the owner, 2026-12-16, Q10, #411): each foreign currency's
  // rate for that day — the receipt's own rate when one is typed, else the workspace's manual rate,
  // else the provider's — is looked up here, before the transaction, which never fetches. A cost
  // that needs a rate nobody could give fails the whole receipt with exchange-rate-unavailable.
  const now = new Date();
  const receivedAt = toMovementDate(input.receivedAt, {
    now,
    timeZone: input.timeZone,
    futureCode: "invalid-received-date-in-future"
  });
  const receiptDay = calendarDay(receivedAt ?? now, input.timeZone);
  if (receivedAt) assertNotBeforeOrder(order, receivedAt, receiptDay);
  const override = input.exchangeRate ? parsePositiveRate(input.exchangeRate) : null;
  const orderCurrency = order.currency ?? primaryCurrency;
  if (override && orderCurrency === primaryCurrency) {
    throw new Error("exchange-rate-not-needed");
  }
  const rateCurrencies = await workspaceDb(input.workspaceId).purchaseOrderItem.findMany({
    where: { purchaseOrderId: input.orderId },
    select: { currency: true }
  });
  const rates = new Map<string, ResolvedExchangeRate | null>();
  const currencies = new Set(
    [orderCurrency, ...rateCurrencies.map((item) => item.currency)].filter(
      (currency): currency is string => Boolean(currency) && currency !== primaryCurrency
    )
  );
  for (const currency of currencies) {
    rates.set(
      currency,
      override && currency === orderCurrency
        ? { rate: override, source: "MANUAL", date: receiptDay }
        : await resolveExchangeRate(input.workspaceId, currency, primaryCurrency, receiptDay)
    );
  }

  // One transaction for the whole delivery: the order row is locked first, every item is
  // validated against what is in the database now, and only then is anything written, so a
  // refused item leaves no trace of the others and an overlapping receive of the same order
  // sees what this one received (#370). Its work grows with the delivery, so it has the longer
  // limit (#379).
  let bookedReceiptId = "";
  const result = await bookOnce(onceKey, async (tx) => {
    const orderPricing = await lockPurchaseOrder(tx, input.workspaceId, input.orderId);
    assertOrderReceivable(orderPricing.status);
    if (receivedAt) assertNotBeforeOrder(orderPricing, receivedAt, receiptDay);
    await lockOrderParts(tx, input.workspaceId, input.orderId);

    const additionalCostRows = await tx.purchaseOrderAdditionalCost.findMany({
      where: { purchaseOrderId: input.orderId }
    });
    const allOrderItems = await tx.purchaseOrderItem.findMany({
      where: { purchaseOrderId: input.orderId },
      select: {
        id: true,
        partId: true,
        description: true,
        isEquipment: true,
        equipmentId: true,
        quantity: true,
        receivedQuantity: true,
        undeliveredQuantity: true,
        unitPrice: true,
        unitGrossPrice: true,
        currency: true,
        lineNetValue: true,
        lineGrossValue: true,
        taxRate: true,
        part: { select: { divisible: true } }
      }
    });
    const orderItemsById = new Map(allOrderItems.map((item) => [item.id, item]));
    const returns = await getOrderReturns(tx, input);
    const replacementsByItem = sumReplacements(returns);

    // Every requested item must be one of this order's, each named once.
    const requestedIds = new Set<string>();
    for (const receiveInput of input.items) {
      if (requestedIds.has(receiveInput.itemId) || !orderItemsById.has(receiveInput.itemId)) {
        throw new Error("items-not-found");
      }
      requestedIds.add(receiveInput.itemId);
    }

    // Validate every item before the first write.
    const receipts = [];
    const overDeliveries: OverDelivery[] = [];
    for (const receiveInput of input.items) {
      const orderItem = orderItemsById.get(receiveInput.itemId)!;
      const qty = parseQuantity(receiveInput.quantity);

      // Only a divisible part is received in fractions (#418).
      if (orderItem.partId && orderItem.part && !orderItem.part.divisible && !qty.isInteger()) {
        throw new Error("fractional-quantity-not-allowed");
      }

      const gone = parseGoneQuantity(receiveInput.goneQuantity, qty, orderItem.part);
      if (orderItem.isEquipment) {
        assertEquipmentQuantity(qty);
        assertEquipmentQuantity(gone);
      } else if (receiveInput.equipment) {
        throw new Error("item-not-equipment");
      }

      // More than is still outstanding may arrive (the owner, 2026-12-16, #408): the whole
      // quantity goes into stock, only the outstanding part leaves On order, and the caller is warned.
      const outstanding = getItemOutstanding(orderItem, replacementsByItem.get(orderItem.id));
      if (qty.greaterThan(outstanding.total)) {
        overDeliveries.push({
          itemId: orderItem.id,
          orderedQuantity: new Prisma.Decimal(orderItem.quantity).toString(),
          receivedQuantity: new Prisma.Decimal(orderItem.receivedQuantity).plus(qty).toString()
        });
      }

      receipts.push({
        orderItem,
        qty,
        covered: Prisma.Decimal.min(qty, outstanding.total),
        lots: placeGone(
          gone,
          splitReceipt(
            qty,
            outstanding.ordered,
            returns.filter((row) => row.purchaseOrderItemId === orderItem.id)
          )
        ).map((lot) => ({ ...lot, receiptLineId: "" })),
        equipment: receiveInput.equipment ?? {},
        bringsStock: orderItem.partId !== null && gone.lessThan(qty),
        locationId: receiveInput.locationId,
        condition: receiveInput.condition ?? RECEIVED_CONDITION
      });
    }
    // The delivery's lines, in the order of the items.
    const allLots = receipts.flatMap(({ lots }) => lots);
    for (const [index, id] of createAscendingIds(allLots.length).entries()) allLots[index]!.receiptLineId = id;

    const pieceCosts = getPieceCosts({
      currency: orderPricing.currency,
      taxRate: orderPricing.taxRate,
      primaryCurrency,
      items: allOrderItems,
      costs: additionalCostRows
    });

    // What one ordered piece costs, including the item's share of the order's additional costs. Not asked
    // for an Other item, which books nothing and so needs no rate.
    const getOrderedCost = (orderItem: (typeof allOrderItems)[number]) => {
      const costCurrency = pieceCosts.currencyOf(orderItem.id);
      let usedRate: ResolvedExchangeRate | null = null;
      if (costCurrency && costCurrency !== primaryCurrency) {
        usedRate = rates.get(costCurrency) ?? null;
        if (!usedRate) throw new ExchangeRateUnavailableError(costCurrency, primaryCurrency, receiptDay);
      }
      return { ...pieceCosts.costOf(orderItem.id, usedRate?.rate ?? null), costCurrency, rate: usedRate };
    };

    // What the equipment becomes (#895): worked out, and its records locked, before any location is.
    const equipment = await planReceivedEquipment(tx, {
      workspaceId: input.workspaceId,
      order: orderPricing,
      items: receipts
        .filter(({ orderItem }) => orderItem.isEquipment)
        .map(({ orderItem, lots, locationId, equipment: details }) => ({
          item: orderItem,
          input: details,
          locationId,
          lots: lots.map(({ receiptLineId, returnId, qty, covered, gone }) => ({
            receiptLineId,
            returnId,
            quantity: qty,
            covered,
            gone,
            day: receiptDay,
            getRate: () => getOrderedCost(orderItem).rate?.rate ?? null
          }))
        }))
    });
    // Named by their place in the call, which is the order of `receipts` (#906).
    const unplaced = receipts.flatMap(({ orderItem, bringsStock, locationId }, index) => {
      const isRecord = equipment.unplacedItemIds.includes(orderItem.id);
      if (!isRecord && !(bringsStock && !locationId)) return [];
      const what = isRecord ? "the new equipment records are kept" : "the part goes";
      const path = `items.${index}.locationId`;
      return [{ path, message: `Send ${path} (item ${orderItem.id}): the storage location where ${what}.` }];
    });
    if (unplaced.length > 0) throw new MissingLocationError(unplaced);
    await assertReceiptLocations(tx, {
      workspaceId: input.workspaceId,
      locationIds: [
        ...receipts.filter(({ bringsStock }) => bringsStock).map(({ locationId }) => locationId),
        ...equipment.locationIds
      ]
    });
    const replacedReturnIds = receipts.flatMap(({ lots }) => lots.flatMap((lot) => lot.returnId ?? []));
    const replacementCosts = await getReplacementCosts(tx, { ...input, returnIds: replacedReturnIds });

    // The delivery itself, with what its parts hold and cost before it, so it can be undone (#713).
    const receiptId = await recordReceipt(tx, {
      ...input,
      receivedAt,
      partIds: receipts.flatMap(({ orderItem, bringsStock }) => (bringsStock && orderItem.partId) || [])
    });
    bookedReceiptId = receiptId;

    // One movement for the ordered pieces and one for the replacements of each return, because each
    // has a cost of its own: a replacement comes in at what the piece it replaces left at (#423),
    // with its share of the additional costs added since (#736).
    const booked = receipts.flatMap(({ orderItem, lots, locationId, condition }) => {
      const orderedCost =
        orderItem.partId !== null && lots.some((lot) => lot.returnId === null && lot.gone.lessThan(lot.qty))
          ? getOrderedCost(orderItem)
          : null;
      return lots.map((lot) => {
        // A free-text item brings nothing into stock, and neither do pieces that are gone (#789).
        if (orderItem.partId === null || locationId === null || lot.gone.equals(lot.qty)) {
          return { orderItem, lot, movement: null };
        }
        const cost: ReturnedCost & { rate: ResolvedExchangeRate | null } =
          lot.returnId === null
            ? orderedCost!
            : { ...(replacementCosts.get(lot.returnId) ?? NO_COST), rate: null };

        // An over-delivery spreads the line's cost over every unit received (the owner, 2026-12-16,
        // #408): the units of this receipt that were still outstanding carry their cost, and it is
        // shared by all the units of this receipt. Units beyond the ordered quantity in a later
        // receipt therefore come at no cost, and the line's whole cost is booked exactly once.
        const spread = (amount: Prisma.Decimal | null) =>
          amount === null || lot.covered.equals(lot.qty) ? amount : amount.mul(lot.covered.div(lot.qty));

        const movement = {
          partId: orderItem.partId,
          toLocationId: locationId,
          quantity: lot.qty.minus(lot.gone),
          condition,
          unitCost: spread(cost.unitCost),
          costCurrency: cost.costCurrency,
          unitCostPrimary: spread(cost.unitCostPrimary),
          unitGrossCostPrimary: spread(cost.unitGrossCostPrimary),
          exchangeRate: cost.rate
            ? { rate: cost.rate.rate, source: cost.rate.source, date: dayToDate(cost.rate.date) }
            : null,
          // The receipt names the item it received (#468).
          purchaseOrderItemId: orderItem.id
        };
        return { orderItem, lot, movement };
      });
    });

    // In this transaction, so the receipt, the new average cost and the stock change commit together
    // with the order's own counters, or not at all (#370); in batches, so that the number of
    // statements does not grow with the delivery (#799).
    const movements = booked.flatMap(({ movement }) => movement ?? []);
    const entryIds = await receiveQuantitiesWithinTx(tx, {
      workspaceId: input.workspaceId,
      createdByUserId: input.createdByUserId,
      occurredAt: receivedAt,
      receipts: movements
    });
    const entryIdOf = new Map(movements.map((movement, index) => [movement, entryIds[index]!]));

    await tx.purchaseOrderReceiptLine.createMany({
      data: booked.map(({ orderItem, lot, movement }) => ({
        id: lot.receiptLineId,
        workspaceId: input.workspaceId,
        receiptId,
        purchaseOrderItemId: orderItem.id,
        purchaseOrderReturnId: lot.returnId,
        quantity: lot.qty,
        coveredQuantity: lot.covered,
        goneQuantity: lot.gone,
        inventoryEntryId: movement && entryIdOf.get(movement)!
      }))
    });
    await writeReceivedEquipment(tx, { workspaceId: input.workspaceId, userId: input.createdByUserId }, equipment);
    await countReceived(tx, {
      workspaceId: input.workspaceId,
      items: receipts.map(({ orderItem, qty }) => ({ id: orderItem.id, quantity: qty })),
      parts: receipts.flatMap(({ orderItem, covered }) =>
        orderItem.partId === null ? [] : { id: orderItem.partId, quantity: covered }
      ),
      returns: booked.flatMap(({ lot }) => (lot.returnId === null ? [] : { id: lot.returnId, quantity: lot.covered }))
    });

    // Everything the order waited for has come. An order closed short and opened again for a
    // replacement goes back to CLOSED: what it dropped then was never delivered (#423).
    const receivedNow = new Map(receipts.map(({ orderItem, covered }) => [orderItem.id, covered]));
    const allReceived = allOrderItems.every((item) =>
      getItemOutstanding(item, replacementsByItem.get(item.id)).total.lessThanOrEqualTo(receivedNow.get(item.id) ?? 0)
    );

    if (allReceived) {
      const closedShort = allOrderItems.some((item) => !item.undeliveredQuantity.isZero());
      const last = await getLastDelivery(tx, input);
      await tx.purchaseOrder.update({
        where: { id: input.orderId },
        data: { status: closedShort ? "CLOSED" : "RECEIVED", receivedAt: last?.date ?? now }
      });
    }

    return { overDeliveries };
  }, LARGE_TRANSACTION_OPTIONS);

  // A repeat of a request that was already answered books nothing.
  if (bookedReceiptId) {
    countUse("order_received", { workspaceId: input.workspaceId, work: bookedReceiptId });
  }

  return result;
}

type CountedQuantity = { id: string; quantity: Prisma.Decimal };

/**
 * Takes a delivery off what was waited for: the items received more, their parts have less on order,
 * and the returns wait for fewer replacements. A statement for each of the three, whatever the number
 * of items (#799).
 */
async function countReceived(
  tx: Prisma.TransactionClient,
  input: { workspaceId: string; items: CountedQuantity[]; parts: CountedQuantity[]; returns: CountedQuantity[] }
) {
  const now = new Date();
  // Plain notation, so that PostgreSQL reads every digit of a very small or very large number.
  const changes = (rows: CountedQuantity[]) => Prisma.sql`(
    SELECT id, SUM(quantity) AS quantity
    FROM UNNEST(
      ${rows.map((row) => row.id)}::text[],
      ${rows.map((row) => row.quantity.toFixed())}::numeric[]
    ) AS row(id, quantity)
    GROUP BY id
  )`;

  await tx.$executeRaw`
    UPDATE "PurchaseOrderItem" item
    SET "receivedQuantity" = item."receivedQuantity" + change.quantity, "updatedAt" = ${now}
    FROM ${changes(input.items)} AS change
    WHERE item.id = change.id
  `;
  const parts = input.parts.filter(({ quantity }) => !quantity.isZero());
  if (parts.length > 0) {
    await tx.$executeRaw`
      UPDATE "Part" part
      SET "onOrderQty" = part."onOrderQty" - change.quantity, "updatedAt" = ${now}
      FROM ${changes(parts)} AS change
      WHERE part.id = change.id AND part."workspaceId" = ${input.workspaceId}
    `;
  }
  if (input.returns.length > 0) {
    await tx.$executeRaw`
      UPDATE "PurchaseOrderReturn" sent
      SET "awaitedQuantity" = sent."awaitedQuantity" - change.quantity,
          "replacedQuantity" = sent."replacedQuantity" + change.quantity
      FROM ${changes(input.returns)} AS change
      WHERE sent.id = change.id AND sent."workspaceId" = ${input.workspaceId}
    `;
  }
}

/** Writes a delivery down before it is booked (ADR 0052), and answers its id. */
async function recordReceipt(
  tx: Prisma.TransactionClient,
  input: { workspaceId: string; orderId: string; createdByUserId: string; receivedAt: Date | null; partIds: string[] }
): Promise<string> {
  const states = await readStockStates(tx, input);
  const receipt = await tx.purchaseOrderReceipt.create({
    data: {
      workspaceId: input.workspaceId,
      purchaseOrderId: input.orderId,
      createdByUserId: input.createdByUserId,
      receivedAt: input.receivedAt
    },
    select: { id: true }
  });
  await tx.purchaseOrderReceiptPart.createMany({
    data: [...states].map(([partId, state]) => ({
      workspaceId: input.workspaceId,
      receiptId: receipt.id,
      partId,
      stockBefore: storeStockState(state)
    }))
  });
  return receipt.id;
}

const NO_COST: ReturnedCost = {
  unitCost: null,
  costCurrency: null,
  unitCostPrimary: null,
  unitGrossCostPrimary: null
};

type ReceiptLot = {
  /** The return whose replacements these are; null for ordered pieces. */
  returnId: string | null;
  qty: Prisma.Decimal;
  /** How many of them were expected; the rest is an over-delivery. */
  covered: Prisma.Decimal;
  /** How many of them are no longer there (#789). */
  gone: Prisma.Decimal;
};

/**
 * What a received quantity is made of (#423): first the ordered pieces still to come, then the
 * replacements of each return, oldest first. Pieces beyond all of that join the last of them, whose
 * cost they share (#408).
 */
function splitReceipt(
  quantity: Prisma.Decimal,
  orderedOutstanding: Prisma.Decimal,
  returns: Array<{ id: string; awaitedQuantity: Prisma.Decimal }>
): Array<Omit<ReceiptLot, "gone">> {
  const lots: Array<Omit<ReceiptLot, "gone">> = [];
  let left = quantity;
  const expected = [
    { returnId: null, quantity: orderedOutstanding },
    ...returns.map((row) => ({ returnId: row.id, quantity: row.awaitedQuantity }))
  ];
  for (const { returnId, quantity: due } of expected) {
    const covered = Prisma.Decimal.min(left, due);
    if (covered.lessThanOrEqualTo(0)) continue;
    lots.push({ returnId, qty: covered, covered });
    left = left.minus(covered);
  }
  const last = lots.at(-1);
  if (!last) return [{ returnId: null, qty: quantity, covered: new Prisma.Decimal(0) }];
  last.qty = last.qty.plus(left);
  return lots;
}

/**
 * Which of a delivery's pieces are the ones no longer there (#789): the ordered ones first, then the
 * replacements, oldest first. Pieces are not told apart, so it is only a rule for what the others cost.
 */
function placeGone(gone: Prisma.Decimal, lots: Array<Omit<ReceiptLot, "gone">>): ReceiptLot[] {
  let left = gone;
  return lots.map((lot) => {
    const taken = Prisma.Decimal.min(left, lot.qty);
    left = left.minus(taken);
    return { ...lot, gone: taken };
  });
}

/**
 * Ends an ordered order after a partial delivery (the owner, 2026-12-16, #408): what was not
 * delivered leaves On order, nothing more can be received, and the order is CLOSED with what it
 * delivered. That includes replacements that never came: their returns stop waiting for them (#423).
 * An order with nothing received is cancelled instead (`cancelOrder`).
 *
 * It is received today, or on the day of its last delivery where that was given by hand (#788).
 */
export async function closeOrder(input: { workspaceId: string; orderId: string }) {
  await workspaceDb(input.workspaceId).$transaction(async (tx) => {
    const locked = await lockPurchaseOrder(tx, input.workspaceId, input.orderId);
    assertOrderReceivable(locked.status);
    if (!(await hasReceivedAnything(tx, input.orderId))) {
      throw new Error("order-nothing-received");
    }
    await lockOrderParts(tx, input.workspaceId, input.orderId);

    const items = await tx.purchaseOrderItem.findMany({
      where: { purchaseOrderId: input.orderId, partId: { not: null } },
      select: { id: true, partId: true, quantity: true, receivedQuantity: true, undeliveredQuantity: true }
    });
    const returns = await getOrderReturns(tx, input);
    const replacementsByItem = sumReplacements(returns);
    const undelivered = items
      .map((item) => ({
        partId: item.partId,
        quantity: getItemOutstanding(item, replacementsByItem.get(item.id)).total
      }))
      .filter((item) => !item.quantity.isZero());
    for (const [partId, delta] of sumQtyByPartId(undelivered)) {
      await tx.part.update({ where: { id: partId }, data: { onOrderQty: { decrement: delta } } });
    }

    // What each return gives up now is written down, so that undoing a receipt can bring it back (#737).
    for (const row of returns.filter((candidate) => candidate.replacement)) {
      await tx.purchaseOrderReturn.update({
        where: { id: row.id },
        data: { awaitedQuantity: 0, givenUpQuantity: row.awaitedQuantity }
      });
    }

    const last = await getLastDelivery(tx, input);
    await tx.purchaseOrder.update({
      where: { id: input.orderId },
      data: { status: "CLOSED", receivedAt: last?.isDateGiven ? last.date : new Date() }
    });
  });
}

/**
 * Cancels an ordered order with nothing received (the owner, 2026-12-16, #408): its whole quantity
 * leaves On order and it becomes CANCELLED, final. Once anything is received it can only be closed.
 *
 * Its shopping list items are handed back exactly as deleting the order hands them back (#490):
 * its items stop naming them, so they count as planned again, show as not ordered and can be
 * converted again. The cancelled order keeps its lines for the record.
 */
export async function cancelOrder(input: { workspaceId: string; orderId: string }) {
  await workspaceDb(input.workspaceId).$transaction(async (tx) => {
    const locked = await lockPurchaseOrder(tx, input.workspaceId, input.orderId);
    assertOrderReceivable(locked.status);
    await assertNothingReceived(tx, input.orderId);

    const items = await tx.purchaseOrderItem.findMany({
      where: { purchaseOrderId: input.orderId },
      select: { partId: true, quantity: true, sourceShoppingListItemId: true }
    });
    // The list items' locks before any part's row, in the order adding an item takes them (#458).
    const sourceListItemIds = items.map((item) => item.sourceShoppingListItemId);
    await lockShoppingListItems(tx, sourceListItemIds);
    await lockOrderParts(tx, input.workspaceId, input.orderId);

    for (const [partId, delta] of sumQtyByPartId(items)) {
      await tx.part.update({ where: { id: partId }, data: { onOrderQty: { decrement: delta } } });
    }

    await tx.purchaseOrder.update({ where: { id: input.orderId }, data: { status: "CANCELLED" } });

    if (sourceListItemIds.some((id) => id !== null)) {
      await tx.purchaseOrderItem.updateMany({
        where: { purchaseOrderId: input.orderId, sourceShoppingListItemId: { not: null } },
        data: { sourceShoppingListItemId: null }
      });
      await restorePlannedForShoppingListItems(tx, sourceListItemIds);
    }
  });
}

function assertOrderReceivable(status: string) {
  if (status === "DRAFT") {
    throw new Error("order-not-ordered");
  }
  assertOrderOpen(status);
}

/**
 * A received, closed or cancelled order is final: nothing on it changes any more (#408). Each says
 * why in its own error.
 */
export function assertOrderOpen(status: string) {
  if (status === "RECEIVED") throw new Error("order-already-received");
  if (status === "CLOSED") throw new Error("order-closed");
  if (status === "CANCELLED") throw new Error("order-cancelled");
}

export type SupplierLookupResult =
  | { ok: true; supplierSku: string; unitPrice: null }
  | { ok: false; reason: "no-provider" | "not-found" | "lookup-failed" };

export async function lookupSupplierItem(input: {
  actor: WorkspaceActor;
  partId: string;
}): Promise<SupplierLookupResult> {
  const workspaceId = input.actor.workspace.id;
  const part = await workspaceDb(workspaceId).part.findFirst({
    where: { id: input.partId, workspaceId },
    select: { catalogNumber: true }
  });

  if (!part) return { ok: false, reason: "not-found" };

  const workspace = await workspaceDb(workspaceId).workspace.findUnique({
    where: { id: workspaceId },
    select: { activeSupplierProvider: true }
  });

  if (!workspace?.activeSupplierProvider) {
    return { ok: false, reason: "no-provider" };
  }

  const { getSupplierPartSearchProvider } = await import(
    "@/server/integrations/providers"
  );

  const providerKeyMap: Record<string, string> = {
    DIGIKEY: "digikey",
    TME: "tme",
    MOUSER: "mouser"
  };

  const providerKey = providerKeyMap[workspace.activeSupplierProvider];
  if (!providerKey) return { ok: false, reason: "no-provider" };

  const provider = getSupplierPartSearchProvider(
    providerKey as "digikey" | "tme" | "mouser"
  );
  if (!provider) return { ok: false, reason: "no-provider" };

  try {
    const result = await provider.searchParts({
      workspaceId,
      query: part.catalogNumber,
      limit: 1
    });

    if (!result.ok || result.page.items.length === 0) {
      return { ok: false, reason: "not-found" };
    }

    if (providerKey === "digikey" || providerKey === "tme") {
      // The answer's prices are saved to this part's price list (#421).
      const { savePricesFromLookup } = await import("@/server/parts/supplierPrices");
      await savePricesFromLookup({
        workspaceId,
        provider: providerKey === "digikey" ? "DIGIKEY" : "TME",
        items: result.page.items,
        onlyPartId: input.partId
      });
    }

    if (providerKey === "digikey") {
      // So is its lifecycle status, when the part has none (#630).
      const { fillLifecycleStatusFromDigiKey } = await import("@/server/parts/digikeyLifecycleFill");
      await fillLifecycleStatusFromDigiKey(input.actor, {
        items: result.page.items,
        onlyPartId: input.partId
      });
    }

    return { ok: true, supplierSku: result.page.items[0].catalogNumber, unitPrice: null };
  } catch {
    return { ok: false, reason: "lookup-failed" };
  }
}

// --- Internal helpers ---

/** The rate of a row whose order has none either. */
export const NO_TAX = new Prisma.Decimal(0);

function formatOptionalUnit(amount: Prisma.Decimal | null): string | null {
  return amount ? formatUnitDecimal(amount) : null;
}

/**
 * Prices the lines a shopping list puts on a draft order (#712): each at its proposed net unit price,
 * marked as an estimate to be checked. A line without a proposal has no price and no mark.
 */
export function estimatedItemFigures(
  order: { taxRate: Prisma.Decimal | null },
  unitPrice: Prisma.Decimal | null,
  quantity: Prisma.Decimal,
  primaryRate: Prisma.Decimal | null
): LineFigures & { priceEstimated: boolean } {
  return {
    ...lineFigures({ basis: "net", unit: unitPrice, lineTotal: null }, quantity, order.taxRate ?? NO_TAX, primaryRate),
    priceEstimated: unitPrice !== null
  };
}

/**
 * Today's rate from a draft order's currency into the primary one, or null when none can be had: the
 * order is then priced in its own currency only, until it is marked as ordered. Never called inside
 * a transaction.
 */
export async function resolveDraftOrderRate(workspaceId: string, currency: string | null): Promise<Prisma.Decimal | null> {
  const primaryCurrency = await getWorkspacePrimaryCurrency(workspaceId);
  return resolvePrimaryRate(workspaceId, currency, primaryCurrency, calendarDay(new Date()), true);
}

export async function recomputeOrderTotalsFromItems(
  tx: Prisma.TransactionClient,
  orderId: string
): Promise<void> {
  const order = await tx.purchaseOrder.findUniqueOrThrow({
    where: { id: orderId },
    select: { currency: true }
  });

  const [items, additionalCostRows] = await Promise.all([
    tx.purchaseOrderItem.findMany({
      where: { purchaseOrderId: orderId },
      select: {
        currency: true,
        lineNetValue: true,
        lineGrossValue: true,
        lineNetValuePrimary: true,
        lineGrossValuePrimary: true
      }
    }),
    tx.purchaseOrderAdditionalCost.findMany({
      where: { purchaseOrderId: orderId },
      select: { amount: true, grossAmount: true, amountPrimary: true, grossAmountPrimary: true }
    })
  ]);

  const eligible = items.filter(
    (item) => (item.currency ?? order.currency) === order.currency
  );
  const pricedItems = eligible
    .filter((item) => item.lineNetValue !== null)
    .map((item) => ({
      net: item.lineNetValue!,
      gross: item.lineGrossValue!,
      netPrimary: item.lineNetValuePrimary,
      grossPrimary: item.lineGrossValuePrimary
    }));

  // Additional costs are stored in the order's currency (#714) and priced the same way as
  // items (net amount + tax cascade, computed and frozen at write time), so they're
  // folded into totals as regular priced lines.
  const costLines = additionalCostRows.map((cost) => ({
    net: cost.amount,
    gross: cost.grossAmount ?? cost.amount,
    netPrimary: cost.amountPrimary,
    grossPrimary: cost.grossAmountPrimary
  }));

  const lines = [...pricedItems, ...costLines];

  let totalNetValue: Prisma.Decimal | null = null;
  let totalGrossValue: Prisma.Decimal | null = null;
  let totalNetValuePrimary: Prisma.Decimal | null = null;
  let totalGrossValuePrimary: Prisma.Decimal | null = null;

  if (lines.length > 0) {
    totalNetValue = lines.reduce((acc, line) => acc.plus(line.net), new Prisma.Decimal(0)).toDecimalPlaces(2);
    totalGrossValue = lines.reduce((acc, line) => acc.plus(line.gross), new Prisma.Decimal(0)).toDecimalPlaces(2);

    const withPrimary = lines.filter((line) => line.netPrimary !== null);
    if (withPrimary.length === lines.length) {
      totalNetValuePrimary = withPrimary.reduce((acc, line) => acc.plus(line.netPrimary!), new Prisma.Decimal(0)).toDecimalPlaces(2);
      totalGrossValuePrimary = withPrimary.reduce((acc, line) => acc.plus(line.grossPrimary!), new Prisma.Decimal(0)).toDecimalPlaces(2);
    }
  }

  await tx.purchaseOrder.update({
    where: { id: orderId },
    data: { totalNetValue, totalGrossValue, totalNetValuePrimary, totalGrossValuePrimary }
  });
}

/**
 * Works out again what the order's new tax rate changes: the figures of every line and additional cost
 * that takes its rate from the order, then the order's totals (#374). Rows with a rate of their own are
 * untouched. The net amounts stay and the gross ones follow, except on a gross order: there a price
 * typed gross stays, with its line total, and so does the gross amount of an additional cost, and the
 * net ones follow (#746). A primary figure is only written where the row already has one; without a
 * rate for the day, the one that follows is worked out from its stored twin (#501).
 */
async function applyOrderTaxRate(
  tx: Prisma.TransactionClient,
  orderId: string,
  before: { taxRate: Prisma.Decimal | null; priceEntryMode: string | null },
  orderTaxRate: Prisma.Decimal,
  primaryRate: Prisma.Decimal | null
): Promise<void> {
  const items = await tx.purchaseOrderItem.findMany({
    where: { purchaseOrderId: orderId, taxRate: null, lineNetValue: { not: null } },
    select: {
      id: true,
      unitPrice: true,
      unitGrossPrice: true,
      lineNetValue: true,
      lineGrossValue: true,
      lineNetValuePrimary: true,
      lineGrossValuePrimary: true
    }
  });
  for (const item of items) {
    await tx.purchaseOrderItem.update({
      where: { id: item.id },
      data: retaxedItem(item, before, orderTaxRate, primaryRate)
    });
  }

  const costs = await tx.purchaseOrderAdditionalCost.findMany({
    where: { purchaseOrderId: orderId, taxRate: null },
    select: {
      id: true,
      amount: true,
      grossAmount: true,
      amountPrimary: true,
      grossAmountPrimary: true,
      enteredCurrency: true,
      enteredAmount: true,
      enteredGrossAmount: true
    }
  });
  for (const cost of costs) {
    await tx.purchaseOrderAdditionalCost.update({
      where: { id: cost.id },
      data: retaxedCost(cost, before, orderTaxRate, primaryRate)
    });
  }

  await recomputeOrderTotalsFromItems(tx, orderId);
}

/** A priced item without a tax rate of its own, at the order's new one (`applyOrderTaxRate`). */
export function retaxedItem(
  item: Pick<
    PurchaseOrderItemRow,
    "unitPrice" | "unitGrossPrice" | "lineNetValue" | "lineGrossValue" | "lineNetValuePrimary" | "lineGrossValuePrimary"
  >,
  before: { taxRate: Prisma.Decimal | null; priceEntryMode: string | null },
  orderTaxRate: Prisma.Decimal,
  primaryRate: Prisma.Decimal | null
) {
  const typedGross =
    isGrossOrder(before) && item.lineGrossValue ? typedGrossUnitPrice(item, before.taxRate ?? NO_TAX) : null;
  const amounts = retaxedAmounts(
    typedGross ? "gross" : "net",
    {
      net: item.lineNetValue!,
      gross: item.lineGrossValue,
      netPrimary: item.lineNetValuePrimary,
      grossPrimary: item.lineGrossValuePrimary
    },
    orderTaxRate,
    primaryRate
  );
  return {
    ...(typedGross
      ? { unitPrice: typedGross.div(taxFactor(orderTaxRate)).toDecimalPlaces(UNIT_AMOUNT_DECIMALS) }
      : { unitGrossPrice: null }),
    lineNetValue: amounts.net,
    lineGrossValue: amounts.gross,
    lineNetValuePrimary: amounts.netPrimary,
    lineGrossValuePrimary: amounts.grossPrimary
  };
}

type StoredCostAmounts = Pick<
  PurchaseOrderCostRow,
  | "amount"
  | "grossAmount"
  | "amountPrimary"
  | "grossAmountPrimary"
  | "enteredCurrency"
  | "enteredAmount"
  | "enteredGrossAmount"
>;

/** A cost without a tax rate of its own, at the order's new one (`applyOrderTaxRate`). */
export function retaxedCost(
  cost: StoredCostAmounts,
  before: { priceEntryMode: string | null },
  orderTaxRate: Prisma.Decimal,
  primaryRate: Prisma.Decimal | null
) {
  const kept = isGrossOrder(before) && cost.grossAmount ? "gross" : "net";
  const amounts = retaxedAmounts(
    kept,
    {
      net: cost.amount,
      gross: cost.grossAmount,
      netPrimary: cost.amountPrimary,
      grossPrimary: cost.grossAmountPrimary
    },
    orderTaxRate,
    // A cost in another currency has a rate of its own, not the order's (#714).
    cost.enteredCurrency ? null : primaryRate
  );
  const entered = cost.enteredAmount
    ? retaxedAmounts(
        kept,
        { net: cost.enteredAmount, gross: cost.enteredGrossAmount, netPrimary: null, grossPrimary: null },
        orderTaxRate,
        null
      )
    : null;
  return {
    amount: amounts.net,
    grossAmount: amounts.gross,
    amountPrimary: amounts.netPrimary,
    grossAmountPrimary: amounts.grossPrimary,
    ...(entered ? { enteredAmount: entered.net, enteredGrossAmount: entered.gross } : {})
  };
}

async function applyRateToAllItems(
  tx: Prisma.TransactionClient,
  orderId: string,
  rate: Prisma.Decimal | null
): Promise<void> {
  const items = await tx.purchaseOrderItem.findMany({
    where: { purchaseOrderId: orderId },
    select: { id: true, lineNetValue: true, lineGrossValue: true }
  });

  for (const item of items) {
    await tx.purchaseOrderItem.update({
      where: { id: item.id },
      data: itemAtRate(item, rate)
    });
  }

  const additionalCosts = await tx.purchaseOrderAdditionalCost.findMany({
    where: { purchaseOrderId: orderId },
    select: {
      id: true,
      amount: true,
      grossAmount: true,
      amountPrimary: true,
      grossAmountPrimary: true,
      enteredCurrency: true,
      enteredAmount: true,
      enteredGrossAmount: true
    }
  });

  for (const cost of additionalCosts) {
    const converted = costAtRate(cost, rate);
    if (converted) await tx.purchaseOrderAdditionalCost.update({ where: { id: cost.id }, data: converted });
  }

  await recomputeOrderTotalsFromItems(tx, orderId);
}

/** An item's figures in the primary currency at the order's rate. */
export function itemAtRate(
  item: Pick<PurchaseOrderItemRow, "lineNetValue" | "lineGrossValue">,
  rate: Prisma.Decimal | null
) {
  return {
    lineNetValuePrimary: rate && item.lineNetValue ? item.lineNetValue.mul(rate).toDecimalPlaces(2) : null,
    lineGrossValuePrimary: rate && item.lineGrossValue ? item.lineGrossValue.mul(rate).toDecimalPlaces(2) : null
  };
}

/** What the order's rate changes of a cost; null when it changes nothing. */
export function costAtRate(cost: StoredCostAmounts, rate: Prisma.Decimal | null) {
  if (cost.enteredCurrency) {
    // Its primary figures stay at its own rate; what it is in the order's currency follows them (#714).
    if (!rate || !cost.amountPrimary) return null;
    return {
      amount: cost.amountPrimary.div(rate).toDecimalPlaces(2),
      grossAmount: (cost.grossAmountPrimary ?? cost.amountPrimary).div(rate).toDecimalPlaces(2)
    };
  }
  return {
    amountPrimary: rate ? cost.amount.mul(rate).toDecimalPlaces(2) : null,
    grossAmountPrimary: rate && cost.grossAmount ? cost.grossAmount.mul(rate).toDecimalPlaces(2) : null
  };
}

/**
 * The rate converting the order's currency into the primary one on `day` (see `orderRateDay`): the
 * workspace's manual rate, else the provider's (#411). Never
 * called inside a transaction. Lenient callers get null instead of `exchange-rate-unavailable`.
 */
export async function resolvePrimaryRate(
  workspaceId: string,
  orderCurrency: string | null,
  primaryCurrency: string,
  day: string,
  lenient: boolean
): Promise<Prisma.Decimal | null> {
  if (!orderCurrency || orderCurrency === primaryCurrency) return new Prisma.Decimal(1);
  if (lenient) return (await resolveExchangeRate(workspaceId, orderCurrency, primaryCurrency, day))?.rate ?? null;
  return (await resolveExchangeRateOrThrow(workspaceId, orderCurrency, primaryCurrency, day)).rate;
}

/**
 * The calendar day whose rate prices an order's figures (#501). An ordered order has one: the day
 * it was ordered on as the user who marked it saw it (`rateDay`), or, for an order ordered before
 * that was kept, its order day in UTC. A draft is priced at today's rate (UTC) as an estimate; marking
 * it as ordered prices it again at its order day.
 */
function orderRateDay(order: { orderedAt: Date | null; rateDay?: Date | null }): string {
  if (order.rateDay) return order.rateDay.toISOString().slice(0, 10);
  return calendarDay(order.orderedAt ?? new Date());
}

/** The rate an item is priced at in the primary currency, and what it was looked up for (#597). */
export type OrderRate = {
  /** Null only for a draft, when none can be had (#787). */
  rate: Prisma.Decimal | null;
  currency: string | null;
  /** The order's rate day; null for an order in the primary currency, which needs no rate. */
  day: string | null;
};

/**
 * The order's rate for one of its items. A draft does without one (#787): its figures in the primary
 * currency stay empty until it is marked as ordered, which works them all out at its order day. Never
 * called inside a transaction (`resolvePrimaryRate`).
 */
export async function resolveOrderRate(
  workspaceId: string,
  order: { status: string; currency: string | null; orderedAt: Date | null; rateDay: Date | null }
): Promise<OrderRate> {
  const primaryCurrency = await getWorkspacePrimaryCurrency(workspaceId);
  const day = orderRateDay(order);
  return {
    rate: await resolvePrimaryRate(workspaceId, order.currency, primaryCurrency, day, order.status === "DRAFT"),
    currency: order.currency,
    day: order.currency && order.currency !== primaryCurrency ? day : null
  };
}

/** Figures without a rate are for a draft only: marked as ordered meanwhile, the order needs its rate. */
export function assertRateNotMissing(locked: { status: string }, rate: Prisma.Decimal | null) {
  if (!rate && locked.status !== "DRAFT") throw new Error(CONCURRENT_CHANGE_TRY_AGAIN);
}

/**
 * An item's figures, worked out under the order's lock from the order as it is now (#597): the
 * item's own tax rate, else the order's current one, else 0. The rate was looked up before the lock;
 * when the order's rate day moved meanwhile (it was marked as ordered, reverted or re-dated), it no
 * longer applies and the caller is asked to try again. An item without a price has no figures.
 */
export function priceItemLine(
  locked: {
    status: string;
    currency: string | null;
    taxRate: Prisma.Decimal | null;
    orderedAt: Date | null;
    rateDay: Date | null;
  },
  orderRate: OrderRate | null,
  prices: ItemPrices,
  quantity: Prisma.Decimal,
  taxRate: Prisma.Decimal | null
): LineFigures {
  if (!orderRate) return UNPRICED_LINE;
  if (locked.currency !== orderRate.currency || (orderRate.day !== null && orderRateDay(locked) !== orderRate.day)) {
    throw new Error(CONCURRENT_CHANGE_TRY_AGAIN);
  }
  assertRateNotMissing(locked, orderRate.rate);
  return lineFigures(prices, quantity, taxRate ?? locked.taxRate ?? NO_TAX, orderRate.rate);
}

/** The rates an additional cost is priced at, looked up before the transaction. */
export type CostRates = {
  /** The rate into the primary currency, when it is the cost's own and not the order's. */
  own: ResolvedExchangeRate | null;
} & (
  | {
      enteredCurrency: null;
      /** From the order's currency into the primary one; null on a draft when none can be had (#787). */
      toPrimary: Prisma.Decimal | null;
    }
  | {
      /** The currency it was entered in, when that is not the order's (#714). */
      enteredCurrency: string;
      /** From its own currency into the primary one. */
      toPrimary: Prisma.Decimal;
      /** From the order's currency into the primary one. */
      orderRate: Prisma.Decimal;
    }
);

/**
 * A cost in the order's currency is priced at the order's rate, as its items are. One in another
 * currency, or one added after a receipt (`needsOwnRate`), gets the rate of the day it is entered on,
 * or of the day given for it (#788), and keeps it (#714). One in another currency needs the order's rate on a draft too: without it, what
 * it is in the order's currency is not known. Never called inside a transaction (`resolvePrimaryRate`).
 */
export async function resolveCostRates(
  workspaceId: string,
  order: { status: string; currency: string | null; orderedAt: Date | null; rateDay: Date | null },
  cost: {
    currency: string | null;
    day: string;
    needsOwnRate: boolean;
    known?: {
      enteredCurrency: string | null;
      exchangeRate: Prisma.Decimal | null;
      exchangeRateSource: ResolvedExchangeRate["source"] | null;
      exchangeRateDate: Date | null;
    };
  }
): Promise<CostRates> {
  const primaryCurrency = await getWorkspacePrimaryCurrency(workspaceId);
  const orderCurrency = order.currency ?? primaryCurrency;
  const enteredCurrency = cost.currency && cost.currency !== orderCurrency ? cost.currency : null;
  const one = new Prisma.Decimal(1);
  if (!enteredCurrency && !cost.needsOwnRate) {
    return { enteredCurrency: null, toPrimary: (await resolveOrderRate(workspaceId, order)).rate, own: null };
  }

  const costCurrency = enteredCurrency ?? orderCurrency;
  const { known } = cost;
  let own: ResolvedExchangeRate | null = null;
  if (costCurrency !== primaryCurrency) {
    own =
      known?.enteredCurrency === enteredCurrency && known.exchangeRate && known.exchangeRateSource && known.exchangeRateDate
        ? {
            rate: known.exchangeRate,
            source: known.exchangeRateSource,
            date: known.exchangeRateDate.toISOString().slice(0, 10)
          }
        : await resolveExchangeRateOrThrow(workspaceId, costCurrency, primaryCurrency, cost.day);
  }
  const toPrimary = own?.rate ?? one;
  if (!enteredCurrency) return { enteredCurrency: null, toPrimary, own };
  const orderRate =
    orderCurrency === primaryCurrency
      ? one
      : (await resolveExchangeRateOrThrow(workspaceId, orderCurrency, primaryCurrency, orderRateDay(order))).rate;
  return { enteredCurrency, toPrimary, own, orderRate };
}

/** An amount as it is given, net or gross. */
export type AmountGiven = { basis: "net" | "gross"; amount: Prisma.Decimal };

/** What is stored for an additional cost: it is priced as a line of one piece. */
export function additionalCostFigures(
  given: AmountGiven,
  taxRate: Prisma.Decimal,
  rates: CostRates
) {
  const { own } = rates;
  const figures = amountFigures(given.basis, given.amount, taxRate, rates.toPrimary);
  const primary = { amountPrimary: figures.netPrimary, grossAmountPrimary: figures.grossPrimary };
  const ownRate = {
    exchangeRate: own?.rate ?? null,
    exchangeRateSource: own?.source ?? null,
    exchangeRateDate: own ? dayToDate(own.date) : null
  };
  if (rates.enteredCurrency === null) {
    return {
      amount: figures.net,
      grossAmount: figures.gross,
      ...primary,
      ...ownRate,
      enteredCurrency: null,
      enteredAmount: null,
      enteredGrossAmount: null
    };
  }
  const { enteredCurrency, toPrimary, orderRate } = rates;
  const toOrder = (amount: Prisma.Decimal) => amount.mul(toPrimary).div(orderRate).toDecimalPlaces(2);
  return {
    amount: toOrder(figures.net),
    grossAmount: toOrder(figures.gross),
    ...primary,
    ...ownRate,
    enteredCurrency,
    enteredAmount: figures.net,
    enteredGrossAmount: figures.gross
  };
}

export async function getWorkspacePrimaryCurrency(workspaceId: string): Promise<string> {
  const ws = await workspaceDb(workspaceId).workspace.findUniqueOrThrow({
    where: { id: workspaceId },
    select: { primaryCurrency: true }
  });
  return ws.primaryCurrency;
}

async function assertOrderBelongsToWorkspace(workspaceId: string, orderId: string) {
  const order = await workspaceDb(workspaceId).purchaseOrder.findFirst({
    where: { id: orderId, workspaceId },
    select: { id: true, status: true, supplierId: true, orderNumber: true, currency: true, taxRate: true, priceEntryMode: true, orderedAt: true, rateDay: true }
  });
  if (!order) throw new Error("purchase-order-not-found");
  return order;
}

/**
 * Locks the order's row until the transaction ends and returns its current state. Every status
 * transition and every receive takes this lock first and decides from what it returns, never from
 * a read made before the transaction, so overlapping requests on one order run one after the other
 * and each sees what the previous one did (#370).
 */
export async function lockPurchaseOrder(tx: Prisma.TransactionClient, workspaceId: string, orderId: string) {
  const locked = await tx.$queryRaw<Array<{ id: string }>>`
    SELECT id
    FROM "PurchaseOrder"
    WHERE id = ${orderId}
      AND "workspaceId" = ${workspaceId}
    FOR UPDATE
  `;
  if (locked.length === 0) throw new Error("purchase-order-not-found");

  return tx.purchaseOrder.findUniqueOrThrow({
    where: { id: orderId },
    select: {
      status: true,
      supplierId: true,
      orderNumber: true,
      supplierOrderNumber: true,
      currency: true,
      taxRate: true,
      priceEntryMode: true,
      orderedAt: true,
      rateDay: true,
      receivedAt: true
    }
  });
}

/** Whether the order's prices are entered gross; an order without a mode is net. */
function isGrossOrder(order: { priceEntryMode: string | null }): boolean {
  return order.priceEntryMode === "gross";
}

/**
 * Locks every part an order's change can touch — its items' parts and those of the shopping list
 * items they were made from — in one statement, in id order, after the order's lock (#463). Two
 * requests on two orders that hold the same parts in a different item order then wait for each
 * other instead of deadlocking.
 */
export async function lockOrderParts(tx: Prisma.TransactionClient, workspaceId: string, orderId: string) {
  const rows = await tx.$queryRaw<Array<{ partId: string }>>`
    SELECT i."partId" AS "partId"
    FROM "PurchaseOrderItem" i
    WHERE i."purchaseOrderId" = ${orderId} AND i."partId" IS NOT NULL
    UNION
    SELECT s."partId"
    FROM "PurchaseOrderItem" i
    JOIN "ShoppingListItem" s ON s.id = i."sourceShoppingListItemId"
    WHERE i."purchaseOrderId" = ${orderId}
  `;
  await lockPartsInIdOrder(tx, workspaceId, rows.map((row) => row.partId));
}

/**
 * Whether anything on the order has been received. Read under the order's lock
 * (`lockPurchaseOrder`), which every receive also takes, so the answer cannot change before the
 * transaction ends (#370).
 */
async function hasReceivedAnything(tx: Pick<Prisma.TransactionClient, "purchaseOrderItem">, orderId: string): Promise<boolean> {
  const received = await tx.purchaseOrderItem.findFirst({
    where: { purchaseOrderId: orderId, receivedQuantity: { gt: 0 } },
    select: { id: true }
  });
  return received !== null;
}

/**
 * Once anything on an order is received, its items, prices and order details are fixed: only the
 * notes and the supplier's order number can change (and the order can be closed). Reverting it to draft, deleting it and adding,
 * changing or removing items are refused, so On order, Planned and the additional costs spread over
 * the received items always agree with what was received (the owner, 2026-12-16, #407).
 */
async function assertNothingReceived(tx: Prisma.TransactionClient, orderId: string) {
  if (await hasReceivedAnything(tx, orderId)) {
    throw new Error("order-locked-after-receipt");
  }
}

/**
 * A shopping list item counts towards its part's planned quantity only while no purchase order
 * item was made from it; from then on the order item counts instead, with its own quantity (#407).
 * When an order item made from it goes away (removed, or its order deleted), this puts the list
 * item's quantity back into planned, if the list item still exists and nothing else was made from it.
 */
async function restorePlannedForShoppingListItems(
  tx: Prisma.TransactionClient,
  shoppingListItemIds: Array<string | null>
) {
  for (const [partId, delta] of await getPlannedAgain(tx, shoppingListItemIds)) {
    await tx.part.update({ where: { id: partId }, data: { plannedQty: { increment: delta } } });
  }
}

/** How much of each part these list items count as planned again: those that no order item is made from. */
export async function getPlannedAgain(
  tx: Prisma.TransactionClient,
  shoppingListItemIds: Array<string | null>
): Promise<Map<string, Prisma.Decimal>> {
  const ids = [...new Set(shoppingListItemIds.filter((id): id is string => id !== null))];
  if (ids.length === 0) return new Map();

  // Read under the list items' locks, as adding an order item made from one does (#458): of two
  // overlapping removals the later one sees the earlier's and restores the quantity once.
  await lockShoppingListItems(tx, ids);
  const unconverted = await tx.shoppingListItem.findMany({
    where: { id: { in: ids }, purchaseOrderItems: { none: {} } },
    select: { partId: true, quantity: true }
  });
  return sumQtyByPartId(unconverted);
}

async function assertItemBelongsToOrder(workspaceId: string, orderId: string, itemId: string) {
  const item = await workspaceDb(workspaceId).purchaseOrderItem.findFirst({
    where: { id: itemId, purchaseOrderId: orderId },
    select: { id: true, partId: true, isEquipment: true, part: { select: { divisible: true } } }
  });
  if (!item) throw new Error("purchase-order-item-not-found");
  return item;
}

/**
 * Only a divisible part is ordered in fractions (#461, the owner's Q12): a fraction of a part that is
 * not is `fractional-quantity-not-allowed`. A free-text item (no part) takes any quantity.
 */
export function assertQuantityFitsPart(quantity: Prisma.Decimal, part: { divisible: boolean } | null) {
  if (part && !part.divisible && !quantity.isInteger()) {
    throw new Error("fractional-quantity-not-allowed");
  }
}

export async function assertSupplierBelongsToWorkspace(workspaceId: string, supplierId: string) {
  const org = await workspaceDb(workspaceId).organization.findFirst({
    where: { id: supplierId, workspaceId },
    select: { id: true }
  });
  if (!org) throw new Error("supplier-not-found");
}

export async function assertPartBelongsToWorkspace(workspaceId: string, partId: string) {
  const part = await workspaceDb(workspaceId).part.findFirst({
    where: { id: partId, workspaceId },
    select: { id: true, divisible: true }
  });
  if (!part) throw new Error("part-not-found");
  return part;
}

async function getAdditionalCostOfOrder(
  db: Pick<Prisma.TransactionClient, "purchaseOrderAdditionalCost">,
  orderId: string,
  costId: string
) {
  const cost = await db.purchaseOrderAdditionalCost.findFirst({ where: { id: costId, purchaseOrderId: orderId } });
  if (!cost) throw new Error("additional-cost-not-found");
  return cost;
}

/**
 * Takes the order's lock for a change of the additional costs that its receipts spread, and judges the
 * order as it is now (#491): adding, changing and deleting one run before or after a receive, a
 * transition or an item change of the same order, never alongside one. Refused as
 * `additional-costs-locked-after-receive` once anything is received, or with `received` instead;
 * `additional-cost-not-found` when the cost was deleted meanwhile (#498); `concurrent-change-try-again`
 * when the order's currency, tax rate or rate day changed after the amounts were priced, outside the
 * transaction.
 */
async function lockAdditionalCostsForChange(
  tx: Prisma.TransactionClient,
  workspaceId: string,
  orderId: string,
  pricedFor: OrderPricedFor | null,
  options: { costId?: string; received?: string } = {}
) {
  const locked = await lockPurchaseOrder(tx, workspaceId, orderId);
  // Received first: a receive that ran meanwhile answers as a receive made before this call does.
  if (await hasReceivedAnything(tx, orderId)) {
    throw new Error(options.received ?? "additional-costs-locked-after-receive");
  }
  assertOrderOpen(locked.status);
  if (options.costId) await getAdditionalCostOfOrder(tx, orderId, options.costId);
  if (pricedFor) assertPricedForOrder(locked, pricedFor);
  return locked;
}

type OrderPricedFor = {
  currency: string | null;
  orderedAt: Date | null;
  rateDay: Date | null;
  taxRate: Prisma.Decimal | null;
};

/** The amounts were priced before the lock; what they were priced for has to be what the order is now. */
export function assertPricedForOrder(locked: OrderPricedFor, pricedFor: OrderPricedFor) {
  if (
    locked.currency !== pricedFor.currency ||
    (locked.taxRate?.toString() ?? null) !== (pricedFor.taxRate?.toString() ?? null) ||
    orderRateDay(locked) !== orderRateDay(pricedFor)
  ) {
    throw new Error(CONCURRENT_CHANGE_TRY_AGAIN);
  }
}

/** A quick refusal without a lock; `lockAdditionalCostsForChange` repeats it under the order's lock. */
async function assertAdditionalCostsEditable(workspaceId: string, orderId: string, status: string) {
  const receivedItem = await workspaceDb(workspaceId).purchaseOrderItem.findFirst({
    where: { purchaseOrderId: orderId, receivedQuantity: { gt: 0 } },
    select: { id: true }
  });
  if (receivedItem) throw new Error("additional-costs-locked-after-receive");
  assertOrderOpen(status);
}

export function parseQuantity(rawValue: string) {
  const normalized = rawValue.trim();
  if (!normalized) throw new Error("missing-required-fields");

  const quantity = parseDecimalInput(normalized, "invalid-quantity");

  if (quantity.lessThanOrEqualTo(0)) throw new Error("invalid-quantity");
  return quantity;
}

/** How many of a received quantity are no longer there (#789): from none to all of them. */
function parseGoneQuantity(rawValue: string | null | undefined, received: Prisma.Decimal, part: { divisible: boolean } | null) {
  if (!rawValue?.trim()) return new Prisma.Decimal(0);
  const gone = parseDecimalInput(rawValue.trim(), "invalid-gone-quantity");
  if (gone.lessThan(0) || gone.greaterThan(received)) throw new Error("invalid-gone-quantity");
  if (part && !part.divisible && !gone.isInteger()) throw new Error("fractional-quantity-not-allowed");
  return gone;
}

/** What a new item is given, read and checked, for a part of the workspace, equipment or a free-text item. */
function parseNewItem(
  input: { description?: string | null; isEquipment: boolean; quantity: string; taxRate?: string | null } & SentPrices,
  part: { divisible: boolean } | null
) {
  const description = normalizeOptionalText(input.description);
  if (!part && !description) throw new Error("missing-required-fields");

  const quantity = parseQuantity(input.quantity);
  assertQuantityFitsPart(quantity, part);
  if (input.isEquipment) assertEquipmentQuantity(quantity);
  const prices = parseItemPrices(input);
  assertPricesAgree(quantity, prices);
  return { description, quantity, prices, taxRate: input.taxRate ? parseTaxRate(input.taxRate) : null };
}

function parseUnitPrice(rawValue: string) {
  const normalized = rawValue.trim();
  if (!normalized) return null;

  const price = parseDecimalInput(normalized, "invalid-unit-price");

  if (price.lessThan(0)) throw new Error("invalid-unit-price");
  // Unit prices keep 4 decimals (#414); a price worked out from a line total is rounded here.
  return price.toDecimalPlaces(UNIT_AMOUNT_DECIMALS);
}

/**
 * The prices sent for an item: the gross ones when either is there, else the net ones. The line
 * total is read before the unit price, which the API may have derived from it (#456).
 */
export function parseItemPrices(input: SentPrices): ItemPrices {
  const basis = input.unitGrossPrice || input.lineGrossTotal ? "gross" : "net";
  const [unit, total] =
    basis === "gross" ? [input.unitGrossPrice, input.lineGrossTotal] : [input.unitPrice, input.lineNetTotal];
  const lineTotal = total ? parseLineTotal(total) : null;
  return { basis, unit: unit ? parseUnitPrice(unit) : null, lineTotal };
}

/** Whether the prices give the item one: a net line total alone does not (`lineFigures`). */
export function isPriced(prices: ItemPrices): boolean {
  return prices.unit !== null || (prices.basis === "gross" && prices.lineTotal !== null);
}

function parseLineTotal(rawValue: string): Prisma.Decimal {
  const normalized = rawValue.trim();
  if (!normalized) throw new Error("invalid-line-total");

  const value = parseDecimalInput(normalized, "invalid-line-total");

  if (value.lessThan(0)) throw new Error("invalid-line-total");
  return value.toDecimalPlaces(2);
}

export function parseAdditionalCostAmount(input: { amount?: string | null; grossAmount?: string | null }): AmountGiven {
  const normalized = (input.grossAmount || input.amount || "").trim();
  if (!normalized) throw new Error("invalid-additional-cost-amount");

  // Rounded to the cents it is stored with first, so an amount stored as zero is refused (#456).
  const value = parseDecimalInput(normalized, "invalid-additional-cost-amount", 2);

  if (value.lessThanOrEqualTo(0)) throw new Error("invalid-additional-cost-amount");
  return { basis: input.grossAmount ? "gross" : "net", amount: value };
}

/**
 * A currency code where one is given (#502): three capital letters, as ISO 4217 writes them. Empty
 * or left out is no currency (the order is in the primary currency).
 */
export function parseCurrency(rawValue: string | null | undefined): string | null {
  if (rawValue === null || rawValue === undefined || rawValue === "") return null;
  if (!/^[A-Z]{3}$/.test(rawValue)) throw new Error("invalid-currency");
  return rawValue;
}

/** An item is priced in its order's currency (#502): another currency is refused. */
function assertItemCurrency(rawValue: string | null | undefined, orderCurrency: string | null) {
  const currency = parseCurrency(rawValue);
  if (currency !== null && currency !== orderCurrency) throw new Error("invalid-item-currency");
}

/**
 * A unit price and a line total sent together must agree within rounding (#492): the line total is
 * the quantity times the unit price to the cent, or the unit price is the line total over the
 * quantity to four decimals. Allowed: half a cent on the total plus a ten-thousandth per unit, which
 * covers both readings. Otherwise neither wins.
 */
export function assertPricesAgree(quantity: Prisma.Decimal, { unit, lineTotal }: ItemPrices) {
  if (!unit || !lineTotal) return;
  const tolerance = new Prisma.Decimal("0.005").plus(quantity.mul("0.0001"));
  if (quantity.mul(unit).minus(lineTotal).abs().greaterThan(tolerance)) {
    throw new Error("invalid-unit-price-line-total");
  }
}

/**
 * An ordered order always has an order date, and it is not in the future (#494). An earlier day is
 * fine: orders are often recorded after they were placed. "Not in the future" allows for the
 * caller's time zone: up to 14 hours ahead of now (UTC+14), so today's date anywhere is accepted.
 */
export function assertOrderDate(orderedAt: Date | null): Date {
  if (orderedAt === null) throw new Error("order-date-required");
  if (Number.isNaN(orderedAt.getTime())) throw new Error("invalid-date");
  if (orderedAt.getTime() > Date.now() + 14 * 60 * 60 * 1000) throw new Error("invalid-order-date-in-future");
  return orderedAt;
}

/** A delivery does not come before its order was placed (#788): neither by the day nor by the moment. */
export function assertNotBeforeOrder(order: { orderedAt: Date | null; rateDay: Date | null }, receivedAt: Date, day: string) {
  if (order.orderedAt && receivedAt < order.orderedAt && day < orderRateDay(order)) {
    throw new Error("invalid-received-date-before-order");
  }
}

/**
 * The day whose rate converts an additional cost with a rate of its own (#788). Not in the future; a day
 * that is today somewhere is accepted, as for an order date.
 */
export function parseRateDate(rateDate: string | null | undefined): string | null {
  if (!rateDate) return null;
  assertDay(rateDate);
  if (rateDate > calendarDay(new Date(Date.now() + 14 * 60 * 60 * 1000))) throw new Error("invalid-rate-date-in-future");
  return rateDate;
}

export function parseTaxRate(rawValue: string) {
  const normalized = rawValue.trim();
  if (!normalized) return null;

  const rate = parseDecimalInput(normalized, "invalid-tax-rate");

  if (rate.lessThan(0) || rate.greaterThanOrEqualTo(100)) throw new Error("invalid-tax-rate");
  return rate;
}

export function normalizeOptionalText(value?: string | null) {
  const normalized = value?.trim();
  return normalized ? normalized : null;
}

function sumQtyByPartId(
  items: Array<{ partId: string | null; quantity: Prisma.Decimal }>
): Map<string, Prisma.Decimal> {
  const result = new Map<string, Prisma.Decimal>();
  for (const item of items) {
    if (!item.partId) continue;
    result.set(
      item.partId,
      (result.get(item.partId) ?? new Prisma.Decimal(0)).plus(item.quantity)
    );
  }
  return result;
}

export type PartPurchaseOrderHistoryItem = {
  orderId: string;
  orderNumber: string | null;
  supplierName: string;
  status: PurchaseOrderStatusValue;
  orderedAt: string | null;
  quantity: string;
  unitPriceNet: string | null;
  unitPriceGross: string | null;
  currency: string | null;
  unitPriceNetPrimary: string | null;
  unitPriceGrossPrimary: string | null;
};

export async function getPartPurchaseOrderHistory(input: {
  workspaceId: string;
  partId: string;
}): Promise<PartPurchaseOrderHistoryItem[]> {
  const items = await workspaceDb(input.workspaceId).purchaseOrderItem.findMany({
    where: {
      partId: input.partId,
      purchaseOrder: { workspaceId: input.workspaceId }
    },
    orderBy: [
      { purchaseOrder: { orderedAt: "desc" } },
      { purchaseOrder: { createdAt: "desc" } }
    ],
    take: 50,
    select: {
      quantity: true,
      unitPrice: true,
      unitGrossPrice: true,
      taxRate: true,
      lineNetValuePrimary: true,
      lineGrossValuePrimary: true,
      currency: true,
      purchaseOrder: {
        select: {
          id: true,
          orderNumber: true,
          status: true,
          orderedAt: true,
          currency: true,
          taxRate: true,
          supplier: { select: { name: true } }
        }
      }
    }
  });

  return items.map((item) => ({
    orderId: item.purchaseOrder.id,
    orderNumber: item.purchaseOrder.orderNumber,
    supplierName: item.purchaseOrder.supplier.name,
    status: item.purchaseOrder.status,
    orderedAt: item.purchaseOrder.orderedAt?.toISOString() ?? null,
    quantity: item.quantity.toString(),
    // Unit prices with 2 to 4 decimals, as many as they need (#414). The gross one is the one typed,
    // else it comes from the net one and the tax rate; the primary-currency ones from the line's
    // converted values.
    unitPriceNet: formatOptionalUnit(item.unitPrice),
    unitPriceGross: formatOptionalUnit(grossUnitPrice(item, item.taxRate ?? item.purchaseOrder.taxRate ?? NO_TAX)),
    currency: item.currency ?? item.purchaseOrder.currency,
    unitPriceNetPrimary:
      item.lineNetValuePrimary != null && !item.quantity.isZero()
        ? formatUnitDecimal(item.lineNetValuePrimary.dividedBy(item.quantity))
        : null,
    unitPriceGrossPrimary:
      item.lineGrossValuePrimary != null && !item.quantity.isZero()
        ? formatUnitDecimal(item.lineGrossValuePrimary.dividedBy(item.quantity))
        : null
  }));
}
