"use server";

import { toActionErrorCode } from "@/server/actionErrors";
import { parseActionInput } from "@/server/api/actionInput";
import { getAuthorizedSessionActor } from "@/server/auth/currentActor";
import {
  addAdditionalCost,
  addOrderItem,
  addOrderItems,
  createPurchaseOrderWithDefaults,
  deleteAdditionalCost,
  deletePurchaseOrder,
  generateOrderNumber,
  getDraftPurchaseOrders,
  getPartPurchaseOrderHistory,
  getPurchaseOrderDetail,
  getPurchaseOrderPlatforms,
  getPurchaseOrders,
  lookupSupplierItem,
  markOrdered,
  receiveItems,
  removeOrderItem,
  revertOrderToDraft,
  closeOrder,
  cancelOrder,
  updateAdditionalCost,
  type DraftPurchaseOrderOption,
  type PartPurchaseOrderHistoryItem,
  type PurchaseOrderDetail,
  type PurchaseOrderSummary,
  type PurchaseOrdersPageInput,
  type ReceiveItemInput,
  type OverDelivery,
  type SupplierLookupResult,
  updateOrderItem,
  updatePurchaseOrder
} from "@/server/purchase-orders/purchaseOrderMutations";
import { getExchangeRateOperation } from "@/server/purchase-orders/purchaseOrderOperations";
import { StockReservedByBuildError } from "@/server/inventory/stockReservedError";
import { changeReceiptDate } from "@/server/purchase-orders/purchaseOrderReceiptDate";
import { undoReceipt } from "@/server/purchase-orders/purchaseOrderReceipts";
import {
  savePurchaseOrder,
  type OrderChanges,
  type OrderSaveRefusal,
  type SavePurchaseOrderInput,
  type SeenOrder
} from "@/server/purchase-orders/purchaseOrderSave";
import { UndoRefusedError } from "@/server/purchase-orders/undoRefusal";
import { undoReturn } from "@/server/purchase-orders/purchaseOrderReturnUndo";
import { returnItem, type ReturnItemInput } from "@/server/purchase-orders/purchaseOrderReturns";
import { addReceivedToEquipment, undoAddReceivedToEquipment } from "@/server/purchase-orders/receivedToEquipment";
import type { ReceivedEquipmentInput } from "@/server/purchase-orders/orderEquipment";
import {
  assertDay,
  ExchangeRateUnavailableError,
  resolveExchangeRate,
  saveManualExchangeRate
} from "@/server/currency/exchangeRates";
import type { ListPage } from "@/server/pagination";
import { saveRefused, type SaveActionResult } from "@/server/recordSave";
import { getSupplierOrganizationsForWorkspace, type SupplierSummary } from "@/server/organizations/organizations";

export type PurchaseOrderActionResult<T> =
  | { ok: true; data: T; submittedAt: number }
  | { ok: false; error: string; errorDetails?: { from: string; to: string; date: string }; submittedAt: number };

// --- Queries ---

export async function getPurchaseOrdersForWorkspace(
  input: { workspaceSlug: string } & PurchaseOrdersPageInput
): Promise<PurchaseOrderActionResult<ListPage<PurchaseOrderSummary>>> {
  try {
    const context = await getAuthorizedContext(input.workspaceSlug, "purchase-orders:read");
    const page = await getPurchaseOrders(context.workspace.id, {
      cursor: input.cursor,
      pageSize: input.pageSize,
      sortBy: input.sortBy,
      sortDirection: input.sortDirection,
      pinnedId: input.pinnedId,
      searchQuery: input.searchQuery,
      statusFilter: input.statusFilter,
      supplierIdFilter: input.supplierIdFilter,
      platformFilter: input.platformFilter,
      orderedAtFilter: input.orderedAtFilter,
      receivedAtFilter: input.receivedAtFilter,
      totalNetValueFilter: input.totalNetValueFilter
    });
    return success(page);
  } catch (error) {
    return failure(error);
  }
}

