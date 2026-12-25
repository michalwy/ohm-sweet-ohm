import "server-only";

import type { Prisma } from "@/generated/prisma/client";
import {
  getTargetCategoryScopeKey,
  MAX_REMEMBERED_SOURCE_VALUE_LENGTH,
  normalizeSourceAttributeKey,
  normalizeSourceValueKey
} from "@/server/integrations/matchingKeys";
import type { SupplierProviderKey } from "@/server/integrations/types";

/** A supplier attribute's value and the choice option it means (#695); the option names its attribute. */
export type SupplierValueMapping = {
  sourceAttributeKey: string;
  sourceValue: string;
  targetOptionId: string;
};

// Records supplier category, attribute and manufacturer matching statistics inside the caller's
// transaction. An internal helper of part creation, which has already authorized the actor; it is
// deliberately kept out of the "use server" module `matching.ts`, where every exported async
// function is also a server action the browser can call (#291).
export async function learnSupplierMatching(input: {
  tx: Prisma.TransactionClient;
  workspaceId: string;
  provider: SupplierProviderKey;
  sourceCategoryKey: string;
  targetCategoryId: string | null;
  attributeMappings: Array<{
    sourceAttributeKey: string;
    targetAttributeId: string;
  }>;
  /** Supplier attributes the user marked "ignore" (#509). */
  ignoredSourceAttributeKeys?: string[];
  /** What the user chose for a supplier's value that matched no option (#695). */
  valueMappings?: SupplierValueMapping[];
  /** The choice options the part was saved with. */
  savedOptionIds?: string[];
  sourceManufacturerKey: string;
  targetManufacturerId: string | null;
}) {
  const now = new Date();

  if (input.targetCategoryId) {
    await input.tx.supplierCategoryMappingStat.upsert({
      where: {
        workspaceId_provider_sourceCategoryKey_targetCategoryId: {
          workspaceId: input.workspaceId,
          provider: input.provider,
          sourceCategoryKey: input.sourceCategoryKey,
          targetCategoryId: input.targetCategoryId
        }
      },
      create: {
        workspaceId: input.workspaceId,
        provider: input.provider,
        sourceCategoryKey: input.sourceCategoryKey,
        targetCategoryId: input.targetCategoryId,
        score: 1,
        lastUsedAt: now
      },
      update: {
        score: { increment: 1 },
        lastUsedAt: now
      }
    });
  }

  const targetCategoryScopeKey = getTargetCategoryScopeKey(input.targetCategoryId);
  const uniqueMappings = new Map<string, { sourceAttributeKey: string; targetAttributeId: string }>();

  for (const mapping of input.attributeMappings) {
    if (!mapping.sourceAttributeKey || !mapping.targetAttributeId) {
      continue;
    }

    uniqueMappings.set(
      `${mapping.sourceAttributeKey}::${mapping.targetAttributeId}`,
      mapping
    );
  }

  for (const mapping of uniqueMappings.values()) {
    await input.tx.supplierAttributeMappingStat.upsert({
      where: {
        workspaceId_provider_sourceCategoryKey_targetCategoryScopeKey_sourceAttributeKey_targetAttributeId:
          {
            workspaceId: input.workspaceId,
            provider: input.provider,
            sourceCategoryKey: input.sourceCategoryKey,
            targetCategoryScopeKey,
            sourceAttributeKey: mapping.sourceAttributeKey,
            targetAttributeId: mapping.targetAttributeId
          }
      },
      create: {
        workspaceId: input.workspaceId,
        provider: input.provider,
        sourceCategoryKey: input.sourceCategoryKey,
        targetCategoryScopeKey,
        sourceAttributeKey: mapping.sourceAttributeKey,
        targetAttributeId: mapping.targetAttributeId,
        score: 1,
        lastUsedAt: now
      },
      update: {
        score: { increment: 1 },
        lastUsedAt: now
      }
    });
  }

  for (const sourceAttributeKey of new Set(input.ignoredSourceAttributeKeys ?? [])) {
    if (!sourceAttributeKey) {
      continue;
    }

    await input.tx.supplierAttributeIgnoreStat.upsert({
      where: {
        workspaceId_provider_sourceCategoryKey_targetCategoryScopeKey_sourceAttributeKey: {
          workspaceId: input.workspaceId,
          provider: input.provider,
          sourceCategoryKey: input.sourceCategoryKey,
          targetCategoryScopeKey,
          sourceAttributeKey
        }
      },
      create: {
        workspaceId: input.workspaceId,
        provider: input.provider,
        sourceCategoryKey: input.sourceCategoryKey,
        targetCategoryScopeKey,
        sourceAttributeKey,
        score: 1,
        lastUsedAt: now
      },
      update: {
        score: { increment: 1 },
        lastUsedAt: now
      }
    });
  }

  await learnSupplierValues({
    tx: input.tx,
    workspaceId: input.workspaceId,
    provider: input.provider,
    valueMappings: input.valueMappings ?? [],
    savedOptionIds: input.savedOptionIds ?? [],
    now
  });

  if (input.targetManufacturerId) {
    await input.tx.supplierManufacturerMappingStat.upsert({
      where: {
        workspaceId_provider_sourceManufacturerKey_targetManufacturerId: {
          workspaceId: input.workspaceId,
          provider: input.provider,
          sourceManufacturerKey: input.sourceManufacturerKey,
          targetManufacturerId: input.targetManufacturerId
        }
      },
      create: {
        workspaceId: input.workspaceId,
        provider: input.provider,
        sourceManufacturerKey: input.sourceManufacturerKey,
        targetManufacturerId: input.targetManufacturerId,
        score: 1,
        lastUsedAt: now
      },
      update: {
        score: { increment: 1 },
        lastUsedAt: now
      }
    });
  }
}

