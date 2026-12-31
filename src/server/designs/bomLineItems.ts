import "server-only";

import { authorizeWorkspacePermission } from "@/server/access-control/authorize";
import { Prisma } from "@/generated/prisma/client";
import { workspaceDb } from "@/server/db/prisma";
import { parseDesignatorRange } from "@/lib/designators";
import type { PartLifecycleStatus } from "@/lib/partLifecycle";
import {
  defaultFormulaValues,
  defaultOf,
  lockParametersOfRevision,
  readParametersOfRevision,
  toAttributeColumns,
  type DesignParameterRow
} from "@/server/designs/designParameters";
import { DesignRuleError } from "@/server/designs/designRuleError";
import {
  isFormulaText,
  lineQuantitySelect,
  readLineQuantity,
  showLineQuantity,
  type LineQuantity
} from "@/server/designs/lineQuantities";
import { lockStillDivisible } from "@/server/inventory/partLocks";
import {
  getShownValue,
  shownValueSelect,
  parseAttributeValue,
  type AttributeValueType,
  type ParsedAttributeValue
} from "@/server/parts/attributeValues";
import {
  getEffectiveCategoryAttributeConfiguration,
  type AttributeListItem
} from "@/server/parts/attributeMutations";
import { getPartCategories, type PartCategoryListItem } from "@/server/parts/categories";

import {
  isOperatorAllowedForType,
  type MatcherOperator
} from "./bomMatcherEvaluation";
import { findMatchingParts, type MatchSpecMatcher, type MatchingPart } from "./matching";

export type BomMatcherInput = {
  attributeId: string;
  operator: MatcherOperator;
  /** Not read when the matcher compares with a parameter. */
  rawValue: string;
  /** The symbol of the design's parameter to compare with, one linked to this attribute (#829). */
  parameter?: string | null;
};

export type BomLineItemInput = {
  designators: string;
  categoryId?: string | null;
  pinnedPartId?: string | null;
  matchers: BomMatcherInput[];
  notes?: string | null;
  /**
   * How much of the part each designator takes, a decimal string (#418); "1" when left out (an
   * update replaces the whole line, as the dialog saves it). A fractional amount needs a divisible
   * part: a pinned part that is not is refused, and only divisible parts match the line. Or a formula
   * over the design's parameters (#826), whose result is judged when there are values for it.
   */
  quantityPerDesignator?: string | null;
};

export type BomMatcherSummary = {
  id: string;
  attributeId: string;
  attributeName: string;
  attributeType: AttributeValueType;
  operator: MatcherOperator;
  /** The symbol of the parameter compared with (#829); null for a fixed value. */
  parameter: string | null;
  /** The value compared with, which is the default of a parameter. */
  displayValue: string | null;
};

export type BomLineItemSummary = {
  id: string;
  designators: string;
  quantity: number;
  /** How much of the part each designator takes: a decimal string (#418), or a formula as it was typed (#826). */
  quantityPerDesignator: string;
  sortOrder: number;
  notes: string | null;
  category: { id: string; name: string } | null;
  /** `isArchived`: the pinned part is archived, so the line matches nothing (#431). */
  pinnedPart: {
    id: string;
    catalogNumber: string;
    isArchived: boolean;
    lifecycleStatus: PartLifecycleStatus | null;
  } | null;
  matchers: BomMatcherSummary[];
  matchCount: number;
};

type ActionResult<T> = { ok: true; data: T } | { ok: false; error: string };

// --- Helpers shared by create/update/preview ---

type MatcherValueFields = {
  textValue: string | null;
  numberValue: string | null;
  quantityBaseValue: string | null;
  booleanValue: boolean | null;
  choiceOptionId: string | null;
  displayValue: string | null;
};

function matcherValueFields(parsed: ParsedAttributeValue): MatcherValueFields {
  const base: MatcherValueFields = {
    textValue: null,
    numberValue: null,
    quantityBaseValue: null,
    booleanValue: null,
    choiceOptionId: null,
    displayValue: parsed.displayValue
  };
  switch (parsed.type) {
    case "TEXT":
      return { ...base, textValue: parsed.textValue };
    case "NUMBER":
      return { ...base, numberValue: parsed.numberValue };
    case "QUANTITY":
      return { ...base, quantityBaseValue: parsed.quantityBaseValue };
    case "BOOLEAN":
      return { ...base, booleanValue: parsed.booleanValue };
    case "CHOICE":
      return { ...base, choiceOptionId: parsed.choiceOptionId };
  }
}

