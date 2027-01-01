import "server-only";

import {
  Prisma,
  type PurchaseOrder,
  type PurchaseOrderAdditionalCost,
  type PurchaseOrderItem,
  type PurchaseOrderParcel
} from "@/generated/prisma/client";
import { readParcel, type ParcelField, type ParcelInput } from "@/lib/parcels";
import { calendarDay, ExchangeRateUnavailableError } from "@/server/currency/exchangeRates";
import { createAscendingIds } from "@/server/db/ascendingIds";
import { numericArray } from "@/server/db/numericArray";
import { LARGE_TRANSACTION_OPTIONS, readWorkspace, workspaceDb } from "@/server/db/prisma";
import { CONCURRENT_CHANGE_TRY_AGAIN } from "@/server/db/retryableErrors";
import { moveExpectedQuantities } from "@/server/inventory/expectedQuantities";
import { lockPartsInIdOrder } from "@/server/inventory/partLocks";
import {
  assertSentPrices,
  isSentGross,
  netUnitPriceSent,
  UNPRICED_LINE,
  type ItemPrices,
  type SentPrices
} from "@/server/purchase-orders/itemPricing";
import { bookLateCost, takeBackLateCost } from "@/server/purchase-orders/lateCosts";
import {
  assertEquipmentQuantity,
  readEquipmentLine,
  readEquipmentNames,
  type EquipmentNames
} from "@/server/purchase-orders/orderEquipment";
import {
  additionalCostFigures,
  assertOrderDate,
  assertOrderOpen,
  assertPricedForOrder,
  assertPricesAgree,
  assertQuantityFitsPart,
  assertRateNotMissing,
  assertSameRepricing,
  assertSupplierBelongsToWorkspace,
  changedLockedFields,
  costAtRate,
  costFieldsAsRead,
  editedCostFigures,
  editedItemFigures,
  getPlannedAgain,
  getWorkspacePrimaryCurrency,
  isOrderNumberConflict,
  isPriced,
  itemAtRate,
  itemFieldsAsRead,
  ITEM_ORDER,
  lockPurchaseOrder,
  newOrderData,
  NO_TAX,
  normalizeOptionalText,
  orderFieldsAsRead,
  parseAdditionalCostAmount,
  parseCurrency,
  parseItemPrices,
  parseQuantity,
  parseRateDate,
  parseTaxRate,
  planOrderRepricing,
  priceItemLine,
  recomputeOrderTotalsFromItems,
  resolveCostRates,
  resolveOrderRate,
  resolvePrimaryRate,
  retaxedCost,
  retaxedItem,
  updatedOrderData,
  withCreateDefaults,
  withGeneratedOrderNumber,
  type AmountGiven,
  type CostRates,
  type NewOrderLine,
  type NewPurchaseOrder,
  type OrderFieldsUpdate,
  type OrderRate
} from "@/server/purchase-orders/purchaseOrderMutations";
import {
  addParcels,
  assertOrderTakesParcels,
  parcelAsRead,
  type PurchaseOrderParcel as ParcelAsRead
} from "@/server/purchase-orders/purchaseOrderParcels";
import { UndoRefusedError } from "@/server/purchase-orders/undoRefusal";
import {
  CHANGED_MEANWHILE,
  findNamed,
  SaveRefusals,
  SaveRefusedError,
  staleFields,
  type SavePlace,
  type SaveRefusal
} from "@/server/recordSave";
import { lockShoppingListItems } from "@/server/shopping-lists/shoppingListLocks";

/**
 * Saves everything somebody changed on an order at once, or nothing (#804): its own fields, its items,
 * its additional costs and its parcels (#851). It also creates an order with them. For the app's order dialog; REST and MCP have
 * the single calls, whose rules and arithmetic these are.
 *
 * It gives what those calls give one after the other: the order's fields first, then the items, then the
 * costs. It works that out in memory, under the locks of the order and its parts, and writes it in a
 * number of statements that does not grow with the items.
 *
 * A change sends what the person saw (`seen`) beside what they typed (`set`). Only `set` is written, and
 * where the order now holds something else than was seen in the same place, the save is refused as
 * `changed-meanwhile`. An item or a cost that the save does not name is left alone.
 */

/** What a read gave of the order, an item or a cost. More than these fields may be sent. */
export type SeenOrder = ReturnType<typeof orderFieldsAsRead>;
export type SeenItem = ReturnType<typeof itemFieldsAsRead>;
export type SeenCost = ReturnType<typeof costFieldsAsRead>;
export type SeenParcel = Omit<ParcelAsRead, "id">;

/** A field left out was not changed; null clears it. */
export type OrderChanges = Omit<OrderFieldsUpdate, "currency" | "timeZone">;

export type ItemChanges = {
  quantity?: string;
  /** Of an item that is no part. */
  description?: string | null;
  supplierSku?: string | null;
  taxRate?: string | null;
  notes?: string | null;
  /** The price is not touched, whatever prices are sent along (`itemPricesToSave`). */
  keepPrice?: "line";
  /** The estimated price was checked and is right (#712). */
  priceChecked?: boolean;
} & SentPrices;

type NewCost = {
  label: string;
  /** Net, or gross on a gross order: one of the two. */
  amount?: string | null;
  grossAmount?: string | null;
  taxRate?: string | null;
  /** What the amount is in, when that is not the order's currency (#714). */
  currency?: string | null;
  /** The day whose rate a cost with one of its own gets instead of today's (#788). */
  rateDate?: string | null;
};

