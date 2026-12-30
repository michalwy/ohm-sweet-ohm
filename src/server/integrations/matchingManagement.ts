import "server-only";

import { workspaceDb } from "@/server/db/prisma";
import {
  getTargetCategoryScopeKey,
  IGNORE_SUPPLIER_ATTRIBUTE,
  normalizeSourceAttributeKey,
  normalizeSourceCategoryKey,
  normalizeSourceManufacturerKey,
  normalizeSourceValueKey
} from "@/server/integrations/matchingKeys";
import type { SupplierValueMapping } from "@/server/integrations/matchingLearning";
import type { SupplierProviderKey } from "@/server/integrations/types";
import {
  ensureOrganizationWithRole,
  ORGANIZATION_ROLE_MANUFACTURER
} from "@/server/organizations/organizations";
import { getPartCategories } from "@/server/parts/categories";
import {
  decodeListCursor,
  encodeListCursor,
  getListPageSize,
  type ListPage
} from "@/server/pagination";

/**
 * Managing the stored supplier matchings (#509): listing them, saving one for a supplier category
 * without creating a part, and deleting them. A matching is what part creation learns
 * (`matchingLearning.ts`) and the suggestions read (`supplierLookup.ts`): per supplier category,
 * the workspace category it was matched to; per supplier attribute, in the scope of the workspace
 * category, the workspace attribute it was matched to or "ignore"; per value of a supplier attribute,
 * in every category, the choice option it means (#695); per supplier manufacturer, the workspace
 * manufacturer. The caller has already authorized the actor; every read and write is
 * scoped to the workspace id it passes. Nothing here talks to DigiKey or TME.
 */

export type SupplierMatchingKind = "category" | "attribute" | "value" | "manufacturer";

/** One stored matching, as the API lists it. */
export type SupplierMatchingRow = {
  kind: SupplierMatchingKind;
  provider: SupplierProviderKey;
  /** The supplier category's key; the supplier attribute's for a value, or the manufacturer's. */
  sourceKey: string;
  sourceAttributeKey: string | null;
  /** Value rows: the supplier's value, in lower case. */
  sourceValue: string | null;
  /** Attribute rows: the workspace category the mapping is learned for; null for none. */
  scopeCategoryId: string | null;
  /** The workspace category, attribute, choice option or manufacturer; null for an ignored attribute. */
  targetId: string | null;
  targetName: string | null;
  ignored: boolean;
  timesAccepted: number;
};

const NO_SCOPE_KEY = getTargetCategoryScopeKey(null);
const KIND_ORDER: Record<SupplierMatchingKind, number> = { category: 0, attribute: 1, value: 2, manufacturer: 3 };

export async function listSupplierMatchings(
  workspaceId: string,
  input: {
    provider?: SupplierProviderKey;
    kind?: SupplierMatchingKind;
    sourceKey?: string;
    cursor?: string | null;
    pageSize?: number | null;
  }
): Promise<ListPage<SupplierMatchingRow>> {
  const all = await readAllMatchings(workspaceId);
  const categoryKey = input.sourceKey === undefined ? undefined : normalizeSourceCategoryKey(input.sourceKey);
  const filtered = all.filter(
    (row) =>
      (input.provider === undefined || row.provider === input.provider) &&
      (input.kind === undefined || row.kind === input.kind) &&
      (categoryKey === undefined || row.sourceKey === categoryKey)
  );
  const pageSize = getListPageSize(input.pageSize);
  const offset = Math.max(0, decodeListCursor<{ offset?: number }>(input.cursor)?.offset ?? 0);
  const items = filtered.slice(offset, offset + pageSize);
  const nextOffset = offset + items.length;

  return {
    items,
    nextCursor: nextOffset < filtered.length ? encodeListCursor({ offset: nextOffset }) : null,
    totalCount: all.length,
    filteredCount: filtered.length
  };
}