/**
 * Remembers which option a supplier's value means (#695), in every category. Only a choice the part
 * was saved with counts: one changed afterwards in the part form is not what the user settled on, and
 * the saved options are the workspace's own. A value that is the text of one of the attribute's
 * options needs no memory: that option wins.
 */
async function learnSupplierValues(input: {
  tx: Prisma.TransactionClient;
  workspaceId: string;
  provider: SupplierProviderKey;
  valueMappings: SupplierValueMapping[];
  savedOptionIds: string[];
  now: Date;
}) {
  const saved = new Set(input.savedOptionIds);
  const mappings = input.valueMappings
    .map((mapping) => ({
      sourceAttributeKey: normalizeSourceAttributeKey(mapping.sourceAttributeKey),
      sourceValueKey: normalizeSourceValueKey(mapping.sourceValue),
      targetOptionId: mapping.targetOptionId
    }))
    .filter(
      (mapping) =>
        saved.has(mapping.targetOptionId) &&
        mapping.sourceValueKey.length > 0 &&
        mapping.sourceValueKey.length <= MAX_REMEMBERED_SOURCE_VALUE_LENGTH
    );

  if (mappings.length === 0) {
    return;
  }

  const options = await input.tx.attributeChoiceOption.findMany({
    where: { id: { in: mappings.map((mapping) => mapping.targetOptionId) } },
    select: { id: true, attribute: { select: { choiceOptions: { select: { normalizedLabel: true } } } } }
  });
  const labelsByOptionId = new Map(
    options.map((option) => [option.id, option.attribute.choiceOptions.map((choice) => choice.normalizedLabel)])
  );
  const unique = new Map(mappings.map((mapping) => [JSON.stringify(Object.values(mapping)), mapping]));

  for (const mapping of unique.values()) {
    if (labelsByOptionId.get(mapping.targetOptionId)?.includes(mapping.sourceValueKey) !== false) {
      continue;
    }

    const key = { workspaceId: input.workspaceId, provider: input.provider, ...mapping };

    await input.tx.supplierValueMappingStat.upsert({
      where: {
        workspaceId_provider_sourceAttributeKey_sourceValueKey_targetOptionId: key
      },
      create: { ...key, score: 1, lastUsedAt: input.now },
      update: { score: { increment: 1 }, lastUsedAt: input.now }
    });
  }
}
