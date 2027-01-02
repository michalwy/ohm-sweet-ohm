import { requestIdSchema } from "@/server/api/requestId";
import { z } from "zod";

import { listPageInputShape, listPageOutputSchema } from "@/server/api/listSchemas";
import { linkedRecord } from "@/server/api/recordLinks";
import { EQUIPMENT_STATES, MAX_WARRANTY_MONTHS } from "@/lib/equipment";
import { EQUIPMENT_RECORDS_CHOICES, MAX_NEW_EQUIPMENT_RECORDS } from "@/lib/orderEquipment";
import { PARCEL_CARRIERS } from "@/lib/parcels";
import { STOCK_CONDITIONS } from "@/lib/stockConditions";
import { defineOperation } from "@/server/api/operations";
import { partLifecycleStatusSchema } from "@/server/parts/partLifecycleSchema";

/**
 * Purchase orders in the API and MCP (#282). Pure, so unit tests and the OpenAPI document can load
 * it; the implementations are in `purchaseOrderApi.ts`, over the same domain functions
 * (`purchaseOrderMutations.ts`, `exchangeRates.ts`) as the server actions in
 * `purchaseOrderActions.ts`.
 *
 * Money and quantities are decimal strings, so no precision is lost. Prices are sent net, or gross on an
 * order in gross price entry mode, whose gross prices are stored as sent (#607, #794); the mode also
 * says which of the two stays when a tax rate changes (#746). As in the UI, an order's currency is fixed
 * once it exists, and its items are priced in it.
 */

const DECIMAL_PATTERN = /^\s*\d+(\.\d+)?\s*$/;
const CURRENCY_PATTERN = /^[A-Z]{3}$/;
const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const DATE_RANGE_FILTER_PATTERN =
  /^(after:\d{4}-\d{2}-\d{2}|before:\d{4}-\d{2}-\d{2}|between:\d{4}-\d{2}-\d{2}:\d{4}-\d{2}-\d{2})$/;
const NUMERIC_FILTER_PATTERN = /^(eq|neq|gt|gte|lt|lte):[^:]+$|^(between|not-between):[^:]+:[^:]+$/;

const lockedAfterReceiptSchema = z
  .boolean()
  .describe(
    "True once anything was received: only what update_purchase_order names can change; it cannot be reverted or deleted (order-locked-after-receipt)."
  );

const statusSchema = z
  .enum(["DRAFT", "ORDERED", "RECEIVED", "CLOSED", "CANCELLED"])
  .describe(
    "ORDERED: on order; RECEIVED: all in; CLOSED: ended part-delivered; CANCELLED: nothing received."
  );

const orderIdSchema = z.string().min(1).describe("Order id.");

const timeZoneSchema = z
  .string()
  .max(64)
  .nullish()
  .describe("Your IANA time zone, e.g. Europe/Warsaw: today's rate is your calendar day's. UTC if left out.");

const rateSourceSchema = z.enum(["PROVIDER", "MANUAL"]).describe("PROVIDER: ECB reference rates; MANUAL: typed by hand.");
const itemIdSchema = z.string().min(1).describe("The purchase order item's id.");
const costIdSchema = z.string().min(1).describe("The additional cost's id.");
const partIdSchema = z.string().min(1).describe("Part id.");

const quantitySchema = z
  .string()
  .regex(DECIMAL_PATTERN)
  .describe("A positive decimal string, e.g. \"2.5\".");

const priceSchema = z
  .string()
  .regex(DECIMAL_PATTERN)
  .describe("E.g. \"0.125\".");

const taxRateSchema = z
  .string()
  .regex(DECIMAL_PATTERN)
  .describe("In percent, 0 to below 100.");

const currencySchema = z
  .string()
  .regex(CURRENCY_PATTERN)
  .describe("An ISO 4217 currency code, e.g. \"EUR\".");

const optionalText = (description = "") =>
  z
    .string()
    .nullable()
    .describe(`${description} Trimmed; empty or null clears it.`.trim());

const totalsShape = {
  totalNetValue: z.string().nullable().describe("Net total of the priced items and additional costs, in the order's currency."),
  totalGrossValue: z.string().nullable().describe("Gross total, in the order's currency."),
  totalNetValuePrimary: z
    .string()
    .nullable()
    .describe("In the primary currency; null without an exchange rate."),
  totalGrossValuePrimary: z
    .string()
    .nullable()
    .describe("In the primary currency; null without an exchange rate.")
};

export const purchaseOrderSummarySchema = linkedRecord("purchase-order", z.object({
  id: z.string(),
  supplierId: z.string(),
  supplierName: z.string(),
  status: statusSchema,
  orderNumber: z.string().nullable().describe("The workspace's own order number, e.g. PO-2026-001."),
  supplierOrderNumber: z.string().nullable().describe("The supplier's number for this order."),
  platform: z.string().nullable().describe("Marketplace it was bought through, e.g. Allegro."),
  currency: z.string().nullable(),
  taxRate: z.string().nullable().describe("The order's default tax rate, in percent."),
  priceEntryMode: z.enum(["net", "gross"]).describe("Whether the UI shows and takes prices net or gross."),
  orderedAt: z.iso.datetime().nullable(),
  receivedAt: z.iso.datetime().nullable().describe("When it was received in full or closed."),
  notes: z.string().nullable(),
  createdByName: z.string().nullable().describe("Name of the user who created it; null when unknown."),
  itemCount: z.number().int(),
  lockedAfterReceipt: lockedAfterReceiptSchema,
  ...totalsShape,
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime()
}));

