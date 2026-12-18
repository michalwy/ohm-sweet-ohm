import { z } from "zod";

import { INVENTORY_ADJUSTMENT_REASONS } from "@/lib/adjustmentReasons";
import { listPageInputShape, listPageOutputSchema } from "@/server/api/listSchemas";
import { defineOperation } from "@/server/api/operations";
import { linkedRecord } from "@/server/api/recordLinks";
import { requestIdSchema } from "@/server/api/requestId";

/**
 * Inventory — stock movements and balances — in the API and MCP (#280). Pure, so unit tests and
 * the OpenAPI document can load it; the implementations are in `inventoryApi.ts`, and the server
 * actions in `entryActions.ts` validate their input through the same schemas.
 */

export const INVENTORY_ENTRY_TYPES = ["RECEIPT", "ISSUE", "TRANSFER", "ADJUSTMENT"] as const;

const partIdSchema = z.string().min(1).describe("Part id.");

const quantitySchema = z
  .string()
  .describe("A decimal number as a string, e.g. \"10\" or \"2.5\".");

const entryTypeSchema = z
  .enum(INVENTORY_ENTRY_TYPES)
  .describe(
    "RECEIPT: stock arrives at toLocationId. ISSUE: stock leaves fromLocationId. TRANSFER: stock moves from fromLocationId to toLocationId. ADJUSTMENT: a correction at toLocationId; a negative quantity lowers the stock there."
  );

const adjustmentReasonSchema = z
  .enum(INVENTORY_ADJUSTMENT_REASONS)
  .describe("Why an adjustment changed the stock: LOST, DAMAGED, FOUND, STOCK_TAKE or OTHER.");

export const inventoryEntrySchema = z.object({
  id: z.string().describe("The entry's id."),
  partId: z.string().describe("The part moved."),
  entryType: z.enum(INVENTORY_ENTRY_TYPES).describe("The kind of movement."),
  quantity: z
    .string()
    .describe("The quantity moved, a decimal string; negative only for an adjustment that lowers stock."),
  fromLocationId: z.string().nullable().describe("Where the stock left; null for a receipt or adjustment."),
  fromLocationName: z.string().nullable().describe("That location's own name; null when none."),
  toLocationId: z.string().nullable().describe("Where the stock arrived; null for an issue."),
  toLocationName: z.string().nullable().describe("That location's own name; null when none."),
  adjustmentReason: adjustmentReasonSchema
    .nullable()
    .describe("Why an adjustment changed the stock (LOST, DAMAGED, FOUND, STOCK_TAKE, OTHER); null for any other movement."),
  unitCost: z.string().nullable().describe("Net cost per unit, primary currency; null when unknown."),
  costFromAverage: z.boolean().describe("unitCost is the part's average: the movement had no cost."),
  note: z.string().nullable().describe("The note recorded with the movement; null when none."),
  createdAt: z.iso.datetime().describe("When the movement was recorded (ISO 8601, UTC)."),
  authorName: z
    .string()
    .nullable()
    .describe("Who recorded it; null when it was recorded by the system or the user is gone."),
  exchangeRate: z
    .object({
      rate: z.string().describe("1 currency in the primary currency."),
      currency: z.string().describe("The cost's currency."),
      source: z.enum(["PROVIDER", "MANUAL"]).describe("PROVIDER (ECB reference rates) or MANUAL (typed by hand)."),
      date: z.string().describe("The day the rate is for, YYYY-MM-DD.")
    })
    .nullable()
    .describe("For a receipt costed in another currency: the rate that converted its cost; else null."),
  purchaseOrder: linkedRecord(
    "purchase-order",
    z.object({
      id: z.string().describe("The order's id."),
      orderNumber: z.string().nullable().describe("Its number; null when none."),
      itemId: z.string().describe("The order item received.")
    })
  )
    .nullable()
    .describe("The order whose receipt booked the movement; else null."),
  build: linkedRecord(
    "build",
    z.object({
      id: z.string().describe("Build id."),
      designName: z.string().describe("Its design's name."),
      revisionNumber: z.number().int().describe("Its design revision.")
    })
  )
    .nullable()
    .describe("The build whose assembly or output booked the movement; else null.")
});