export async function getPurchaseOrderDetailForWorkspace(input: {
  workspaceSlug: string;
  orderId: string;
}): Promise<PurchaseOrderActionResult<PurchaseOrderDetail | null>> {
  try {
    const context = await getAuthorizedContext(input.workspaceSlug, "purchase-orders:read");
    return success(await getPurchaseOrderDetail(context.workspace.id, input.orderId));
  } catch (error) {
    return failure(error);
  }
}

export async function getPartPurchaseOrderHistoryForWorkspace(input: {
  workspaceSlug: string;
  partId: string;
}): Promise<PurchaseOrderActionResult<PartPurchaseOrderHistoryItem[]>> {
  try {
    const context = await getAuthorizedContext(input.workspaceSlug, "purchase-orders:read");
    return success(
      await getPartPurchaseOrderHistory({ workspaceId: context.workspace.id, partId: input.partId })
    );
  } catch (error) {
    return failure(error);
  }
}

export async function getNextOrderNumberForWorkspace(input: {
  workspaceSlug: string;
}): Promise<PurchaseOrderActionResult<{ orderNumber: string }>> {
  try {
    const context = await getAuthorizedContext(input.workspaceSlug, "purchase-orders:read");
    const orderNumber = await generateOrderNumber(context.workspace.id);
    return success({ orderNumber });
  } catch (error) {
    return failure(error);
  }
}

/** The platforms earlier orders went through, for the order dialog's suggestions and the list filter (#435). */
export async function getPurchaseOrderPlatformsForWorkspace(input: {
  workspaceSlug: string;
}): Promise<PurchaseOrderActionResult<string[]>> {
  try {
    const context = await getAuthorizedContext(input.workspaceSlug, "purchase-orders:read");
    return success(await getPurchaseOrderPlatforms(context.workspace.id));
  } catch (error) {
    return failure(error);
  }
}

export async function searchSupplierOrganizationsForWorkspace(input: {
  workspaceSlug: string;
  searchQuery?: string;
}): Promise<PurchaseOrderActionResult<SupplierSummary[]>> {
  try {
    const context = await getAuthorizedContext(input.workspaceSlug, "purchase-orders:read");
    const results = await getSupplierOrganizationsForWorkspace({
      userId: context.user.id,
      workspaceId: context.workspace.id,
      searchQuery: input.searchQuery
    });
    return success(results);
  } catch (error) {
    return failure(error);
  }
}

export async function lookupSupplierItemForWorkspace(input: {
  workspaceSlug: string;
  partId: string;
}): Promise<PurchaseOrderActionResult<SupplierLookupResult>> {
  try {
    // It asks the supplier and may save its prices to the part, so it needs write access (#707).
    const context = await getAuthorizedContext(input.workspaceSlug, "purchase-orders:write");
    return success(await lookupSupplierItem({ actor: context, partId: input.partId }));
  } catch (error) {
    return failure(error);
  }
}

// --- Mutations ---

export async function createPurchaseOrderForWorkspace(input: {
  workspaceSlug: string;
  supplierId: string;
  orderNumber?: string | null;
  currency?: string | null;
  taxRate?: string | null;
  priceEntryMode?: "net" | "gross" | null;
  platform?: string | null;
  notes?: string | null;
}): Promise<PurchaseOrderActionResult<{ orderId: string }>> {
  try {
    const context = await getAuthorizedContext(input.workspaceSlug, "purchase-orders:write");
    const order = await createPurchaseOrderWithDefaults({
      workspaceId: context.workspace.id,
      supplierId: input.supplierId,
      createdByUserId: context.user.id,
      orderNumber: input.orderNumber,
      currency: input.currency,
      taxRate: input.taxRate,
      priceEntryMode: input.priceEntryMode,
      platform: input.platform,
      notes: input.notes
    });
    return success({ orderId: order.id });
  } catch (error) {
    return failure(error);
  }
}

