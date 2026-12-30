import { z } from "zod";

import { listPageInputShape, listPageOutputSchema } from "@/server/api/listSchemas";
import { defineOperation } from "@/server/api/operations";
import { MAX_REMEMBERED_SOURCE_VALUE_LENGTH } from "@/server/integrations/matchingKeys";

/**
 * Supplier lookup in the API and MCP (#285): `search_supplier_parts`,
 * `get_supplier_part_attributes` and `get_supplier_matching_suggestions`, served under
 * `/api/v1/supplier-parts` and `/api/v1/supplier-matching-suggestions`. Accepted matches are
 * recorded by `create_part`'s `supplierMatching`, as the UI records them when a part is created
 * from a supplier result. Pure, so unit tests and the OpenAPI document can load it; the
 * implementations are in `supplierApi.ts`.
 *
 * The permission is `parts:write` throughout: the lookup is the first step of adding a part, and it
 * spends the workspace's supplier credentials. The credentials themselves are never part of any
 * input or output.
 */

/** The page size the add-part dialog asks the supplier for; the API asks for no more. */
export const SUPPLIER_SEARCH_PAGE_SIZE = 10;

export const supplierProviderSchema = z
  .enum(["digikey", "mouser", "tme"])
  .describe("mouser is reserved and has no search.");

export const supplierSourceAttributeSchema = z.object({
  name: z.string().describe("E.g. \"Resistance\"."),
  value: z.string().describe("As the supplier gives it, e.g. \"10 kOhms\"."),
  unit: z.string().nullable().describe("When given separately; else null."),
  furtherValues: z.array(z.string()).optional().describe("Those of TME's after the first five, which are in value.")
});

export const supplierPartSchema = z.object({
  manufacturerName: z.string().describe("The manufacturer's name at the supplier."),
  catalogNumber: z.string().describe("The supplier's catalog number (TME: its symbol)."),
  manufacturerPartNumber: z
    .string()
    .nullable()
    .describe("The manufacturer's part number; a part created from this result takes it."),
  description: z.string().describe("The supplier's description."),
  sourceCategory: z
    .string()
    .nullable()
    .describe("The path, e.g. \"Resistors » Chip Resistor\"; null when none."),
  sourceAttributes: z
    .array(supplierSourceAttributeSchema)
    .describe("The supplier's parameters for the part.")
});

export const searchSupplierPartsOperation = defineOperation({
  name: "search_supplier_parts",
  description:
    "Search the workspace's active supplier (DigiKey or TME) for parts. Errors: missing-credentials when no supplier is active or its credentials are not set; token-request-failed or search-request-failed when the supplier does not answer. Page with offset/nextOffset.",
  permission: "parts:write",
  input: z.object({
    query: z
      .string()
      .trim()
      .min(1)
      .describe("What to search for: a catalog number, a manufacturer or keywords."),
    limit: z
      .number()
      .int()
      .min(1)
      .max(SUPPLIER_SEARCH_PAGE_SIZE)
      .optional()
      .describe(`How many results to ask for, at most ${SUPPLIER_SEARCH_PAGE_SIZE} (the default).`),
    offset: z
      .number()
      .int()
      .min(0)
      .optional()
      .describe("The previous page's nextOffset; 0 by default.")
  }),
  output: z.object({
    provider: supplierProviderSchema.describe("The supplier that was searched."),
    items: z.array(supplierPartSchema),
    nextOffset: z
      .number()
      .int()
      .nullable()
      .describe("The offset of the next page; null on the last page.")
  })
});

export const getSupplierPartAttributesOperation = defineOperation({
  name: "get_supplier_part_attributes",
  description:
    "Read a supplier part's attributes from the workspace's active supplier by its catalog number. Only TME has this lookup: for DigiKey, or when TME returns nothing, sourceAttributes is null — use the sourceAttributes of the search result instead.",
  permission: "parts:write",
  input: z.object({
    catalogNumber: z
      .string()
      .trim()
      .min(1)
      .describe("From search_supplier_parts.")
  }),
  output: z.object({
    provider: supplierProviderSchema
      .nullable()
      .describe("The workspace's active supplier; null when none is active."),
    sourceAttributes: z
      .array(supplierSourceAttributeSchema)
      .nullable()
      .describe("The part's attributes at the supplier; null to fall back to the search result's.")
  })
});