export type SavePurchaseOrderInput = {
  workspaceId: string;
  userId: string;
  /** The user's time zone: it says which calendar day a date falls on. */
  timeZone?: string | null;
  order:
    | { id: string; change?: { seen: SeenOrder; set: OrderChanges } }
    | { create: Omit<NewPurchaseOrder, "workspaceId" | "createdByUserId"> & { supplierOrderNumber?: string | null } };
  items?: {
    /** Each becomes an item of its own. */
    added?: NewOrderLine[];
    changed?: Array<{ id: string; seen: SeenItem; set: ItemChanges }>;
    removed?: Array<{ id: string; seen: SeenItem }>;
  };
  costs?: {
    added?: NewCost[];
    changed?: Array<{ id: string; seen: SeenCost; set: Partial<NewCost> }>;
    removed?: Array<{ id: string; seen: SeenCost }>;
  };
  parcels?: {
    added?: ParcelInput[];
    /** A number is one of its carrier, so a changed parcel is sent whole. */
    changed?: Array<{ id: string; seen: SeenParcel; set: ParcelInput }>;
    removed?: Array<{ id: string; seen: SeenParcel }>;
  };
};

type On = "order" | "item" | "cost" | "parcel";
type Place = SavePlace<On>;

/** An item's price is refused as `unitPrice` or `lineTotal`, net or gross; a cost's as `amount`. */
export type OrderSaveRefusal = SaveRefusal<On>;

type Refusals = SaveRefusals<On>;

const collectRefusals = (): Refusals =>
  new SaveRefusals((error): Record<string, string> | undefined => {
    if (error instanceof ExchangeRateUnavailableError) {
      const { from, to, date } = error;
      return { from, to, date };
    }
    return error instanceof UndoRefusedError ? { ...error.details } : undefined;
  });

/** An order as it is stored, with everything on it; a new one before anything is. */
type OrderState = {
  order: Pick<
    PurchaseOrder,
    | "status"
    | "supplierId"
    | "orderNumber"
    | "supplierOrderNumber"
    | "platform"
    | "currency"
    | "taxRate"
    | "priceEntryMode"
    | "orderedAt"
    | "rateDay"
    | "notes"
  >;
  items: PurchaseOrderItem[];
  costs: PurchaseOrderAdditionalCost[];
  parcels: PurchaseOrderParcel[];
};

/** What the lines name: parts, and the equipment records that more is bought of (#895). */
type Named = { parts: Map<string, { divisible: boolean }>; equipment: EquipmentNames };

export async function savePurchaseOrder(input: SavePurchaseOrderInput): Promise<{ orderId: string }> {
  const { workspaceId } = input;
  if (!("create" in input.order)) {
    const orderId = input.order.id;
    const before = await readWorkspace(workspaceId, async (db) => {
      const state = await readOrderState(db, workspaceId, orderId);
      return { state, named: await readNamed(db, input, state) };
    });
    await save(input, before, async (tx) => {
      await lockPurchaseOrder(tx, workspaceId, orderId);
      return { orderId, state: await readOrderState(tx, workspaceId, orderId) };
    });
    return { orderId };
  }

  const refusals = collectRefusals();
  const onOrder: Place = { on: "order" };
  const { create } = input.order;
  const asked = { ...create, workspaceId, createdByUserId: input.userId };
  const fields = await refusals.checkAsync(onOrder, ["supplierId"], () => withCreateDefaults(asked));
  refusals.assertNone();
  refusals.check(onOrder, ["currency"], () => parseCurrency(fields!.currency));
  refusals.check(onOrder, ["taxRate"], () => (fields!.taxRate ? parseTaxRate(fields!.taxRate) : null));
  refusals.assertNone();

  const data = { ...newOrderData(fields!), supplierOrderNumber: normalizeOptionalText(create.supplierOrderNumber) };
  const before = {
    state: {
      order: { ...data, orderNumber: null, status: "DRAFT" as const, orderedAt: null, rateDay: null },
      items: [],
      costs: [],
      parcels: []
    },
    named: await readWorkspace(workspaceId, (db) => readNamed(db, input, null))
  };
  const createNumbered = (orderNumber: string) =>
    save(input, before, async (tx) => {
      const order = await tx.purchaseOrder.create({ data: { ...data, orderNumber } });
      return { orderId: order.id, state: { order, items: [], costs: [], parcels: [] } };
    });
  const typedNumber = normalizeOptionalText(create.orderNumber);
  return { orderId: await (typedNumber ? createNumbered(typedNumber) : withGeneratedOrderNumber(workspaceId, createNumbered)) };
}

/**
 * Judges the save by a read made without a lock and looks the exchange rates up for it, which no
 * transaction waits for (#411). Then does the same once more under the locks, and writes.
 */