export const createInventoryEntryOperation = defineOperation({
  name: "create_inventory_entry",
  description:
    "Record a stock movement of a part: receipt, issue, transfer or adjustment, at assignable, unarchived locations. Stock never goes below zero (insufficient-stock); an issue or negative adjustment cannot take stock a started build reserved (stock-reserved-by-build, details give the free quantity and builds); a transfer carries reservations along; fractions only for divisible parts. Stock brought in without a cost is valued at the average.",
  permission: "inventory:write",
  input: z.object({
    partId: partIdSchema,
    entryType: entryTypeSchema,
    quantity: quantitySchema.describe(
      "The quantity, a decimal string other than zero (e.g. \"10\" or \"2.5\"); only an adjustment may be negative."
    ),
    fromLocationId: z
      .string()
      .min(1)
      .nullish()
      .describe("The source location: required for ISSUE and TRANSFER, absent otherwise."),
    toLocationId: z
      .string()
      .min(1)
      .nullish()
      .describe("The destination location: required for RECEIPT, TRANSFER and ADJUSTMENT, absent for ISSUE."),
    adjustmentReason: adjustmentReasonSchema
      .nullish()
      .describe(
        "Why an ADJUSTMENT changes the stock: LOST or DAMAGED (negative only), FOUND (positive only), STOCK_TAKE or OTHER; OTHER when omitted (invalid-adjustment-reason-sign, invalid-adjustment-reason)."
      ),
    note: z.string().nullish().describe("An optional note recorded with the movement, for any reason."),
    requestId: requestIdSchema
  }),
  output: inventoryEntrySchema
});

export const listInventoryEntriesOperation = defineOperation({
  name: "list_inventory_entries",
  description:
    "A part's stock movement history, newest first unless sortDir is \"asc\", one page at a time; adjustmentReason lists only the adjustments made for that reason.",
  permission: "inventory:read",
  input: z.object({
    ...listPageInputShape,
    sortDir: z
      .enum(["asc", "desc"])
      .optional()
      .describe("\"desc\" (newest first) when omitted; \"asc\" for oldest first."),
    partId: partIdSchema,
    adjustmentReason: adjustmentReasonSchema
      .optional()
      .describe("Only the adjustments made for this reason; every movement when omitted.")
  }),
  output: listPageOutputSchema(inventoryEntrySchema)
});

const stockBalanceShape = {
  locationId: z.string().describe("The location holding the stock."),
  locationPath: z.string().describe("The location's full path from the top level."),
  quantity: z.string().describe("The stock there, a decimal string: the balance of every movement."),
  availableQuantity: z
    .string()
    .describe("The stock there not held by a running build's reservation, a decimal string.")
};

export const getPartStockBalancesOperation = defineOperation({
  name: "get_part_stock_balances",
  description:
    "Where a part's stock is: its balance and available quantity per location, for every location any movement of the part touched (a balance may be zero).",
  permission: "inventory:read",
  input: z.object({ partId: partIdSchema }),
  output: z.object({
    items: z.array(z.object(stockBalanceShape)).describe("One row per location, sorted by path.")
  })
});

export const getLocationStockOperation = defineOperation({
  name: "get_location_stock",
  description:
    "Which parts are stored at a location — and, with includeSublocations, anywhere below it — one row per part and location with non-zero stock. Archived locations keep showing their stock.",
  permission: "inventory:read",
  input: z.object({
    id: z.string().min(1).describe("The location's id."),
    includeSublocations: z
      .boolean()
      .optional()
      .describe("Also list the stock of every location below this one; false when omitted.")
  }),
  output: z.object({
    items: z
      .array(
        z.object({
          partId: z.string().describe("Part id."),
          catalogNumber: z.string().describe("Catalog number."),
          manufacturerName: z.string().describe("The part's manufacturer."),
          description: z.string().nullable().describe("The part's description; null when none."),
          ...stockBalanceShape,
          locationPath: z
            .string()
            .describe("Where the stock sits relative to the requested location; its own name for stock held directly.")
        })
      )
      .describe("Stock held directly first, then by path, manufacturer and catalog number.")
  })
});

