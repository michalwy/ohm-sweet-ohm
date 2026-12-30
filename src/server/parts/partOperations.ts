import { z } from "zod";

import { listPageInputShape, listPageOutputSchema } from "@/server/api/listSchemas";
import { linkedRecord } from "@/server/api/recordLinks";
import { defineOperation } from "@/server/api/operations";
import { supplierMatchingInputSchema } from "@/server/integrations/supplierOperations";
import { partArchivedFilters } from "@/server/parts/partArchivedFilters";
import { partLifecycleStatusSchema } from "@/server/parts/partLifecycleSchema";
import { PART_LIFECYCLE_STATUSES, partLifecycleFilters } from "@/lib/partLifecycle";

/**
 * Parts in the API and MCP (#277): `list_parts`, `get_part`, `create_part`, `update_part` and
 * `delete_part`, served at `/api/v1/parts` and `/api/v1/parts/{id}`. Pure, so unit tests and the
 * OpenAPI document can load it; the implementations are in `partsApi.ts`.
 */

const NONE = "__none__";

const decimalString = (what: string) =>
  z
    .string()
    .nullable()
    .describe(`${what}, a decimal string.`);

export const partAttributeValueSchema = z.object({
  attributeId: z.string().describe("The attribute's id."),
  attributeName: z.string().describe("The attribute's name, e.g. \"Resistance\"."),
  displayValue: z
    .string()
    .describe("The value as the app shows it, e.g. \"10 kΩ\"; can be sent back as it is, unless options is there."),
  options: z
    .array(z.string())
    .optional()
    .describe("Each option's label, if the attribute allows several; send these back.")
});

const partReferenceSchema = z.object({
  id: z.string(),
  catalogNumber: z.string(),
  manufacturerName: z.string()
});

export const partSchema = linkedRecord("part", z.object({
  id: z.string().describe("Part id."),
  catalogNumber: z
    .string()
    .describe("The manufacturer's catalog number; unique in the workspace with the manufacturer."),
  description: z.string().nullable().describe("Free-text description; null when unset."),
  manufacturerName: z.string().describe("The manufacturer organization's name."),
  unitId: z.string().describe("Id of the unit of measure the part is counted in (see list_units)."),
  isAssembled: z
    .boolean()
    .describe("Whether the part is the output of a design (assembled in-house)."),
  divisible: z
    .boolean()
    .describe(
      "Takes fractional quantities."
    ),
  minimumStock: decimalString("Minimum stock; null for none"),
  lifecycleStatus: z
    .enum(PART_LIFECYCLE_STATUSES)
    .nullable()
    .describe("Whether it is still made (NRND: not recommended for new designs); null when unknown."),
  replacedBy: partReferenceSchema
    .nullable()
    .describe("The part recorded as its replacement; null for none."),
  replaces: z.array(partReferenceSchema).describe("The parts it is the replacement of."),
  isArchived: z
    .boolean()
    .describe(
      "Hidden from the parts list, search and pickers, stock and history kept."
    ),
  primaryCategoryId: z.string().nullable().describe("The primary category's id; null when unset."),
  primaryCategoryPath: z
    .string()
    .nullable()
    .describe("Its full path, e.g. \"Passives / Resistors\"."),
  secondaryCategoryId: z
    .string()
    .nullable()
    .describe("The secondary category's id; null when unset."),
  secondaryCategoryPath: z
    .string()
    .nullable()
    .describe("Its full path."),
  defaultLocationId: z
    .string()
    .nullable()
    .describe("The default storage location's id; null when unset."),
  defaultLocationName: z
    .string()
    .nullable()
    .describe("Its name."),
  valueDisplayValue: z
    .string()
    .nullable()
    .describe(
      "The parts list's Value column: the primary category's value attribute; null when none."
    ),
  attributeValues: z
    .array(partAttributeValueSchema)
    .describe("The part's stored attribute values, by attribute name."),
  currentStock: decimalString("Quantity in stock across all locations"),
  reservedQuantity: decimalString("Quantity reserved for builds"),
  allocatedQuantity: decimalString("Quantity allocated to planned builds"),
  availableQuantity: decimalString("In stock minus reserved"),
  balanceQuantity: decimalString(
    "Available plus on order plus in production minus allocated (negative means a shortage)"
  ),
  plannedQuantity: decimalString("Quantity planned on shopping lists"),
  onOrderQuantity: decimalString("Quantity on open purchase orders"),
  inProductionQuantity: decimalString("Quantity being built"),
  avgNetCost: z
    .string()
    .nullable()
    .describe("Average net unit cost in the primary currency; null when unknown."),
  avgGrossCost: z
    .string()
    .nullable()
    .describe("The same, gross.")
}));