async function save(
  input: SavePurchaseOrderInput,
  before: { state: OrderState; named: Named },
  open: (tx: Prisma.TransactionClient) => Promise<{ orderId: string; state: OrderState }>
): Promise<string> {
  const { workspaceId } = input;
  const planned = planSave(input, before.state, before.named);
  const rates = await resolveRates(workspaceId, planned);

  try {
    return await workspaceDb(workspaceId).$transaction(async (tx) => {
      const { orderId, state } = await open(tx);

      // The shopping list items' locks before any part's, and every part in one statement (#458, #463).
      const removedIds = new Set(input.items?.removed?.map((item) => item.id));
      const sourceIds = state.items.flatMap((item) =>
        removedIds.has(item.id) && item.sourceShoppingListItemId ? [item.sourceShoppingListItemId] : []
      );
      await lockShoppingListItems(tx, sourceIds);
      const sources =
        sourceIds.length > 0
          ? await tx.shoppingListItem.findMany({ where: { id: { in: sourceIds } }, select: { partId: true } })
          : [];
      const partIds = touchedPartIds(input, state);
      await lockPartsInIdOrder(tx, workspaceId, [...partIds, ...sources.map((source) => source.partId)]);

      const plan = planSave(input, state, await readNamed(tx, input, state));
      assertSameRepricing(
        { plan: planned.repricing, currency: before.state.order.currency },
        { plan: plan.repricing, currency: state.order.currency }
      );
      if (plan.costs.changed.length + plan.costs.added.length > 0) {
        assertPricedForOrder(plan.order, planned.order);
        if (plan.isReceived !== planned.isReceived) throw new Error(CONCURRENT_CHANGE_TRY_AGAIN);
      }

      await write(tx, { workspaceId, orderId, sourceIds }, state, plan, applyPlan(state, plan, planned, rates));
      return orderId;
    }, LARGE_TRANSACTION_OPTIONS);
  } catch (error) {
    // A generated number is tried again with the next one; a typed one is taken.
    const typed = "create" in input.order ? input.order.create.orderNumber : input.order.change?.set.orderNumber;
    if (isOrderNumberConflict(error) && normalizeOptionalText(typed)) {
      throw new SaveRefusedError<On>([{ on: "order", fields: ["orderNumber"], code: "duplicate-order-number" }]);
    }
    throw error;
  }
}

async function readOrderState(db: Prisma.TransactionClient, workspaceId: string, orderId: string): Promise<OrderState> {
  const found = await db.purchaseOrder.findFirst({
    where: { id: orderId, workspaceId },
    include: { items: { orderBy: ITEM_ORDER }, additionalCosts: true, parcels: true }
  });
  if (!found) throw new SaveRefusedError<On>([{ on: "order", fields: [], code: "purchase-order-not-found" }]);
  const { items, additionalCosts, parcels, ...order } = found;
  return { order, items, costs: additionalCosts, parcels };
}

async function readNamed(
  db: Prisma.TransactionClient,
  input: SavePurchaseOrderInput,
  state: OrderState | null
): Promise<Named> {
  const { workspaceId } = input;
  const partIds = touchedPartIds(input, state);
  const parts =
    partIds.length > 0
      ? await db.part.findMany({ where: { workspaceId, id: { in: partIds } }, select: { id: true, divisible: true } })
      : [];
  return {
    parts: new Map(parts.map((part) => [part.id, part])),
    equipment: await readEquipmentNames(db, workspaceId, input.items?.added ?? [])
  };
}

/** The parts whose quantities or, by a cost added after a receipt, average costs the save can change. */
function touchedPartIds(input: SavePurchaseOrderInput, state: OrderState | null): string[] {
  const { items, costs } = input;
  const named = new Set([...(items?.changed ?? []), ...(items?.removed ?? [])].map((item) => item.id));
  const raisesAverages = Boolean(costs?.added?.length || costs?.removed?.length) && isReceived(state?.items ?? []);
  return [
    ...new Set([
      ...(items?.added ?? []).flatMap((item) => item.partId || []),
      ...(state?.items ?? []).flatMap((item) => ((raisesAverages || named.has(item.id)) && item.partId) || [])
    ])
  ];
}

const isReceived = (items: PurchaseOrderItem[]) => items.some((item) => item.receivedQuantity.greaterThan(0));

type SavePlan = ReturnType<typeof planSave>;

/** Reads and judges everything that was sent against the order as it is. */
function planSave(input: SavePurchaseOrderInput, state: OrderState, named: Named) {
  const refusals = collectRefusals();
  const received = isReceived(state.items);

  const header = planHeader(refusals, input, state.order, received);
  const items = planItems(refusals, input.items ?? {}, state, named, received);
  const costs = planCosts(refusals, input, state, received);
  const parcels = planParcels(refusals, input.parcels ?? {}, state);
  refusals.assertNone();

  return { ...header, items, costs, parcels, isReceived: received };
}

function planHeader(
  refusals: Refusals,
  input: SavePurchaseOrderInput,
  order: OrderState["order"],
  received: boolean
) {
  const place: Place = { on: "order" };
  const change = "create" in input.order ? undefined : input.order.change;
  const set: OrderFieldsUpdate = { ...change?.set, timeZone: input.timeZone };
  const sent = (Object.keys(change?.set ?? {}) as Array<keyof OrderChanges>).filter((field) => set[field] !== undefined);
  const newTaxRate =
    set.taxRate === undefined
      ? undefined
      : refusals.check(place, ["taxRate"], () => (set.taxRate ? parseTaxRate(set.taxRate) : null));
  if (change && sent.length > 0) {
    // The status and the first receipt decide which fields change at all (#407, #739).
    const locked = order.status === "CANCELLED" ? sent : changedLockedFields(set, newTaxRate, order);
    if (locked.length > 0) {
      refusals.check(place, locked, () => {
        assertOrderOpen(order.status);
        if (received) throw new Error("order-locked-after-receipt");
      });
    }
    if (set.orderedAt !== undefined && order.status === "ORDERED") {
      refusals.check(place, ["orderedAt"], () => assertOrderDate(set.orderedAt!));
    } else if (set.orderedAt && Number.isNaN(set.orderedAt.getTime())) {
      refusals.add(place, ["orderedAt"], "invalid-date");
    }
    const now = orderFieldsAsRead(order);
    const stale = sent.filter((field) => now[field] !== change.seen[field]);
    if (stale.length > 0) refusals.add(place, stale, CHANGED_MEANWHILE);
  }

  // A date that cannot be read is refused above, and has no day.
  const readable = set.orderedAt && Number.isNaN(set.orderedAt.getTime()) ? { ...set, orderedAt: undefined } : set;
  const repricing = planOrderRepricing(order, readable, newTaxRate);
  const data = sent.length > 0 ? updatedOrderData(readable, newTaxRate, order, repricing) : null;
  return {
    data,
    repricing,
    newSupplierId: data?.supplierId && data.supplierId !== order.supplierId ? data.supplierId : null,
    /** The order once its own fields are saved: what its items and costs are priced for. */
    order: { ...order, ...data }
  };
}