/** Every matching of the workspace, by supplier, then source, then kind, then target. */
async function readAllMatchings(workspaceId: string): Promise<SupplierMatchingRow[]> {
  const [categories, attributes, ignores, values, manufacturers, partCategories] = await Promise.all([
    workspaceDb(workspaceId).supplierCategoryMappingStat.findMany({
      where: { workspaceId },
      select: { provider: true, sourceCategoryKey: true, targetCategoryId: true, score: true }
    }),
    workspaceDb(workspaceId).supplierAttributeMappingStat.findMany({
      where: { workspaceId },
      select: {
        provider: true,
        sourceCategoryKey: true,
        targetCategoryScopeKey: true,
        sourceAttributeKey: true,
        score: true,
        attribute: { select: { id: true, name: true } }
      }
    }),
    workspaceDb(workspaceId).supplierAttributeIgnoreStat.findMany({
      where: { workspaceId },
      select: {
        provider: true,
        sourceCategoryKey: true,
        targetCategoryScopeKey: true,
        sourceAttributeKey: true,
        score: true
      }
    }),
    workspaceDb(workspaceId).supplierValueMappingStat.findMany({
      where: { workspaceId },
      select: {
        provider: true,
        sourceAttributeKey: true,
        sourceValueKey: true,
        score: true,
        targetOption: { select: { id: true, label: true, attribute: { select: { name: true } } } }
      }
    }),
    workspaceDb(workspaceId).supplierManufacturerMappingStat.findMany({
      where: { workspaceId },
      select: {
        provider: true,
        sourceManufacturerKey: true,
        score: true,
        targetManufacturer: { select: { id: true, name: true } }
      }
    }),
    getPartCategories(workspaceId)
  ]);
  const categoryPaths = new Map(partCategories.map((category) => [category.id, category.path]));
  const scope = (key: string) => (key === NO_SCOPE_KEY ? null : key);
  const rows: SupplierMatchingRow[] = [
    ...categories.map((row) => ({
      kind: "category" as const,
      provider: row.provider as SupplierProviderKey,
      sourceKey: row.sourceCategoryKey,
      sourceAttributeKey: null,
      sourceValue: null,
      scopeCategoryId: null,
      targetId: row.targetCategoryId,
      targetName: categoryPaths.get(row.targetCategoryId) ?? null,
      ignored: false,
      timesAccepted: row.score
    })),
    ...attributes.map((row) => ({
      kind: "attribute" as const,
      provider: row.provider as SupplierProviderKey,
      sourceKey: row.sourceCategoryKey,
      sourceAttributeKey: row.sourceAttributeKey,
      sourceValue: null,
      scopeCategoryId: scope(row.targetCategoryScopeKey),
      targetId: row.attribute.id,
      targetName: row.attribute.name,
      ignored: false,
      timesAccepted: row.score
    })),
    ...ignores.map((row) => ({
      kind: "attribute" as const,
      provider: row.provider as SupplierProviderKey,
      sourceKey: row.sourceCategoryKey,
      sourceAttributeKey: row.sourceAttributeKey,
      sourceValue: null,
      scopeCategoryId: scope(row.targetCategoryScopeKey),
      targetId: null,
      targetName: null,
      ignored: true,
      timesAccepted: row.score
    })),
    ...values.map((row) => ({
      kind: "value" as const,
      provider: row.provider as SupplierProviderKey,
      sourceKey: row.sourceAttributeKey,
      sourceAttributeKey: row.sourceAttributeKey,
      sourceValue: row.sourceValueKey,
      scopeCategoryId: null,
      targetId: row.targetOption.id,
      targetName: `${row.targetOption.attribute.name}: ${row.targetOption.label}`,
      ignored: false,
      timesAccepted: row.score
    })),
    ...manufacturers.map((row) => ({
      kind: "manufacturer" as const,
      provider: row.provider as SupplierProviderKey,
      sourceKey: row.sourceManufacturerKey,
      sourceAttributeKey: null,
      sourceValue: null,
      scopeCategoryId: null,
      targetId: row.targetManufacturer.id,
      targetName: row.targetManufacturer.name,
      ignored: false,
      timesAccepted: row.score
    }))
  ];

  return rows.sort(
    (left, right) =>
      left.provider.localeCompare(right.provider, "en") ||
      left.sourceKey.localeCompare(right.sourceKey, "en") ||
      KIND_ORDER[left.kind] - KIND_ORDER[right.kind] ||
      (left.scopeCategoryId ?? "").localeCompare(right.scopeCategoryId ?? "", "en") ||
      (left.sourceAttributeKey ?? "").localeCompare(right.sourceAttributeKey ?? "", "en") ||
      (left.sourceValue ?? "").localeCompare(right.sourceValue ?? "", "en") ||
      right.timesAccepted - left.timesAccepted ||
      (left.targetId ?? "").localeCompare(right.targetId ?? "", "en")
  );
}