export const partListSortFields = [
  "manufacturerName",
  "catalogNumber",
  "description",
  "categories",
  "valueDisplayValue",
  "currentStock",
  "reservedQuantity",
  "allocatedQuantity",
  "availableQuantity",
  "balanceQuantity",
  "plannedQuantity",
  "onOrderQuantity",
  "inProductionQuantity",
  "avgNetCost",
  "avgGrossCost"
] as const;

const numericFilterPattern = /^(eq|neq|gt|gte|lt|lte):[^:]+$|^(between|not-between):[^:]+:[^:]+$/;

export const listPartsOperation = defineOperation({
  name: "list_parts",
  description:
    "List the workspace's parts, one page at a time, with the parts list's search, filters and sorting. Archived parts are left out unless archived says otherwise. Each part carries its categories, manufacturer, attribute values and stock balance.",
  permission: "parts:read",
  input: z.object({
    ...listPageInputShape,
    sortBy: z
      .union([z.enum(partListSortFields), z.string().regex(/^attribute:.+$/)])
      .optional()
      .describe(
        "Field to sort by, or \"attribute:<attributeId>\" to sort by an attribute's value; manufacturer then catalog number when omitted."
      ),
    search: z
      .string()
      .optional()
      .describe(
        "Text in the catalog number, description, manufacturer, attribute values or category paths, ignoring case."
      ),
    categoryId: z
      .string()
      .optional()
      .describe(
        `Parts whose primary or secondary category is this or one below it; "${NONE}": parts without one.`
      ),
    manufacturer: z
      .string()
      .optional()
      .describe("Text in the manufacturer's name, ignoring case."),
    locationId: z
      .string()
      .optional()
      .describe(
        `Parts whose default location is this or one below it; "${NONE}": parts without one.`
      ),
    archived: z
      .enum(partArchivedFilters)
      .optional()
      .describe(
        "\"active\" (default) leaves archived parts out, \"archived\" lists only them, \"all\" both."
      ),
    lifecycleStatus: z
      .enum(partLifecycleFilters)
      .optional()
      .describe(`Parts with this one; "${NONE}": unknown.`),
    stockFilter: z
      .string()
      .regex(numericFilterPattern)
      .optional()
      .describe(
        "Quantity in stock: \"<op>:<value>\" with op eq, neq, gt, gte, lt or lte (e.g. \"gte:5\"), or \"between:<min>:<max>\" / \"not-between:<min>:<max>\"."
      ),
    attributeFilters: z
      .array(z.string().regex(/^[^=]+=.+$/))
      .optional()
      .describe(
        `Each "<attributeId>=<filter>"; all must match. A filter is text to look for, "<op>:<value>" as in stockFilter, e.g. "gte:10k" (number and quantity attributes), "true" or "false" (yes/no), or a choice option's id (parts that have it, perhaps among others) or "${NONE}".`
      )
  }),
  output: listPageOutputSchema(partSchema)
});

const partIdInput = z.string().min(1).describe("Part id.");

export const getPartOperation = defineOperation({
  name: "get_part",
  description:
    "Get one part with its categories, manufacturer, attribute values and stock balance; archived parts too.",
  permission: "parts:read",
  input: z.object({ id: partIdInput }),
  output: partSchema
});