export type ResolvedMatcher = MatcherValueFields & {
  attributeId: string;
  operator: MatcherOperator;
  type: AttributeValueType;
  /** The values are then those of its default. */
  parameterId: string | null;
};

const matcherAttributeSelect = {
  id: true,
  type: true,
  baseUnitSymbol: true,
  displayUnitSymbol: true,
  choiceOptions: { select: { id: true, label: true } }
} as const satisfies Prisma.AttributeSelect;
type MatcherAttribute = Prisma.AttributeGetPayload<{ select: typeof matcherAttributeSelect }>;

/** The workspace's attributes that matchers name, by id. */
export async function loadMatcherAttributes(
  db: Pick<Prisma.TransactionClient, "attribute">,
  workspaceId: string,
  attributeIds: string[]
): Promise<Map<string, MatcherAttribute>> {
  if (attributeIds.length === 0) return new Map();
  const attributes = await db.attribute.findMany({
    where: { workspaceId, id: { in: [...new Set(attributeIds)] } },
    select: matcherAttributeSelect
  });
  return new Map(attributes.map((attribute) => [attribute.id, attribute]));
}

/**
 * One matcher against its attribute and the design's parameters; throws an internal code. A parameter has to
 * exist (`parameter-not-found`) and to have the values of that attribute (`parameter-attribute-differs`).
 */
export function resolveMatcher(
  attribute: MatcherAttribute | undefined,
  matcher: BomMatcherInput,
  parameters: DesignParameterRow[]
): ResolvedMatcher {
  if (!attribute) throw new Error("attribute-not-found");
  if (!isOperatorAllowedForType(attribute.type, matcher.operator)) {
    throw new Error("invalid-operator-for-type");
  }
  if (matcher.parameter) {
    const symbol = matcher.parameter;
    const parameter = parameters.find((one) => one.symbol === symbol);
    if (!parameter) throw new DesignRuleError("parameter-not-found", { symbol });
    if (parameter.attributeId !== attribute.id) throw new DesignRuleError("parameter-attribute-differs", { symbol });
    return {
      attributeId: attribute.id,
      operator: matcher.operator,
      type: attribute.type,
      parameterId: parameter.id,
      textValue: null,
      booleanValue: null,
      ...toAttributeColumns(attribute.type, defaultOf(parameter))
    };
  }
  const parsed = parseAttributeValue({
    type: attribute.type,
    rawValue: matcher.rawValue,
    baseUnitSymbol: attribute.baseUnitSymbol,
    displayUnitSymbol: attribute.displayUnitSymbol,
    choiceOptions: attribute.choiceOptions
  });
  return {
    attributeId: attribute.id,
    operator: matcher.operator,
    type: attribute.type,
    parameterId: null,
    ...matcherValueFields(parsed)
  };
}

/** What a matcher's row holds, beside its line. */
export function matcherRow(
  workspaceId: string,
  { attributeId, operator, parameterId, textValue, numberValue, quantityBaseValue, booleanValue, choiceOptionId, displayValue }: ResolvedMatcher
) {
  return {
    workspaceId,
    attributeId,
    operator,
    parameterId,
    textValue,
    numberValue,
    quantityBaseValue,
    booleanValue,
    choiceOptionId,
    displayValue
  };
}

/**
 * Validate and normalize matcher inputs against their workspace attributes and the design's
 * parameters. Throws an Error with an internal code on the first invalid matcher.
 */
function resolveMatchers(
  matchers: BomMatcherInput[],
  attributes: Awaited<ReturnType<typeof loadMatcherAttributes>>,
  parameters: DesignParameterRow[]
): ResolvedMatcher[] {
  const seen = new Set<string>();
  return matchers.map((matcher) => {
    if (seen.has(matcher.attributeId)) {
      throw new Error("duplicate-matcher-attribute");
    }
    seen.add(matcher.attributeId);
    return resolveMatcher(attributes.get(matcher.attributeId), matcher, parameters);
  });
}

