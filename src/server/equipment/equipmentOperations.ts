import { z } from "zod";

import { CURRENCIES } from "@/app/currencies";
import { EQUIPMENT_STATES, MAX_WARRANTY_MONTHS, SETTABLE_EQUIPMENT_STATES } from "@/lib/equipment";
import { listPageInputShape, listPageOutputSchema } from "@/server/api/listSchemas";
import { defineOperation } from "@/server/api/operations";
import { FEEDBACK_ATTACHMENT_NAME_MAX } from "@/server/feedback/feedbackAttachmentPolicy";
import { MCP_CALL_MAX_BYTES } from "@/server/mcp/requestBody";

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

/** What PostgreSQL's INTEGER holds. */
const MAX_QUANTITY = 2_147_483_647;

const idSchema = z.string().min(1);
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
  netPrice: z.string().nullable().describe("For one piece; from an order, with its share of the additional costs."),
  grossPrice: z.string().nullable(),
  taxRate: z.string().nullable().describe("Percent, of a typed price."),
  unmarkedPrice: z.string().nullable().describe("Typed before net and gross were kept: which one is not known."),
  currency: z.string().nullable(),
  netPricePrimary: z.string().nullable().describe("In the primary currency; only from an order."),
  grossPricePrimary: z.string().nullable(),
  orderNumber: z.string().nullable(),
  purchaseOrderId: z.string().nullable().describe("The order it came on; null when typed by hand.")
});

const otherRecordSchema = z.object({ id: z.string(), name: z.string(), serialNumber: z.string().nullable() });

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
  fileCount: z.number().int(),
  mainPictureId: z.string().nullable().describe("One of its files."),
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime()
});

export const equipmentFileSchema = z.object({
  id: z.string(),
  name: z.string(),
  size: z.number().int().describe("Bytes."),
  contentType: z.string().describe("An image type, or application/octet-stream."),
  pictureState: z
    .enum(["PREPARING", "READY", "FAILED"])
    .nullable()
    .describe("Null for other files. A picture can be read once READY, soon after it was added; FAILED: unreadable."),
  isMainPicture: z.boolean(),
  addedByName: z.string().nullable(),
  createdAt: z.iso.datetime()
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
      .describe("What an entry did not change is null on both sides; the first has only the new side."),
    orders: z
      .array(
        z.object({
          purchaseOrderId: z.string(),
          orderNumber: z.string().nullable(),
          supplierName: z.string(),
          receivedAt: z.string().nullable(),
          quantity: z.number().int(),
          isReplacement: z.boolean(),
          netPrice: z.string().nullable(),
          grossPrice: z.string().nullable(),
          currency: z.string().nullable(),
          netPricePrimary: z.string().nullable(),
          grossPricePrimary: z.string().nullable()
        })
      )
      .describe("Its pieces that came on purchase orders, oldest first."),
    replaces: otherRecordSchema.nullable().describe("The returned record it was sent for."),
    replacedBy: z.array(otherRecordSchema),
    files: z
      .array(equipmentFileSchema)
      .nullable()
      .describe("The first 50. Null: this installation keeps no files.")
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
      netPrice: optionalText("For one piece: this or grossPrice, with a currency. The other follows from taxRate."),
      grossPrice: optionalText(),
      taxRate: optionalText("Percent; when omitted, the supplier's default, else the workspace's."),
      currency: z.enum(CURRENCY_CODES).nullable().optional(),
      orderNumber: optionalText()
    })
    .nullable()
    .optional()
    .describe("Refused for a record that an order made (purchase-from-order).")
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
    "Delete an equipment record with its history and files, e.g. one made by mistake; not one with pieces from an order (equipment-from-order). What was sold or scrapped is kept on record with change_equipment_state instead.",
  permission: "equipment:write",
  input: z.object({ id: idSchema }),
  output: z.object({ id: z.string() })
});

const fileIdSchema = z.string().min(1);
const fileNameSchema = z.string().min(1).max(FEEDBACK_ATTACHMENT_NAME_MAX);

export const listEquipmentFilesOperation = defineOperation({
  name: "list_equipment_files",
  description: "The files of an equipment record (pictures, invoice, manual), in the order they were added.",
  permission: "equipment:read",
  input: z.object({ id: idSchema, ...listPageInputShape }),
  output: listPageOutputSchema(equipmentFileSchema)
});

/** Over MCP. Over REST the file is the body of the request (`equipmentFileEndpoints.ts`). */
export const addEquipmentFileOperation = defineOperation({
  name: "add_equipment_file",
  description:
    "Add a file to an equipment record. The first picture is its main one. Hidden data of pictures (place, camera) is removed; HEIC is refused.",
  permission: "equipment:write",
  // The file travels as base64, so the size of the call is what bounds it.
  maxTextLength: MCP_CALL_MAX_BYTES,
  input: z.object({
    id: idSchema,
    name: fileNameSchema,
    contentBase64: z.string().describe("At most 6,000,000 bytes before base64.")
  }),
  output: equipmentFileSchema
});

/** Over MCP; the file comes beside this result (`equipmentFileContent`). Over REST it is the answer itself. */
export const getEquipmentFileOperation = defineOperation({
  name: "get_equipment_file",
  description:
    "Read a file of an equipment record: a picture as an image of at most 1600 pixels, any other file whole, up to 6,000,000 bytes.",
  permission: "equipment:read",
  input: z.object({ id: idSchema, fileId: fileIdSchema }),
  output: equipmentFileSchema
});

export const updateEquipmentFileOperation = defineOperation({
  name: "update_equipment_file",
  description: "Rename a file of an equipment record, or make a picture its main one.",
  permission: "equipment:write",
  input: z.object({
    id: idSchema,
    fileId: fileIdSchema,
    name: fileNameSchema.optional(),
    isMainPicture: z.literal(true).optional()
  }),
  output: equipmentFileSchema
});

export const deleteEquipmentFileOperation = defineOperation({
  name: "delete_equipment_file",
  description: "Delete a file of an equipment record for good.",
  permission: "equipment:write",
  input: z.object({ id: idSchema, fileId: fileIdSchema }),
  output: z.object({ id: z.string() })
});