export const purchaseOrderItemSchema = z.object({
  id: z.string(),
  partId: z.string().nullable().describe("The part bought; null for a free-text or equipment item."),
  partCatalogNumber: z.string().nullable(),
  partDescription: z.string().nullable(),
  manufacturerName: z.string().nullable(),
  partLifecycleStatus: partLifecycleStatusSchema,
  description: z.string().nullable().describe("A free-text or equipment item's."),
  isEquipment: z.boolean().describe("Workshop equipment: receiving makes equipment records of it."),
  equipmentId: z.string().nullable().describe("The equipment record that more is bought of."),
  equipmentName: z.string().nullable(),
  sourceShoppingListItemId: z
    .string()
    .nullable()
    .describe("What it was converted from; null when added directly."),
  quantity: z.string().describe("How many are ordered, as a decimal string."),
  receivedQuantity: z.string().describe("How many arrived so far, replacements included."),
  returnedQuantity: z.string().describe("How many went back to the supplier."),
  goneQuantity: z.string().describe("How many of the received were gone when entered, so never in stock."),
  outstandingQuantity: z.string().describe("How many are still to come, replacements included."),
  supplierSku: z.string().nullable().describe("The supplier's catalog number for it."),
  unitPrice: z.string().nullable().describe("Net unit price; null when not priced."),
  unitGrossPrice: z.string().nullable().describe("Gross unit price as entered; null for a price entered net."),
  priceEstimated: z.boolean().describe("The price is a shopping list's estimate, still to be checked."),
  lineNetValue: z.string().nullable().describe("Net line total."),
  lineGrossValue: z.string().nullable().describe("Gross line total."),
  lineNetValuePrimary: z.string().nullable().describe("In the primary currency."),
  lineGrossValuePrimary: z.string().nullable().describe("In the primary currency."),
  currency: z.string().nullable().describe("Null: the order's."),
  taxRate: z.string().nullable().describe("The item's own tax rate; null means the order's."),
  notes: z.string().nullable(),
  partDefaultLocationId: z
    .string()
    .nullable()
    .describe(
      "Where receiving usually puts it; when null, the UI preselects the workspace's defaultLocationId (get_workspace)."
    ),
  partCurrentStock: z.string().nullable().describe("How many of the part are in stock now.")
});

const purchaseOrderReturnSchema = z.object({
  id: z.string(),
  itemId: z.string(),
  quantity: z.string(),
  replacement: z.boolean().describe("A replacement was agreed; else the money comes back."),
  awaitedQuantity: z.string().describe("Replacements still to come."),
  replacedQuantity: z.string().describe("Replacements received."),
  reason: z.string().nullable(),
  locationName: z.string().nullable().describe("Where they were taken from."),
  condition: z.enum(STOCK_CONDITIONS).nullable(),
  equipmentId: z.string().nullable().describe("The equipment record they were taken from."),
  equipmentName: z.string().nullable(),
  createdAt: z.iso.datetime(),
  authorName: z.string().nullable(),
  undoneAt: z.iso.datetime().nullable().describe("Null while the return stands."),
  undoneByName: z.string().nullable(),
  undoable: z.boolean().describe("False once undone, and for old returns.")
});

const purchaseOrderReceiptSchema = z.object({
  id: z.string(),
  receivedAt: z.iso.datetime().describe("When it arrived; createdAt is when it was entered."),
  createdAt: z.iso.datetime(),
  authorName: z.string().nullable(),
  undoneAt: z.iso.datetime().nullable().describe("Null while the receipt stands."),
  undoneByName: z.string().nullable(),
  lines: z.array(
    z.object({
      itemId: z.string(),
      quantity: z.string(),
      goneQuantity: z.string(),
      replacement: z.boolean().describe("Came for returned pieces."),
      locationName: z.string().nullable(),
      condition: z.enum(STOCK_CONDITIONS).nullable()
    })
  )
});

export const additionalCostSchema = z.object({
  id: z.string(),
  label: z.string().describe("What it is, e.g. Shipping."),
  amount: z.string().describe("Net amount, in the order's currency."),
  taxRate: z.string().nullable().describe("Its own tax rate; null means the order's."),
  grossAmount: z.string().nullable(),
  amountPrimary: z.string().nullable().describe("In the primary currency."),
  grossAmountPrimary: z.string().nullable().describe("In the primary currency."),
  entered: z
    .object({ currency: z.string(), amount: z.string(), grossAmount: z.string() })
    .nullable()
    .describe("As entered, when not in the order's currency."),
  exchangeRate: z
    .object({ rate: z.string(), source: z.enum(["PROVIDER", "MANUAL"]), date: z.string() })
    .nullable()
    .describe("Its own rate to the primary currency; null for the order's, or none."),
  afterReceipt: z
    .object({ inStock: z.string(), awaitingReceipt: z.string(), onOrderOnly: z.string() })
    .nullable()
    .describe("For one added after a receipt: how much of amountPrimary went onto stock, waits for pieces to come, and stays on the order only.")
});

