import "server-only";

import { Prisma } from "@/generated/prisma/client";
import { workspaceDb } from "@/server/db/prisma";
import {
  normalizeDictionaryName,
  type AttributeValueType
} from "@/server/parts/attributeValues";

import {
  evaluateMatcher,
  type MatcherOperator,
  type StoredAttributeValue
} from "./bomMatcherEvaluation";

export type MatchSpecMatcher = StoredAttributeValue & {
  attributeId: string;
  type: AttributeValueType;
  operator: MatcherOperator;
};

export type MatchSpec = {
  pinnedPartId?: string | null;
  categoryId?: string | null;
  matchers: MatchSpecMatcher[];
  /**
   * The line takes a fractional amount of its part per designator (#418): only divisible parts
   * match it, a pinned part included.
   */
  requiresDivisible?: boolean;
};

type MatcherRow = {
  attributeId: string;
  operator: MatchSpec["matchers"][number]["operator"];
  textValue: string | null;
  numberValue: { toString(): string } | null;
  quantityBaseValue: { toString(): string } | null;
  booleanValue: boolean | null;
  choiceOptionId: string | null;
  attribute: { type: MatchSpec["matchers"][number]["type"] };
};

/** What a stored BOM line, or one with the values of a build, is matched by. */
export function toMatchSpec(row: {
  pinnedPartId: string | null;
  categoryId: string | null;
  quantityPerDesignator: Prisma.Decimal;
  matchers: MatcherRow[];
}): MatchSpec {
  return {
    pinnedPartId: row.pinnedPartId,
    categoryId: row.categoryId,
    requiresDivisible: !row.quantityPerDesignator.isInteger(),
    matchers: row.matchers.map((matcher) => ({
      attributeId: matcher.attributeId,
      type: matcher.attribute.type,
      operator: matcher.operator,
      textValue: matcher.textValue,
      numberValue: matcher.numberValue?.toString() ?? null,
      quantityBaseValue: matcher.quantityBaseValue?.toString() ?? null,
      booleanValue: matcher.booleanValue,
      choiceOptionId: matcher.choiceOptionId
    }))
  };
}

export type MatchingPart = {
  id: string;
  catalogNumber: string;
  description: string | null;
  manufacturerName: string;
  divisible: boolean;
};

const matchingPartSelect = {
  id: true,
  catalogNumber: true,
  description: true,
  divisible: true,
  manufacturer: { select: { name: true } }
} satisfies Prisma.PartSelect;

function toMatchingPart(part: {
  id: string;
  catalogNumber: string;
  description: string | null;
  divisible: boolean;
  manufacturer: { name: string };
}): MatchingPart {
  return {
    id: part.id,
    catalogNumber: part.catalogNumber,
    description: part.description,
    manufacturerName: part.manufacturer.name,
    divisible: part.divisible
  };
}

/**
 * Return the inventory parts in the workspace that satisfy a line item spec.
 *
 * When a part is pinned, that single part (if still in the workspace) is the result and
 * matchers are ignored. Otherwise parts are narrowed by category (including descendants)
 * and every matcher must pass `evaluateMatcher` against the part's attribute values.
 *
 * Archived parts never match (the owner, 2026-12-16, #431): not by matchers, and not when a
 * line is pinned to one — such a line matches nothing and its readers show a warning.
 */
export async function findMatchingParts({
  workspaceId,
  spec
}: {
  workspaceId: string;
  spec: MatchSpec;
}): Promise<MatchingPart[]> {
  const [matches] = await findMatchingPartsForSpecs({ workspaceId, specs: [spec] });
  return matches ?? [];
}

/**
 * `findMatchingParts` for many specs at once — one result per spec, in the same order, each
 * exactly what `findMatchingParts` returns for that spec alone (refs #380).
 *
 * The number of queries does not depend on how many specs or candidate parts there are:
 * identical specs are resolved once, and the database narrows the candidates with every
 * matcher it can evaluate exactly as `evaluateMatcher` does (see `sqlMatcherCondition`). The
 * survivors — a superset of the result — are then checked with `evaluateMatcher` itself, so
 * the database only ever removes parts the matcher rejects anyway.
 */
