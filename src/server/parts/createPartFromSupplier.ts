import "server-only";

import { requireActorPermission, type WorkspaceActor } from "@/server/access-control/actor";
import { prisma } from "@/server/db/prisma";
import { normalizeSourceManufacturerKey } from "@/server/integrations/matchingKeys";
import {
  getSupplierMatchingSuggestions,
  getSupplierPartAttributes,
  searchSupplierParts,
  type SupplierAttributeDraft
} from "@/server/integrations/supplierLookup";
import { SUPPLIER_SEARCH_PAGE_SIZE } from "@/server/integrations/supplierOperations";
import type { SupplierPartSearchItem, SupplierProviderKey } from "@/server/integrations/types";
import { normalizeOrganizationName } from "@/server/organizations/organizations";
import { getEffectiveWorkspaceAttributes } from "@/server/parts/attributes";
import { parseAttributeValue } from "@/server/parts/attributeValues";
import {
  createPartForActor,
  getEffectivePartAttributesForCategories,
  type SupplierMatchingPayload
} from "@/server/parts/partMutations";

/**
 * Creating a part from a supplier catalog number (#510), as the add-part dialog does: search the
 * workspace's active supplier for the number, take the result with exactly that catalog number,
 * read its attributes (TME's parameter lookup, else the search result's), apply the stored
 * category, manufacturer and attribute matchings, and create the part with the supplier's values.
 *
 * It makes the dialog's requests and no others (the guardrail of #285): one search with the
 * dialog's page size, and for TME the parameter lookup the dialog makes after a pick. Values are
 * written as the dialog writes them — the supplier's value as typed into the attribute — and a
 * value the attribute cannot take is left out and reported, as is a supplier attribute with no
 * stored mapping (the owner, 2026-12-17, #510: a missing mapping does not block creation). The
 * accepted matching is recorded as the dialog records it, unless the caller turns that off (on by
 * default, the owner, 2026-12-17, #510).
 */

export type SupplierPartWarning = {
  reason:
    | "unmapped-category"
    | "category-unavailable"
    | "unmapped-attribute"
    | "invalid-value"
    | "not-in-category";
  /** The supplier attribute as the app shows it, or the supplier's category path. */
  source: string;
  value: string | null;
  attributeId: string | null;
};

export type CreatePartFromSupplierInput = {
  catalogNumber: string;
  supplierManufacturer?: string;
  unitId: string;
  primaryCategoryId?: string | null;
  secondaryCategoryId?: string | null;
  description?: string | null;
  defaultLocationId?: string | null;
  divisible?: boolean;
  minimumStock?: string | null;
  attributeValues?: Record<string, string | null>;
  recordMatching?: boolean;
  dryRun?: boolean;
};

export type CreatePartFromSupplierResult = {
  partId: string | null;
  provider: SupplierProviderKey;
  part: {
    catalogNumber: string;
    manufacturerName: string;
    description: string | null;
    primaryCategoryId: string | null;
    secondaryCategoryId: string | null;
    attributeValues: Record<string, string>;
  };
  warnings: SupplierPartWarning[];
};

/** More than one supplier result has the catalog number: `supplierManufacturer` picks one. */
export class AmbiguousSupplierPartError extends Error {
  readonly details: Record<string, string>;

  constructor(manufacturers: string[]) {
    super("ambiguous-supplier-part");
    this.details = {
      manufacturers: manufacturers.join(", "),
      suggestion: "Name one of these manufacturers in supplierManufacturer."
    };
  }
}