const parcelSchema = z.object({
  carrier: z.enum(PARCEL_CARRIERS),
  trackingNumber: z.string().nullable(),
  trackingUrl: z.string().nullable().describe("The page to look at it on.")
});

/** The parcels as a whole are sent, so none needs an id. */
const newParcelSchema = z.object({
  carrier: z.enum(PARCEL_CARRIERS),
  trackingNumber: z.string().nullish().describe("Optional for OTHER only."),
  trackingUrl: z.string().nullish().describe("For OTHER: its http(s) tracking page. Ignored for the rest, worked out from the number.")
});

const orderEquipmentSchema = z.object({
  itemId: z.string(),
  receiptId: z.string().nullable(),
  equipmentId: z.string(),
  equipmentName: z.string(),
  state: z.enum(EQUIPMENT_STATES),
  quantity: z.number().int().describe("How many pieces of the item went into the record."),
  isNew: z.boolean().describe("The record was made for them."),
  addedLater: z.boolean().describe("By add_received_item_to_equipment.")
});

export const purchaseOrderSchema = linkedRecord("purchase-order", z.object({
  id: z.string(),
  supplierId: z.string(),
  supplierName: z.string(),
  sourceShoppingListId: z
    .string()
    .nullable()
    .describe("What it was created from; null when created directly."),
  status: statusSchema,
  orderNumber: z.string().nullable().describe("The workspace's own order number."),
  supplierOrderNumber: z.string().nullable().describe("The supplier's number for this order."),
  platform: z.string().nullable().describe("Marketplace it was bought through, e.g. Allegro."),
  currency: z.string().nullable(),
  taxRate: z.string().nullable().describe("The order's default tax rate, in percent."),
  priceEntryMode: z.enum(["net", "gross"]).describe("Whether the UI shows and takes prices net or gross."),
  supplierDefaultTaxRate: z.string().nullable(),
  supplierDefaultPriceEntryMode: z.string().nullable(),
  orderedAt: z.iso.datetime().nullable(),
  notes: z.string().nullable(),
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
  ...totalsShape,
  additionalCosts: z.array(additionalCostSchema).describe("Shipping, customs and other costs, oldest first."),
  additionalCostsLocked: z
    .boolean()
    .describe("True once anything was received: the costs there can no longer change, new ones can still be added."),
  estimatedExchangeRate: z
    .object({
      rate: z.string().describe("1 of the order's currency in the primary currency."),
      source: rateSourceSchema,
      date: z.string().describe("The day the rate is for, YYYY-MM-DD.")
    })
    .nullable()
    .describe(
      "For an order not in the primary currency: the latest rate up to its order date (today for a draft). Receipts use their own day's rate."
    ),
  lockedAfterReceipt: lockedAfterReceiptSchema,
  items: z.array(purchaseOrderItemSchema).describe("Oldest first."),
  receipts: z.array(purchaseOrderReceiptSchema).describe("Deliveries, in the order entered; see undo_purchase_order_receipt."),
  returns: z.array(purchaseOrderReturnSchema).describe("What went back to the supplier, oldest first."),
  equipment: z.array(orderEquipmentSchema).describe("The equipment records that received items went into."),
  parcels: z.array(parcelSchema)
}));

const itemPriceFields = {
  supplierSku: optionalText("The supplier's catalog number.").optional(),
  unitPrice: priceSchema.nullable().optional().describe("Net unit price; null clears the price."),
  lineNetTotal: priceSchema
    .nullable()
    .optional()
    .describe(
      "Net line total, kept exactly instead of unit price × quantity. Sent without unitPrice, the unit price is derived from it."
    ),
  unitGrossPrice: priceSchema
    .nullable()
    .optional()
    .describe(
      "Gross unit price, kept exactly, on a gross order only (invalid-gross-amount-on-net-order) and in place of net ones (invalid-net-and-gross-amounts)."
    ),
  lineGrossTotal: priceSchema.nullable().optional().describe("Gross line total, as unitGrossPrice."),
  taxRate: taxRateSchema.nullable().optional().describe("The item's own tax rate; null means the order's."),
  notes: optionalText().optional()
};

const newItemFields = {
  partId: partIdSchema.nullish().describe("The part to buy; leave out for a free-text or equipment item."),
  description: optionalText("A free-text or equipment item's name; needed without partId and equipmentId.").optional(),
  isEquipment: z.boolean().optional().describe("Workshop equipment, in whole pieces: receiving makes records of it."),
  equipmentId: z.string().nullish().describe("The equipment record to buy more of, e.g. more of the same probes."),
  quantity: quantitySchema,
  ...itemPriceFields
};

/** The fields of one item of several, described once, by the operation that adds a single one. */
const newItemOfSeveralSchema = z.object({
  partId: z.string().min(1).nullish(),
  description: z.string().nullish(),
  isEquipment: z.boolean().optional(),
  equipmentId: z.string().nullish(),
  quantity: z.string().regex(DECIMAL_PATTERN),
  supplierSku: z.string().nullish(),
  unitPrice: z.string().regex(DECIMAL_PATTERN).nullish(),
  lineNetTotal: z.string().regex(DECIMAL_PATTERN).nullish(),
  unitGrossPrice: z.string().regex(DECIMAL_PATTERN).nullish(),
  lineGrossTotal: z.string().regex(DECIMAL_PATTERN).nullish(),
  taxRate: z.string().regex(DECIMAL_PATTERN).nullish(),
  notes: z.string().nullish()
} satisfies Record<keyof typeof newItemFields, z.ZodType>);