/**
 * Saves a matching for a supplier category without creating a part (#509). An explicit save is
 * the matching from now on: for the supplier category it replaces the other workspace categories,
 * unless `addCategory` keeps them beside the new one (#765), and for each supplier attribute it
 * names, the other workspace attributes (or "ignore") in the same scope. A mapping already stored
 * keeps its count of acceptances; a new one starts at 0.
 * In `replace` mode, the scope's mappings of supplier attributes it does not name are removed too.
 * A value mapping (#695) replaces the other options of the same attribute for that value; it belongs to
 * no category, so `replace` leaves the values it does not name. Throws `category-not-found`,
 * `attribute-not-found` or `choice-option-not-found` for an id outside the workspace.
 */
export async function saveSupplierMatching(
  workspaceId: string,
  input: {
    provider: SupplierProviderKey;
    sourceCategoryKey: string;
    targetCategoryId: string | null;
    addCategory?: boolean;
    attributeMappings: Array<{ sourceAttributeKey: string; targetAttributeId: string }>;
    valueMappings?: SupplierValueMapping[];
    sourceManufacturerKey?: string | null;
    targetManufacturerName?: string | null;
    mode: "merge" | "replace";
  }
): Promise<{ saved: number; removed: number }> {
  const { provider } = input;
  const sourceCategoryKey = normalizeSourceCategoryKey(input.sourceCategoryKey);
  const targetCategoryId = input.targetCategoryId || null;
  const targetCategoryScopeKey = getTargetCategoryScopeKey(targetCategoryId);
  const mappings = new Map<string, string>();

  for (const mapping of input.attributeMappings) {
    mappings.set(normalizeSourceAttributeKey(mapping.sourceAttributeKey), mapping.targetAttributeId);
  }

  const attributeIdByOptionId = await assertTargetsInWorkspace(workspaceId, {
    categoryId: targetCategoryId,
    attributeIds: [...mappings.values()].filter((id) => id !== IGNORE_SUPPLIER_ATTRIBUTE),
    optionIds: (input.valueMappings ?? []).map((mapping) => mapping.targetOptionId)
  });
  const valueMappings = (input.valueMappings ?? []).map((mapping) => ({
    sourceAttributeKey: normalizeSourceAttributeKey(mapping.sourceAttributeKey),
    sourceValueKey: normalizeSourceValueKey(mapping.sourceValue),
    targetOptionId: mapping.targetOptionId
  }));

  const manufacturer =
    input.sourceManufacturerKey && input.targetManufacturerName?.trim()
      ? await ensureOrganizationWithRole({
          workspaceId,
          name: input.targetManufacturerName.trim(),
          role: ORGANIZATION_ROLE_MANUFACTURER
        })
      : null;

  return workspaceDb(workspaceId).$transaction(async (tx) => {
    let saved = 0;
    let removed = 0;
    const scopeWhere = { workspaceId, provider, sourceCategoryKey, targetCategoryScopeKey };

    if (targetCategoryId) {
      if (!input.addCategory) {
        removed += (
          await tx.supplierCategoryMappingStat.deleteMany({
            where: { workspaceId, provider, sourceCategoryKey, targetCategoryId: { not: targetCategoryId } }
          })
        ).count;
      }

      await tx.supplierCategoryMappingStat.upsert({
        where: {
          workspaceId_provider_sourceCategoryKey_targetCategoryId: {
            workspaceId,
            provider,
            sourceCategoryKey,
            targetCategoryId
          }
        },
        create: { workspaceId, provider, sourceCategoryKey, targetCategoryId, score: 0 },
        update: {}
      });
      saved += 1;
    }

    if (input.mode === "replace") {
      const named = [...mappings.keys()];

      removed += (
        await tx.supplierAttributeMappingStat.deleteMany({
          where: { ...scopeWhere, sourceAttributeKey: { notIn: named } }
        })
      ).count;
      removed += (
        await tx.supplierAttributeIgnoreStat.deleteMany({
          where: { ...scopeWhere, sourceAttributeKey: { notIn: named } }
        })
      ).count;
    }

    for (const [sourceAttributeKey, target] of mappings) {
      const ignore = target === IGNORE_SUPPLIER_ATTRIBUTE;

      removed += (
        await tx.supplierAttributeMappingStat.deleteMany({
          where: {
            ...scopeWhere,
            sourceAttributeKey,
            ...(ignore ? {} : { targetAttributeId: { not: target } })
          }
        })
      ).count;

      if (ignore) {
        await tx.supplierAttributeIgnoreStat.upsert({
          where: {
            workspaceId_provider_sourceCategoryKey_targetCategoryScopeKey_sourceAttributeKey: {
              ...scopeWhere,
              sourceAttributeKey
            }
          },
          create: { ...scopeWhere, sourceAttributeKey, score: 0 },
          update: {}
        });
      } else {
        removed += (
          await tx.supplierAttributeIgnoreStat.deleteMany({ where: { ...scopeWhere, sourceAttributeKey } })
        ).count;
        await tx.supplierAttributeMappingStat.upsert({
          where: {
            workspaceId_provider_sourceCategoryKey_targetCategoryScopeKey_sourceAttributeKey_targetAttributeId:
              { ...scopeWhere, sourceAttributeKey, targetAttributeId: target }
          },
          create: { ...scopeWhere, sourceAttributeKey, targetAttributeId: target, score: 0 },
          update: {}
        });
      }

      saved += 1;
    }

    for (const { sourceAttributeKey, sourceValueKey, targetOptionId } of valueMappings) {
      const value = { workspaceId, provider, sourceAttributeKey, sourceValueKey };

      removed += (
        await tx.supplierValueMappingStat.deleteMany({
          where: {
            ...value,
            targetOptionId: { not: targetOptionId },
            targetOption: { attributeId: attributeIdByOptionId.get(targetOptionId) }
          }
        })
      ).count;
      await tx.supplierValueMappingStat.upsert({
        where: {
          workspaceId_provider_sourceAttributeKey_sourceValueKey_targetOptionId: { ...value, targetOptionId }
        },
        create: { ...value, targetOptionId, score: 0 },
        update: {}
      });
      saved += 1;
    }

    if (manufacturer && input.sourceManufacturerKey) {
      const sourceManufacturerKey = normalizeSourceManufacturerKey(input.sourceManufacturerKey);

      removed += (
        await tx.supplierManufacturerMappingStat.deleteMany({
          where: {
            workspaceId,
            provider,
            sourceManufacturerKey,
            targetManufacturerId: { not: manufacturer.id }
          }
        })
      ).count;
      await tx.supplierManufacturerMappingStat.upsert({
        where: {
          workspaceId_provider_sourceManufacturerKey_targetManufacturerId: {
            workspaceId,
            provider,
            sourceManufacturerKey,
            targetManufacturerId: manufacturer.id
          }
        },
        create: {
          workspaceId,
          provider,
          sourceManufacturerKey,
          targetManufacturerId: manufacturer.id,
          score: 0
        },
        update: {}
      });
      saved += 1;
    }

    return { saved, removed };
  });
}

