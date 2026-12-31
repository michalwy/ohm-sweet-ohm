import "server-only";

import type { Prisma } from "@/generated/prisma/client";
import { readWorkspace, workspaceDb } from "@/server/db/prisma";
import { WORKSPACE_ATTRIBUTE_SOURCE_ID } from "@/lib/part-attribute-sources";
import {
  getEffectiveValueAttributeId,
  resolveEffectiveCategoryAttributes
} from "@/server/parts/attributeInheritance";
import { getShownValue, type AttributeValueType } from "@/server/parts/attributeValues";

export type EffectiveCategoryAttribute = {
  attribute: {
    id: string;
    name: string;
    description: string | null;
    type: AttributeValueType;
    baseUnitSymbol: string | null;
    displayUnitSymbol: string | null;
    /** Whether a part can have several of a CHOICE attribute's options (#762). */
    allowsSeveralOptions: boolean;
    choiceOptions: Array<{
      id: string;
      label: string;
      sortOrder: number;
    }>;
  };
  sourceCategoryId: string;
  sortOrder: number;
  defaultValue: EffectiveAttributeDefaultValue | null;
  isValue: boolean;
  isPrimary: boolean;
  inheritedAttribute: EffectiveCategoryAttribute | null;
};

export type EffectiveAttributeDefaultValue = {
  textValue: string | null;
  numberValue: string | null;
  quantityBaseValue: string | null;
  booleanValue: boolean | null;
  choiceOptionId: string | null;
  displayValue: string | null;
};

type CategoryChainItem = {
  id: string;
  valueAttributeId: string | null;
};

const attributeSettingSelect = {
  attributeId: true,
  sortOrder: true,
  isPrimary: true,
  defaultTextValue: true,
  defaultNumberValue: true,
  defaultQuantityBaseValue: true,
  defaultBooleanValue: true,
  defaultChoiceOptionId: true,
  defaultDisplayValue: true
} satisfies Prisma.CategoryAttributeSelect & Prisma.WorkspaceAttributeSelect;

const attributeSelect = {
  id: true,
  name: true,
  description: true,
  type: true,
  baseUnitSymbol: true,
  displayUnitSymbol: true,
  allowsSeveralOptions: true,
  choiceOptions: {
    orderBy: [{ sortOrder: "asc" }, { label: "asc" }, { id: "asc" }],
    select: {
      id: true,
      label: true,
      sortOrder: true
    }
  }
} satisfies Prisma.AttributeSelect;

export async function getEffectivePartCategoryAttributes({
  workspaceId,
  categoryId
}: {
  workspaceId: string;
  categoryId: string;
}) {
  const attributes = await getEffectiveAttributesByCategoryId({ workspaceId, categoryIds: [categoryId] });
  const effectiveAttributes = attributes.get(categoryId);

  if (!effectiveAttributes) {
    throw new Error("category-not-found");
  }

  return effectiveAttributes;
}

/**
 * The effective attributes of several categories — all of the workspace's when none are named — read
 * together: the number of queries does not depend on how many categories there are (#579). A
 * category that does not exist is missing from the answer.
 */
export async function getEffectiveAttributesByCategoryId({
  workspaceId,
  categoryIds
}: {
  workspaceId: string;
  categoryIds?: string[];
}): Promise<Map<string, EffectiveCategoryAttribute[]>> {
  const [categoryChains, settings] = await Promise.all([
    readWorkspace(workspaceId, (db) => getCategoryChains({ workspaceId, categoryIds, db })),
    readWorkspace(workspaceId, async (db) => {
      const categoryAttributes = await db.categoryAttribute.findMany({
        where: {
          workspaceId,
          category: categoryIds
            ? { ancestorClosures: { some: { workspaceId, descendantId: { in: categoryIds } } } }
            : undefined
        },
        orderBy: [{ sortOrder: "asc" }, { id: "asc" }],
        select: { categoryId: true, ...attributeSettingSelect }
      });
      const workspaceAttributes = await db.workspaceAttribute.findMany({
        where: {
          workspaceId
        },
        orderBy: [{ sortOrder: "asc" }, { id: "asc" }],
        select: attributeSettingSelect
      });
      const settings = [
        ...workspaceAttributes.map((setting) => ({ ...setting, categoryId: WORKSPACE_ATTRIBUTE_SOURCE_ID })),
        ...categoryAttributes
      ];
      const attributes = await db.attribute.findMany({
        where: {
          workspaceId,
          id: { in: [...new Set(settings.map((setting) => setting.attributeId))] }
        },
        select: attributeSelect
      });
      const attributesById = new Map(attributes.map((attribute) => [attribute.id, attribute]));

      return settings.flatMap((setting) => {
        const attribute = attributesById.get(setting.attributeId);

        // Deleted between the two reads, and its settings with it.
        return attribute ? [toInheritanceInput(setting, attribute)] : [];
      });
    })
  ]);

  return new Map(
    [...categoryChains].map(([categoryId, categoryChain]) => [
      categoryId,
      resolveEffectiveCategoryAttributes({
        categoryChain: [{ id: WORKSPACE_ATTRIBUTE_SOURCE_ID, valueAttributeId: null }, ...categoryChain],
        categoryAttributes: settings
      })
    ])
  );
}