export const listPurchaseOrdersOperation = defineOperation({
  name: "list_purchase_orders",
  description:
    "List the workspace's purchase orders, one page at a time, with the purchase orders list's search, filters and sorting. get_purchase_order returns an order's items and additional costs.",
  permission: "purchase-orders:read",
  input: z.object({
    ...listPageInputShape,
    sortBy: z
      .enum([
        "supplierName",
        "orderNumber",
        "status",
        "itemCount",
        "createdAt",
        "totalNetValue",
        "totalGrossValue",
        "totalNetValuePrimary",
        "totalGrossValuePrimary",
        "orderedAt",
        "receivedAt"
      ])
      .optional()
      .describe("Sort key; createdAt when omitted."),
    sortDir: z
      .enum(["asc", "desc"])
      .optional()
      .describe("Omitted: newest first for createdAt, else ascending."),
    searchQuery: z
      .string()
      .nullish()
      .describe("Text in the order number, notes, platform, supplier name or a tracking number, ignoring case."),
    status: statusSchema.nullish().describe("Only orders in this status."),
    supplierId: z.string().nullish().describe("Only orders from this supplier organization."),
    platform: z.string().nullish().describe("Only orders through this platform (any case)."),
    orderedAt: z
      .string()
      .regex(DATE_RANGE_FILTER_PATTERN)
      .nullish()
      .describe(
        "Ordered in a range of UTC days: \"after:YYYY-MM-DD\", \"before:YYYY-MM-DD\" or \"between:YYYY-MM-DD:YYYY-MM-DD\"."
      ),
    receivedAt: z
      .string()
      .regex(DATE_RANGE_FILTER_PATTERN)
      .nullish()
      .describe("Only orders received in a date range, written as orderedAt."),
    totalNetValue: z
      .string()
      .regex(NUMERIC_FILTER_PATTERN)
      .nullish()
      .describe(
        "Net total: \"<op>:<value>\" (op eq, neq, gt, gte, lt, lte; e.g. \"gte:100\"), \"between:<min>:<max>\" or \"not-between:<min>:<max>\". neq and not-between include orders without a total; a value that is not a number is refused (invalid-total-net-value-filter)."
      )
  }),
  output: listPageOutputSchema(purchaseOrderSummarySchema)
});

export const getPurchaseOrderOperation = defineOperation({
  name: "get_purchase_order",
  description: 
    "One purchase order of the workspace, by id, with its items, additional costs and totals. Tools that change an order answer only its summary.",
  permission: "purchase-orders:read",
  input: z.object({ orderId: orderIdSchema }),
  output: purchaseOrderSchema
});

export const createPurchaseOrderOperation = defineOperation({
  name: "create_purchase_order",
  description:
    "Create an empty draft purchase order for a supplier (see search_suppliers). A field left out gets its default: the next order number, and the supplier's currency, tax rate and price entry mode, else the workspace's. Send null for no value.",
  permission: "purchase-orders:write",
  input: z.object({
    supplierId: z.string().min(1).describe("The supplier organization's id."),
    orderNumber: optionalText(
      "The order number, unique in the workspace (else duplicate-order-number); the next free PO-<year>-<n> when empty."
    ).optional(),
    currency: currencySchema
      .nullable()
      .optional()
      .describe("The order's currency; it cannot change once the order exists. Items are priced in it."),
    taxRate: taxRateSchema.nullable().optional().describe("The order's default tax rate."),
    priceEntryMode: z
      .enum(["net", "gross"])
      .nullable()
      .optional()
      .describe("Whether the UI shows and takes prices net or gross."),
    platform: optionalText("Marketplace it is bought through.").optional(),
    notes: optionalText().optional()
  }),
  output: purchaseOrderSchema
});

export const updatePurchaseOrderOperation = defineOperation({
  name: "update_purchase_order",
  description:
    "Change a purchase order. Only the fields sent change; null clears a field. The currency is fixed. orderedAt re-converts its prices at that day's exchange rate. After a receipt (lockedAfterReceipt) only notes, supplierOrderNumber, platform, parcels and pricesChecked can be sent (else order-locked-after-receipt); a received or closed order takes the same but pricesChecked (else order-already-received, order-closed), a cancelled one nothing.",
  permission: "purchase-orders:write",
  input: z.object({
    orderId: orderIdSchema,
    supplierId: z.string().min(1).optional().describe("Another supplier organization."),
    orderNumber: optionalText(
      "The order number, unique in the workspace (else duplicate-order-number)."
    ).optional(),
    supplierOrderNumber: optionalText("The supplier's number for this order.").optional(),
    platform: optionalText("Marketplace it is bought through.").optional(),
    taxRate: taxRateSchema.nullable().optional().describe("The order's default tax rate. A change keeps net prices and works gross ones out again; on a gross order it keeps prices typed gross, and the net ones follow."),
    orderedAt: z.iso
      .datetime()
      .nullable()
      .optional()
      .describe("When it was ordered (ISO 8601); only on an ordered order (order-not-ordered otherwise)."),
    notes: optionalText().optional(),
    pricesChecked: z
      .literal(true)
      .optional()
      .describe("The user confirmed the estimated prices (priceEstimated): clears the mark on every item."),
    parcels: z
      .array(newParcelSchema)
      .optional()
      .describe("All its parcels, replacing those get_purchase_order gives; not on a draft (parcels-not-on-draft).")
  }),
  output: purchaseOrderSchema
});