export async function updatePurchaseOrderForWorkspace(input: {
  workspaceSlug: string;
  orderId: string;
  supplierId?: string;
  orderNumber?: string | null;
  supplierOrderNumber?: string | null;
  platform?: string | null;
  currency?: string | null;
  taxRate?: string | null;
  /** An ISO instant; left out when the dialog's order date was not touched (#520). */
  orderedAt?: string | null;
  /** The browser's IANA time zone: it decides which calendar day a new order date falls on. */
  timeZone?: string;
  notes?: string | null;
  /** True once the user says the prices taken from a shopping list are right (#712). */
  pricesChecked?: boolean;
}): Promise<PurchaseOrderActionResult<null>> {
  try {
    const context = await getAuthorizedContext(input.workspaceSlug, "purchase-orders:write");
    const orderedAt =
      input.orderedAt !== undefined
        ? input.orderedAt
          ? new Date(input.orderedAt)
          : null
        : undefined;
    await updatePurchaseOrder({
      workspaceId: context.workspace.id,
      orderId: input.orderId,
      supplierId: input.supplierId,
      orderNumber: input.orderNumber,
      supplierOrderNumber: input.supplierOrderNumber,
      platform: input.platform,
      currency: input.currency,
      taxRate: input.taxRate,
      orderedAt,
      timeZone: input.timeZone,
      notes: input.notes,
      pricesChecked: input.pricesChecked
    });
    return success(null);
  } catch (error) {
    return failure(error);
  }
}

/**
 * Saves everything changed on an order at once, or nothing: its own fields, items, additional costs
 * (#804) and parcels (#851). Creates it with them when it names no order.
 */
export async function savePurchaseOrderForWorkspace(input: {
  workspaceSlug: string;
  timeZone?: string | null;
  order:
    | {
        id: string;
        /** The order date is an ISO instant. */
        change?: { seen: SeenOrder; set: Omit<OrderChanges, "orderedAt"> & { orderedAt?: string | null } };
      }
    | Extract<SavePurchaseOrderInput["order"], { create: unknown }>;
  items?: SavePurchaseOrderInput["items"];
  costs?: SavePurchaseOrderInput["costs"];
  parcels?: SavePurchaseOrderInput["parcels"];
}): Promise<SaveActionResult<{ orderId: string }, OrderSaveRefusal["on"]>> {
  try {
    const context = await getAuthorizedContext(input.workspaceSlug, "purchase-orders:write");
    const { order } = input;
    const data = await savePurchaseOrder({
      workspaceId: context.workspace.id,
      userId: context.user.id,
      timeZone: input.timeZone,
      order: "create" in order ? order : { id: order.id, change: order.change && readOrderChange(order.change) },
      items: input.items,
      costs: input.costs,
      parcels: input.parcels
    });
    return { ok: true, data, submittedAt: Date.now() };
  } catch (error) {
    return saveRefused(error, "internal-error");
  }
}

export async function deletePurchaseOrderForWorkspace(input: {
  workspaceSlug: string;
  orderId: string;
}): Promise<PurchaseOrderActionResult<null>> {
  try {
    const context = await getAuthorizedContext(input.workspaceSlug, "purchase-orders:write");
    await deletePurchaseOrder({ workspaceId: context.workspace.id, orderId: input.orderId });
    return success(null);
  } catch (error) {
    return failure(error);
  }
}

export async function addOrderItemForWorkspace(input: {
  workspaceSlug: string;
  orderId: string;
  partId?: string | null;
  description?: string | null;
  isEquipment?: boolean;
  equipmentId?: string | null;
  quantity: string;
  supplierSku?: string | null;
  unitPrice?: string | null;
  lineNetTotal?: string | null;
  unitGrossPrice?: string | null;
  lineGrossTotal?: string | null;
  currency?: string | null;
  taxRate?: string | null;
  notes?: string | null;
}): Promise<PurchaseOrderActionResult<null>> {
  try {
    const context = await getAuthorizedContext(input.workspaceSlug, "purchase-orders:write");
    await addOrderItem({
      workspaceId: context.workspace.id,
      orderId: input.orderId,
      partId: input.partId,
      description: input.description,
      isEquipment: input.isEquipment,
      equipmentId: input.equipmentId,
      quantity: input.quantity,
      supplierSku: input.supplierSku,
      unitPrice: input.unitPrice,
      lineNetTotal: input.lineNetTotal,
      unitGrossPrice: input.unitGrossPrice,
      lineGrossTotal: input.lineGrossTotal,
      currency: input.currency,
      taxRate: input.taxRate,
      notes: input.notes
    });
    return success(null);
  } catch (error) {
    return failure(error);
  }
}