const stockValuePartSchema = z.object({
  partId: z.string().describe("Part id."),
  catalogNumber: z.string().describe("Catalog number."),
  manufacturerName: z.string().describe("The part's manufacturer."),
  description: z.string().nullable().describe("The part's description; null when none."),
  quantity: z.string().describe("On-hand quantity in this group."),
  unitCost: z.string().describe("Average net unit cost, primary currency."),
  value: z.string().describe("quantity × unitCost, 2 decimals.")
});

const stockValueGroupShape = {
  value: z.string().describe("The group's value, 2 decimals."),
  partCount: z.number().int().describe("Costed parts in the value."),
  parts: z
    .array(stockValuePartSchema)
    .optional()
    .describe("Its parts, highest value first; only with includeParts.")
};

export const getStockValueReportOperation = defineOperation({
  name: "get_stock_value_report",
  description:
    "Net value of on-hand stock (quantity × the part's average net cost) in the primary currency: total, per primary category and per storage location. Parts with stock but no average cost are left out and listed in partsWithoutCost.",
  permission: "inventory:read",
  input: z.object({
    includeParts: z
      .boolean()
      .optional()
      .describe(
        "Also list, in every category and location, the parts that make up its value; false when omitted (the totals and the parts without cost are always returned)."
      )
  }),
  output: z.object({
    currency: z.string().describe("The workspace's primary currency (ISO 4217) all values are in."),
    totalValue: z
      .string()
      .describe("The value of all costed on-hand stock, rounded to 2 decimal places."),
    partCount: z.number().int().describe("How many parts with stock and an average cost are counted."),
    categories: z
      .array(
        z.object({
          categoryId: z
            .string()
            .nullable()
            .describe("The primary category's id; null for parts without a primary category."),
          categoryPath: z
            .string()
            .nullable()
            .describe("The category's full path from the top level; null for parts without one."),
          ...stockValueGroupShape
        })
      )
      .describe("One row per primary category holding costed stock, highest value first."),
    locations: z
      .array(
        z.object({
          locationId: z.string().describe("The storage location holding the stock."),
          locationPath: z.string().describe("The location's full path from the top level."),
          ...stockValueGroupShape
        })
      )
      .describe(
        "One row per storage location directly holding costed stock (not rolled up into parent locations), highest value first."
      ),
    partsWithoutCost: z
      .array(
        z.object({
          partId: z.string().describe("Part id."),
          catalogNumber: z.string().describe("Catalog number."),
          manufacturerName: z.string().describe("The part's manufacturer."),
          description: z.string().nullable().describe("The part's description; null when none."),
          quantity: z.string().describe("The part's on-hand quantity, a decimal string.")
        })
      )
      .describe("Parts that have stock but no average cost, so are left out of every value; by manufacturer and catalog number.")
  })
});

// Short descriptions: these fields are written out in every section of the report (#468).
const integrityPartShape = {
  partId: z.string().describe("Part id."),
  catalogNumber: z.string().describe("Catalog number."),
  manufacturerName: z.string().describe("Manufacturer.")
};

const integrityLocationShape = {
  ...integrityPartShape,
  locationId: z.string().describe("Location id."),
  locationName: z.string().describe("Location name.")
};

function integritySection<T extends z.ZodType>(row: T, what: string) {
  return z.object({
    rows: z.array(row).describe(`${what}, at most 500.`),
    total: z.number().int().describe("Rows in all.")
  });
}

/**
 * The workspace's stock integrity report (#422, #547). Needs the user's administrative role in the
 * workspace, as its settings do (`workspace-requires-admin`); it reads and never writes.
 */