export async function findMatchingPartsForSpecs({
  workspaceId,
  specs
}: {
  workspaceId: string;
  specs: MatchSpec[];
}): Promise<MatchingPart[][]> {
  const pinnedIds = new Set<string>();
  const unpinned = new Map<string, MatchSpec>();
  for (const spec of specs) {
    if (spec.pinnedPartId) pinnedIds.add(spec.pinnedPartId);
    else unpinned.set(specKey(spec), spec);
  }

  const [pinnedParts, unpinnedMatches] = await Promise.all([
    pinnedIds.size > 0
      ? workspaceDb(workspaceId).part.findMany({
          where: { workspaceId, id: { in: [...pinnedIds] }, isArchived: false },
          select: matchingPartSelect
        })
      : [],
    resolveUnpinnedSpecs(workspaceId, unpinned)
  ]);
  const pinnedById = new Map(pinnedParts.map((part) => [part.id, toMatchingPart(part)]));

  return specs.map((spec) => {
    const matches = spec.pinnedPartId
      ? [pinnedById.get(spec.pinnedPartId)].filter((part): part is MatchingPart => Boolean(part))
      : (unpinnedMatches.get(specKey(spec)) ?? []);
    return spec.requiresDivisible ? matches.filter((part) => part.divisible) : matches;
  });
}

function specKey(spec: MatchSpec): string {
  if (spec.pinnedPartId) return `pinned:${spec.pinnedPartId}`;
  return JSON.stringify([
    spec.categoryId ?? null,
    spec.matchers.map((matcher) => [
      matcher.attributeId,
      matcher.type,
      matcher.operator,
      matcher.textValue ?? null,
      matcher.numberValue?.toString() ?? null,
      matcher.quantityBaseValue?.toString() ?? null,
      matcher.booleanValue ?? null,
      matcher.choiceOptionId ?? null
    ])
  ]);
}

async function resolveUnpinnedSpecs(
  workspaceId: string,
  specsByKey: Map<string, MatchSpec>
): Promise<Map<string, MatchingPart[]>> {
  const result = new Map<string, MatchingPart[]>();
  if (specsByKey.size === 0) return result;
  const specs = [...specsByKey.entries()];

  const [categoryIdsByRoot, textValuesByAttribute] = await Promise.all([
    getCategorySubtrees(
      workspaceId,
      specs.map(([, spec]) => spec.categoryId).filter((id): id is string => Boolean(id))
    ),
    getStoredTextValues(
      workspaceId,
      specs.flatMap(([, spec]) =>
        spec.matchers
          .filter((matcher) => textEqualityKey(matcher) !== null)
          .map((matcher) => matcher.attributeId)
      )
    )
  ]);

  // Candidate part ids per spec, one statement for all specs.
  const candidateRows = await workspaceDb(workspaceId).$queryRaw<Array<{ specIndex: number; partId: string }>>`
    ${Prisma.join(
      specs.map(([, spec], index) =>
        candidateQuery(workspaceId, index, spec, categoryIdsByRoot, textValuesByAttribute)
      ),
      " UNION ALL "
    )}
  `;
  const candidateIdsBySpec = specs.map(() => new Set<string>());
  const allCandidateIds = new Set<string>();
  for (const row of candidateRows) {
    candidateIdsBySpec[Number(row.specIndex)]?.add(row.partId);
    allCandidateIds.add(row.partId);
  }
  if (allCandidateIds.size === 0) {
    for (const [key] of specs) result.set(key, []);
    return result;
  }

  const matcherAttributeIds = [
    ...new Set(specs.flatMap(([, spec]) => spec.matchers.map((matcher) => matcher.attributeId)))
  ];
  const parts = await workspaceDb(workspaceId).part.findMany({
    where: { workspaceId, id: { in: [...allCandidateIds] } },
    select: {
      ...matchingPartSelect,
      attributeValues: {
        where: { attributeId: { in: matcherAttributeIds } },
        select: {
          attributeId: true,
          textValue: true,
          numberValue: true,
          quantityBaseValue: true,
          booleanValue: true,
          choiceOptionId: true,
          furtherOptions: { select: { choiceOptionId: true } }
        }
      }
    },
    orderBy: [{ catalogNumber: "asc" }, { id: "asc" }]
  });

  const valuesByPart = new Map<string, Map<string, StoredAttributeValue>>();
  for (const part of parts) {
    const values = new Map<string, StoredAttributeValue>();
    for (const value of part.attributeValues) {
      values.set(value.attributeId, {
        textValue: value.textValue,
        numberValue: value.numberValue?.toString() ?? null,
        quantityBaseValue: value.quantityBaseValue?.toString() ?? null,
        booleanValue: value.booleanValue,
        choiceOptionId: value.choiceOptionId,
        furtherOptionIds: value.furtherOptions.map((option) => option.choiceOptionId)
      });
    }
    valuesByPart.set(part.id, values);
  }

  specs.forEach(([key, spec], index) => {
    const candidateIds = candidateIdsBySpec[index];
    result.set(
      key,
      parts
        .filter(
          (part) =>
            candidateIds.has(part.id) &&
            partSatisfiesMatchers(valuesByPart.get(part.id) ?? new Map(), spec.matchers)
        )
        .map(toMatchingPart)
    );
  });
  return result;
}