export const deletePurchaseOrderOperation = defineOperation({
  name: "delete_purchase_order",
  description:
    "Delete a purchase order with nothing received yet (else order-locked-after-receipt), with its items; a cancelled one too. The parts' planned and on-order quantities are put back; shopping list items its items were converted from count as planned again.",
  permission: "purchase-orders:write",
  input: z.object({ orderId: orderIdSchema }),
  output: z.object({ orderId: z.string().describe("The deleted order's id.") })
});

export const addPurchaseOrderItemOperation = defineOperation({
  name: "add_purchase_order_item",
  description:
    "Add one item to a draft purchase order, or to an ordered one with nothing received yet (else order-locked-after-receipt): a part (partId), workshop equipment (isEquipment or equipmentId), or a free-text item (description). For several, use add_purchase_order_items.",
  permission: "purchase-orders:write",
  input: z.object({
    orderId: orderIdSchema,
    ...newItemFields
  }),
  output: z.object({
    itemId: z.string().describe("The new item's id."),
    purchaseOrder: purchaseOrderSchema
  })
});

export const addPurchaseOrderItemsOperation = defineOperation({
  name: "add_purchase_order_items",
  description:
    "Add several lines to a purchase order at once, e.g. a whole invoice; all or none. A line with only partId and quantity adds to the part's item there, if any, keeping its price; any other line becomes an item of its own. A refusal's issues name each bad line (items.0 is the first). Not once anything on the order is received (order-locked-after-receipt).",
  permission: "purchase-orders:write",
  input: z.object({
    orderId: orderIdSchema,
    items: z
      .array(newItemOfSeveralSchema)
      .min(1)
      .describe("The lines, with add_purchase_order_item's fields.")
  }),
  output: z.object({
    addedCount: z.number().int().describe("How many lines were added."),
    itemIds: z.array(z.string()).describe("The id of each line's item, in the order sent."),
    purchaseOrder: purchaseOrderSchema
  })
});

export const updatePurchaseOrderItemOperation = defineOperation({
  name: "update_purchase_order_item",
  description:
    "Change an item of a draft purchase order, or of an ordered one with nothing received yet (else order-locked-after-receipt). Only the fields sent change; null clears a field. Without a quantity or price the line total stays; else it becomes unit price × quantity unless lineNetTotal is sent. A new tax rate alone keeps a price typed gross on a gross order, else the net one.",
  permission: "purchase-orders:write",
  input: z.object({
    orderId: orderIdSchema,
    itemId: itemIdSchema,
    quantity: quantitySchema.optional(),
    description: optionalText("A free-text or equipment item's name.").optional(),
    ...itemPriceFields
  }),
  output: purchaseOrderSchema
});

export const removePurchaseOrderItemOperation = defineOperation({
  name: "remove_purchase_order_item",
  description:
    "Remove an item from a draft purchase order, or from an ordered one with nothing received yet (else order-locked-after-receipt); the part's planned or on-order quantity drops by it, and a shopping list item it was converted from counts as planned again.",
  permission: "purchase-orders:write",
  input: z.object({ orderId: orderIdSchema, itemId: itemIdSchema }),
  output: purchaseOrderSchema
});

const additionalCostFields = {
  label: z.string().describe("What it is, e.g. Shipping; must not be empty."),
  amount: priceSchema.optional().describe("Net amount, more than 0."),
  grossAmount: priceSchema
    .optional()
    .describe("Gross amount in place of the net one, kept exactly, on a gross order only (invalid-gross-amount-on-net-order)."),
  taxRate: taxRateSchema.nullable().optional().describe("Its own tax rate; null means the order's."),
  currency: z
    .string()
    .nullable()
    .optional()
    .describe("Code of the amount's currency, e.g. USD, if not the order's (null); converted at the rate of the day it is entered, or of rateDate."),
  rateDate: z
    .string()
    .nullish()
    .describe("An earlier day (YYYY-MM-DD) whose rate converts it, for a cost in another currency or added after a receipt.")
};

export const addAdditionalCostOperation = defineOperation({
  name: "add_purchase_order_cost",
  description:
    "Add an additional cost (shipping, customs…) to a purchase order. Receiving spreads it over the items' unit costs. Once something was received, also on a received or closed order, it raises the average cost of the order's pieces still in stock instead; the share of used ones stays on the order. May fail with exchange-rate-unavailable, as mark_purchase_order_ordered does.",
  permission: "purchase-orders:write",
  input: z.object({ orderId: orderIdSchema, ...additionalCostFields, timeZone: timeZoneSchema }),
  output: z.object({
    costId: z.string().describe("The new additional cost's id."),
    purchaseOrder: purchaseOrderSchema
  })
});

export const updateAdditionalCostOperation = defineOperation({
  name: "update_purchase_order_cost",
  description:
    "Change an additional cost of a purchase order, until anything is received. Only the fields sent change; null clears the tax rate. Without an amount, a gross order's cost keeps its gross amount.",
  permission: "purchase-orders:write",
  input: z.object({
    orderId: orderIdSchema,
    costId: costIdSchema,
    label: additionalCostFields.label.optional(),
    amount: additionalCostFields.amount,
    grossAmount: additionalCostFields.grossAmount,
    taxRate: additionalCostFields.taxRate,
    currency: additionalCostFields.currency,
    rateDate: additionalCostFields.rateDate
  }),
  output: purchaseOrderSchema
});

