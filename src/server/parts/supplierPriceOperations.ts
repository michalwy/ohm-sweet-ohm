import { z } from "zod";

import { defineOperation } from "@/server/api/operations";

/**
 * A part's supplier price list in the API and MCP (#421): `get_part_prices`,
 * `refresh_part_prices` and `set_part_price`, at `/api/v1/parts/{id}/prices`. Pure; the
 * implementations are in `supplierPricesApi.ts`.
 */

const partId = z.string().min(1).describe("Part id.");

const breakSchema = z.object({
  minQuantity: z.string().describe("From this quantity on, a decimal string."),
  unitPrice: z.string().describe("Net unit price, up to 4 decimals.")
});

export const partSupplierPriceEntriesSchema = z
  .array(
    z.object({
      id: z.string().describe("The entry's id."),
      supplierId: z.string().describe("The supplier organization's id."),
      supplierName: z.string().describe("Its name."),
      source: z.enum(["MANUAL", "DIGIKEY", "TME"]).describe("Typed in, or from a lookup."),
      currency: z.string().describe("Currency of the prices."),
      supplierSku: z.string().nullable().describe("The supplier's catalog number."),
      recordedAt: z.string().describe("When recorded (ISO 8601)."),
      breaks: z.array(breakSchema).describe("Quantity breaks, smallest first.")
    })
  )
  .describe("One entry per supplier, by name.");

export const partSupplierPricesSchema = z.object({
  partId: z.string().describe("Part id."),
  prices: partSupplierPriceEntriesSchema,
  digikeyCheckedAt: z.string().nullable().describe("When DigiKey last priced this part; null if never."),
  tmeCheckedAt: z.string().nullable().describe("The same for TME.")
});

export const getPartPricesOperation = defineOperation({
  name: "get_part_prices",
  description:
    "A part's supplier price list: per supplier, quantity breaks with currency and date. Asks no supplier.",
  permission: "parts:read",
  input: z.object({ id: partId }),
  output: partSupplierPricesSchema
});

export const refreshPartPricesOperation = defineOperation({
  name: "refresh_part_prices",
  description:
    "Ask DigiKey and TME (each when set up) for one part's prices and save them; a supplier is skipped within 24 hours of its last ask, both without parts:write. Returns the price list.",
  permission: "parts:read",
  input: z.object({ id: partId }),
  output: partSupplierPricesSchema.extend({
    asked: z.boolean().describe("Whether a supplier was asked now.")
  })
});

export const setPartPriceOperation = defineOperation({
  name: "set_part_price",
  description:
    "Set a part's price at one supplier by hand, replacing that supplier's entry; empty breaks removes it. Returns the price list.",
  permission: "parts:write",
  input: z.object({
    id: partId,
    supplierId: z.string().min(1).describe("The supplier organization's id."),
    currency: z.string().describe("ISO 4217 code, e.g. \"EUR\"."),
    supplierSku: z.string().nullish().describe("The supplier's catalog number."),
    breaks: z.array(breakSchema).describe("Distinct quantities above 0, prices 0 or more.")
  }),
  output: partSupplierPricesSchema
});