export async function getEffectiveWorkspaceAttributes({
  workspaceId,
  db = workspaceDb(workspaceId)
}: {
  workspaceId: string;
  db?: Prisma.TransactionClient;
}) {
  const workspaceAttributes = await db.workspaceAttribute.findMany({
    where: {
      workspaceId
    },
    orderBy: [{ sortOrder: "asc" }, { id: "asc" }],
    select: { ...attributeSettingSelect, attribute: { select: attributeSelect } }
  });

  return resolveEffectiveCategoryAttributes({
    categoryChain: [{ id: WORKSPACE_ATTRIBUTE_SOURCE_ID, valueAttributeId: null }],
    categoryAttributes: workspaceAttributes.map(({ attribute, ...setting }) =>
      toInheritanceInput({ ...setting, categoryId: WORKSPACE_ATTRIBUTE_SOURCE_ID }, attribute)
    )
  });
}

/**
 * For each category, the attribute its parts show as their value: the one its nearest ancestor (or
 * the category itself) names, when it is among the category's effective attributes.
 */
export async function getValueAttributeIdsByCategoryId({
  workspaceId,
  categoryIds,
  db
}: {
  workspaceId: string;
  categoryIds: string[];
  db: Prisma.TransactionClient;
}): Promise<Map<string, string | null>> {
  if (categoryIds.length === 0) {
    return new Map();
  }

  const categoryChains = await getCategoryChains({ workspaceId, categoryIds: [...new Set(categoryIds)], db });
  const namedByCategoryId = new Map(
    [...categoryChains].map(([categoryId, chain]) => [categoryId, getEffectiveValueAttributeId(chain)])
  );
  const named = [...new Set(namedByCategoryId.values())].filter((id): id is string => id !== null);

  if (named.length === 0) {
    return namedByCategoryId;
  }

  const everywhere = await db.workspaceAttribute.findMany({
    where: { workspaceId, attributeId: { in: named } },
    select: { attributeId: true }
  });
  const attached = await db.categoryAttribute.findMany({
    where: { workspaceId, attributeId: { in: named } },
    select: { attributeId: true, categoryId: true }
  });
  const isEffective = (attributeId: string, chain: CategoryChainItem[]) =>
    everywhere.some((setting) => setting.attributeId === attributeId) ||
    attached.some(
      (setting) =>
        setting.attributeId === attributeId && chain.some((category) => category.id === setting.categoryId)
    );

  return new Map(
    [...categoryChains].map(([categoryId, chain]) => {
      const attributeId = namedByCategoryId.get(categoryId) ?? null;

      return [categoryId, attributeId && isEffective(attributeId, chain) ? attributeId : null];
    })
  );
}

export async function assertValueAttributeIsEffectiveForCategory({
  workspaceId,
  categoryId,
  attributeId
}: {
  workspaceId: string;
  categoryId: string;
  attributeId: string | null;
}) {
  if (!attributeId) {
    return;
  }

  const effectiveAttributes = await getEffectivePartCategoryAttributes({
    workspaceId,
    categoryId
  });
  const isEffective = effectiveAttributes.some(
    (effectiveAttribute) => effectiveAttribute.attribute.id === attributeId
  );

  if (!isEffective) {
    throw new Error("primary-attribute-not-effective");
  }
}