function partSatisfiesMatchers(
  valuesByAttribute: Map<string, StoredAttributeValue>,
  matchers: MatchSpecMatcher[]
): boolean {
  return matchers.every((matcher) =>
    evaluateMatcher({
      type: matcher.type,
      operator: matcher.operator,
      matcherValue: {
        textValue: matcher.textValue,
        numberValue: matcher.numberValue,
        quantityBaseValue: matcher.quantityBaseValue,
        booleanValue: matcher.booleanValue,
        choiceOptionId: matcher.choiceOptionId
      },
      partValue: valuesByAttribute.get(matcher.attributeId) ?? null
    })
  );
}

/**
 * Every category id in each requested category's subtree (the category itself included), from
 * the closure table, mirroring the parts-list category filter behavior.
 */
async function getCategorySubtrees(
  workspaceId: string,
  categoryIds: string[]
): Promise<Map<string, string[]>> {
  const roots = [...new Set(categoryIds)];
  const subtrees = new Map<string, Set<string>>(roots.map((id) => [id, new Set([id])]));
  if (roots.length > 0) {
    const closures = await workspaceDb(workspaceId).partCategoryClosure.findMany({
      where: { workspaceId, ancestorId: { in: roots } },
      select: { ancestorId: true, descendantId: true }
    });
    for (const closure of closures) {
      subtrees.get(closure.ancestorId)?.add(closure.descendantId);
    }
  }
  return new Map([...subtrees].map(([id, ids]) => [id, [...ids]]));
}

/** The distinct stored text values of each attribute, for exact text matching in the database. */
async function getStoredTextValues(
  workspaceId: string,
  attributeIds: string[]
): Promise<Map<string, string[]>> {
  const byAttribute = new Map<string, string[]>();
  const ids = [...new Set(attributeIds)];
  if (ids.length === 0) return byAttribute;
  const rows = await workspaceDb(workspaceId).partAttributeValue.groupBy({
    by: ["attributeId", "textValue"],
    where: { workspaceId, attributeId: { in: ids }, textValue: { not: null } }
  });
  for (const row of rows) {
    if (row.textValue === null) continue;
    const values = byAttribute.get(row.attributeId) ?? [];
    values.push(row.textValue);
    byAttribute.set(row.attributeId, values);
  }
  return byAttribute;
}

/** The normalized text an `EQ` text matcher requires, or null when it cannot narrow in SQL. */
function textEqualityKey(matcher: MatchSpecMatcher): string | null {
  if (matcher.type !== "TEXT" || matcher.operator !== "EQ") return null;
  const key = normalizeDictionaryName(matcher.textValue ?? "");
  return key === "" ? null : key;
}