/** A price as it was typed, net or gross: the other one follows from the tax rate. */
const priceSeen = (item: SeenItem) =>
  (item.isPricedGross
    ? ["gross", item.unitGrossPrice, item.lineGrossValue]
    : ["net", item.unitPrice, item.lineNetValue]
  ).join(" ");

const ITEM_FIELDS_SEEN = {
  description: (item: SeenItem) => item.description,
  quantity: (item: SeenItem) => item.quantity,
  supplierSku: (item: SeenItem) => item.supplierSku,
  unitPrice: priceSeen,
  taxRate: (item: SeenItem) => item.taxRate,
  notes: (item: SeenItem) => item.notes
};

const COST_FIELDS_SEEN = {
  label: (cost: SeenCost) => cost.label,
  currency: (cost: SeenCost) => cost.entered?.currency ?? null,
  taxRate: (cost: SeenCost) => cost.taxRate
};

function planItems(
  refusals: Refusals,
  { added = [], changed = [], removed = [] }: NonNullable<SavePurchaseOrderInput["items"]>,
  { order, items }: OrderState,
  { parts, equipment }: Named,
  received: boolean
) {
  // Once anything is received, or the order is finished, its items stay as they are (#407, #408).
  const isOpen = (place: Place) =>
    refusals.check(place, [], () => {
      assertOrderOpen(order.status);
      if (received) throw new Error("order-locked-after-receipt");
      return true;
    }) ?? false;
  const taken = new Set<string>();
  const find = <Named extends { id: string }>(list: "changed" | "removed", named: Named[]) =>
    findNamed(refusals, { on: "item", list, notFound: "purchase-order-item-not-found" }, items, named, taken);

  return {
    removed: find("removed", removed).flatMap(({ row, named, place }) => {
      if (!isOpen(place)) return [];
      const all = Object.keys(ITEM_FIELDS_SEEN) as Array<keyof typeof ITEM_FIELDS_SEEN>;
      const stale = staleFields(ITEM_FIELDS_SEEN, all, named.seen, itemFieldsAsRead(row, order));
      if (stale.length > 0) refusals.add(place, stale, CHANGED_MEANWHILE);
      return [row];
    }),
    changed: find("changed", changed).flatMap(({ row, named, place }) => {
      if (!isOpen(place)) return [];
      const { set } = named;
      const sendsPrice =
        !set.keepPrice &&
        [set.unitPrice, set.lineNetTotal, set.unitGrossPrice, set.lineGrossTotal].some((price) => price !== undefined);
      const touched = new Set<keyof typeof ITEM_FIELDS_SEEN>();
      for (const field of ["description", "quantity", "supplierSku", "taxRate", "notes"] as const) {
        if (set[field] !== undefined) touched.add(field);
      }
      if (sendsPrice || set.priceChecked) touched.add("unitPrice");
      // Prices are typed for a quantity: a line total for another one is another price.
      if (sendsPrice) touched.add("quantity");
      const stale = staleFields(ITEM_FIELDS_SEEN, [...touched], named.seen, itemFieldsAsRead(row, order));
      if (stale.length > 0) refusals.add(place, stale, CHANGED_MEANWHILE);

      const description = set.description === undefined ? row.description : normalizeOptionalText(set.description);
      if (row.partId === null && !description) refusals.add(place, ["description"], "missing-required-fields");
      // An item priced in another currency than its order's, from before #502, is not priced again.
      if (row.currency !== null && row.currency !== order.currency) refusals.add(place, [], "invalid-item-currency");
      const quantity =
        set.quantity === undefined ? row.quantity : refusals.check(place, ["quantity"], () => parseQuantity(set.quantity!));
      // A fraction stored before #461 may stay while the item's other fields are edited.
      if (quantity && !quantity.equals(row.quantity)) {
        refusals.check(place, ["quantity"], () => {
          assertQuantityFitsPart(quantity, row.partId ? (parts.get(row.partId) ?? null) : null);
          if (row.isEquipment) assertEquipmentQuantity(quantity);
        });
      }
      const taxRate =
        set.taxRate === undefined
          ? row.taxRate
          : refusals.check(place, ["taxRate"], () => (set.taxRate ? parseTaxRate(set.taxRate) : null));
      const prices = sendsPrice ? readPrices(refusals, place, order, set, quantity ?? row.quantity) : ("line" as const);
      if (!quantity || taxRate === undefined || !prices) return [];

      return [
        {
          row,
          place,
          edit: { quantity, taxRate, prices },
          isPriceChecked: set.priceChecked ?? false,
          texts: {
            description,
            supplierSku: set.supplierSku === undefined ? row.supplierSku : normalizeOptionalText(set.supplierSku),
            notes: set.notes === undefined ? row.notes : normalizeOptionalText(set.notes)
          }
        }
      ];
    }),
    added: added.flatMap((line, index) => {
      const place: Place = { on: "item", list: "added", index };
      if (!isOpen(place)) return [];
      const partId = line.partId || null;
      const part = partId ? parts.get(partId) : null;
      if (part === undefined) refusals.add(place, ["partId"], "part-not-found");
      const kind = refusals.check(place, ["equipmentId"], () => readEquipmentLine(line, equipment));
      const description = normalizeOptionalText(kind?.description);
      if (kind && !partId && !description) refusals.add(place, ["description"], "missing-required-fields");
      const quantity = refusals.check(place, ["quantity"], () => {
        const read = parseQuantity(line.quantity);
        assertQuantityFitsPart(read, part ?? null);
        if (kind?.isEquipment) assertEquipmentQuantity(read);
        return read;
      });
      const taxRate = refusals.check(place, ["taxRate"], () => (line.taxRate ? parseTaxRate(line.taxRate) : null));
      const prices = readPrices(refusals, place, order, line, quantity ?? null);
      if (part === undefined || !kind || !quantity || taxRate === undefined || !prices) return [];
      refusals.check(place, ["unitPrice", "lineTotal"], () => assertPricesAgree(quantity, prices));
      return [
        {
          partId,
          isEquipment: kind.isEquipment,
          equipmentId: kind.equipmentId,
          description,
          quantity,
          taxRate,
          prices,
          supplierSku: normalizeOptionalText(line.supplierSku),
          notes: normalizeOptionalText(line.notes)
        }
      ];
    })
  };
}

