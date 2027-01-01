import { z } from "zod";

import { CURRENCIES } from "@/app/currencies";
import { EQUIPMENT_STATES, SETTABLE_EQUIPMENT_STATES } from "@/lib/equipment";
import { listPageInputShape, listPageOutputSchema } from "@/server/api/listSchemas";
import { defineOperation } from "@/server/api/operations";

/**
 * Workshop equipment — meters, tools, their accessories — in the API and MCP (#893, ADR 0056). Pure, so
 * unit tests and the OpenAPI document can load it; the implementations are in `equipmentApi.ts`.
 *
 * Equipment is not a part: nothing here reads or writes stock, and no part, BOM or build names it.
 */

const CURRENCY_CODES = CURRENCIES.map((currency) => currency.code) as [
  (typeof CURRENCIES)[number]["code"],
  ...(typeof CURRENCIES)[number]["code"][]
];

/** Fifty years. A lifetime warranty is an end date far away. */
const MAX_WARRANTY_MONTHS = 600;
/** What PostgreSQL's INTEGER holds. */
const MAX_QUANTITY = 2_147_483_647;

const idSchema = z.string().min(1).describe("The equipment record's id.");
const stateSchema = z.enum(EQUIPMENT_STATES);
/** A calendar day. Whether there is such a day is checked by the domain (`invalid-date`): zod's own check is a long pattern. */
const daySchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const optionalText = (description?: string) => {
  const schema = z.string().nullable().optional();
  return description ? schema.describe(description) : schema;
};

const purchaseSchema = z.object({
  supplierId: z.string().nullable(),
  supplierName: z.string().nullable(),
  purchasedOn: z.string().nullable(),
  price: z.string().nullable().describe("For one piece, as typed."),
  currency: z.string().nullable(),
  orderNumber: z.string().nullable()
});

export const equipmentSchema = z.object({
  id: z.string(),
  name: z.string(),
  manufacturerId: z.string().nullable(),
  manufacturerName: z.string().nullable(),
  model: z.string().nullable(),
  category: z.string().nullable(),
  serialNumber: z.string().nullable(),
  quantity: z.number().int().describe("Pieces, all in the one state."),
  state: stateSchema.describe("SOLD, RETIRED and RETURNED (to the supplier) are gone from the workshop."),
  lentTo: z.string().nullable().describe("While LENT."),
  lentUntil: z.string().nullable(),
  locationId: z.string().nullable(),
  locationPath: z.string().nullable(),
  warrantyEndsOn: z.string().nullable().describe("Its last day; null when unknown."),
  manualUrl: z.string().nullable(),
  notes: z.string().nullable(),
  purchase: purchaseSchema
    .nullable()
    .describe("Null when nothing is recorded, or without purchase-orders:read."),
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime()
});

const historyEntrySchema = z.object({
  id: z.string(),
  happenedOn: z.string().nullable().describe("The day given for it; null: the day of recordedAt."),
  recordedAt: z.iso.datetime(),
  authorName: z.string().nullable().describe("Null when unknown."),
  fromState: stateSchema.nullable(),
  toState: stateSchema.nullable(),
  lentTo: z.string().nullable(),
  lentUntil: z.string().nullable(),
  fromLocationId: z.string().nullable(),
  fromLocationPath: z.string().nullable(),
  toLocationId: z.string().nullable(),
  toLocationPath: z.string().nullable(),
  fromQuantity: z.number().int().nullable(),
  toQuantity: z.number().int().nullable(),
  note: z.string().nullable()
});

export const listEquipmentOperation = defineOperation({
  name: "list_equipment",
  description:
    "List the workshop's equipment (meters, tools, their accessories; not parts) by name, one page at a time. Sold, retired and returned records are left out unless states asks for them.",
  permission: "equipment:read",
  input: z.object({
    ...listPageInputShape,
    searchQuery: z
      .string()
      .nullish()
      .describe("Text in the name, manufacturer, model, serial number, category or notes, ignoring case."),
    states: z.array(stateSchema).min(1).optional(),
    category: z.string().nullish().describe("The whole category, ignoring case."),
    locationId: z.string().nullish().describe("Only what is kept there."),
    includeSublocations: z.boolean().optional().describe("With locationId: also in the locations below it."),
    warrantyEndsBefore: daySchema
      .nullish()
      .describe("Only a known warranty that ends before this day, or has ended.")
  }),
  output: listPageOutputSchema(equipmentSchema)
});

