import "server-only";

import type { AttributeType } from "@/generated/prisma/enums";
import type { WorkspaceActor } from "@/server/access-control/actor";
import { workspaceDb } from "@/server/db/prisma";
import {
  buildSourceAttributeKey,
  formatSourceAttributeDisplay,
  getTargetCategoryScopeKey,
  normalizeSourceCategoryKey,
  normalizeSourceManufacturerKey,
  normalizeSourceValue,
  normalizeSourceValueKey
} from "@/server/integrations/matchingKeys";
import { getWorkspaceActiveSupplierProvider } from "@/server/integrations/providerSettings";
import { getSupplierPartSearchProvider } from "@/server/integrations/providers";
import { fetchTmeProductParameters } from "@/server/integrations/tme";
import { divideSupplierValue, type SupplierValuePart } from "@/server/integrations/supplierChoiceValues";
import { divideTmeField, divideTmeFields } from "@/server/integrations/tmeFieldParts";
import { getPartCategories } from "@/server/parts/categories";
import { fillLifecycleStatusFromDigiKey } from "@/server/parts/digikeyLifecycleFill";
import { savePricesFromLookup } from "@/server/parts/supplierPrices";
import type {
  SupplierPartSearchItem,
  SupplierPartSearchResult,
  SupplierProviderKey
} from "@/server/integrations/types";

/**
 * Supplier lookup — searching the workspace's active supplier, reading a supplier part's
 * attributes, and the matching suggestions for a supplier part — shared by the server actions the
 * add-part dialog calls (`supplierActions.ts`, `matching.ts`) and the API and MCP (#285). The
 * caller has already resolved and authorized the actor; these functions take its workspace id, and
 * the search the actor itself, since what it fills in on the workspace's parts needs `parts:write`.
 *
 * Every request to DigiKey or TME is made by the provider modules (`digikey.ts`, `tme.ts`) from the
 * same arguments the UI passes, so the API sends exactly the payloads the UI sends (the owner's
 * guardrail decision in #285). Credentials never leave this layer.
 */

export type SupplierSearchOutcome =
  | { ok: true; provider: SupplierProviderKey; page: SupplierPartSearchResult & { ok: true } }
  | {
      ok: false;
      provider: SupplierProviderKey | null;
      error: "missing-credentials" | "token-request-failed" | "search-request-failed";
    };

export async function searchSupplierParts(input: {
  actor: WorkspaceActor;
  query: string;
  limit?: number;
  offset?: number;
}): Promise<SupplierSearchOutcome> {
  const workspaceId = input.actor.workspace.id;
  const activeProvider = await getWorkspaceActiveSupplierProvider(workspaceId);

  if (!activeProvider) {
    return { ok: false, provider: null, error: "missing-credentials" };
  }

  const provider = getSupplierPartSearchProvider(activeProvider);

  if (!provider) {
    return { ok: false, provider: activeProvider, error: "search-request-failed" };
  }

  try {
    const result =
      getE2ESupplierSearchFixture({
        provider: activeProvider,
        query: input.query,
        limit: input.limit,
        offset: input.offset
      }) ??
      (await provider.searchParts({
        workspaceId,
        query: input.query,
        limit: input.limit,
        offset: input.offset
      }));

    if (result.ok && (activeProvider === "digikey" || activeProvider === "tme")) {
      // Prices in the answer are saved to the matching parts' price lists (#421).
      await savePricesFromLookup({
        workspaceId,
        provider: activeProvider === "digikey" ? "DIGIKEY" : "TME",
        items: result.page.items
      });
    }

    if (result.ok && activeProvider === "digikey") {
      // So are lifecycle statuses, to the matching parts that have none (#630).
      await fillLifecycleStatusFromDigiKey(input.actor, { items: result.page.items });
    }

    if (!result.ok) {
      return { ok: false, provider: activeProvider, error: result.error };
    }

    if (activeProvider === "tme") {
      const isMatched = await getUndividedTmeFieldCheck(workspaceId);
      const items = result.page.items.map((item) => ({
        ...item,
        sourceAttributes: divideTmeFields(item.sourceAttributes, isMatched)
      }));

      return { ok: true, provider: activeProvider, page: { ...result, page: { ...result.page, items } } };
    }

    return { ok: true, provider: activeProvider, page: result };
  } catch {
    return { ok: false, provider: activeProvider, error: "search-request-failed" };
  }
}

/**
 * A supplier part's attributes, read from the supplier by its catalog number. Only TME has such a
 * lookup; for any other provider, or when TME returns nothing, the answer is `null` and the
 * attributes of the search result are the ones to use (the UI's "search fallback").
 */