/** The prices sent for an item, each judged at its own field. */
function readPrices(
  refusals: Refusals,
  place: Place,
  order: { priceEntryMode: string | null },
  sent: SentPrices,
  quantity: Prisma.Decimal | null
): ItemPrices | undefined {
  const lineTotalOnly = { lineNetTotal: sent.lineNetTotal, lineGrossTotal: sent.lineGrossTotal };
  const unitOnly = { unitPrice: sent.unitPrice, unitGrossPrice: sent.unitGrossPrice };
  const isTaken = refusals.check(place, ["unitPrice", "lineTotal"], () => {
    assertSentPrices(order, sent);
    return true;
  });
  const total = refusals.check(place, ["lineTotal"], () => parseItemPrices(lineTotalOnly));
  const unit = refusals.check(place, ["unitPrice"], () => parseItemPrices(unitOnly));
  if (!isTaken || !total || !unit || !quantity) return undefined;
  return parseItemPrices({ ...sent, unitPrice: netUnitPriceSent({ ...sent, quantity: quantity.toFixed() }) });
}

function planCosts(
  refusals: Refusals,
  input: SavePurchaseOrderInput,
  { order, costs }: OrderState,
  received: boolean
) {
  const { added = [], changed = [], removed = [] } = input.costs ?? {};
  const taken = new Set<string>();
  const find = <Named extends { id: string }>(list: "changed" | "removed", named: Named[]) =>
    findNamed(refusals, { on: "cost", list, notFound: "additional-cost-not-found" }, costs, named, taken);
  // What a receipt has spread stays; a cost added since can go again (#407, #714).
  const isOpen = (place: Place, isLate: boolean) =>
    isLate ||
    (refusals.check(place, [], () => {
      if (received) throw new Error("additional-costs-locked-after-receive");
      assertOrderOpen(order.status);
      return true;
    }) ??
      false);
  const today = calendarDay(new Date(), input.timeZone);
  const amountSeen = (cost: SeenCost) => {
    const { amount, grossAmount } = cost.entered ?? cost;
    return order.priceEntryMode === "gross" ? (grossAmount ?? amount) : amount;
  };
  const readers = { ...COST_FIELDS_SEEN, amount: amountSeen };
  const readAmount = (place: Place, sent: Partial<NewCost>) =>
    refusals.check(place, ["amount"], () => {
      isSentGross(order, [sent.amount], [sent.grossAmount]);
      return parseAdditionalCostAmount(sent);
    });
  const readLabel = (place: Place, sent: string | undefined) => {
    const label = normalizeOptionalText(sent);
    if (!label) refusals.add(place, ["label"], "missing-required-fields");
    return label;
  };

  return {
    removed: find("removed", removed).flatMap(({ row, named, place }) => {
      if (!isOpen(place, row.addedAfterReceiptAt !== null)) return [];
      const all = Object.keys(readers) as Array<keyof typeof readers>;
      const stale = staleFields(readers, all, named.seen, costFieldsAsRead(row));
      if (stale.length > 0) refusals.add(place, stale, CHANGED_MEANWHILE);
      return [{ row, place }];
    }),
    changed: find("changed", changed).flatMap(({ row, named, place }) => {
      if (!isOpen(place, false)) return [];
      const { set } = named;
      const sendsAmount = set.amount !== undefined || set.grossAmount !== undefined;
      const touched = new Set<keyof typeof readers>();
      if (set.label !== undefined) touched.add("label");
      if (set.taxRate !== undefined) touched.add("taxRate");
      // An amount is one of a currency, and a rate converts the two of them.
      if (sendsAmount || set.currency !== undefined || set.rateDate) touched.add("amount").add("currency");
      const stale = staleFields(readers, [...touched], named.seen, costFieldsAsRead(row));
      if (stale.length > 0) refusals.add(place, stale, CHANGED_MEANWHILE);

      const label = set.label === undefined ? row.label : readLabel(place, set.label);
      const amount = sendsAmount ? readAmount(place, set) : null;
      const taxRate =
        set.taxRate === undefined
          ? row.taxRate
          : refusals.check(place, ["taxRate"], () => (set.taxRate ? parseTaxRate(set.taxRate) : null));
      const currency =
        set.currency === undefined ? row.enteredCurrency : refusals.check(place, ["currency"], () => parseCurrency(set.currency));
      const rateDate = refusals.check(place, ["rateDate"], () => parseRateDate(set.rateDate));
      if (!label || amount === undefined || taxRate === undefined || currency === undefined || rateDate === undefined) {
        return [];
      }
      return [
        {
          row,
          place,
          label,
          amount,
          taxRate,
          // A cost keeps the rate it was entered at, unless another day is asked for.
          rate: { currency, day: rateDate ?? today, needsOwnRate: false, known: rateDate ? undefined : row },
          rateDate
        }
      ];
    }),
    added: added.flatMap((cost, index) => {
      const place: Place = { on: "cost", list: "added", index };
      if (!isOpen(place, received)) return [];
      const label = readLabel(place, cost.label);
      const amount = readAmount(place, cost);
      const taxRate = refusals.check(place, ["taxRate"], () => (cost.taxRate ? parseTaxRate(cost.taxRate) : null));
      const currency = refusals.check(place, ["currency"], () => parseCurrency(cost.currency));
      const rateDate = refusals.check(place, ["rateDate"], () => parseRateDate(cost.rateDate));
      if (!label || !amount || taxRate === undefined || currency === undefined || rateDate === undefined) return [];
      return [
        {
          place,
          label,
          amount: amount as AmountGiven,
          taxRate,
          // Once something was received it raises the averages at a rate of its own (#714).
          rate: { currency, day: rateDate ?? today, needsOwnRate: received },
          rateDate
        }
      ];
    })
  };
}