export const getEquipmentOperation = defineOperation({
  name: "get_equipment",
  description:
    "One equipment record with its history: every change of state, location and quantity, newest first.",
  permission: "equipment:read",
  input: z.object({ id: idSchema }),
  output: z.object({
    equipment: equipmentSchema,
    history: z
      .array(historyEntrySchema)
      .describe("What an entry did not change is null on both sides; the first has only the new side.")
  })
});

const writableFields = {
  manufacturerName: optionalText("An organization, created when the workspace has none of this name."),
  model: optionalText(),
  category: optionalText("Free text, e.g. \"Oscilloscopes\"; not a part category."),
  serialNumber: optionalText(),
  quantity: z.number().int().min(1).max(MAX_QUANTITY).optional(),
  locationId: optionalText("Where it is kept: a location that holds stock, not archived."),
  warrantyEndsOn: daySchema.nullable().optional(),
  warrantyMonths: z
    .number()
    .int()
    .min(1)
    .max(MAX_WARRANTY_MONTHS)
    .optional()
    .describe("Instead of warrantyEndsOn: counted from purchase.purchasedOn, which has to be known."),
  manualUrl: optionalText("An http(s) address."),
  notes: optionalText(),
  purchase: z
    .object({
      supplierId: optionalText("A supplier organization."),
      purchasedOn: daySchema.nullable().optional().describe("The day it was bought or delivered."),
      price: optionalText("For one piece, a decimal string; needs a currency."),
      currency: z.enum(CURRENCY_CODES).nullable().optional(),
      orderNumber: optionalText()
    })
    .nullable()
    .optional()
};

export const createEquipmentOperation = defineOperation({
  name: "create_equipment",
  description:
    "Record a tool or an instrument of the workshop, as WORKING: one record for each device, or one with a quantity for small alike accessories. Parts for building go to create_part.",
  permission: "equipment:write",
  input: z.object({ name: z.string(), ...writableFields, quantity: writableFields.quantity.describe("1 when omitted.") }),
  output: equipmentSchema
});

export const updateEquipmentOperation = defineOperation({
  name: "update_equipment",
  description:
    "Change an equipment record. Only the fields sent change, in purchase too; null or empty clears one. A change of location or quantity goes into its history. Lending, repair, sale and the like: change_equipment_state.",
  permission: "equipment:write",
  input: z.object({
    id: idSchema,
    name: z.string().optional(),
    ...writableFields,
    changeNote: optionalText("Why the location or the quantity changes, for the history (e.g. one was lost).")
  }),
  output: equipmentSchema
});

export const changeEquipmentStateOperation = defineOperation({
  name: "change_equipment_state",
  description:
    "Change what became of an equipment record, all its pieces together: LENT (to whom, until when), back to WORKING, IN_REPAIR, BROKEN, SOLD or RETIRED. The last two clear its location. LENT again changes the borrower or the day.",
  permission: "equipment:write",
  input: z.object({
    id: idSchema,
    state: z.enum(SETTABLE_EQUIPMENT_STATES),
    lentTo: optionalText("Who has it; required with LENT, and only with it."),
    lentUntil: daySchema.nullable().optional().describe("When it should be back; only with LENT."),
    happenedOn: daySchema.nullable().optional().describe("The day it happened, not in the future; today when omitted."),
    changeNote: optionalText("For the history.")
  }),
  output: equipmentSchema
});

export const deleteEquipmentOperation = defineOperation({
  name: "delete_equipment",
  description:
    "Delete an equipment record with its history, e.g. one made by mistake. What was sold or scrapped is kept on record with change_equipment_state instead.",
  permission: "equipment:write",
  input: z.object({ id: idSchema }),
  output: z.object({ id: z.string() })
});