export async function updateOrderItemForWorkspace(input: {
  workspaceSlug: string;
  orderId: string;
  itemId: string;
  quantity: string;
  description?: string | null;
  supplierSku?: string | null;
  unitPrice?: string | null;
  lineNetTotal?: string | null;
  unitGrossPrice?: string | null;
  lineGrossTotal?: string | null;
  /** The dialog's price fields were not touched: the item keeps its own prices (#746). */
  keepPrice?: "line";
  currency?: string | null;
  taxRate?: string | null;
  notes?: string | null;
}): Promise<PurchaseOrderActionResult<null>> {
  try {
    const context = await getAuthorizedContext(input.workspaceSlug, "purchase-orders:write");
    await updateOrderItem({
      workspaceId: context.workspace.id,
      orderId: input.orderId,
      itemId: input.itemId,
      quantity: input.quantity,
      description: input.description,
      supplierSku: input.supplierSku,
      unitPrice: input.unitPrice,
      lineNetTotal: input.lineNetTotal,
      unitGrossPrice: input.unitGrossPrice,
      lineGrossTotal: input.lineGrossTotal,
      keepPrice: input.keepPrice,
      currency: input.currency,
      taxRate: input.taxRate,
      notes: input.notes
    });
    return success(null);
  } catch (error) {
    return failure(error);
  }
}

export async function removeOrderItemForWorkspace(input: {
  workspaceSlug: string;
  orderId: string;
  itemId: string;
}): Promise<PurchaseOrderActionResult<null>> {
  try {
    const context = await getAuthorizedContext(input.workspaceSlug, "purchase-orders:write");
    await removeOrderItem({
      workspaceId: context.workspace.id,
      orderId: input.orderId,
      itemId: input.itemId
    });
    return success(null);
  } catch (error) {
    return failure(error);
  }
}

export async function addAdditionalCostForWorkspace(input: {
  workspaceSlug: string;
  orderId: string;
  label: string;
  amount?: string | null;
  grossAmount?: string | null;
  taxRate?: string | null;
  currency?: string | null;
  timeZone?: string | null;
  rateDate?: string | null;
}): Promise<PurchaseOrderActionResult<null>> {
  try {
    const context = await getAuthorizedContext(input.workspaceSlug, "purchase-orders:write");
    await addAdditionalCost({
      workspaceId: context.workspace.id,
      orderId: input.orderId,
      label: input.label,
      amount: input.amount,
      grossAmount: input.grossAmount,
      taxRate: input.taxRate,
      currency: input.currency,
      timeZone: input.timeZone,
      rateDate: input.rateDate
    });
    return success(null);
  } catch (error) {
    return failure(error);
  }
}

export async function updateAdditionalCostForWorkspace(input: {
  workspaceSlug: string;
  orderId: string;
  costId: string;
  label: string;
  amount?: string | null;
  grossAmount?: string | null;
  taxRate?: string | null;
  currency?: string | null;
  timeZone?: string | null;
  rateDate?: string | null;
}): Promise<PurchaseOrderActionResult<null>> {
  try {
    const context = await getAuthorizedContext(input.workspaceSlug, "purchase-orders:write");
    await updateAdditionalCost({
      workspaceId: context.workspace.id,
      orderId: input.orderId,
      costId: input.costId,
      label: input.label,
      amount: input.amount,
      grossAmount: input.grossAmount,
      taxRate: input.taxRate,
      currency: input.currency,
      timeZone: input.timeZone,
      rateDate: input.rateDate
    });
    return success(null);
  } catch (error) {
    return failure(error);
  }
}