export const deleteAdditionalCostOperation = defineOperation({
  name: "delete_purchase_order_cost",
  description:
    "Delete an additional cost of a purchase order, until anything is received. One added after a receipt can go, and the averages go back, unless pieces it raised left stock (cost-pieces-used) or more was received since (cost-followed-by-receipt).",
  permission: "purchase-orders:write",
  input: z.object({ orderId: orderIdSchema, costId: costIdSchema }),
  output: purchaseOrderSchema
});

export const markPurchaseOrderOrderedOperation = defineOperation({
  name: "mark_purchase_order_ordered",
  description:
    "Mark a draft purchase order with at least one item as ordered: its parts move from planned to on order, and prices are converted to the primary currency at the order day's rate. Fails with exchange-rate-unavailable (details: from, to, date) when no rate is known; save one with save_exchange_rate and retry.",
  permission: "purchase-orders:write",
  input: z.object({
    orderId: orderIdSchema,
    orderedAt: z.iso.datetime().optional().describe("When it was placed; now if left out."),
    timeZone: timeZoneSchema.describe("Your IANA time zone, e.g. Europe/Warsaw: the order day is the one there. UTC if left out.")
  }),
  output: purchaseOrderSchema
});

/** What becomes of an equipment item's pieces. */
const equipmentRecordsShape = {
  records: z
    .enum(EQUIPMENT_RECORDS_CHOICES)
    .nullish()
    .describe(
      `EACH: a record for each piece (at most ${MAX_NEW_EQUIPMENT_RECORDS}), for devices; ONE: one record with the quantity, for small accessories; EXISTING: adds to a record, which keeps its location. Omitted: EXISTING when the item or equipmentId names one, else EACH.`
    ),
  equipmentId: z.string().nullish().describe("The record for EXISTING, if not the item's."),
  serialNumbers: z.array(z.string().nullable()).nullish().describe("Of the new records, in order."),
  warrantyMonths: z.number().int().min(1).max(MAX_WARRANTY_MONTHS).nullish().describe("From the day it arrived; or warrantyEndsOn."),
  warrantyEndsOn: z.iso.date().nullish()
};

export const receivePurchaseOrderItemsOperation = defineOperation({
  name: "receive_purchase_order_items",
  description:
    "Receive items of an ordered purchase order, in full or in part, into locations: each becomes a stock receipt with its unit cost (including its share of additional costs). A quantity over the outstanding one all goes into stock, spreads the line's cost over every unit and is listed in overDeliveries. Equipment becomes equipment records instead of stock. When all is received the order becomes RECEIVED.",
  permission: "purchase-orders:write",
  input: z.object({
    orderId: orderIdSchema,
    items: z
      .array(
        z.object({
          itemId: itemIdSchema,
          quantity: quantitySchema.describe("How many arrived; more than outstanding is an over-delivery."),
          goneQuantity: z
            .string()
            .regex(DECIMAL_PATTERN)
            .nullish()
            .describe(
              "How many of quantity are no longer there, for an old purchase: received, but they change neither stock nor average cost."
            ),
          locationId: z
            .string()
            .nullish()
            .describe(
              "Where it goes (not archived). Required for a part, unless all are gone: usually its partDefaultLocationId, else the workspace's defaultLocationId (get_workspace). Optional for new equipment records; not for a free-text item or EXISTING."
            ),
          condition: z.enum(STOCK_CONDITIONS).nullish().describe("The pieces' condition; NEW when omitted."),
          equipment: z
            .object(equipmentRecordsShape)
            .nullish()
            .describe("Only for an equipment item (item-not-equipment).")
        })
      )
      .min(1)
      .describe("The items received in this delivery."),
    timeZone: timeZoneSchema,
    receivedAt: z.iso
      .datetime({ offset: true })
      .nullish()
      .describe(
        "When it arrived, if not now, for the history, the order and the exchange rate; not before the order. The average cost changes from now on: what was used keeps its cost, so enter the oldest delivery first."
      ),
    exchangeRate: z
      .string()
      .regex(DECIMAL_PATTERN)
      .nullish()
      .describe(
        "A rate for this receipt (1 of the order's currency in the primary one), stored as MANUAL; else its day's rate (exchange-rate-unavailable if none)."
      ),
    requestId: requestIdSchema
  }),
  output: z.object({
    overDeliveries: z
      .array(
        z.object({
          itemId: z.string().describe("The item's id."),
          orderedQuantity: z.string().describe("How many were ordered."),
          receivedQuantity: z.string().describe("How many are received now, more than ordered.")
        })
      )
      .describe("Warnings: the items this receipt took beyond their ordered quantity; empty when none."),
    purchaseOrder: purchaseOrderSchema
  })
});