const attributeValuesInputDescription =
  "Values by attribute id, as typed in the app (\"10k\", \"10 kΩ\", \"true\", a choice option's label or, where several are allowed, a list of labels); null or \"\" clears one. Only attributes of the part's categories.";

const partWriteFields = {
  catalogNumber: z.string().trim().min(1).describe("The manufacturer's catalog number."),
  description: z.string().trim().nullable().describe("Free-text description; null clears it."),
  manufacturerName: z
    .string()
    .trim()
    .min(1)
    .describe(
      "An organization is created for a new name."
    ),
  unitId: z.string().min(1).describe("Id of the unit of measure (see list_units)."),
  primaryCategoryId: z
    .string()
    .nullable()
    .describe("An assignable category; null for none."),
  secondaryCategoryId: z
    .string()
    .nullable()
    .describe(
      "Needs a primary category and must differ from it; null for none."
    ),
  defaultLocationId: z
    .string()
    .nullable()
    .describe("A storage location, not archived; null for none."),
  divisible: z
    .boolean()
    .describe(
      "Takes fractions (default: the unit's)."
    ),
  minimumStock: z
    .string()
    .nullable()
    .describe("Minimum stock, a decimal string ≥ 0, whole unless divisible; null for none."),
  lifecycleStatus: partLifecycleStatusSchema,
  replacedById: z
    .string()
    .nullable()
    .describe("The part that replaces it, information only; null for none."),
  attributeValues: z
    .record(z.string(), z.union([z.string(), z.array(z.string())]).nullable())
    .describe(attributeValuesInputDescription)
};

export const createPartOperation = defineOperation({
  name: "create_part",
  description:
    "Create a part. A part is unique in the workspace by manufacturer and catalog number (else duplicate-part). For a part taken from a supplier result (search_supplier_parts), pass the accepted matches as supplierMatching. Returns the new part.",
  permission: "parts:write",
  input: z.object({
    catalogNumber: partWriteFields.catalogNumber,
    manufacturerName: partWriteFields.manufacturerName,
    unitId: partWriteFields.unitId,
    description: partWriteFields.description.optional(),
    primaryCategoryId: partWriteFields.primaryCategoryId.optional(),
    secondaryCategoryId: partWriteFields.secondaryCategoryId.optional(),
    defaultLocationId: partWriteFields.defaultLocationId.optional(),
    divisible: partWriteFields.divisible.optional(),
    minimumStock: partWriteFields.minimumStock.optional(),
    lifecycleStatus: partWriteFields.lifecycleStatus.optional(),
    replacedById: partWriteFields.replacedById.optional(),
    attributeValues: partWriteFields.attributeValues.optional(),
    supplierMatching: supplierMatchingInputSchema.optional()
  }),
  output: partSchema
});

/**
 * `create_part_from_supplier` (#510): the add-part dialog's supplier path in one call. It searches
 * the active supplier, so it is an open-world tool; the implementation is
 * `createPartFromSupplier.ts`.
 */