type SpecInput = Pick<BomLineItemInput, "matchers" | "quantityPerDesignator">;

/** Whether a line uses parameters of its design: in the quantity (#826) or in a matcher (#829). */
const usesParameters = ({ matchers, quantityPerDesignator }: SpecInput) =>
  isFormulaText(quantityPerDesignator) || matchers.some(({ parameter }) => parameter);

/** What a line's quantity and matchers come to with these parameters. */
function readSpec(
  { matchers, quantityPerDesignator }: SpecInput,
  attributes: Awaited<ReturnType<typeof loadMatcherAttributes>>,
  parameters: DesignParameterRow[]
) {
  return {
    lineQuantity: readLineQuantity(quantityPerDesignator, defaultFormulaValues(parameters)),
    matchers: resolveMatchers(matchers, attributes, parameters)
  };
}

function resolvedToSpecMatcher(matcher: ResolvedMatcher): MatchSpecMatcher {
  return {
    attributeId: matcher.attributeId,
    type: matcher.type,
    operator: matcher.operator,
    textValue: matcher.textValue,
    numberValue: matcher.numberValue,
    quantityBaseValue: matcher.quantityBaseValue,
    booleanValue: matcher.booleanValue,
    choiceOptionId: matcher.choiceOptionId
  };
}

/** A line's designators, at least one; throws an internal code. */
export function parseLineDesignators(text: string) {
  const parsed = parseDesignatorRange(text);
  if (parsed.quantity === 0) throw new Error("designators-required");
  return parsed;
}

async function validateLineItemReferences(
  workspaceId: string,
  revisionId: string,
  input: BomLineItemInput
): Promise<
  | (ReturnType<typeof readSpec> & {
      quantity: number;
      /** The quantity and the matchers again, in the transaction that writes the line (`lockSpec`). */
      attributes: Awaited<ReturnType<typeof loadMatcherAttributes>>;
    })
  | { error: string }
> {
  let parsed: { designators: string[]; quantity: number };
  try {
    parsed = parseLineDesignators(input.designators);
  } catch (error) {
    return { error: error instanceof Error ? error.message : "invalid-designators" };
  }

  const parameters = usesParameters(input)
    ? await readParametersOfRevision(workspaceDb(workspaceId), workspaceId, revisionId)
    : [];
  const lineQuantity = readLineQuantity(input.quantityPerDesignator, defaultFormulaValues(parameters));

  if (input.categoryId) {
    const category = await workspaceDb(workspaceId).partCategory.findFirst({
      where: { id: input.categoryId, workspaceId },
      select: { id: true }
    });
    if (!category) return { error: "category-not-found" };
  }

  if (input.pinnedPartId) {
    const part = await workspaceDb(workspaceId).part.findFirst({
      where: { id: input.pinnedPartId, workspaceId },
      select: { id: true, divisible: true }
    });
    if (!part) return { error: "part-not-found" };
    // Only a divisible part is used in fractions (#418).
    if (!part.divisible && isFractionTyped(lineQuantity)) {
      return { error: "fractional-quantity-not-allowed" };
    }
  }

  try {
    const attributes = await loadMatcherAttributes(
      workspaceDb(workspaceId),
      workspaceId,
      input.matchers.map((matcher) => matcher.attributeId)
    );
    const matchers = resolveMatchers(input.matchers, attributes, parameters);
    return { quantity: parsed.quantity, lineQuantity, attributes, matchers };
  } catch (error) {
    if (error instanceof DesignRuleError) throw error;
    return { error: error instanceof Error ? error.message : "invalid-matcher" };
  }
}

/** Whether a number was typed that only a divisible part takes. A formula is judged with values. */
export const isFractionTyped = ({ quantityPerDesignator, quantityFormula }: LineQuantity) =>
  quantityFormula === null && !quantityPerDesignator.isInteger();

/**
 * The quantity and the matchers again, in the transaction that writes the line, against the parameters as they
 * stay until it ends. Before the lock of the revision or the line; a line that uses none needs none of it.
 */