/**
 * Deletes stored matchings (#509), as the matching dialog's "Forget" and `delete_supplier_matchings`
 * do: `category` the supplier category's workspace categories — only `scopeCategoryId` when given
 * (#765); `attribute` its attribute mappings and "ignore"s — only `sourceAttributeKey`'s when given,
 * only in `scopeCategoryId`'s scope when given (`null` for the scope without a category); `all` both; `value` the options remembered for a
 * supplier attribute's values (`sourceKey` is then the attribute's key), only `sourceValue`'s when
 * given and only the options of `targetAttributeId` when given; `manufacturer` the supplier
 * manufacturer's (`sourceKey` is then the manufacturer's key). Returns how many were deleted.
 */
export async function deleteSupplierMatchings(
  workspaceId: string,
  input: {
    kind: SupplierMatchingKind | "all";
    provider: SupplierProviderKey;
    sourceKey: string;
    sourceAttributeKey?: string | null;
    scopeCategoryId?: string | null;
    sourceValue?: string;
    targetAttributeId?: string;
  }
): Promise<{ deleted: number }> {
  const { provider } = input;

  if (input.kind === "manufacturer") {
    const sourceManufacturerKey = normalizeSourceManufacturerKey(input.sourceKey);
    const result = await workspaceDb(workspaceId).supplierManufacturerMappingStat.deleteMany({
      where: { workspaceId, provider, sourceManufacturerKey }
    });

    return { deleted: result.count };
  }

  if (input.kind === "value") {
    const result = await workspaceDb(workspaceId).supplierValueMappingStat.deleteMany({
      where: {
        workspaceId,
        provider,
        sourceAttributeKey: normalizeSourceAttributeKey(input.sourceKey),
        ...(input.sourceValue === undefined ? {} : { sourceValueKey: normalizeSourceValueKey(input.sourceValue) }),
        ...(input.targetAttributeId ? { targetOption: { attributeId: input.targetAttributeId } } : {})
      }
    });

    return { deleted: result.count };
  }

  const sourceCategoryKey = normalizeSourceCategoryKey(input.sourceKey);
  const attributeWhere = {
    workspaceId,
    provider,
    sourceCategoryKey,
    ...(input.scopeCategoryId !== undefined
      ? { targetCategoryScopeKey: getTargetCategoryScopeKey(input.scopeCategoryId) }
      : {}),
    ...(input.sourceAttributeKey
      ? { sourceAttributeKey: normalizeSourceAttributeKey(input.sourceAttributeKey) }
      : {})
  };

  return workspaceDb(workspaceId).$transaction(async (tx) => {
    let deleted = 0;

    if (input.kind === "category" || input.kind === "all") {
      deleted += (
        await tx.supplierCategoryMappingStat.deleteMany({
          where: {
            workspaceId,
            provider,
            sourceCategoryKey,
            // No category is stored under the scope without one, so `null` deletes none.
            ...(input.scopeCategoryId !== undefined
              ? { targetCategoryId: getTargetCategoryScopeKey(input.scopeCategoryId) }
              : {})
          }
        })
      ).count;
    }

    if (input.kind === "attribute" || input.kind === "all") {
      deleted += (await tx.supplierAttributeMappingStat.deleteMany({ where: attributeWhere })).count;
      deleted += (await tx.supplierAttributeIgnoreStat.deleteMany({ where: attributeWhere })).count;
    }

    return { deleted };
  });
}

