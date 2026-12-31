import { z } from "zod";

import { listPageInputShape, listPageOutputSchema } from "@/server/api/listSchemas";
import { defineOperation } from "@/server/api/operations";
import { partLifecycleStatusSchema } from "@/server/parts/partLifecycleSchema";
import { shoppingListSchema } from "@/server/shopping-lists/shoppingListOperations";

/**
 * Designs, their revisions, BOM line items and shortage analysis in the API and MCP (#283). Pure,
 * so unit tests and the OpenAPI document can load it; the implementations are in `designApi.ts`,
 * over the same domain functions (`designs.ts`, `bomLineItems.ts`, `shortageAnalysis.ts`) as the
 * server actions in `designActions.ts` and `bomActions.ts`.
 */

const designIdSchema = z.string().min(1).describe("The design's id.");
const revisionIdSchema = z.string().min(1).describe("The design revision's id.");
const lineItemIdSchema = z.string().min(1).describe("The BOM line item's id.");

const operatorSchema = z
  .enum(["EQ", "NEQ", "LT", "LTE", "GT", "GTE"])
  .describe("Part value <operator> matcher value; TEXT, CHOICE and BOOLEAN take only EQ and NEQ.");

const attributeTypeSchema = z
  .enum(["TEXT", "NUMBER", "QUANTITY", "BOOLEAN", "CHOICE"])
  .describe("The attribute's value type.");

const notesSchema = z
  .string()
  .nullable()
  .describe("Trimmed; empty or null clears them.");

const targetQuantitySchema = z.number().int().min(1).describe("How many units of the design to build.");

export const designRevisionSchema = z.object({
  id: z.string().describe("Revision id."),
  revisionNumber: z.number().int().describe("From 1."),
  notes: z.string().nullable().describe("Null when unset."),
  createdAt: z.iso.datetime().describe("In UTC."),
  updatedAt: z.iso.datetime().describe("In UTC.")
});

/** The same in an answer: of a build, a variant or a sub-assembly. */
export const shownParameterValuesSchema = z.array(z.string()).describe("Parameter values.");

/** Values of a design's parameters, as `SYMBOL=value` (`parameterValues.ts`): a query string can carry it too. */
export const parameterValuesSchema = z
  .array(z.string())
  .optional()
  .describe('The design\'s parameters, e.g. ["L=2"]; defaults for those left out.');

const parameterInputShape = {
  name: z.string().min(1).describe("Name."),
  symbol: z.string().describe("Its name in formulas: letters, digits, _."),
  unit: z.string().nullish().describe("Shown only."),
  attributeId: z
    .string()
    .nullish()
    .describe("A CHOICE, NUMBER or QUANTITY attribute whose values it takes; formulas get a quantity in its base unit."),
  defaultValue: z.string().describe("Default value."),
  minValue: z.string().nullish().describe("Min value."),
  maxValue: z.string().nullish().describe("Max value."),
  allowedValues: z.array(z.string()).nullish().describe("Instead of a range.")
};

export const designParameterSchema = z.object({
  id: z.string().describe("Id."),
  name: z.string().describe("Name."),
  symbol: z.string().describe("Symbol."),
  unit: z.string().nullable().describe("Unit."),
  attributeId: z.string().nullable().describe("Attribute id."),
  defaultValue: z.string().describe("Default value."),
  minValue: z.string().nullable().describe("Min value."),
  maxValue: z.string().nullable().describe("Max value."),
  allowedValues: z.array(z.string()).describe("Empty: no list.")
});

export const designOutputPartSchema = z.object({
  id: z.string().describe("The output part's id."),
  catalogNumber: z.string().describe("The output part's (the design's)."),
  currentStock: z.string().describe("The output part's, a decimal string.")
});

const designSummaryShape = {
  id: z.string().describe("Design id."),
  name: z.string().describe("Name."),
  description: z.string().nullable().describe("Null when unset."),
  outputPart: designOutputPartSchema.describe("What the design produces: made by the workspace's internal organization when the design is created."),
  revisionCount: z.number().int().describe("How many it has."),
  latestRevisionNumber: z.number().int().nullable().describe("The newest revision's number; null when none."),
  createdAt: z.iso.datetime().describe("In UTC."),
  updatedAt: z.iso.datetime().describe("In UTC.")
};