const PARCEL_FIELDS_SEEN: Record<ParcelField, (parcel: SeenParcel) => unknown> = {
  carrier: (parcel) => parcel.carrier,
  trackingNumber: (parcel) => parcel.trackingNumber,
  // Any other carrier's link only follows from the number.
  trackingUrl: (parcel) => (parcel.carrier === "OTHER" ? parcel.trackingUrl : null)
};

/** Parcels follow a rule of their own: also a received or closed order takes them, a draft does not (#851). */
function planParcels(
  refusals: Refusals,
  { added = [], changed = [], removed = [] }: NonNullable<SavePurchaseOrderInput["parcels"]>,
  { order, parcels }: OrderState
) {
  const isTaken = (place: Place) =>
    refusals.check(place, [], () => {
      assertOrderTakesParcels(order.status);
      return true;
    }) ?? false;
  const taken = new Set<string>();
  const find = <Named extends { id: string; seen: SeenParcel }>(list: "changed" | "removed", named: Named[]) =>
    findNamed(refusals, { on: "parcel", list, notFound: "parcel-not-found" }, parcels, named, taken).filter(
      ({ row, named: { seen }, place }) => {
        const all = Object.keys(PARCEL_FIELDS_SEEN) as ParcelField[];
        const stale = staleFields(PARCEL_FIELDS_SEEN, all, seen, parcelAsRead(row));
        if (stale.length > 0) refusals.add(place, stale, CHANGED_MEANWHILE);
        return isTaken(place);
      }
    );
  const read = (place: Place, sent: ParcelInput) => {
    const answer = readParcel(sent);
    if (answer.ok) return [answer.parcel];
    refusals.add(place, [answer.field], answer.code);
    return [];
  };

  return {
    removed: find("removed", removed).map(({ row }) => row.id),
    changed: find("changed", changed).flatMap(({ row, named, place }) =>
      read(place, named.set).map((data) => ({ id: row.id, data }))
    ),
    added: added.flatMap((parcel, index) => {
      const place: Place = { on: "parcel", list: "added", index };
      return isTaken(place) ? read(place, parcel) : [];
    })
  };
}

type SaveRates = {
  /** For the order's own figures, when its date or tax rate changes them. */
  order: Prisma.Decimal | null;
  items: OrderRate | null;
  changedCosts: Map<string, CostRates>;
  addedCosts: CostRates[];
};