export async function getSupplierPartAttributes(input: {
  workspaceId: string;
  catalogNumber: string;
}): Promise<{
  provider: SupplierProviderKey | null;
  sourceAttributes: SupplierPartSearchItem["sourceAttributes"] | null;
}> {
  const provider = await getWorkspaceActiveSupplierProvider(input.workspaceId);

  if (provider !== "tme") {
    return { provider, sourceAttributes: null };
  }

  try {
    const sourceAttributes = await fetchTmeProductParameters({
      workspaceId: input.workspaceId,
      symbol: input.catalogNumber
    });

    return {
      provider,
      sourceAttributes:
        sourceAttributes.length > 0
          ? divideTmeFields(sourceAttributes, await getUndividedTmeFieldCheck(input.workspaceId))
          : null
    };
  } catch {
    return { provider, sourceAttributes: null };
  }
}

/**
 * The attribute types that can hold the text of an undivided TME field ("2.3...5.5V DC"). A matching
 * to another type is for the single values of the same field ("5V DC") and never fills a range (#761).
 */
const UNDIVIDED_FIELD_TYPES: AttributeType[] = ["TEXT", "CHOICE"];

/**
 * Which undivided TME fields to offer beside their parts before the categories are known (#761): those
 * the workspace has matched in any of them. `getSupplierMatchingSuggestions` keeps only those matched
 * in the part's own.
 */
async function getUndividedTmeFieldCheck(workspaceId: string) {
  const matched = await workspaceDb(workspaceId).supplierAttributeMappingStat.findMany({
    where: { workspaceId, provider: "tme", attribute: { type: { in: UNDIVIDED_FIELD_TYPES } } },
    distinct: ["sourceAttributeKey"],
    select: { sourceAttributeKey: true }
  });
  const keys = new Set(matched.map((mapping) => mapping.sourceAttributeKey));

  return (sourceAttributeKey: string) => keys.has(sourceAttributeKey);
}

export type SupplierAttributeDraft = {
  sourceAttribute: string;
  sourceAttributeName: string;
  sourceUnit: string | null;
  sourceAttributeKey: string;
  sourceValue: string;
  suggestedTargetAttributeId: string | null;
  /** The attribute was marked "ignore" more often than it was mapped (#509): nothing to ask. */
  ignored: boolean;
  /**
   * Choice options this value was matched to (#695), at most one per attribute, in any category.
   * None for an attribute with an option of the same text: that option wins.
   */
  rememberedOptions: RememberedOption[];
  /**
   * The separate values when `sourceValue` lists several, for a choice attribute that lets a part have
   * several options and has none for the whole text (#763); see `readSupplierChoice`. Left out for one
   * value, and for a field that TME's dividing already gives under names of its own (#761).
   */
  valueParts?: SupplierValuePart[];
};

export type RememberedOption = { attributeId: string; optionId: string; label: string };

/** A workspace category stored for a supplier category (#765). */
export type SupplierCategoryCandidate = {
  id: string;
  path: string;
  timesAccepted: number;
  /** When a part was last created with it, as ISO 8601; null for one only saved through the API. */
  lastUsedAt: string | null;
};

export type SupplierMatchingSuggestions = {
  sourceCategoryKey: string;
  sourceManufacturerKey: string;
  /** The first of `categoryCandidates`. */
  suggestedTargetCategoryId: string | null;
  /**
   * The workspace categories stored for the supplier category that can hold parts, the last used
   * first. Two or more make it ambiguous (the owner, 2026-12-30, #765).
   */
  categoryCandidates: SupplierCategoryCandidate[];
  /** Categories are stored, but each was deleted or cannot hold parts. Not in the API's answer. */
  categoryUnavailable: boolean;
  suggestedTargetManufacturerName: string | null;
  attributeRows: SupplierAttributeDraft[];
};

/**
 * What the workspace has learned from earlier parts created from supplier results: the categories,
 * the last used first (#765), the manufacturer and, per supplier attribute, the workspace attribute
 * it was matched to most often. Reads only this workspace's statistics; makes no request to the supplier.
 *
 * `anySourceCategory` is for a part whose supplier category is not known (#693): no category is
 * suggested, and the attribute mappings are the ones learned for the workspace category under any
 * supplier category, their scores added up.
 */