export const getStockIntegrityReportOperation = defineOperation({
  name: "get_stock_integrity_report",
  description:
    "Read-only check of the workspace's stored stock figures: each stored quantity (stock, on order, planned, allocated, reserved, in production; stock per location) against the value recomputed from movements, orders, shopping lists and builds, only where they differ; plus negative location balances, orders fully received but not marked received, NaN values, over-reserved locations, reservations without a location, and order items whose received quantity differs from their receipts. Needs the user's administrative role in the workspace (workspace-requires-admin).",
  permission: "workspace:read",
  input: z.object({}),
  output: z.object({
    consistent: z.boolean().describe("True when every section is empty."),
    partQuantities: integritySection(
      z.object({
        ...integrityPartShape,
        field: z
          .enum(["currentStock", "onOrderQty", "plannedQty", "allocatedQty", "reservedQty", "inProductionQty"])
          .describe("The stored quantity that differs."),
        stored: z.string().describe("The stored value, as a decimal string."),
        expected: z.string().describe("The value recomputed from its source, as a decimal string.")
      }),
      "Part quantities whose stored value differs from the recomputed one"
    ),
    locationStock: integritySection(
      z.object({
        ...integrityLocationShape,
        stored: z.string().describe("The stored balance at the location."),
        expected: z.string().describe("The sum of the movements into and out of the location.")
      }),
      "Per-location balances that differ from their movements"
    ),
    negativeLocationBalances: integritySection(
      z.object({ ...integrityLocationShape, quantity: z.string().describe("The stored, negative balance.") }),
      "Stored per-location balances below zero"
    ),
    unclosedReceivedOrders: integritySection(
      z.object({
        orderId: z.string().describe("Purchase order id."),
        orderNumber: z.string().nullable().describe("The order number; null when it has none."),
        supplierName: z.string().describe("The supplier."),
        status: z.string().describe("The order's status (DRAFT or ORDERED)."),
        itemCount: z.number().int().describe("How many items the order has.")
      }),
      "Orders whose items are all received but that are not marked received"
    ),
    notANumber: integritySection(
      z.object({
        record: z.string().describe("The table, e.g. Part."),
        recordId: z.string().describe("The row's id."),
        field: z.string().describe("The column.")
      }),
      "Stored numbers that are NaN"
    ),
    overReservedLocations: integritySection(
      z.object({
        ...integrityLocationShape,
        reserved: z.string().describe("Reserved there by started builds."),
        stored: z.string().describe("The stored balance there.")
      }),
      "Locations holding less than started builds reserve there"
    ),
    unlocatedReservations: integritySection(
      z.object({
        ...integrityPartShape,
        buildId: z.string().describe("Build id."),
        reserved: z.string().describe("Reserved without a location.")
      }),
      "Started builds' reservations without a source location"
    ),
    orderItemReceipts: integritySection(
      z.object({
        ...integrityPartShape,
        orderId: z.string().describe("Purchase order id."),
        orderNumber: z.string().nullable().describe("Order number; null when none."),
        itemId: z.string().describe("Order item id."),
        received: z.string().describe("Its received quantity."),
        booked: z.string().describe("Sum of the receipts naming it.")
      }),
      "Order items whose received quantity differs from the receipts naming them"
    )
  })
});

export const STOCK_TAKE_PROBLEMS = [
  "invalid-quantity",
  "fractional-quantity-not-allowed",
  "stock-reserved-by-build"
] as const;

export const postStockTakeOperation = defineOperation({
  name: "post_stock_take",
  description:
    "Count parts at an assignable location (get_location_stock gives what is recorded): each count that differs becomes a STOCK_TAKE adjustment, all or none; parts not sent stay as they are. previewOnly records nothing. A line with a problem blocks posting (stock-take-blocked).",
  permission: "inventory:write",
  input: z.object({
    id: z.string().min(1).describe("The location's id."),
    counts: z
      .array(
        z.object({
          partId: partIdSchema,
          countedQuantity: quantitySchema.describe("What was counted there, 0 or more."),
          recordedQuantity: quantitySchema
            .nullish()
            .describe("The recorded quantity it was counted against; if it has changed, nothing is posted (stock-changed-during-count).")
        })
      )
      .min(1)
      .describe("Each part once; also parts not recorded there."),
    note: z.string().nullish().describe("An optional note for every adjustment."),
    previewOnly: z.boolean().optional().describe("Only return the differences; false when omitted.")
  }),
  output: z.object({
    posted: z.boolean().describe("Whether the adjustments were recorded."),
    adjustmentCount: z.number().int().describe("Counted parts with a difference."),
    lines: z
      .array(
        z.object({
          partId: z.string(),
          catalogNumber: z.string(),
          recordedQuantity: z.string(),
          countedQuantity: z.string(),
          difference: z.string().describe("counted − recorded"),
          reservedQuantity: z.string().describe("Held there by started builds: the lowest count allowed."),
          problem: z.enum(STOCK_TAKE_PROBLEMS).nullable()
        })
      )
      .describe("Per counted part.")
  })
});