export const designSummarySchema = z.object(designSummaryShape);

export const designVariantSchema = z.object({
  outputPart: designOutputPartSchema.describe("What a build with these values makes; pin a BOM line of another design to it."),
  parameterValues: shownParameterValuesSchema
});

export const designSchema = z.object({
  ...designSummaryShape,
  parameters: z.array(designParameterSchema).describe("What it is built with."),
  variants: z.array(designVariantSchema).describe("The values it has a part for, each with its own stock."),
  revisions: z.array(designRevisionSchema).describe("The design's revisions, oldest first.")
});

const matcherInputSchema = z.object({
  attributeId: z.string().min(1).describe("What to compare (get_category_attributes lists a category's)."),
  operator: operatorSchema,
  rawValue: z
    .string()
    .optional()
    .describe(
      'As typed in the app: "10k", "10 kΩ", "true", a choice option\'s label.'
    ),
  parameter: z.string().optional().describe("Instead of rawValue: the symbol of a parameter with this attribute.")
});

const matchSpecInputShape = {
  categoryId: z
    .string()
    .nullish()
    .describe("This category or its descendants; omit or null for any."),
  pinnedPartId: z
    .string()
    .nullish()
    .describe("The line takes exactly this part; the matchers then narrow nothing."),
  matchers: z
    .array(matcherInputSchema)
    .optional()
    .describe("Conditions a part must meet, at most one per attribute. EQ with a CHOICE option: the part has it, perhaps among others; NEQ: it does not.")
};

const lineItemInputShape = {
  designators: z
    .string()
    .min(1)
    .describe('Comma-separated, ranges allowed, e.g. "R1, R2" or "R1-R4". Their count is the line\'s quantity per unit.'),
  ...matchSpecInputShape,
  quantityPerDesignator: z
    .string()
    .nullish()
    .describe(
      'Decimal, default "1"; fractions: divisible parts only. Or a formula: numbers, the design\'s parameters, + - * /, brackets, ceil(); a result of 0 leaves the line out.'
    ),
  notes: notesSchema.optional()
};

export const bomLineItemSchema = z.object({
  id: z.string().describe("Line id."),
  designators: z.string().describe("As entered."),
  quantity: z.number().int().describe("The number of designators."),
  quantityPerDesignator: z
    .string()
    .describe("Decimal string, or the formula."),
  sortOrder: z.number().int().describe("Position in the BOM, ascending."),
  notes: z.string().nullable().describe("Null when unset."),
  category: z
    .object({ id: z.string().describe("Category id."), name: z.string().describe("Its name.") })
    .nullable()
    .describe("The category parts must be in (or below); null for any."),
  pinnedPart: z
    .object({
      id: z.string().describe("Part id."),
      catalogNumber: z.string().describe("Its catalog number."),
      isArchived: z
        .boolean()
        .describe("True: archived parts never match, so the line matches nothing."),
      lifecycleStatus: partLifecycleStatusSchema
    })
    .nullable()
    .describe("The part the line is pinned to; null when it matches by category and attributes."),
  matchers: z
    .array(
      z.object({
        id: z.string().describe("Matcher id."),
        attributeId: z.string().describe("Attribute id."),
        attributeName: z.string().describe("Its name."),
        attributeType: attributeTypeSchema,
        operator: operatorSchema,
        parameter: z.string().nullable().describe("The parameter compared with; displayValue is its default."),
        displayValue: z.string().nullable().describe("The compared value, as displayed.")
      })
    )
    .describe("The line's attribute conditions."),
  matchCount: z.number().int().describe("How many parts of the workspace currently satisfy the line.")
});

const matchingPartSchema = z.object({
  id: z.string().describe("Part id."),
  catalogNumber: z.string(),
  description: z.string().nullable().describe("The part's description."),
  manufacturerName: z.string()
});

const shortageBuildIdSchema = z
  .string()
  .min(1)
  .describe(
    "The existing build this analysis is for: what it holds itself stays available to it. Needs builds:read."
  );

const procurementCandidateSchema = z.object({
  partId: z.string(),
  catalogNumber: z.string(),
  manufacturerName: z.string()
});