/** Checks the supplier and looks up every rate the save needs. Never called inside a transaction. */
async function resolveRates(workspaceId: string, plan: SavePlan): Promise<SaveRates> {
  const refusals = collectRefusals();
  const { order, repricing, items, costs, newSupplierId } = plan;
  const onOrder: Place = { on: "order" };

  if (newSupplierId) {
    await refusals.checkAsync(onOrder, ["supplierId"], () => assertSupplierBelongsToWorkspace(workspaceId, newSupplierId));
  }
  // A new day prices the order again and needs its rate; a new tax rate alone does without (#501).
  const orderRate =
    repricing.dayMoved || repricing.taxRateChanged
      ? await refusals.checkAsync(onOrder, ["orderedAt"], async () =>
          resolvePrimaryRate(
            workspaceId,
            order.currency,
            await getWorkspacePrimaryCurrency(workspaceId),
            repricing.rateDay,
            !repricing.dayMoved
          )
        )
      : null;
  refusals.assertNone();

  const needsRate =
    items.added.some(({ prices }) => isPriced(prices)) ||
    items.changed.some(({ row, edit }) => (edit.prices === "line" ? row.unitPrice !== null : isPriced(edit.prices)));
  const itemRate = needsRate
    ? await refusals.checkAsync(onOrder, [], () => resolveOrderRate(workspaceId, order))
    : null;

  // Most costs ask for the same rate: each is looked up once.
  const asked = new Map<string, Promise<CostRates>>();
  const ratesOf = async ({ place, rate, rateDate }: Pick<SavePlan["costs"]["added"][number], "place" | "rateDate"> & {
    rate: Parameters<typeof resolveCostRates>[2];
  }) => {
    const key = JSON.stringify(rate.known ? [place.list, place.index] : [rate.currency, rate.day]);
    const found = await refusals.checkAsync(place, ["currency"], () => {
      if (!asked.has(key)) asked.set(key, resolveCostRates(workspaceId, order, rate));
      return asked.get(key)!;
    });
    if (found && rateDate && !found.own) refusals.add(place, ["rateDate"], "exchange-rate-not-needed");
    return found;
  };
  const changedCosts = new Map<string, CostRates>();
  for (const cost of costs.changed) {
    const found = await ratesOf(cost);
    if (found) changedCosts.set(cost.row.id, found);
  }
  const addedCosts: CostRates[] = [];
  for (const cost of costs.added) {
    const found = await ratesOf(cost);
    if (found) addedCosts.push(found);
  }
  refusals.assertNone();

  return { order: orderRate ?? null, items: itemRate ?? null, changedCosts, addedCosts };
}

/** Works the rows out that the save leaves, in the order in which the single calls would. */
function applyPlan(state: OrderState, plan: SavePlan, planned: SavePlan, rates: SaveRates) {
  const refusals = collectRefusals();
  const { order, repricing } = plan;
  const items = new Map(state.items.map((item) => [item.id, item]));
  const costs = new Map(state.costs.map((cost) => [cost.id, cost]));
  const touchedItems = new Set<string>();
  const touchedCosts = new Set<string>();
  const putItem = (item: PurchaseOrderItem) => (items.set(item.id, item), touchedItems.add(item.id));
  const putCost = (cost: PurchaseOrderAdditionalCost) => (costs.set(cost.id, cost), touchedCosts.add(cost.id));

  if (repricing.dayMoved) {
    for (const item of [...items.values()]) putItem({ ...item, ...itemAtRate(item, rates.order) });
    for (const cost of [...costs.values()]) putCost({ ...cost, ...costAtRate(cost, rates.order) });
  }
  if (repricing.taxRateChanged) {
    const taxRate = order.taxRate ?? NO_TAX;
    for (const item of [...items.values()]) {
      if (item.taxRate || !item.lineNetValue) continue;
      putItem({ ...item, ...retaxedItem(item, state.order, taxRate, rates.order) });
    }
    for (const cost of [...costs.values()]) {
      if (!cost.taxRate) putCost({ ...cost, ...retaxedCost(cost, state.order, taxRate, rates.order) });
    }
  }

  for (const { id } of plan.items.removed) items.delete(id);
  for (const { row, place, edit, texts, isPriceChecked } of plan.items.changed) {
    const current = items.get(row.id)!;
    const figures = refusals.check(place, ["unitPrice", "lineTotal"], () =>
      editedItemFigures(order, rates.items, current, edit)
    );
    if (!figures) continue;
    putItem({
      ...current,
      ...texts,
      ...figures,
      quantity: edit.quantity,
      taxRate: edit.taxRate,
      priceEstimated: figures.priceEstimated && !isPriceChecked
    });
  }
  const itemIds = createAscendingIds(plan.items.added.length);
  const addedItems = plan.items.added.map(({ prices, ...item }, index) => ({
    ...item,
    id: itemIds[index]!,
    currency: order.currency,
    ...(isPriced(prices) ? priceItemLine(order, rates.items, prices, item.quantity, item.taxRate) : UNPRICED_LINE)
  }));

  for (const { row } of plan.costs.removed) costs.delete(row.id);
  for (const { row, label, amount, taxRate } of plan.costs.changed) {
    const current = costs.get(row.id)!;
    const costRates = rates.changedCosts.get(row.id)!;
    const before = planned.costs.changed.find((cost) => cost.row.id === row.id)!.row;
    if (current.enteredCurrency !== before.enteredCurrency) throw new Error(CONCURRENT_CHANGE_TRY_AGAIN);
    assertRateNotMissing(order, costRates.toPrimary);
    putCost({ ...current, label, ...editedCostFigures(order, current, { amount, taxRate }, costRates), taxRate });
  }
  const costIds = createAscendingIds(plan.costs.added.length);
  const addedCosts = plan.costs.added.map(({ place, label, amount, taxRate }, index) => {
    const costRates = rates.addedCosts[index]!;
    assertRateNotMissing(order, costRates.toPrimary);
    const figures = additionalCostFigures(amount, taxRate ?? order.taxRate ?? NO_TAX, costRates);
    return { place, data: { id: costIds[index]!, label, taxRate, ...figures } };
  });
  refusals.assertNone();

  return {
    changedItems: [...items.values()].filter((item) => touchedItems.has(item.id)),
    addedItems,
    changedCosts: [...costs.values()].filter((cost) => touchedCosts.has(cost.id)),
    addedCosts
  };
}