function candidateQuery(
  workspaceId: string,
  index: number,
  spec: MatchSpec,
  categoryIdsByRoot: Map<string, string[]>,
  textValuesByAttribute: Map<string, string[]>
): Prisma.Sql {
  const conditions: Prisma.Sql[] = [
    Prisma.sql`p."workspaceId" = ${workspaceId}`,
    Prisma.sql`p."isArchived" = false`
  ];
  if (spec.categoryId) {
    const categoryIds = categoryIdsByRoot.get(spec.categoryId) ?? [spec.categoryId];
    conditions.push(
      Prisma.sql`(p."primaryCategoryId" = ANY(${categoryIds}::text[]) OR p."secondaryCategoryId" = ANY(${categoryIds}::text[]))`
    );
  }
  for (const matcher of spec.matchers) {
    const condition = sqlMatcherCondition(matcher, textValuesByAttribute);
    if (condition) {
      conditions.push(Prisma.sql`EXISTS (
        SELECT 1 FROM "PartAttributeValue" v
        WHERE v."partId" = p."id" AND v."attributeId" = ${matcher.attributeId} AND ${condition}
      )`);
    }
  }
  return Prisma.sql`(SELECT ${index}::int AS "specIndex", p."id" AS "partId" FROM "Part" p WHERE ${Prisma.join(conditions, " AND ")})`;
}

const SQL_COMPARISON: Partial<Record<MatcherOperator, string>> = {
  EQ: "=",
  LT: "<",
  LTE: "<=",
  GT: ">",
  GTE: ">="
};

/**
 * A condition on a part's stored value `v` that holds whenever `evaluateMatcher` accepts it, or
 * null when the matcher is left to `evaluateMatcher` alone. Every operator but `NEQ` needs a
 * stored value, so only those narrow here; `NEQ` (which a part with no value passes) never does.
 *
 * - Numbers are compared as float8, the IEEE double `evaluateMatcher` compares: PostgreSQL turns
 *   a numeric into float8 through its decimal text, rounding it the way `Number()` does.
 * - Text is compared through `normalizeDictionaryName` by listing the stored values that
 *   normalize to the matcher's text, so the database never has to reproduce the normalization.
 */
function sqlMatcherCondition(
  matcher: MatchSpecMatcher,
  textValuesByAttribute: Map<string, string[]>
): Prisma.Sql | null {
  const comparison = SQL_COMPARISON[matcher.operator];
  if (!comparison) return null;

  switch (matcher.type) {
    case "QUANTITY":
    case "NUMBER": {
      const raw = matcher.type === "QUANTITY" ? matcher.quantityBaseValue : matcher.numberValue;
      if (raw === null || raw === undefined) return null;
      const value = typeof raw === "number" ? raw : Number(raw);
      if (!Number.isFinite(value)) return null;
      const column = matcher.type === "QUANTITY" ? `"quantityBaseValue"` : `"numberValue"`;
      return Prisma.sql`v.${Prisma.raw(column)}::float8 ${Prisma.raw(comparison)} ${String(value)}::float8`;
    }
    case "TEXT": {
      const key = textEqualityKey(matcher);
      if (key === null) return null;
      const stored = (textValuesByAttribute.get(matcher.attributeId) ?? []).filter(
        (value) => normalizeDictionaryName(value) === key
      );
      return Prisma.sql`v."textValue" = ANY(${stored}::text[])`;
    }
    case "CHOICE":
      if (matcher.operator !== "EQ" || !matcher.choiceOptionId) return null;
      return Prisma.sql`(v."choiceOptionId" = ${matcher.choiceOptionId} OR EXISTS (
        SELECT 1 FROM "PartAttributeFurtherOption" further
        WHERE further."partAttributeValueId" = v."id" AND further."choiceOptionId" = ${matcher.choiceOptionId}
      ))`;
    case "BOOLEAN":
      if (
        matcher.operator !== "EQ" ||
        matcher.booleanValue === null ||
        matcher.booleanValue === undefined
      ) {
        return null;
      }
      return Prisma.sql`v."booleanValue" = ${matcher.booleanValue}`;
    default:
      return null;
  }
}