export const shortageAnalysisSchema = z.object({
  lines: z
    .array(
      z.object({
        lineItemId: z.string(),
        designators: z.string(),
        categoryName: z.string().nullable().describe("The line's category; null when none."),
        categoryId: z.string().nullable().describe("The line's category id; null when none."),
        pinnedPartId: z.string().nullable().describe("The part the line is pinned to; null when none."),
        pinnedPartArchived: z
          .boolean()
          .describe("True: archived parts never match, so nothing covers the line."),
        requiredQty: z.number().describe("Parts the line needs for the target quantity."),
        availableQty: z.number().describe("How many of them stock on hand covers."),
        incomingQty: z
          .number()
          .describe("How many more incoming stock covers once it arrives: on order, or the output of another build, also one still being allocated."),
        gapQty: z.number().describe("Shortage now: required − available."),
        gapAfterIncomingQty: z
          .number()
          .describe("Shortage after delivery: required − available − incoming."),
        matchCount: z.number().int().describe("How many parts satisfy the line."),
        sourcingDesignId: z
          .string()
          .nullable()
          .describe("The design to build when a sub-assembly fills the gap; else null."),
        sourcingDesignName: z.string().nullable().describe("That design's name."),
        sourcingLatestRevisionId: z
          .string()
          .nullable()
          .describe("Its newest revision, the one exploded; null when none."),
        sourcingParameterValues: z.array(z.string()).describe("What to build it with."),
        matchers: z
          .array(
            z.object({
              attributeId: z.string(),
              type: attributeTypeSchema,
              operator: operatorSchema,
              displayValue: z.string().nullable().describe("The compared value, as displayed."),
              numberValue: z.string().nullable().describe("For NUMBER: the compared number."),
              booleanValue: z.boolean().nullable().describe("For BOOLEAN: the compared value."),
              choiceOptionId: z.string().nullable().describe("For CHOICE: the compared option's id.")
            })
          )
          .describe("The line's attribute conditions."),
        heldByOtherBuilds: z
          .array(
            z.object({
              buildId: z.string().describe("Build id."),
              designName: z.string(),
              revisionNumber: z.number().int().describe("The build's design revision number."),
              state: z
                .enum(["ALLOCATING", "STARTED", "IN_PROGRESS", "COMPLETED", "CANCELLED"])
                .describe("The build's state: ALLOCATING holds allocations, STARTED and IN_PROGRESS hold reservations."),
              heldQty: z
                .number()
                .describe("Units of the line's matching parts the build holds: allocated while allocating, reserved once started.")
            })
          )
          .describe(
            "Other builds holding stock of the line's matching parts, most held first; what they hold is not available to this line. Empty when none does, or without builds:read."
          )
      })
    )
    .describe("One entry per line of the revision's BOM (top level only), in BOM order."),
  procurement: z
    .array(
      z.object({
        id: z.string().describe("The item's id: itemId in add_shortage_to_shopping_list."),
        partId: z.string().describe("The part to buy (the first matching part, by catalog number)."),
        catalogNumber: z.string(),
        manufacturerName: z.string(),
        shortageQty: z
          .number()
          .describe("How many to buy, summed over every line and sub-assembly the same candidates fit: the shortage after delivery, so stock already on order is not bought again."),
        candidates: z
          .array(procurementCandidateSchema)
          .describe("Purchasable parts that fit this item's whole quantity (including partId itself): the substitutes add_shortage_to_shopping_list accepts.")
      })
    )
    .describe("What to buy, sub-assemblies exploded into their own BOMs, by catalog number. A part has several items when its substitutes fit only some of the quantity."),
  cycles: z
    .array(z.object({ path: z.array(z.string()).describe("Design names forming the cycle, ending with the repeated one.") }))
    .describe("Designs that transitively require themselves; reported, not followed."),
  requiresIncoming: z
    .boolean()
    .describe("True when every line is covered after delivery but some only by incoming stock, not on hand.")
});