export const getSupplierMatchingSuggestionsOperation = defineOperation({
  name: "get_supplier_matching_suggestions",
  description:
    "Suggest a supplier part's category, manufacturer and, per supplier attribute, attribute in the workspace, from the matches accepted for earlier parts. Makes no request to the supplier. To record accepted matches, pass them to create_part as supplierMatching, with the keys this returns.",
  permission: "parts:write",
  input: z.object({
    provider: supplierProviderSchema.describe("search_supplier_parts' provider."),
    sourceManufacturerName: z
      .string()
      .nullable()
      .optional()
      .describe("The supplier part's manufacturerName."),
    sourceCategory: z.string().nullable().describe("The supplier part's sourceCategory."),
    sourceAttributes: z
      .array(supplierSourceAttributeSchema)
      .describe("As search_supplier_parts or get_supplier_part_attributes returned them."),
    targetCategoryId: z
      .string()
      .nullable()
      .optional()
      .describe(
        "The part's workspace category, when chosen: attribute suggestions are learned per category. Omit or null to get the category suggestion first."
      )
  }),
  output: z.object({
    sourceCategoryKey: z
      .string()
      .describe("For create_part's supplierMatching."),
    sourceManufacturerKey: z
      .string()
      .describe("For create_part's supplierMatching."),
    suggestedTargetCategoryId: z
      .string()
      .nullable()
      .describe("The first of categoryCandidates; null when none."),
    categoryCandidates: z
      .array(
        z.object({
          id: z.string(),
          path: z.string(),
          timesAccepted: z.number().int().describe("Parts created with it."),
          lastUsedAt: z.string().nullable().describe("In UTC; null when never used.")
        })
      )
      .describe("Workspace categories matched to this supplier category, last used first. If several, let the user pick."),
    suggestedTargetManufacturerName: z
      .string()
      .nullable()
      .describe("The one this supplier manufacturer was matched to most; null when none."),
    attributeRows: z
      .array(
        z.object({
          sourceAttribute: z.string().describe("As the app shows it, with its unit."),
          sourceAttributeName: z.string(),
          sourceUnit: z.string().nullable(),
          sourceAttributeKey: z
            .string()
            .describe("For create_part's supplierMatching."),
          sourceValue: z.string().describe("The supplier's value, normalized."),
          suggestedTargetAttributeId: z
            .string()
            .nullable()
            .describe("The one this supplier attribute was matched to most; null when none."),
          ignored: z.boolean().describe("Marked \"ignore\": leave it unmapped."),
          rememberedOptions: z
            .array(z.object({ attributeId: z.string(), optionId: z.string(), label: z.string() }))
            .describe("The choice option this value was matched to, per attribute; none if an option has its text."),
          valueParts: z
            .array(
              z.object({
                sourceValue: z.string(),
                rememberedOptions: z.array(z.object({ attributeId: z.string(), optionId: z.string(), label: z.string() }))
              })
            )
            .optional()
            .describe(
              "Each value sourceValue lists, for an attribute that allowsSeveralOptions and has no option for the whole."
            )
        })
      )
      .describe("One row per supplier attribute with a value.")
  })
});

/** A supplier value and the choice option it means (#695), in every category. */
const valueMappingSchema = z.object({
  sourceAttributeKey: z.string().min(1).describe("The supplier attribute's key or name."),
  sourceValue: z.string().trim().min(1).max(MAX_REMEMBERED_SOURCE_VALUE_LENGTH),
  targetOptionId: z.string().min(1)
});

/** `create_part`'s `supplierMatching`: the matches accepted for a part created from a supplier result. */
export const supplierMatchingInputSchema = z
  .object({
    provider: supplierProviderSchema.describe("The supplier the part came from."),
    sourceCategoryKey: z.string().describe("get_supplier_matching_suggestions' sourceCategoryKey."),
    sourceManufacturerKey: z
      .string()
      .describe("get_supplier_matching_suggestions' sourceManufacturerKey."),
    targetCategoryId: z
      .string()
      .nullable()
      .describe("The workspace category accepted for the supplier category; null for none."),
    attributeMappings: z
      .array(
        z.object({
          sourceAttributeKey: z.string().min(1).describe("A row's sourceAttributeKey."),
          targetAttributeId: z
            .string()
            .min(1)
            .describe("The workspace attribute accepted for it, or \"ignore\".")
        })
      )
      .describe("The supplier attributes matched to workspace attributes."),
    valueMappings: z
      .array(valueMappingSchema)
      .optional()
      .describe("Choice options picked for supplier values that match none, when the part takes them; for one of several in a field, that value alone.")
  })
  .describe(
    "Record the supplier matches accepted for this part (category, manufacturer, attributes), for get_supplier_matching_suggestions to suggest next time."
  );

/**
 * Whether the workspace's supplier integrations are set up (#352), as Settings → Integrations shows
 * it. A yes or no per supplier and the active one, never a credential, in whole or in part (the
 * owner, 2026-12-16, ADR 0032 § 6). Reading workspace settings is `workspace:read`.
 */
export const getSupplierIntegrationsOperation = defineOperation({
  name: "get_supplier_integrations",
  description:
    "Whether the supplier integrations (DigiKey, TME) are set up, and which is active for part lookups. Credentials are never returned; a workspace owner sets them in the app. search_supplier_parts needs the active supplier to be set up.",
  permission: "workspace:read",
  input: z.object({}),
  output: z.object({
    activeProvider: supplierProviderSchema
      .nullable()
      .describe("Used for part lookups; null when none is active."),
    suppliers: z
      .array(
        z.object({
          provider: z.enum(["digikey", "tme"]).describe("The supplier."),
          configured: z
            .boolean()
            .describe("True when the supplier's credentials are saved in the workspace; never the credentials.")
        })
      )
      .describe("Each supplier integration the app offers, DigiKey then TME.")
  })
});