/** Removes a cost; one added after a receipt only while the averages it raised can go back (#714). */
export async function deleteAdditionalCostForWorkspace(input: {
  workspaceSlug: string;
  orderId: string;
  costId: string;
}): Promise<UndoActionResult> {
  try {
    const context = await getAuthorizedContext(input.workspaceSlug, "purchase-orders:write");
    await deleteAdditionalCost({
      workspaceId: context.workspace.id,
      orderId: input.orderId,
      costId: input.costId
    });
    return { ok: true, submittedAt: Date.now() };
  } catch (error) {
    return undoFailure(error);
  }
}

export async function markOrderedForWorkspace(input: {
  workspaceSlug: string;
  orderId: string;
  /** An ISO instant; left out when the window's order date was not touched: now (#787). */
  orderedAt?: string | null;
  timeZone?: string | null;
}): Promise<PurchaseOrderActionResult<null>> {
  try {
    const context = await getAuthorizedContext(input.workspaceSlug, "purchase-orders:write");
    await markOrdered({
      workspaceId: context.workspace.id,
      orderId: input.orderId,
      orderedAt:
        input.orderedAt === undefined ? undefined : input.orderedAt === null ? null : new Date(input.orderedAt),
      timeZone: input.timeZone
    });
    return success(null);
  } catch (error) {
    return failure(error);
  }
}

export async function receiveItemsForWorkspace(input: {
  workspaceSlug: string;
  orderId: string;
  items: ReceiveItemInput[];
  timeZone?: string | null;
  /** An ISO instant; left out when the window's date was not touched: now (#788). */
  receivedAt?: string | null;
  exchangeRate?: string | null;
}): Promise<PurchaseOrderActionResult<{ overDeliveries: OverDelivery[] }>> {
  try {
    const context = await getAuthorizedContext(input.workspaceSlug, "purchase-orders:write");
    return success(
      await receiveItems({
        workspaceId: context.workspace.id,
        orderId: input.orderId,
        createdByUserId: context.user.id,
        items: input.items,
        timeZone: input.timeZone,
        receivedAt: input.receivedAt ? new Date(input.receivedAt) : null,
        exchangeRate: input.exchangeRate
      })
    );
  } catch (error) {
    return failure(error);
  }
}

/** Sends received pieces of an order item back to the supplier (#423). */
export async function returnItemForWorkspace(
  input: { workspaceSlug: string; orderId: string } & ReturnItemInput
): Promise<PurchaseOrderActionResult<null>> {
  try {
    const context = await getAuthorizedContext(input.workspaceSlug, "purchase-orders:write");
    await returnItem({
      workspaceId: context.workspace.id,
      orderId: input.orderId,
      createdByUserId: context.user.id,
      itemId: input.itemId,
      quantity: input.quantity,
      locationId: input.locationId,
      condition: input.condition,
      replacement: input.replacement,
      reason: input.reason
    });
    return success(null);
  } catch (error) {
    return failure(error);
  }
}

/** Taking something back: when it is refused, `details` say which part it is about and why (#713). */
export type UndoActionResult =
  | { ok: true; submittedAt: number }
  | { ok: false; error: string; details: Record<string, string>; submittedAt: number };

/** Undoes a delivery received by mistake, while its pieces are in stock (#713). */
export async function undoReceiptForWorkspace(input: {
  workspaceSlug: string;
  orderId: string;
  receiptId: string;
}): Promise<UndoActionResult> {
  try {
    const context = await getAuthorizedContext(input.workspaceSlug, "purchase-orders:write");
    await undoReceipt({
      workspaceId: context.workspace.id,
      orderId: input.orderId,
      receiptId: input.receiptId,
      undoneByUserId: context.user.id
    });
    return { ok: true, submittedAt: Date.now() };
  } catch (error) {
    return undoFailure(error);
  }
}