async function lockSpec(
  tx: Prisma.TransactionClient,
  workspaceId: string,
  revisionId: string,
  input: BomLineItemInput,
  read: ReturnType<typeof readSpec> & { attributes: Awaited<ReturnType<typeof loadMatcherAttributes>> }
): Promise<ReturnType<typeof readSpec>> {
  if (!usesParameters(input)) return read;
  return readSpec(input, read.attributes, await lockParametersOfRevision(tx, workspaceId, revisionId));
}

/**
 * The check `validateLineItemReferences` makes of a pinned part, made again in the transaction that
 * writes the line, under the part's lock (#744).
 */
async function pinnedPartStillFits(
  tx: Prisma.TransactionClient,
  workspaceId: string,
  pinnedPartId: string | null | undefined,
  lineQuantity: LineQuantity
): Promise<boolean> {
  if (!pinnedPartId || !isFractionTyped(lineQuantity)) return true;
  return lockStillDivisible(tx, workspaceId, [pinnedPartId]);
}

/**
 * Locks a revision's row until the transaction ends, before its lines and before any part (`partLocks.ts`).
 * False when it is not one of the workspace's.
 */
export async function lockRevision(tx: Prisma.TransactionClient, workspaceId: string, revisionId: string) {
  const locked = await tx.$queryRaw<unknown[]>`
    SELECT id FROM "DesignRevision" WHERE id = ${revisionId} AND "workspaceId" = ${workspaceId} FOR UPDATE
  `;
  return locked.length > 0;
}

/** The place of a revision's next line: after its last one. Read under the revision's lock. */
export async function nextSortOrder(tx: Prisma.TransactionClient, revisionId: string) {
  const { _max } = await tx.bomLineItem.aggregate({ where: { revisionId }, _max: { sortOrder: true } });
  return (_max.sortOrder ?? -1) + 1;
}

// --- Queries ---

export type BomDialogData = {
  categories: PartCategoryListItem[];
};

/**
 * Categories needed to author a BOM line item. Authorized by `designs:read` so designers
 * can build specs without separate categories read permission.
 */
export async function getBomDialogData({
  userId,
  workspaceId
}: {
  userId: string;
  workspaceId: string;
}): Promise<BomDialogData> {
  await authorizeWorkspacePermission({ userId, workspaceId, permission: "designs:read" });

  const categories = await getPartCategories(workspaceId);
  return { categories };
}

/**
 * Effective attributes for a category (inherited + local), used to populate the matcher
 * attribute picker. Authorized by `designs:read`.
 */
export async function getBomCategoryAttributes({
  userId,
  workspaceId,
  categoryId
}: {
  userId: string;
  workspaceId: string;
  categoryId: string;
}): Promise<AttributeListItem[]> {
  await authorizeWorkspacePermission({ userId, workspaceId, permission: "designs:read" });

  const effective = await getEffectiveCategoryAttributeConfiguration({ workspaceId, categoryId });
  return effective.map((entry) => ({
    id: entry.attribute.id,
    name: entry.attribute.name,
    description: entry.attribute.description,
    type: entry.attribute.type,
    baseUnitSymbol: entry.attribute.baseUnitSymbol,
    displayUnitSymbol: entry.attribute.displayUnitSymbol,
    allowsSeveralOptions: entry.attribute.allowsSeveralOptions,
    choiceOptions: entry.attribute.choiceOptions
  }));
}