/**
 * The category, attributes and choice options a matching names must be the workspace's own: an id of
 * another workspace is not found, so the API cannot plant another workspace's ids in this one's
 * matchings. Returns the attribute of each option.
 */
export async function assertTargetsInWorkspace(
  workspaceId: string,
  targets: { categoryId: string | null; attributeIds: string[]; optionIds?: string[] }
): Promise<Map<string, string>> {
  if (targets.categoryId) {
    const category = await workspaceDb(workspaceId).partCategory.findFirst({
      where: { id: targets.categoryId, workspaceId },
      select: { id: true }
    });

    if (!category) {
      throw new Error("category-not-found");
    }
  }

  const attributeIds = [...new Set(targets.attributeIds)];
  const attributeCount = attributeIds.length
    ? await workspaceDb(workspaceId).attribute.count({ where: { id: { in: attributeIds }, workspaceId } })
    : 0;

  if (attributeCount !== attributeIds.length) {
    throw new Error("attribute-not-found");
  }

  const optionIds = [...new Set(targets.optionIds ?? [])];
  const options = optionIds.length
    ? await workspaceDb(workspaceId).attributeChoiceOption.findMany({
        where: { id: { in: optionIds }, attribute: { workspaceId } },
        select: { id: true, attributeId: true }
      })
    : [];

  if (options.length !== optionIds.length) {
    throw new Error("choice-option-not-found");
  }

  return new Map(options.map((option) => [option.id, option.attributeId]));
}