export async function assertCanChangeAttributeShape({
  workspaceId,
  attributeId
}: {
  workspaceId: string;
  attributeId: string;
}) {
  const db = workspaceDb(workspaceId);
  const [partValueCount, designParameterCount] = await Promise.all([
    db.partAttributeValue.count({ where: { workspaceId, attributeId } }),
    // Its values are the attribute's (#829), whether or not a part has one.
    db.designParameter.count({ where: { workspaceId, attributeId } })
  ]);

  if (partValueCount > 0 || designParameterCount > 0) {
    throw new Error("attribute-shape-in-use");
  }
}

/**
 * A choice attribute goes back to one option only when no part has several of it (the owner,
 * 2026-12-30, #762): the others would be lost. `details.parts` says how many do.
 */
export class SeveralOptionsInUseError extends Error {
  readonly details: Record<string, string>;

  constructor(parts: number) {
    super("attribute-several-options-in-use");
    this.details = { parts: String(parts) };
  }
}

export async function assertNoPartHasSeveralOptions({
  tx,
  workspaceId,
  attributeId
}: {
  tx: Prisma.TransactionClient;
  workspaceId: string;
  attributeId: string;
}) {
  const [{ parts }] = await tx.$queryRaw<[{ parts: number }]>`
    SELECT count(DISTINCT pav."partId")::int AS "parts"
    FROM "PartAttributeValue" pav
    JOIN "PartAttributeFurtherOption" further
      ON further."partAttributeValueId" = pav."id" AND further."choiceOptionId" <> pav."choiceOptionId"
    WHERE pav."workspaceId" = ${workspaceId} AND pav."attributeId" = ${attributeId}
  `;

  if (parts > 0) {
    throw new SeveralOptionsInUseError(parts);
  }

  // What is left repeats the part's one option, which a version that knows only that one can leave
  // behind while an update rolls out. Kept, it would be a second option once the first changes.
  await tx.partAttributeFurtherOption.deleteMany({
    where: { workspaceId, partAttributeValue: { attributeId } }
  });
}

export async function assertCanDeleteChoiceOption({
  workspaceId,
  optionId
}: {
  workspaceId: string;
  optionId: string;
}) {
  const [
    partValueCount,
    furtherPartValueCount,
    categoryDefaultValueCount,
    workspaceDefaultValueCount,
    designParameterCount,
    designVariantCount
  ] = await Promise.all([
    workspaceDb(workspaceId).partAttributeValue.count({
      where: {
        choiceOptionId: optionId
      }
    }),
    workspaceDb(workspaceId).partAttributeFurtherOption.count({
      where: {
        choiceOptionId: optionId
      }
    }),
    workspaceDb(workspaceId).categoryAttribute.count({
      where: {
        defaultChoiceOptionId: optionId
      }
    }),
    workspaceDb(workspaceId).workspaceAttribute.count({
      where: {
        defaultChoiceOptionId: optionId
      }
    }),
    // What a design is built with by default, and what it was built with (#829).
    workspaceDb(workspaceId).designParameter.count({
      where: {
        defaultChoiceOptionId: optionId
      }
    }),
    workspaceDb(workspaceId).designVariantValue.count({
      where: {
        choiceOptionId: optionId
      }
    })
  ]);

  if (
    partValueCount > 0 ||
    furtherPartValueCount > 0 ||
    categoryDefaultValueCount > 0 ||
    workspaceDefaultValueCount > 0 ||
    designParameterCount > 0 ||
    designVariantCount > 0
  ) {
    throw new Error("choice-option-in-use");
  }
}