/**
 * Managing stored supplier matchings (#509): `list_supplier_matchings`, `save_supplier_matching` and
 * `delete_supplier_matchings`, served at `/api/v1/supplier-matchings`. They read and write only the
 * workspace's matchings, never DigiKey or TME; the implementations are in `supplierApi.ts`. Changing
 * how parts will be matched is part of adding parts, so the permission is `parts:write` throughout
 * (the owner, 2026-12-17, #509: anyone who may edit parts may delete matchings).
 */
const matchingKindSchema = z.enum(["category", "attribute", "value", "manufacturer"]);

export const listSupplierMatchingsOperation = defineOperation({
  name: "list_supplier_matchings",
  description:
    "List the stored supplier matchings that get_supplier_matching_suggestions suggests from: a supplier category's workspace categories (a row each), a supplier attribute's workspace attribute or \"ignore\" (per workspace category), a supplier value's choice option (in every category), a supplier manufacturer's workspace manufacturer.",
  permission: "parts:write",
  input: z.object({
    provider: supplierProviderSchema.optional().describe("Only this supplier's."),
    kind: matchingKindSchema.optional().describe("Only this kind."),
    sourceKey: z
      .string()
      .optional()
      .describe("Only this supplier category's (key or name)."),
    cursor: listPageInputShape.cursor,
    pageSize: listPageInputShape.pageSize
  }),
  output: listPageOutputSchema(
    z.object({
      kind: matchingKindSchema,
      provider: supplierProviderSchema,
      sourceKey: z.string().describe("The supplier category's, manufacturer's or, for value, attribute's key."),
      sourceAttributeKey: z.string().nullable().describe("attribute, value: the supplier attribute's key."),
      sourceValue: z.string().nullable().describe("value: the supplier's value, in lower case."),
      scopeCategoryId: z
        .string()
        .nullable()
        .describe("attribute: the workspace category it applies to; null for none."),
      targetId: z
        .string()
        .nullable()
        .describe("The workspace category, attribute, choice option or manufacturer; null when ignored."),
      targetName: z.string().nullable().describe("Its path or name."),
      ignored: z.boolean().describe("attribute: marked \"ignore\"."),
      timesAccepted: z.number().int().describe("Parts created with it.")
    })
  )
});

export const saveSupplierMatchingOperation = defineOperation({
  name: "save_supplier_matching",
  description:
    "Save a supplier category's matching without creating a part (fields as in create_part's supplierMatching). What it names replaces the other mappings of the same category, attribute, value or manufacturer.",
  permission: "parts:write",
  input: z.object({
    provider: supplierProviderSchema,
    sourceCategoryKey: z
      .string()
      .describe("The supplier category's key (get_supplier_matching_suggestions) or name."),
    targetCategoryId: z
      .string()
      .nullable()
      .describe("Its workspace category, also the scope of the attribute mappings; null for none."),
    addCategory: z
      .boolean()
      .optional()
      .describe("true keeps the supplier category's other workspace categories beside it."),
    attributeMappings: z
      .array(
        z.object({
          sourceAttributeKey: z.string().min(1).describe("The supplier attribute's key or name."),
          targetAttributeId: z.string().min(1).describe("A workspace attribute id, or \"ignore\".")
        })
      )
      .describe("The supplier attributes to map."),
    valueMappings: z.array(valueMappingSchema).optional().describe("Choice options for supplier values, in every category."),
    sourceManufacturerKey: z
      .string()
      .optional()
      .describe("A supplier manufacturer's key or name, to map with targetManufacturerName."),
    targetManufacturerName: z
      .string()
      .optional()
      .describe("The workspace manufacturer (created when none has the name)."),
    mode: z
      .enum(["merge", "replace"])
      .optional()
      .describe("replace also removes the scope's mappings of attributes not named; default merge.")
  }),
  output: z.object({
    saved: z.number().int().describe("Mappings saved."),
    removed: z.number().int().describe("Other mappings removed.")
  })
});

export const deleteSupplierMatchingsOperation = defineOperation({
  name: "delete_supplier_matchings",
  description:
    "Delete stored supplier matchings: a supplier category's whole matching (all), its categories, its attribute mappings (narrowed by sourceAttributeKey), either narrowed by scopeCategoryId, a supplier attribute's value mappings (narrowed by sourceValue), or a supplier manufacturer's.",
  permission: "parts:write",
  input: z.object({
    kind: z.enum(["all", "category", "attribute", "value", "manufacturer"]).describe("What to delete."),
    provider: supplierProviderSchema,
    sourceKey: z.string().describe("The supplier category's key or name; for manufacturer or value, the manufacturer's or attribute's."),
    sourceAttributeKey: z.string().optional().describe("attribute: only this supplier attribute."),
    scopeCategoryId: z
      .string()
      .nullable()
      .optional()
      .describe("all, category, attribute: only this workspace category (null: parts without one)."),
    sourceValue: z.string().min(1).optional().describe("value: only this one.")
  }),
  output: z.object({ deleted: z.number().int().describe("Matchings deleted.") })
});