export async function getSupplierMatchingSuggestions(input: {
  workspaceId: string;
  provider: SupplierProviderKey;
  sourceManufacturerName?: string | null;
  sourceCategory: string | null;
  sourceAttributes: Array<{
    sourceAttribute: string;
    sourceValue: string;
    sourceUnit?: string | null;
    sourceFurtherValues?: string[];
  }>;
  targetCategoryId: string | null;
  anySourceCategory?: boolean;
}): Promise<SupplierMatchingSuggestions> {
  const sourceCategoryKey = normalizeSourceCategoryKey(input.sourceCategory);
  const targetCategoryScopeKey = getTargetCategoryScopeKey(input.targetCategoryId);
  const sourceManufacturerKey = normalizeSourceManufacturerKey(input.sourceManufacturerName);
  const attributeScope = {
    workspaceId: input.workspaceId,
    provider: input.provider,
    targetCategoryScopeKey,
    ...(input.anySourceCategory ? {} : { sourceCategoryKey })
  };

  const [categories, attributeCandidates, ignoreCandidates, manufacturerCandidates] = await Promise.all([
    input.anySourceCategory
      ? { candidates: [], unavailable: false }
      : getCategoryCandidates({ workspaceId: input.workspaceId, provider: input.provider, sourceCategoryKey }),
    workspaceDb(input.workspaceId).supplierAttributeMappingStat.findMany({
      where: attributeScope,
      orderBy: [{ score: "desc" }, { lastUsedAt: "desc" }, { createdAt: "desc" }],
      select: {
        sourceAttributeKey: true,
        targetAttributeId: true,
        score: true,
        lastUsedAt: true,
        createdAt: true,
        attribute: { select: { type: true } }
      }
    }),
    workspaceDb(input.workspaceId).supplierAttributeIgnoreStat.findMany({
      where: attributeScope,
      select: { sourceAttributeKey: true, score: true, lastUsedAt: true, createdAt: true }
    }),
    workspaceDb(input.workspaceId).supplierManufacturerMappingStat.findMany({
      where: { workspaceId: input.workspaceId, provider: input.provider, sourceManufacturerKey },
      orderBy: [{ score: "desc" }, { lastUsedAt: "desc" }, { createdAt: "desc" }],
      select: { targetManufacturer: { select: { name: true } } }
    })
  ]);

  // Per supplier attribute, the best of its mappings and its "ignore" (#509): the highest score,
  // then the most recently used, then the newest.
  const bestBySourceAttribute = new Map<
    string,
    { targetAttributeId: string | null; score: number; lastUsedAt: Date; createdAt: Date }
  >();

  for (const candidate of addUpScores([
    ...attributeCandidates,
    ...ignoreCandidates.map((candidate) => ({ ...candidate, targetAttributeId: null }))
  ])) {
    const best = bestBySourceAttribute.get(candidate.sourceAttributeKey);

    if (!best || compareCandidates(candidate, best) < 0) {
      bestBySourceAttribute.set(candidate.sourceAttributeKey, candidate);
    }
  }

  const undividedFieldTargets = new Set(
    attributeCandidates
      .filter((candidate) => UNDIVIDED_FIELD_TYPES.includes(candidate.attribute.type))
      .map((candidate) => candidate.targetAttributeId)
  );
  // TME's attributes come divided already; dividing them here is for a caller that sends a field as TME
  // writes it (#694, #761), and drops an undivided field that is not matched in this category.
  const sourceAttributes =
    input.provider === "tme"
      ? divideTmeFields(
          input.sourceAttributes.map((item) => ({
            name: item.sourceAttribute,
            value: item.sourceValue,
            unit: item.sourceUnit ?? null,
            furtherValues: item.sourceFurtherValues
          })),
          (key) => undividedFieldTargets.has(bestBySourceAttribute.get(key)?.targetAttributeId ?? "")
        ).map(({ name, value, unit, furtherValues }) => ({
          sourceAttribute: name,
          sourceValue: value,
          sourceUnit: unit,
          sourceFurtherValues: furtherValues
        }))
      : input.sourceAttributes;
  const partsOf = (item: (typeof sourceAttributes)[number]) => {
    const field = { name: item.sourceAttribute, value: item.sourceValue, unit: item.sourceUnit ?? null };

    return input.provider === "tme" && divideTmeField(field)
      ? []
      : divideSupplierValue(item.sourceValue, item.sourceFurtherValues);
  };
  const rememberedOptions = await getRememberedOptions({
    workspaceId: input.workspaceId,
    provider: input.provider,
    values: sourceAttributes.flatMap((item) => {
      const sourceAttributeKey = buildSourceAttributeKey({ name: item.sourceAttribute, unit: item.sourceUnit ?? null });

      return [item.sourceValue, ...partsOf(item)].map((value) => ({
        sourceAttributeKey,
        sourceValueKey: normalizeSourceValueKey(value)
      }));
    })
  });
  const rememberedFor = (sourceAttributeKey: string, value: string) =>
    rememberedOptions.get(valueId({ sourceAttributeKey, sourceValueKey: normalizeSourceValueKey(value) })) ?? [];
  const rows: SupplierAttributeDraft[] = sourceAttributes
    .map((item) => {
      const sourceValue = normalizeSourceValue(item.sourceValue);
      if (!sourceValue) {
        return null;
      }

      const sourceAttributeKey = buildSourceAttributeKey({
        name: item.sourceAttribute,
        unit: item.sourceUnit ?? null
      });
      const best = bestBySourceAttribute.get(sourceAttributeKey);
      const valueParts = partsOf(item).map((part) => ({
        sourceValue: part,
        rememberedOptions: rememberedFor(sourceAttributeKey, part)
      }));

      return {
        sourceAttribute: formatSourceAttributeDisplay({
          name: item.sourceAttribute,
          unit: item.sourceUnit ?? null
        }),
        sourceAttributeName: item.sourceAttribute,
        sourceUnit: item.sourceUnit ?? null,
        sourceAttributeKey,
        sourceValue,
        suggestedTargetAttributeId: best?.targetAttributeId ?? null,
        ignored: best !== undefined && best.targetAttributeId === null,
        rememberedOptions: rememberedFor(sourceAttributeKey, sourceValue),
        ...(valueParts.length > 0 ? { valueParts } : {})
      };
    })
    .filter((item): item is SupplierAttributeDraft => item !== null);

  return {
    sourceCategoryKey,
    sourceManufacturerKey,
    suggestedTargetCategoryId: categories.candidates[0]?.id ?? null,
    categoryCandidates: categories.candidates,
    categoryUnavailable: categories.unavailable,
    suggestedTargetManufacturerName: manufacturerCandidates[0]?.targetManufacturer.name ?? null,
    attributeRows: rows
  };
}