export async function assertCanDeleteAttribute({
  workspaceId,
  attributeId
}: {
  workspaceId: string;
  attributeId: string;
}) {
  const [
    categoryAttachmentCount,
    workspaceAttachmentCount,
    valueCategoryCount,
    partValueCount,
    designParameterCount
  ] = await Promise.all([
    workspaceDb(workspaceId).categoryAttribute.count({
      where: {
        workspaceId,
        attributeId
      }
    }),
    workspaceDb(workspaceId).workspaceAttribute.count({
      where: {
        workspaceId,
        attributeId
      }
    }),
    workspaceDb(workspaceId).partCategory.count({
      where: {
        workspaceId,
        valueAttributeId: attributeId
      }
    }),
    workspaceDb(workspaceId).partAttributeValue.count({
      where: {
        workspaceId,
        attributeId
      }
    }),
    workspaceDb(workspaceId).designParameter.count({
      where: {
        workspaceId,
        attributeId
      }
    })
  ]);

  if (
    categoryAttachmentCount > 0 ||
    workspaceAttachmentCount > 0 ||
    valueCategoryCount > 0 ||
    partValueCount > 0 ||
    designParameterCount > 0
  ) {
    throw new Error("attribute-in-use");
  }
}

export async function assertCanDetachCategoryAttribute({
  workspaceId,
  categoryId,
  attributeId: _attributeId
}: {
  workspaceId: string;
  categoryId: string;
  attributeId: string;
}) {
  void _attributeId;

  const category = await workspaceDb(workspaceId).partCategory.findFirst({
    where: {
      workspaceId,
      id: categoryId
    },
    select: {
      id: true
    }
  });

  if (!category) {
    throw new Error("category-not-found");
  }
}

/** Each category with its ancestors, from the root down to itself. */
async function getCategoryChains({
  workspaceId,
  categoryIds,
  db
}: {
  workspaceId: string;
  categoryIds?: string[];
  db: Prisma.TransactionClient;
}): Promise<Map<string, CategoryChainItem[]>> {
  const closures = await db.partCategoryClosure.findMany({
    where: {
      workspaceId,
      descendantId: categoryIds ? { in: categoryIds } : undefined
    },
    orderBy: {
      depth: "desc"
    },
    select: {
      descendantId: true,
      ancestor: {
        select: {
          id: true,
          valueAttributeId: true
        }
      }
    }
  });
  const chains = new Map<string, CategoryChainItem[]>();

  for (const { descendantId, ancestor } of closures) {
    const chain = chains.get(descendantId);

    if (chain) {
      chain.push(ancestor);
    } else {
      chains.set(descendantId, [ancestor]);
    }
  }

  return chains;
}

function toInheritanceInput(
  setting: Prisma.CategoryAttributeGetPayload<{ select: typeof attributeSettingSelect }> & { categoryId: string },
  attribute: Prisma.AttributeGetPayload<{ select: typeof attributeSelect }>
) {
  return {
    categoryId: setting.categoryId,
    attributeId: setting.attributeId,
    sortOrder: setting.sortOrder,
    isPrimary: setting.isPrimary,
    defaultValue: getDefaultValue(setting, attribute.choiceOptions),
    attribute
  };
}

function getDefaultValue(
  categoryAttribute: {
    defaultTextValue: string | null;
    defaultNumberValue: unknown;
    defaultQuantityBaseValue: unknown;
    defaultBooleanValue: boolean | null;
    defaultChoiceOptionId: string | null;
    defaultDisplayValue: string | null;
  },
  choiceOptions: Array<{ id: string; label: string }>
) {
  const hasDefaultValue =
    categoryAttribute.defaultTextValue !== null ||
    categoryAttribute.defaultNumberValue !== null ||
    categoryAttribute.defaultQuantityBaseValue !== null ||
    categoryAttribute.defaultBooleanValue !== null ||
    categoryAttribute.defaultChoiceOptionId !== null ||
    categoryAttribute.defaultDisplayValue !== null;

  if (!hasDefaultValue) {
    return null;
  }

  return {
    textValue: categoryAttribute.defaultTextValue,
    numberValue:
      categoryAttribute.defaultNumberValue === null
        ? null
        : String(categoryAttribute.defaultNumberValue),
    quantityBaseValue:
      categoryAttribute.defaultQuantityBaseValue === null
        ? null
        : String(categoryAttribute.defaultQuantityBaseValue),
    booleanValue: categoryAttribute.defaultBooleanValue,
    choiceOptionId: categoryAttribute.defaultChoiceOptionId,
    displayValue: getShownValue({
      displayValue: categoryAttribute.defaultDisplayValue,
      choiceOption: choiceOptions.find((option) => option.id === categoryAttribute.defaultChoiceOptionId) ?? null
    })
  };
}