export const returnPurchaseOrderItemOperation = defineOperation({
  name: "return_purchase_order_item",
  description:
    "Send received pieces of an order item back to the supplier, up to receivedQuantity less returnedQuantity and goneQuantity (return-exceeds-received). They leave stock at what they came in at, not at the average. With replacement they are on order again: a RECEIVED or CLOSED order becomes ORDERED until they are received.",
  permission: "purchase-orders:write",
  input: z.object({
    orderId: orderIdSchema,
    itemId: itemIdSchema,
    quantity: quantitySchema,
    locationId: z.string().nullish().describe("Where the pieces are now; only for a part."),
    condition: z
      .enum(STOCK_CONDITIONS)
      .nullish()
      .describe("Their condition; needed when the location holds several (stock-condition-required)."),
    equipmentId: z
      .string()
      .nullish()
      .describe("The equipment record they are in; needed when the item's pieces are in several. All of it back: RETURNED."),
    replacement: z.boolean().optional().describe("true: a replacement comes; false or omitted: the money comes back."),
    reason: z.string().nullish(),
    requestId: requestIdSchema
  }),
  output: purchaseOrderSchema
});

export const addReceivedItemToEquipmentOperation = defineOperation({
  name: "add_received_item_to_equipment",
  description:
    "Make equipment records of what was already received without one: a free-text item of an old order, or equipment received without records. All its received pieces that were not returned get the order's supplier, price and delivery date; the order's figures and status stay. The item is equipment from then on. Refused when none are left (no-pieces-without-record).",
  permission: "purchase-orders:write",
  input: z.object({
    orderId: orderIdSchema,
    itemId: itemIdSchema,
    ...equipmentRecordsShape,
    locationId: z
      .string()
      .nullish()
      .describe(
        "Where new records are kept; it can be set later (update_equipment). Not for EXISTING."
      ),
    timeZone: z.string().max(64).nullish().describe("Your IANA time zone, for the deliveries' days. UTC if left out.")
  }),
  output: purchaseOrderSchema
});

export const undoAddReceivedItemToEquipmentOperation = defineOperation({
  name: "undo_add_received_item_to_equipment",
  description:
    "Undo add_received_item_to_equipment: its records are deleted or as before, and the item is a free-text one again. Refused once their state or quantity changed (added-equipment-changed), one has files (equipment-has-files) or more of it was received as equipment (equipment-received-since).",
  permission: "purchase-orders:write",
  input: z.object({ orderId: orderIdSchema, itemId: itemIdSchema }),
  output: purchaseOrderSchema
});

export const undoPurchaseOrderReceiptOperation = defineOperation({
  name: "undo_purchase_order_receipt",
  description:
    "Undo a delivery received by mistake (receiptId from the order's receipts), whole: its pieces leave stock, average costs are as without it, and the order is ORDERED again. Refused once pieces of a part were taken out of stock since (receipt-pieces-used), are not where it put them (receipt-pieces-moved), its item was received again (receipt-followed-by-receipt) or a cost was added (receipt-followed-by-cost). Equipment records it made are deleted and quantities it added are taken off; refused once their state or quantity changed (receipt-equipment-changed) or one has files (equipment-has-files).",
  permission: "purchase-orders:write",
  input: z.object({ orderId: orderIdSchema, receiptId: z.string().min(1) }),
  output: purchaseOrderSchema
});

export const changePurchaseOrderReceiptDateOperation = defineOperation({
  name: "change_purchase_order_receipt_date",
  description:
    "Correct the day a booked delivery arrived (receiptId from the order's receipts), whatever happened to its pieces since. Only dates change: the receipt's, its movements' and the order's receivedAt; costs, exchange rate and stock stay. Not before the order (invalid-received-date-before-order) nor after the day it was entered (invalid-received-date-after-entry); not an undone one (receipt-already-undone).",
  permission: "purchase-orders:write",
  input: z.object({
    orderId: orderIdSchema,
    receiptId: z.string().min(1),
    receivedAt: z.iso.datetime({ offset: true }),
    timeZone: z.string().max(64).nullish().describe("Your IANA time zone, for the days compared. UTC if left out.")
  }),
  output: purchaseOrderSchema
});

export const undoPurchaseOrderReturnOperation = defineOperation({
  name: "undo_purchase_order_return",
  description:
    "Undo a return recorded by mistake (returnId from the order's returns), whole: its pieces are back where they were, the average cost and the order as without it. Refused once pieces of the part were taken out of stock since (return-pieces-used), its item was received (return-followed-by-receipt) or returned (return-followed-by-return) again, a cost was added (return-followed-by-cost), or the equipment record changed (return-equipment-changed).",
  permission: "purchase-orders:write",
  input: z.object({ orderId: orderIdSchema, returnId: z.string().min(1) }),
  output: purchaseOrderSchema
});

export const closePurchaseOrderOperation = defineOperation({
  name: "close_purchase_order",
  description:
    "End an ordered purchase order after a partial delivery: what was not delivered leaves the parts' on-order quantities and the order becomes CLOSED. Needs something received (order-nothing-received; cancel it instead).",
  permission: "purchase-orders:write",
  input: z.object({ orderId: orderIdSchema }),
  output: purchaseOrderSchema
});

export const cancelPurchaseOrderOperation = defineOperation({
  name: "cancel_purchase_order",
  description:
    "Cancel an ordered purchase order with nothing received (else order-locked-after-receipt; close it instead): its whole quantity leaves the parts' on-order quantities and it becomes CANCELLED.",
  permission: "purchase-orders:write",
  input: z.object({ orderId: orderIdSchema }),
  output: purchaseOrderSchema
});