export async function createPartFromSupplierForActor(
  actor: WorkspaceActor,
  input: CreatePartFromSupplierInput
): Promise<CreatePartFromSupplierResult> {
  requireActorPermission(actor, "parts:write");

  const workspaceId = actor.workspace.id;
  const { provider, item } = await findSupplierPart(workspaceId, input);
  const lookedUp = await getSupplierPartAttributes({ workspaceId, catalogNumber: item.catalogNumber });
  const sourceAttributes = (lookedUp.sourceAttributes ?? item.sourceAttributes).map((attribute) => ({
    sourceAttribute: attribute.name,
    sourceValue: attribute.value,
    sourceUnit: attribute.unit
  }));
  const warnings: SupplierPartWarning[] = [];
  const sourceCategoryLabel = item.sourceCategory?.trim() || "(no supplier category)";

  // The dialog's first step: the category and manufacturer suggestions.
  const unscoped = await getSupplierMatchingSuggestions({
    workspaceId,
    provider,
    sourceManufacturerName: item.manufacturerName,
    sourceCategory: item.sourceCategory,
    sourceAttributes,
    targetCategoryId: null
  });
  let primaryCategoryId: string | null;

  if (input.primaryCategoryId !== undefined) {
    primaryCategoryId = input.primaryCategoryId || null;
  } else if (unscoped.suggestedTargetCategoryId) {
    primaryCategoryId = (await isAssignableCategory(workspaceId, unscoped.suggestedTargetCategoryId))
      ? unscoped.suggestedTargetCategoryId
      : null;

    if (!primaryCategoryId) {
      warnings.push({ reason: "category-unavailable", source: sourceCategoryLabel, value: null, attributeId: null });
    }
  } else {
    primaryCategoryId = null;
    warnings.push({ reason: "unmapped-category", source: sourceCategoryLabel, value: null, attributeId: null });
  }

  const secondaryCategoryId = input.secondaryCategoryId || null;
  // The dialog's second step: the attribute suggestions for the chosen category.
  const rows = primaryCategoryId
    ? (
        await getSupplierMatchingSuggestions({
          workspaceId,
          provider,
          sourceManufacturerName: item.manufacturerName,
          sourceCategory: item.sourceCategory,
          sourceAttributes,
          targetCategoryId: primaryCategoryId
        })
      ).attributeRows
    : unscoped.attributeRows;

  const [partAttributes, workspaceAttributes] = await Promise.all([
    getEffectivePartAttributesForCategories({ workspaceId, primaryCategoryId, secondaryCategoryId }),
    getEffectiveWorkspaceAttributes({ workspaceId })
  ]);
  const partAttributesById = new Map(partAttributes.map((entry) => [entry.attribute.id, entry]));
  // What the dialog offers as targets: the workspace's attributes and the category's.
  const offered = new Set([
    ...workspaceAttributes.map((entry) => entry.attribute.id),
    ...partAttributes.map((entry) => entry.attribute.id)
  ]);
  const accepted = acceptSuggestions(rows, offered);
  const values = new Map<string, string>();

  for (const { row, target } of accepted) {
    if (target === null) {
      if (!row.ignored) {
        warnings.push({
          reason: "unmapped-attribute",
          source: row.sourceAttribute,
          value: row.sourceValue,
          attributeId: null
        });
      }
      continue;
    }

    const effective = partAttributesById.get(target);

    if (!effective) {
      warnings.push({
        reason: "not-in-category",
        source: row.sourceAttribute,
        value: row.sourceValue,
        attributeId: target
      });
      continue;
    }

    try {
      parseAttributeValue({
        type: effective.attribute.type,
        rawValue: row.sourceValue,
        baseUnitSymbol: effective.attribute.baseUnitSymbol,
        choiceOptions: effective.attribute.choiceOptions
      });
      values.set(target, row.sourceValue);
    } catch {
      warnings.push({
        reason: "invalid-value",
        source: row.sourceAttribute,
        value: row.sourceValue,
        attributeId: target
      });
    }
  }

  // The caller's own values win, and are checked as create_part checks them.
  for (const [attributeId, value] of Object.entries(input.attributeValues ?? {})) {
    if (value === null || value.trim() === "") {
      values.delete(attributeId);
    } else {
      values.set(attributeId, value);
    }
  }

  const manufacturerName = unscoped.suggestedTargetManufacturerName ?? item.manufacturerName;
  const description = input.description !== undefined ? input.description || null : item.description || null;
  const part = {
    catalogNumber: item.catalogNumber,
    manufacturerName,
    description,
    primaryCategoryId,
    secondaryCategoryId,
    attributeValues: Object.fromEntries(values)
  };

  if (input.dryRun) {
    await assertNotDuplicate(workspaceId, item.catalogNumber, manufacturerName);
    return { partId: null, provider, part, warnings };
  }

  // The dialog opens its matching step, and so records a matching, only when there is something
  // to map: a supplier category or an attribute with a value.
  const hasDataToMap = Boolean(item.sourceCategory?.trim()) || rows.length > 0;
  const supplierMatching: SupplierMatchingPayload | null =
    input.recordMatching !== false && hasDataToMap
      ? {
          mode: "create-from-suggestion",
          provider,
          sourceCategoryKey: unscoped.sourceCategoryKey,
          sourceManufacturerKey: normalizeSourceManufacturerKey(item.manufacturerName),
          targetCategoryId: primaryCategoryId,
          attributeMappings: accepted.flatMap(({ row, target }) =>
            target ? [{ sourceAttributeKey: row.sourceAttributeKey, targetAttributeId: target }] : []
          ),
          ignoredSourceAttributeKeys: accepted
            .filter(({ row }) => row.ignored)
            .map(({ row }) => row.sourceAttributeKey)
        }
      : null;

  const { id } = await createPartForActor(actor, {
    catalogNumber: item.catalogNumber,
    manufacturerName,
    unitId: input.unitId,
    description,
    primaryCategoryId,
    secondaryCategoryId,
    defaultLocationId: input.defaultLocationId || null,
    divisible: input.divisible,
    minimumStock: input.minimumStock,
    attributeValues: { values, mode: "patch" },
    supplierMatching
  });

  return { partId: id, provider, part, warnings };
}