/**
 * The workspace categories stored for a supplier category (#765), the last used first; one that was
 * only saved through the API, and never used, comes after those. A stored category that was deleted
 * or cannot hold parts is left out.
 */
async function getCategoryCandidates(input: {
  workspaceId: string;
  provider: SupplierProviderKey;
  sourceCategoryKey: string;
}): Promise<{ candidates: SupplierCategoryCandidate[]; unavailable: boolean }> {
  const stored = await workspaceDb(input.workspaceId).supplierCategoryMappingStat.findMany({
    where: input,
    orderBy: [{ lastUsedAt: "desc" }, { score: "desc" }, { createdAt: "desc" }],
    select: { targetCategoryId: true, score: true, lastUsedAt: true }
  });

  if (stored.length === 0) {
    return { candidates: [], unavailable: false };
  }

  const paths = new Map(
    (await getPartCategories(input.workspaceId))
      .filter((category) => category.isAssignable)
      .map((category) => [category.id, category.path])
  );
  const candidates = stored.flatMap(({ targetCategoryId, score, lastUsedAt }) => {
    const path = paths.get(targetCategoryId);

    return path === undefined
      ? []
      : [{ id: targetCategoryId, path, timesAccepted: score, lastUsedAt: score > 0 ? lastUsedAt.toISOString() : null }];
  });

  return {
    candidates: [
      ...candidates.filter((candidate) => candidate.lastUsedAt !== null),
      ...candidates.filter((candidate) => candidate.lastUsedAt === null)
    ],
    unavailable: candidates.length === 0
  };
}

type SupplierValueKey = { sourceAttributeKey: string; sourceValueKey: string };

function valueId({ sourceAttributeKey, sourceValueKey }: SupplierValueKey) {
  return JSON.stringify([sourceAttributeKey, sourceValueKey]);
}