export const listDesignsOperation = defineOperation({
  name: "list_designs",
  description:
    "List the workspace's designs, one page at a time, with their output part and revision count. get_design returns a design's revisions; list_bom_line_items a revision's BOM.",
  permission: "designs:read",
  input: z.object({
    ...listPageInputShape,
    sortBy: z
      .enum(["name", "catalogNumber", "createdAt"])
      .optional()
      .describe("Sort key; name when omitted."),
    searchQuery: z
      .string()
      .nullish()
      .describe("Text in the name, description or catalog number, ignoring case."),
    createdAtFilter: z
      .string()
      .nullish()
      .describe("Created after:YYYY-MM-DD, before:YYYY-MM-DD or between:YYYY-MM-DD:YYYY-MM-DD.")
  }),
  output: listPageOutputSchema(designSummarySchema)
});

export const getDesignOperation = defineOperation({
  name: "get_design",
  description: "One design, by id, with its revisions.",
  permission: "designs:read",
  input: z.object({ designId: designIdSchema }),
  output: designSchema
});

export const createDesignOperation = defineOperation({
  name: "create_design",
  description:
    "Create a design: its output part is created with the catalog number, made by the workspace's internal organization, in the default unit; the design gets revision 1 with an empty BOM. Answers the design.",
  permission: "designs:write",
  input: z.object({
    name: z.string().min(1).describe("The design's name."),
    description: z.string().nullish().describe("The design's description; also the output part's description (the name when omitted)."),
    catalogNumber: z
      .string()
      .min(1)
      .optional()
      .describe("The output part's catalog number, unique among the internal organization's parts; the UI's suggestion (DESIGN-0001, …) when omitted."),
    parameters: z.array(z.object(parameterInputShape)).optional().describe("For BOM quantities as formulas, and matchers.")
  }),
  output: designSchema
});

export const updateDesignOperation = defineOperation({
  name: "update_design",
  description:
    "Change a design's name, description or parameters. Only the fields sent change; send description null to clear it. Answers the design.",
  permission: "designs:write",
  input: z.object({
    designId: designIdSchema,
    name: z.string().min(1).optional().describe("The new name."),
    description: z.string().nullable().optional().describe("The new description; null clears it."),
    parameters: z
      .array(z.object({ id: z.string().optional().describe("To change its symbol."), ...parameterInputShape }))
      .optional()
      .describe("All of them: one left out is removed (parameter-in-use while a BOM line uses it, parameter-has-variants while variants differ in it).")
  }),
  output: designSchema
});

export const createDesignVariantOperation = defineOperation({
  name: "create_design_variant",
  description:
    "Create a design's variant, the output part for these parameter values, before its first build (else create_build makes it), e.g. for another design's BOM. Answers the existing one, if any.",
  permission: "designs:write",
  input: z.object({ designId: designIdSchema, parameterValues: parameterValuesSchema }),
  output: designVariantSchema
});

export const deleteDesignOperation = defineOperation({
  name: "delete_design",
  description:
    "Delete a design with its revisions, BOMs and output parts, its variants' too. Refused while one has stock (output-part-has-stock) or any inventory history (output-part-has-inventory-history).",
  permission: "designs:write",
  input: z.object({ designId: designIdSchema }),
  output: z.object({ designId: z.string().describe("The deleted design's id.") })
});

export const addDesignRevisionOperation = defineOperation({
  name: "add_design_revision",
  description: "Add a new revision to a design, numbered after its newest, with an empty BOM. Answers the new revision.",
  permission: "designs:write",
  input: z.object({ designId: designIdSchema, notes: notesSchema.optional() }),
  output: designRevisionSchema
});

export const updateDesignRevisionOperation = defineOperation({
  name: "update_design_revision",
  description: "Change a design revision's notes; send null to clear them. Answers the revision.",
  permission: "designs:write",
  input: z.object({ revisionId: revisionIdSchema, notes: notesSchema.optional() }),
  output: designRevisionSchema
});

export const listBomLineItemsOperation = defineOperation({
  name: "list_bom_line_items",
  description:
    "A design revision's BOM: its line items in order, each with its designators, category, pinned part, attribute matchers and how many parts satisfy it.",
  permission: "designs:read",
  input: z.object({ revisionId: revisionIdSchema }),
  output: z.object({ items: z.array(bomLineItemSchema).describe("The BOM's line items, in order.") })
});