export const revertPurchaseOrderToDraftOperation = defineOperation({
  name: "revert_purchase_order_to_draft",
  description:
    "Put an ordered purchase order with nothing received yet back to draft (else order-locked-after-receipt): its order date is cleared and its parts move from on order back to planned.",
  permission: "purchase-orders:write",
  input: z.object({ orderId: orderIdSchema }),
  output: purchaseOrderSchema
});

export const listDraftPurchaseOrdersOperation = defineOperation({
  name: "list_draft_purchase_orders",
  description:
    "The workspace's draft purchase orders, newest first: the orders a part can still be added to (with add_purchase_order_item or add_purchase_order_items).",
  permission: "purchase-orders:read",
  input: z.object({}),
  output: z.object({
    items: z.array(
      linkedRecord(
        "purchase-order",
        z.object({
          id: z.string().describe("Order id."),
          orderNumber: z.string().nullable().describe("Its order number."),
          supplierId: z.string().describe("The supplier organization's id."),
          supplierName: z.string().describe("The supplier's name."),
          itemCount: z.number().int().describe("How many items it has.")
        })
      )
    )
  })
});

export const getPartPurchaseHistoryOperation = defineOperation({
  name: "get_part_purchase_history",
  description:
    "A part's purchase history: the latest 50 purchase order items of the part, most recently ordered first, with unit prices.",
  permission: "purchase-orders:read",
  input: z.object({ id: partIdSchema }),
  output: z.object({
    items: z.array(
      z.object({
        orderId: z.string().describe("Order id."),
        orderNumber: z.string().nullable().describe("Its order number."),
        supplierName: z.string().describe("The supplier's name."),
        status: statusSchema,
        orderedAt: z.iso.datetime().nullable().describe("When it was ordered."),
        quantity: z.string().describe("How many were ordered."),
        unitPriceNet: z.string().nullable().describe("Net unit price."),
        unitPriceGross: z.string().nullable().describe("Gross unit price."),
        currency: z.string().nullable().describe("The price's currency."),
        unitPriceNetPrimary: z.string().nullable().describe("Net unit price in the primary currency."),
        unitPriceGrossPrimary: z.string().nullable().describe("Gross unit price in the primary currency.")
      })
    )
  })
});

export const searchSuppliersOperation = defineOperation({
  name: "search_suppliers",
  description:
    "The workspace's supplier organizations (organizations with the supplier role), by name, with the defaults a new purchase order takes from them. With searchQuery, at most 20.",
  permission: "purchase-orders:read",
  input: z.object({
    searchQuery: z
      .string()
      .optional()
      .describe("Only suppliers whose name contains this text, ignoring case.")
  }),
  output: z.object({
    items: z.array(
      z.object({
        id: z.string().describe("The supplier organization's id."),
        name: z.string().describe("Its name."),
        currency: z.string().nullable().describe("Its currency."),
        defaultPriceEntryMode: z.string().nullable().describe("Its default price entry mode, net or gross."),
        defaultTaxRate: z.string().nullable().describe("Its default tax rate, in percent."),
        defaultPlatform: z.string().nullable().describe("Its default marketplace.")
      })
    )
  })
});

export const lookupSupplierItemOperation = defineOperation({
  name: "lookup_supplier_item",
  description:
    "Get the supplier's catalog number (SKU) of a part by its catalog number, from the workspace's active supplier (DigiKey or TME). Answers ok false with a reason when none is active, nothing is found, or the lookup fails.",
  permission: "purchase-orders:write",
  input: z.object({ id: partIdSchema }),
  output: z.object({
    ok: z.boolean().describe("Whether a supplier item was found."),
    supplierSku: z.string().nullable().describe("The supplier's catalog number; null unless ok."),
    reason: z
      .enum(["no-provider", "not-found", "lookup-failed"])
      .nullable()
      .describe("Why nothing was found; null when ok.")
  })
});

const rateFields = {
  from: currencySchema.describe("Its code, e.g. \"USD\"."),
  to: currencySchema.describe("Its code, e.g. \"EUR\"."),
  date: z.string().regex(DATE_PATTERN).describe("The day, YYYY-MM-DD.")
};

export const getExchangeRateOperation = defineOperation({
  name: "get_exchange_rate",
  description:
    "The exchange rate the workspace uses to convert 1 unit of from into to on a day: its manual rate, else the European Central Bank's reference rate (fetched and cached when needed). rate is null when none is known; save one with save_exchange_rate.",
  permission: "purchase-orders:write",
  input: z.object(rateFields),
  output: z.object({
    ...rateFields,
    rate: z.string().nullable().describe("1 from in to, as a decimal string; null when unknown."),
    source: rateSourceSchema.nullable(),
    rateDate: z.string().nullable().describe("The day the figure is for; earlier than date on a weekend or holiday.")
  })
});

export const saveExchangeRateOperation = defineOperation({
  name: "save_exchange_rate",
  description:
    "Save this workspace's manual exchange rate for converting from into to on a day, replacing its earlier one for that day. It applies to this workspace only and wins over the provider's rate.",
  permission: "purchase-orders:write",
  input: z.object({
    ...rateFields,
    rate: z.string().regex(DECIMAL_PATTERN).describe("1 from in to, more than 0, e.g. \"4.2512\".")
  }),
  output: z.object({ ...rateFields, rate: z.string().describe("The saved rate.") })
});