/** The supplier result with exactly the catalog number (and manufacturer, when given). */
async function findSupplierPart(
  workspaceId: string,
  input: Pick<CreatePartFromSupplierInput, "catalogNumber" | "supplierManufacturer">
): Promise<{ provider: SupplierProviderKey; item: SupplierPartSearchItem }> {
  const outcome = await searchSupplierParts({
    workspaceId,
    query: input.catalogNumber.trim(),
    limit: SUPPLIER_SEARCH_PAGE_SIZE
  });

  if (!outcome.ok) {
    throw new Error(outcome.error);
  }

  const wanted = sameText(input.catalogNumber);
  const manufacturer = input.supplierManufacturer ? sameText(input.supplierManufacturer) : null;
  const matches = outcome.page.page.items.filter(
    (item) =>
      sameText(item.catalogNumber) === wanted &&
      (manufacturer === null || sameText(item.manufacturerName) === manufacturer)
  );

  if (matches.length === 0) {
    throw new Error("supplier-part-not-found");
  }

  const manufacturers = [...new Set(matches.map((item) => item.manufacturerName))];

  if (manufacturers.length > 1) {
    throw new AmbiguousSupplierPartError(manufacturers);
  }

  return { provider: outcome.provider, item: matches[0] };
}

/**
 * The dialog's choice of targets (`applySuggestedTargetAttributes`): a row keeps its suggested
 * attribute only when the dialog offers it and no earlier row took it; "ignore" stays.
 */
function acceptSuggestions(rows: SupplierAttributeDraft[], offered: Set<string>) {
  const used = new Set<string>();

  return rows.map((row) => {
    const suggested = row.suggestedTargetAttributeId;

    if (row.ignored || !suggested || !offered.has(suggested) || used.has(suggested)) {
      return { row, target: null };
    }

    used.add(suggested);

    return { row, target: suggested };
  });
}

async function isAssignableCategory(workspaceId: string, categoryId: string) {
  const category = await prisma.partCategory.findFirst({
    where: { id: categoryId, workspaceId, isAssignable: true },
    select: { id: true }
  });

  return category !== null;
}

/** A dry run answers `duplicate-part` where the creation would. */
async function assertNotDuplicate(workspaceId: string, catalogNumber: string, manufacturerName: string) {
  const existing = await prisma.part.findFirst({
    where: {
      workspaceId,
      catalogNumber,
      manufacturer: { normalizedName: normalizeOrganizationName(manufacturerName.trim().replace(/\s+/g, " ")) }
    },
    select: { id: true }
  });

  if (existing) {
    throw new Error("duplicate-part");
  }
}

function sameText(value: string) {
  return value.trim().toLocaleLowerCase("en");
}