export async function getBomLineItems({
  userId,
  workspaceId,
  revisionId
}: {
  userId: string;
  workspaceId: string;
  revisionId: string;
}): Promise<BomLineItemSummary[]> {
  await authorizeWorkspacePermission({ userId, workspaceId, permission: "designs:read" });

  const revision = await workspaceDb(workspaceId).designRevision.findFirst({
    where: { id: revisionId, workspaceId },
    select: { id: true }
  });
  if (!revision) return [];

  const rows = await workspaceDb(workspaceId).bomLineItem.findMany({
    where: { revisionId, workspaceId },
    orderBy: [{ sortOrder: "asc" }, { createdAt: "asc" }],
    select: {
      id: true,
      designators: true,
      quantity: true,
      ...lineQuantitySelect,
      sortOrder: true,
      notes: true,
      pinnedPartId: true,
      category: { select: { id: true, name: true } },
      pinnedPart: {
        select: { id: true, catalogNumber: true, isArchived: true, lifecycleStatus: true }
      },
      matchers: {
        orderBy: [{ createdAt: "asc" }, { id: "asc" }],
        select: {
          id: true,
          attributeId: true,
          operator: true,
          ...shownValueSelect,
          parameter: { select: { symbol: true } },
          textValue: true,
          numberValue: true,
          quantityBaseValue: true,
          booleanValue: true,
          choiceOptionId: true,
          attribute: { select: { name: true, type: true } }
        }
      }
    }
  });

  const summaries: BomLineItemSummary[] = [];
  for (const row of rows) {
    const matches = await findMatchingParts({
      workspaceId,
      spec: {
        pinnedPartId: row.pinnedPartId,
        categoryId: row.category?.id ?? null,
        matchers: row.matchers.map((matcher) => ({
          attributeId: matcher.attributeId,
          type: matcher.attribute.type,
          operator: matcher.operator,
          textValue: matcher.textValue,
          numberValue: matcher.numberValue?.toString() ?? null,
          quantityBaseValue: matcher.quantityBaseValue?.toString() ?? null,
          booleanValue: matcher.booleanValue,
          choiceOptionId: matcher.choiceOptionId
        })),
        requiresDivisible: !row.quantityPerDesignator.isInteger()
      }
    });

    summaries.push({
      id: row.id,
      designators: row.designators,
      quantity: row.quantity,
      quantityPerDesignator: showLineQuantity(row),
      sortOrder: row.sortOrder,
      notes: row.notes,
      category: row.category,
      pinnedPart: row.pinnedPart,
      matchers: row.matchers.map((matcher) => ({
        id: matcher.id,
        attributeId: matcher.attributeId,
        attributeName: matcher.attribute.name,
        attributeType: matcher.attribute.type,
        operator: matcher.operator,
        parameter: matcher.parameter?.symbol ?? null,
        displayValue: getShownValue(matcher)
      })),
      matchCount: matches.length
    });
  }

  return summaries;
}

export async function previewLineItemMatches({
  userId,
  workspaceId,
  input,
  limit = 20
}: {
  userId: string;
  workspaceId: string;
  input: {
    categoryId?: string | null;
    pinnedPartId?: string | null;
    matchers: BomMatcherInput[];
    /** With a fractional amount, only divisible parts match (#418); a formula counts with the default values. */
    quantityPerDesignator?: string | null;
    /** Whose design's parameters a formula or a matcher uses (#826, #829). */
    revisionId?: string | null;
  };
  limit?: number;
}): Promise<ActionResult<{ count: number; parts: MatchingPart[] }>> {
  await authorizeWorkspacePermission({ userId, workspaceId, permission: "designs:read" });

  if (input.revisionId) {
    const revision = await workspaceDb(workspaceId).designRevision.findFirst({
      where: { id: input.revisionId, workspaceId },
      select: { id: true }
    });
    if (!revision) return { ok: false, error: "revision-not-found" };
  }
  const parameters =
    input.revisionId && usesParameters(input)
      ? await readParametersOfRevision(workspaceDb(workspaceId), workspaceId, input.revisionId)
      : [];
  const { quantityPerDesignator } = readLineQuantity(input.quantityPerDesignator, defaultFormulaValues(parameters));

  let resolved: ResolvedMatcher[];
  try {
    const attributeIds = input.matchers.map((matcher) => matcher.attributeId);
    const attributes = await loadMatcherAttributes(workspaceDb(workspaceId), workspaceId, attributeIds);
    resolved = resolveMatchers(input.matchers, attributes, parameters);
  } catch (error) {
    if (error instanceof DesignRuleError) throw error;
    return { ok: false, error: error instanceof Error ? error.message : "invalid-matcher" };
  }

  const matches = await findMatchingParts({
    workspaceId,
    spec: {
      pinnedPartId: input.pinnedPartId,
      categoryId: input.categoryId,
      matchers: resolved.map(resolvedToSpecMatcher),
      requiresDivisible: !quantityPerDesignator.isInteger()
    }
  });

  return { ok: true, data: { count: matches.length, parts: matches.slice(0, limit) } };
}

// --- Mutations ---