/** Corrects the day a booked delivery arrived (#850). */
export async function changeReceiptDateForWorkspace(input: {
  workspaceSlug: string;
  orderId: string;
  receiptId: string;
  /** An ISO instant. */
  receivedAt: string;
  timeZone?: string | null;
}): Promise<PurchaseOrderActionResult<null>> {
  try {
    const context = await getAuthorizedContext(input.workspaceSlug, "purchase-orders:write");
    await changeReceiptDate({
      workspaceId: context.workspace.id,
      orderId: input.orderId,
      receiptId: input.receiptId,
      receivedAt: new Date(input.receivedAt),
      timeZone: input.timeZone
    });
    return success(null);
  } catch (error) {
    return failure(error);
  }
}

/** Undoes a return recorded by mistake, as long as nothing followed it (#748). */
export async function undoReturnForWorkspace(input: {
  workspaceSlug: string;
  orderId: string;
  returnId: string;
}): Promise<UndoActionResult> {
  try {
    const context = await getAuthorizedContext(input.workspaceSlug, "purchase-orders:write");
    await undoReturn({
      workspaceId: context.workspace.id,
      orderId: input.orderId,
      returnId: input.returnId,
      undoneByUserId: context.user.id
    });
    return { ok: true, submittedAt: Date.now() };
  } catch (error) {
    return undoFailure(error);
  }
}

/** Makes equipment records of an item's pieces that were received without one (#896). */
export async function addReceivedToEquipmentForWorkspace(input: {
  workspaceSlug: string;
  orderId: string;
  itemId: string;
  equipment: ReceivedEquipmentInput;
  locationId: string | null;
  timeZone?: string | null;
}): Promise<PurchaseOrderActionResult<null>> {
  try {
    const context = await getAuthorizedContext(input.workspaceSlug, "purchase-orders:write");
    await addReceivedToEquipment({
      ...input.equipment,
      workspaceId: context.workspace.id,
      orderId: input.orderId,
      itemId: input.itemId,
      userId: context.user.id,
      locationId: input.locationId,
      timeZone: input.timeZone
    });
    return success(null);
  } catch (error) {
    return failure(error);
  }
}

/** Takes that back while nothing happened to the records (#896). */
export async function undoAddReceivedToEquipmentForWorkspace(input: {
  workspaceSlug: string;
  orderId: string;
  itemId: string;
}): Promise<UndoActionResult> {
  try {
    const context = await getAuthorizedContext(input.workspaceSlug, "purchase-orders:write");
    await undoAddReceivedToEquipment({
      workspaceId: context.workspace.id,
      orderId: input.orderId,
      itemId: input.itemId,
      userId: context.user.id
    });
    return { ok: true, submittedAt: Date.now() };
  } catch (error) {
    return undoFailure(error);
  }
}

export async function closeOrderForWorkspace(input: {
  workspaceSlug: string;
  orderId: string;
}): Promise<PurchaseOrderActionResult<null>> {
  try {
    const context = await getAuthorizedContext(input.workspaceSlug, "purchase-orders:write");
    await closeOrder({ workspaceId: context.workspace.id, orderId: input.orderId });
    return success(null);
  } catch (error) {
    return failure(error);
  }
}

export async function cancelOrderForWorkspace(input: {
  workspaceSlug: string;
  orderId: string;
}): Promise<PurchaseOrderActionResult<null>> {
  try {
    const context = await getAuthorizedContext(input.workspaceSlug, "purchase-orders:write");
    await cancelOrder({ workspaceId: context.workspace.id, orderId: input.orderId });
    return success(null);
  } catch (error) {
    return failure(error);
  }
}

export async function revertOrderToDraftForWorkspace(input: {
  workspaceSlug: string;
  orderId: string;
}): Promise<PurchaseOrderActionResult<null>> {
  try {
    const context = await getAuthorizedContext(input.workspaceSlug, "purchase-orders:write");
    await revertOrderToDraft({ workspaceId: context.workspace.id, orderId: input.orderId });
    return success(null);
  } catch (error) {
    return failure(error);
  }
}