export const createPartFromSupplierOperation = defineOperation({
  name: "create_part_from_supplier",
  description:
    "Create a part from a supplier catalog number: search the active supplier, apply the stored matchings (list_supplier_matchings) and write the supplier's values; what is left out is listed in warnings.",
  permission: "parts:write",
  input: z.object({
    catalogNumber: z
      .string()
      .trim()
      .min(1)
      .describe(
        "The supplier's number or the manufacturer's part number. Old TME symbols work with a warning: close-match, or not-listed when only TME's parameters know it; that one has no supplier category, so give primaryCategoryId, and manufacturerName on manufacturer-name-required."
      ),
    supplierManufacturer: z
      .string()
      .optional()
      .describe("The supplier's manufacturer name, when results share the number."),
    partCatalogNumber: z.string().optional().describe("Instead of the manufacturer's part number."),
    manufacturerName: z.string().optional().describe("Instead of the matched manufacturer."),
    unitId: partWriteFields.unitId,
    primaryCategoryId: partWriteFields.primaryCategoryId
      .optional()
      .describe("Instead of the matching's; null for none. Needed on ambiguous-category, whose details list the candidates."),
    secondaryCategoryId: partWriteFields.secondaryCategoryId.optional(),
    description: partWriteFields.description.optional().describe("Instead of the supplier's."),
    defaultLocationId: partWriteFields.defaultLocationId.optional(),
    divisible: partWriteFields.divisible.optional(),
    minimumStock: partWriteFields.minimumStock.optional(),
    attributeValues: partWriteFields.attributeValues
      .optional()
      .describe("As in create_part, over the supplier's values."),
    recordMatching: z
      .boolean()
      .optional()
      .describe("Record the matching used (default true)."),
    dryRun: z.boolean().optional().describe("Create nothing: return the part or error the creation would.")
  }),
  output: z.object({
    partId: z.string().nullable().describe("The new part's id (get_part); null on a dry run."),
    provider: z.enum(["digikey", "mouser", "tme"]).describe("The supplier searched."),
    part: z
      .object({
        catalogNumber: z.string(),
        manufacturerName: z.string(),
        description: z.string().nullable(),
        primaryCategoryId: z.string().nullable(),
        secondaryCategoryId: z.string().nullable(),
        attributeValues: z
          .record(z.string(), z.union([z.string(), z.array(z.string())]))
          .describe("By attribute id, as typed."),
        lifecycleStatus: partLifecycleStatusSchema
      })
      .describe("The part's fields as created, or as they would be."),
    warnings: z
      .array(
        z.object({
          reason: z.enum([
            "close-match",
            "not-listed",
            "unmapped-category",
            "category-unavailable",
            "unmapped-attribute",
            "invalid-value",
            "not-in-category"
          ]),
          source: z.string().describe("The supplier attribute, or the supplier category."),
          value: z.string().nullable().describe("The supplier's value."),
          attributeId: z.string().nullable().describe("The workspace attribute it maps to.")
        })
      )
      .describe("What was left out.")
  })
});

/** The most parts `create_parts` takes in one call (the owner, 2026-12-17, #511). */
export const CREATE_PARTS_MAX_ITEMS = 50;

/**
 * `create_parts` (#511): up to 50 parts in one call, each created on its own as `create_part` or
 * `create_part_from_supplier` would create it, so one failure does not undo or block the others.
 * Items are described by reference to those two tools rather than repeated here: the MCP tool list
 * has a size budget (`mcpToolListBudget.test.ts`). Each item is still checked against the full
 * input schema of its tool.
 */
export const createPartsOperation = defineOperation({
  name: "create_parts",
  description: `Create up to ${CREATE_PARTS_MAX_ITEMS} parts, each on its own: one that fails does not stop the rest unless stopOnError.`,
  permission: "parts:write",
  input: z.object({
    items: z
      .array(
        z
          .object({
            fromSupplier: z.boolean().optional().describe("true: create_part_from_supplier's input, else create_part's.")
          })
          .catchall(z.unknown())
      )
      .min(1)
      .max(CREATE_PARTS_MAX_ITEMS),
    stopOnError: z.boolean().optional()
  }),
  output: z.object({
    created: z.number().int(),
    results: z
      .array(
        z.object({
          index: z.number().int(),
          ok: z.boolean(),
          partId: z.string().nullable(),
          // Loose: `issues` and `details` pass as the single call gives them (#624). They are not
          // written out, for the tool list's size budget.
          error: z
            .looseObject({ code: z.string(), message: z.string() })
            .optional()
            .describe("As the single call's, with issues and details."),
          warnings: z.array(z.unknown()).optional().describe("As create_part_from_supplier's.")
        })
      )
      .describe("One per item tried, in order.")
  })
});