export async function createBomLineItem({
  userId,
  workspaceId,
  revisionId,
  input
}: {
  userId: string;
  workspaceId: string;
  revisionId: string;
  input: BomLineItemInput;
}): Promise<ActionResult<{ id: string }>> {
  await authorizeWorkspacePermission({ userId, workspaceId, permission: "designs:write" });

  const revision = await workspaceDb(workspaceId).designRevision.findFirst({
    where: { id: revisionId, workspaceId },
    select: { id: true }
  });
  if (!revision) return { ok: false, error: "revision-not-found" };

  const references = await validateLineItemReferences(workspaceId, revisionId, input);
  if ("error" in references) return { ok: false, error: references.error };

  const created = await workspaceDb(workspaceId).$transaction(async (tx) => {
    // The revision first: the save of a whole BOM (`bomSave.ts`) takes its lock before the parts'.
    const { lineQuantity, matchers } = await lockSpec(tx, workspaceId, revisionId, input, references);
    await lockRevision(tx, workspaceId, revisionId);
    if (!(await pinnedPartStillFits(tx, workspaceId, input.pinnedPartId, lineQuantity))) {
      return null;
    }
    return tx.bomLineItem.create({
      data: {
        workspaceId,
        revisionId,
        categoryId: input.categoryId ?? null,
        pinnedPartId: input.pinnedPartId ?? null,
        designators: input.designators.trim(),
        quantity: references.quantity,
        ...lineQuantity,
        sortOrder: await nextSortOrder(tx, revisionId),
        notes: input.notes?.trim() || null,
        matchers: {
          create: matchers.map((matcher) => matcherRow(workspaceId, matcher))
        }
      },
      select: { id: true }
    });
  });
  if (!created) return { ok: false, error: "fractional-quantity-not-allowed" };

  return { ok: true, data: { id: created.id } };
}

export async function updateBomLineItem({
  userId,
  workspaceId,
  lineItemId,
  input
}: {
  userId: string;
  workspaceId: string;
  lineItemId: string;
  input: BomLineItemInput;
}): Promise<ActionResult<null>> {
  await authorizeWorkspacePermission({ userId, workspaceId, permission: "designs:write" });

  const existing = await workspaceDb(workspaceId).bomLineItem.findFirst({
    where: { id: lineItemId, workspaceId },
    select: { id: true, revisionId: true }
  });
  if (!existing) return { ok: false, error: "line-item-not-found" };

  const references = await validateLineItemReferences(workspaceId, existing.revisionId, input);
  if ("error" in references) return { ok: false, error: references.error };

  const saved = await workspaceDb(workspaceId).$transaction(async (tx) => {
    const { lineQuantity, matchers } = await lockSpec(tx, workspaceId, existing.revisionId, input, references);
    // The line before its part and its matchers, as the save of a whole BOM (`bomSave.ts`) takes them.
    await tx.$queryRaw`SELECT id FROM "BomLineItem" WHERE id = ${lineItemId} FOR UPDATE`;
    if (!(await pinnedPartStillFits(tx, workspaceId, input.pinnedPartId, lineQuantity))) {
      return false;
    }
    await tx.bomMatcher.deleteMany({ where: { lineItemId } });
    await tx.bomLineItem.update({
      where: { id: lineItemId },
      data: {
        categoryId: input.categoryId ?? null,
        pinnedPartId: input.pinnedPartId ?? null,
        designators: input.designators.trim(),
        quantity: references.quantity,
        ...lineQuantity,
        notes: input.notes?.trim() || null,
        matchers: {
          create: matchers.map((matcher) => matcherRow(workspaceId, matcher))
        }
      }
    });
    return true;
  });
  if (!saved) return { ok: false, error: "fractional-quantity-not-allowed" };

  return { ok: true, data: null };
}

export async function deleteBomLineItem({
  userId,
  workspaceId,
  lineItemId
}: {
  userId: string;
  workspaceId: string;
  lineItemId: string;
}): Promise<ActionResult<null>> {
  await authorizeWorkspacePermission({ userId, workspaceId, permission: "designs:write" });

  const existing = await workspaceDb(workspaceId).bomLineItem.findFirst({
    where: { id: lineItemId, workspaceId },
    select: { id: true }
  });
  if (!existing) return { ok: false, error: "line-item-not-found" };

  await workspaceDb(workspaceId).bomLineItem.delete({ where: { id: lineItemId } });

  return { ok: true, data: null };
}