export async function getExchangeRateForWorkspace(input: {
  workspaceSlug: string;
  from: string;
  to: string;
  date: string;
}): Promise<PurchaseOrderActionResult<{ rate: string; source: string; rateDate: string } | null>> {
  try {
    // It may fetch the provider's rate and cache it, so it needs write access (#411).
    const context = await getAuthorizedContext(input.workspaceSlug, "purchase-orders:write");
    const { from, to, date } = parseActionInput(getExchangeRateOperation, input);
    assertDay(date);
    const resolved = await resolveExchangeRate(context.workspace.id, from, to, date);
    return success(
      resolved ? { rate: resolved.rate.toString(), source: resolved.source, rateDate: resolved.date } : null
    );
  } catch (error) {
    return failure(error);
  }
}

export async function getDraftPurchaseOrdersForWorkspace(input: {
  workspaceSlug: string;
}): Promise<PurchaseOrderActionResult<DraftPurchaseOrderOption[]>> {
  try {
    const context = await getAuthorizedContext(input.workspaceSlug, "purchase-orders:read");
    const orders = await getDraftPurchaseOrders(context.workspace.id);
    return success(orders);
  } catch (error) {
    return failure(error);
  }
}

export async function addMultipleOrderItemsForWorkspace(input: {
  workspaceSlug: string;
  orderId: string;
  items: Array<{ partId: string; quantity: string }>;
}): Promise<PurchaseOrderActionResult<{ addedCount: number }>> {
  try {
    const context = await getAuthorizedContext(input.workspaceSlug, "purchase-orders:write");
    return success(
      await addOrderItems({ workspaceId: context.workspace.id, orderId: input.orderId, items: input.items })
    );
  } catch (error) {
    return failure(error);
  }
}

// --- Helpers ---

async function getAuthorizedContext(
  workspaceSlug: string,
  permission: "purchase-orders:read" | "purchase-orders:write"
) {
  return getAuthorizedSessionActor(workspaceSlug, permission);
}


function readOrderChange({
  seen,
  set: { orderedAt, ...set }
}: {
  seen: SeenOrder;
  set: Omit<OrderChanges, "orderedAt"> & { orderedAt?: string | null };
}): { seen: SeenOrder; set: OrderChanges } {
  return { seen, set: orderedAt === undefined ? set : { ...set, orderedAt: orderedAt ? new Date(orderedAt) : null } };
}

function success<T>(data: T): PurchaseOrderActionResult<T> {
  return { ok: true, data, submittedAt: Date.now() };
}

function failure(error: unknown): PurchaseOrderActionResult<never> {
  if (!(error instanceof Error)) {
    return { ok: false, error: "database-unavailable", submittedAt: Date.now() };
  }
  if (error instanceof ExchangeRateUnavailableError) {
    return {
      ok: false,
      error: "exchange-rate-unavailable",
      errorDetails: { from: error.from, to: error.to, date: error.date },
      submittedAt: Date.now()
    };
  }
  // A domain code is passed on; anything else is logged and reported as `internal-error` (#379).
  return { ok: false, error: toActionErrorCode(error, "internal-error"), submittedAt: Date.now() };
}

function undoFailure(error: unknown): UndoActionResult {
  const details = error instanceof UndoRefusedError || error instanceof StockReservedByBuildError ? { ...error.details } : {};
  return { ok: false, error: toActionErrorCode(error, "internal-error"), details, submittedAt: Date.now() };
}

export async function saveManualExchangeRateForWorkspace(input: {
  workspaceSlug: string;
  from: string;
  to: string;
  date: string;
  rate: string;
}): Promise<PurchaseOrderActionResult<null>> {
  try {
    const context = await getAuthorizedContext(input.workspaceSlug, "purchase-orders:write");
    await saveManualExchangeRate({
      workspaceId: context.workspace.id,
      userId: context.user.id,
      from: input.from,
      to: input.to,
      day: input.date,
      rate: input.rate
    });
    return success(null);
  } catch (error) {
    return failure(error);
  }
}