/** Per supplier attribute and value, the option remembered for each choice attribute (#695). */
async function getRememberedOptions(input: {
  workspaceId: string;
  provider: SupplierProviderKey;
  values: SupplierValueKey[];
}): Promise<Map<string, RememberedOption[]>> {
  const remembered = new Map<string, RememberedOption[]>();

  if (input.values.length === 0) {
    return remembered;
  }

  const candidates = await workspaceDb(input.workspaceId).supplierValueMappingStat.findMany({
    where: {
      workspaceId: input.workspaceId,
      provider: input.provider,
      sourceAttributeKey: { in: input.values.map((value) => value.sourceAttributeKey) },
      sourceValueKey: { in: input.values.map((value) => value.sourceValueKey) }
    },
    select: {
      sourceAttributeKey: true,
      sourceValueKey: true,
      score: true,
      lastUsedAt: true,
      createdAt: true,
      targetOption: {
        select: {
          id: true,
          label: true,
          attributeId: true,
          attribute: { select: { choiceOptions: { select: { normalizedLabel: true } } } }
        }
      }
    }
  });

  for (const candidate of candidates.sort(compareCandidates)) {
    const { id, label, attributeId, attribute } = candidate.targetOption;
    const options = remembered.get(valueId(candidate)) ?? [];

    if (
      options.some((option) => option.attributeId === attributeId) ||
      attribute.choiceOptions.some((option) => option.normalizedLabel === candidate.sourceValueKey)
    ) {
      continue;
    }

    remembered.set(valueId(candidate), [...options, { attributeId, optionId: id, label }]);
  }

  return remembered;
}

type AttributeCandidate = {
  sourceAttributeKey: string;
  targetAttributeId: string | null;
  score: number;
  lastUsedAt: Date;
  createdAt: Date;
};

/**
 * One candidate per supplier attribute and target: the same mapping learned under several supplier
 * categories (`anySourceCategory`) counts with all its acceptances and its latest dates.
 */
function addUpScores(candidates: AttributeCandidate[]): AttributeCandidate[] {
  const totals = new Map<string, AttributeCandidate>();

  for (const candidate of candidates) {
    const key = JSON.stringify([candidate.sourceAttributeKey, candidate.targetAttributeId]);
    const total = totals.get(key);

    totals.set(
      key,
      total
        ? {
            ...total,
            score: total.score + candidate.score,
            lastUsedAt: latest(total.lastUsedAt, candidate.lastUsedAt),
            createdAt: latest(total.createdAt, candidate.createdAt)
          }
        : candidate
    );
  }

  return [...totals.values()];
}

function latest(left: Date, right: Date) {
  return left > right ? left : right;
}

function compareCandidates(
  left: { score: number; lastUsedAt: Date; createdAt: Date },
  right: { score: number; lastUsedAt: Date; createdAt: Date }
) {
  return (
    right.score - left.score ||
    right.lastUsedAt.getTime() - left.lastUsedAt.getTime() ||
    right.createdAt.getTime() - left.createdAt.getTime()
  );
}

function getE2ESupplierSearchFixture(input: {
  provider: SupplierProviderKey;
  query: string;
  limit?: number;
  offset?: number;
}): (SupplierPartSearchResult & { ok: true }) | null {
  if (process.env.OSO_E2E_SUPPLIER_FIXTURE !== "1") {
    return null;
  }

  if (input.provider !== "digikey" && input.provider !== "tme") {
    return null;
  }

  const normalizedQuery = input.query.trim().toLocaleLowerCase("en");
  if (!normalizedQuery.includes("e2e-ne555")) {
    return null;
  }

  const items = [
    {
      manufacturerName: "Texas Instruments",
      catalogNumber: "E2E-NE555A",
      manufacturerPartNumber: "E2E-NE555A",
      description: "E2E 555 timer fixture A",
      sourceCategory:
        "Integrated Circuits (ICs) » Clock/Timing » Programmable Timers and Oscillators",
      sourceAttributes: [
        { name: "Frequency", value: "100kHz", unit: null },
        { name: "Package / Case", value: "8-DIP (0.300\", 7.62mm)", unit: null }
      ]
    },
    {
      manufacturerName: "Texas Instruments",
      catalogNumber: "E2E-NE555B",
      manufacturerPartNumber: "E2E-NE555B",
      description: "E2E 555 timer fixture B",
      sourceCategory:
        "Integrated Circuits (ICs) » Clock/Timing » Programmable Timers and Oscillators",
      sourceAttributes: [
        { name: "Frequency", value: "500kHz", unit: null },
        { name: "Package / Case", value: "8-SOIC (0.154\", 3.90mm Width)", unit: null }
      ]
    }
  ];
  const pageSize = Math.max(1, Math.min(input.limit ?? items.length, items.length));
  const offset = Math.max(0, input.offset ?? 0);
  const pageItems = items.slice(offset, offset + pageSize);
  const nextOffset = offset + pageItems.length < items.length ? offset + pageItems.length : null;

  return {
    ok: true,
    page: {
      items: pageItems,
      nextOffset
    }
  };
}