export const createBomLineItemOperation = defineOperation({
  name: "create_bom_line_item",
  description:
    "Add a line item at the end of a revision's BOM. A part fits the line when it is the pinned part, or, without one, when it is in the category (or below) and meets every matcher. Answers the new line.",
  permission: "designs:write",
  input: z.object({ revisionId: revisionIdSchema, ...lineItemInputShape }),
  output: bomLineItemSchema
});

export const updateBomLineItemOperation = defineOperation({
  name: "update_bom_line_item",
  description:
    "Replace a BOM line item's designators, category, pinned part, matchers and notes, as the UI's dialog saves it: a field not sent is cleared (matchers to none). Answers the line.",
  permission: "designs:write",
  input: z.object({ lineItemId: lineItemIdSchema, ...lineItemInputShape }),
  output: bomLineItemSchema
});

export const deleteBomLineItemOperation = defineOperation({
  name: "delete_bom_line_item",
  description: "Delete a BOM line item.",
  permission: "designs:write",
  input: z.object({ lineItemId: lineItemIdSchema }),
  output: z.object({ lineItemId: z.string().describe("The deleted line item's id.") })
});

export const previewBomLineItemMatchesOperation = defineOperation({
  name: "preview_bom_line_item_matches",
  description:
    "Which parts would satisfy a BOM line with this category, pinned part and matchers, without saving anything: the count and the first 20 parts by catalog number.",
  permission: "designs:read",
  input: z.object({
    ...matchSpecInputShape,
    quantityPerDesignator: lineItemInputShape.quantityPerDesignator,
    revisionId: revisionIdSchema.optional().describe("For parameters, counted at the defaults.")
  }),
  output: z.object({
    count: z.number().int().describe("How many parts match."),
    parts: z.array(matchingPartSchema).describe("The first 20 matching parts, by catalog number.")
  })
});

export const analyzeShortageOperation = defineOperation({
  name: "analyze_shortage",
  description:
    "What is missing to build a design revision a number of times: per BOM line, required, available, incoming (on order or from another build) and missing, now and after delivery, with the other builds holding the line's parts; and what to buy after delivery. Available is on hand minus what other builds hold. A build still being allocated counts as incoming, and what it is itself short of is to buy too. Stock is pooled over the parts matching a line and shared between lines; a matching part that is another design's output is netted from stock and the rest exploded into that design's newest revision, with that variant's values.",
  permission: "designs:read",
  input: z.object({
    revisionId: revisionIdSchema,
    targetQuantity: targetQuantitySchema,
    parameterValues: parameterValuesSchema,
    buildId: shortageBuildIdSchema.optional()
  }),
  output: shortageAnalysisSchema
});

export const addShortageToShoppingListOperation = defineOperation({
  name: "add_shortage_to_shopping_list",
  description:
    "Add analyze_shortage's procurement items to a shopping list (create_shopping_list first if needed): each at its shortage quantity unless overridden, merged by part; a part already on the list gets the quantity added. Also needs designs:read (and builds:read with buildId). Answers what was added and the whole list.",
  permission: "shopping-lists:write",
  input: z.object({
    revisionId: revisionIdSchema,
    targetQuantity: targetQuantitySchema,
    parameterValues: parameterValuesSchema,
    buildId: shortageBuildIdSchema.optional(),
    listId: z.string().min(1).describe("The shopping list to add to."),
    overrides: z
      .array(
        z.object({
          partId: z.string().min(1).describe("A procurement item's partId."),
          itemId: z
            .string()
            .min(1)
            .optional()
            .describe("That item's id; needed when several items have this partId (shortage-item-ambiguous)."),
          substitutePartId: z
            .string()
            .min(1)
            .optional()
            .describe("Buy this part instead: one of the item's candidates."),
          quantity: z
            .number()
            .min(0)
            .optional()
            .describe("How many to buy instead of the shortage quantity; 0 leaves the item out.")
        })
      )
      .optional()
      .describe("Changes to individual procurement items; the others are added as analyzed.")
  }),
  output: z.object({
    added: z
      .array(
        z.object({
          partId: z.string().describe("The part added."),
          quantity: z.string().describe("How many, as a decimal string.")
        })
      )
      .describe("What was added, merged by part."),
    list: shoppingListSchema
  })
});