export const updatePartOperation = defineOperation({
  name: "update_part",
  description:
    "Change a part. Only the fields you send change; attributeValues changes only the attributes it lists. A value of an attribute the new categories do not have is kept, hidden, and comes back if the attribute does. Returns the changed part.",
  permission: "parts:write",
  input: z.object({
    id: partIdInput,
    catalogNumber: partWriteFields.catalogNumber.optional(),
    manufacturerName: partWriteFields.manufacturerName.optional(),
    unitId: partWriteFields.unitId.optional(),
    confirmUnitChange: z
      .boolean()
      .optional()
      .describe(
        "true, once the user agrees, for a new unitId on a part with stock or used in orders, lists, BOMs, builds, prices or a minimum: numbers stay (100 pcs become 100 m). Else unit-change-not-confirmed, its details say where."
      ),
    description: partWriteFields.description.optional(),
    primaryCategoryId: partWriteFields.primaryCategoryId.optional(),
    secondaryCategoryId: partWriteFields.secondaryCategoryId.optional(),
    defaultLocationId: partWriteFields.defaultLocationId.optional(),
    divisible: partWriteFields.divisible.optional(),
    minimumStock: partWriteFields.minimumStock.optional(),
    lifecycleStatus: partWriteFields.lifecycleStatus.optional(),
    replacedById: partWriteFields.replacedById.optional(),
    attributeValues: partWriteFields.attributeValues.optional(),
    isArchived: z
      .boolean()
      .optional()
      .describe(
        "true hides it from the parts list, search and pickers, stock (it may have some) and history kept; false unarchives it."
      )
  }),
  output: partSchema
});

export const deletePartOperation = defineOperation({
  name: "delete_part",
  description:
    "Delete a part and its attribute values. A part with stock or stock movement history, or one that purchase orders, shopping lists, designs or builds refer to, is refused with part-in-use (details.reason: stock-or-history or referenced): archive it instead with update_part and isArchived true.",
  permission: "parts:write",
  input: z.object({ id: partIdInput }),
  output: z.object({ id: z.string().describe("The deleted part's id.") })
});

/** The most parts `delete_parts` takes in one call, as `create_parts` does (#687). */
export const DELETE_PARTS_MAX_ITEMS = 50;

/**
 * `delete_parts` (#687): up to 50 parts in one call, each deleted on its own as `delete_part` would
 * delete it. Over MCP one question lists them all (`confirmPartDeletion`, `elicitation.ts`). What a
 * refusal means is described by `delete_part` and not repeated, for the tool list's size budget.
 */
export const deletePartsOperation = defineOperation({
  name: "delete_parts",
  description: `Delete up to ${DELETE_PARTS_MAX_ITEMS} parts, each as delete_part would: a refused one does not stop the rest. First show the user the full list (manufacturer, catalog number, stock) and get their yes.`,
  permission: "parts:write",
  input: z.object({ ids: z.array(z.string().min(1)).min(1).max(DELETE_PARTS_MAX_ITEMS) }),
  output: z.object({
    deleted: z.number().int(),
    results: z
      .array(
        z.object({
          index: z.number().int(),
          id: z.string().optional().describe("Absent when not found."),
          ok: z.boolean(),
          // Loose, as in `create_parts`: `details` passes as the single call gives it.
          error: z.looseObject({ code: z.string(), message: z.string() }).optional().describe("As delete_part's.")
        })
      )
      .describe("One per part, in order.")
  })
});

const quantity = (what: string) => z.string().describe(`${what}, a decimal string.`);

export const listLowStockPartsOperation = defineOperation({
  name: "list_low_stock_parts",
  description:
    "Parts below their minimum stock: in stock plus on order is less than the minimum (archived parts left out). gap is what to buy; add it with add_shopping_list_items.",
  permission: "parts:read",
  input: z.object({
    cursor: listPageInputShape.cursor,
    pageSize: listPageInputShape.pageSize
  }),
  output: listPageOutputSchema(
    z.object({
      partId: z.string(),
      catalogNumber: z.string(),
      manufacturerName: z.string(),
      description: z.string().nullable().describe("Null when none."),
      minimumStock: quantity("The minimum"),
      currentStock: quantity("In stock"),
      onOrderQuantity: quantity("On open orders"),
      plannedQuantity: quantity("On shopping lists"),
      gap: quantity("Minimum − in stock − on order")
    })
  )
});