async function write(
  tx: Prisma.TransactionClient,
  scope: { workspaceId: string; orderId: string; sourceIds: string[] },
  state: OrderState,
  plan: SavePlan,
  rows: ReturnType<typeof applyPlan>
) {
  const { workspaceId, orderId } = scope;
  const refusals = collectRefusals();
  if (plan.data) await tx.purchaseOrder.update({ where: { id: orderId }, data: plan.data });

  const { removed, added } = plan.items;
  if (removed.length > 0) {
    await tx.purchaseOrderItem.deleteMany({ where: { purchaseOrderId: orderId, id: { in: removed.map(({ id }) => id) } } });
  }
  await updateItems(tx, orderId, rows.changedItems);
  if (rows.addedItems.length > 0) {
    await tx.purchaseOrderItem.createMany({ data: rows.addedItems.map((item) => ({ ...item, purchaseOrderId: orderId })) });
  }
  // A draft's items count as planned, an ordered order's as on order (#407); a shopping list's item that
  // no order item is made from any more counts as planned again.
  const counted = [
    ...removed.map((item) => ({ partId: item.partId, quantity: item.quantity.negated() })),
    ...plan.items.changed.map(({ row, edit }) => ({ partId: row.partId, quantity: edit.quantity.minus(row.quantity) })),
    ...added
  ];
  const isDraft = plan.order.status === "DRAFT";
  const plannedAgain = await getPlannedAgain(tx, scope.sourceIds);
  await moveExpectedQuantities(tx, workspaceId, [
    ...counted.map(({ partId, quantity }) => ({ partId, [isDraft ? "planned" : "onOrder"]: quantity })),
    ...[...plannedAgain].map(([partId, planned]) => ({ partId, planned }))
  ]);

  // The newest first, so that each finds the averages as it left them.
  const byAge = [...plan.costs.removed].sort((a, b) => b.row.createdAt.getTime() - a.row.createdAt.getTime());
  for (const { row, place } of byAge) {
    const { id, label, addedAfterReceiptAt } = row;
    if (addedAfterReceiptAt) {
      await refusals.checkAsync(place, [], () =>
        takeBackLateCost(tx, { workspaceId, orderId, cost: { id, label, addedAfterReceiptAt } })
      );
    }
    await tx.purchaseOrderAdditionalCost.delete({ where: { id } });
  }
  for (const cost of rows.changedCosts) {
    await tx.purchaseOrderAdditionalCost.update({ where: { id: cost.id }, data: { ...cost, updatedAt: new Date() } });
  }
  for (const { data } of rows.addedCosts) {
    const addedAfterReceiptAt = plan.isReceived ? new Date() : null;
    await tx.purchaseOrderAdditionalCost.create({ data: { ...data, purchaseOrderId: orderId, addedAfterReceiptAt } });
    if (plan.isReceived) {
      await bookLateCost(tx, { workspaceId, orderId, orderCurrency: state.order.currency, costId: data.id });
    }
  }
  refusals.assertNone();

  const { parcels } = plan;
  if (parcels.removed.length > 0) {
    await tx.purchaseOrderParcel.deleteMany({ where: { purchaseOrderId: orderId, id: { in: parcels.removed } } });
  }
  for (const { id, data } of parcels.changed) await tx.purchaseOrderParcel.update({ where: { id }, data });
  await addParcels(tx, { workspaceId, orderId }, parcels.added);

  const changesFigures =
    removed.length + rows.changedItems.length + rows.addedItems.length > 0 ||
    byAge.length + rows.changedCosts.length + rows.addedCosts.length > 0;
  if (changesFigures) await recomputeOrderTotalsFromItems(tx, orderId);
}

/** Writes the items' new values in one statement, whatever their number. */
async function updateItems(tx: Prisma.TransactionClient, orderId: string, items: PurchaseOrderItem[]) {
  if (items.length === 0) return;
  await tx.$executeRaw`
    UPDATE "PurchaseOrderItem" item
    SET "quantity" = change.quantity,
        "description" = change.description,
        "supplierSku" = change."supplierSku",
        "notes" = change.notes,
        "priceEstimated" = change."priceEstimated",
        "taxRate" = change."taxRate",
        "unitPrice" = change."unitPrice",
        "unitGrossPrice" = change."unitGrossPrice",
        "lineNetValue" = change."lineNetValue",
        "lineGrossValue" = change."lineGrossValue",
        "lineNetValuePrimary" = change."lineNetValuePrimary",
        "lineGrossValuePrimary" = change."lineGrossValuePrimary",
        "updatedAt" = ${new Date()}
    FROM UNNEST(
      ${items.map((item) => item.id)}::text[],
      ${items.map((item) => item.description)}::text[],
      ${items.map((item) => item.supplierSku)}::text[],
      ${items.map((item) => item.notes)}::text[],
      ${items.map((item) => item.priceEstimated)}::boolean[],
      ${numericArray(items.map((item) => item.quantity))},
      ${numericArray(items.map((item) => item.taxRate))},
      ${numericArray(items.map((item) => item.unitPrice))},
      ${numericArray(items.map((item) => item.unitGrossPrice))},
      ${numericArray(items.map((item) => item.lineNetValue))},
      ${numericArray(items.map((item) => item.lineGrossValue))},
      ${numericArray(items.map((item) => item.lineNetValuePrimary))},
      ${numericArray(items.map((item) => item.lineGrossValuePrimary))}
    ) AS change(
      id, description, "supplierSku", notes, "priceEstimated", quantity, "taxRate", "unitPrice", "unitGrossPrice",
      "lineNetValue", "lineGrossValue", "lineNetValuePrimary", "lineGrossValuePrimary"
    )
    WHERE item.id = change.id AND item."purchaseOrderId" = ${orderId}
  `;
}
