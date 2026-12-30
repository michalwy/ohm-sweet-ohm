import "server-only";

import type { PartLifecycleStatus } from "@/lib/partLifecycle";
import { requireActorPermission, type WorkspaceActor } from "@/server/access-control/actor";
import { normalizeSourceManufacturerKey } from "@/server/integrations/matchingKeys";
import type { SupplierValueMapping } from "@/server/integrations/matchingLearning";
import {
  getSupplierMatchingSuggestions,
  getSupplierPartAttributes,
  searchSupplierParts,
  type SupplierAttributeDraft,
  type SupplierCategoryCandidate
} from "@/server/integrations/supplierLookup";
import { readSupplierChoice } from "@/server/integrations/supplierChoiceValues";
import { SUPPLIER_SEARCH_PAGE_SIZE } from "@/server/integrations/supplierOperations";
import { TME_MIN_SEARCH_LENGTH } from "@/server/integrations/tme";
import type { SupplierPartSearchItem, SupplierProviderKey } from "@/server/integrations/types";
import { getEffectiveWorkspaceAttributes } from "@/server/parts/attributes";
import { parseAttributeValue } from "@/server/parts/attributeValues";
import {
  assertPartCanBeCreated,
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
 * stored mapping (the owner, 2026-12-17, #510: a missing mapping does not block creation). Of several
 * values for a choice attribute that allows several options, the known ones are written and each unknown
 * one is reported (the owner, 2026-12-30, #763). An option remembered for a value of a choice attribute is used where none has its text (#695). The
 * accepted matching is recorded as the dialog records it, unless the caller turns that off (on by
 * default, the owner, 2026-12-17, #510). A dry run refuses whatever the creation would (#624).
 *
 * A supplier category with several workspace categories is not guessed: without `primaryCategoryId`
 * nothing is created and the answer is `ambiguous-category` with the candidates (the owner,
 * 2026-12-30, #765). It comes after the same requests as any other call.
 *
 * The part's catalog number is the manufacturer's part number when the supplier gives it (of the
 * several TME may list, the one asked for, else the first, #626), else the supplier's number;
 * `partCatalogNumber` and `manufacturerName` override the two (the owner, 2026-12-17, #534). The
 * number asked for is found among the search results by the supplier's number or by the
 * manufacturer's part number. A TME symbol with no exact result is taken as a close match only
 * when exactly one result's symbol extends it (TME adds suffixes to old symbols), with a
 * `close-match` warning; several are listed in the error (the owner, 2026-12-17, #534). None of it changes what is sent: the search is still the one the
 * dialog makes, and the parameter lookup still names TME's own symbol.
 *
 * TME still knows the parameters of numbers its search no longer lists (#693). When the search did
 * not find the part, TME is asked once for the parameters of exactly the number given (the owner
 * allowed that one request, 2026-12-25, #693); if there are any, the part is created from them, with
 * a `not-listed` warning. They bring no supplier category and no description, so the category and
 * description are the caller's, the attribute mappings are those learned for that category under any
 * supplier category, and nothing is recorded.
 */

/** The parameter in which TME names a product's manufacturer, in lower case. */
const TME_MANUFACTURER_PARAMETER = "manufacturer";

export type SupplierPartWarning = {
  reason:
    | "close-match"
    | "not-listed"
    | "unmapped-category"
    | "category-unavailable"
    | "unmapped-attribute"
    | "invalid-value"
    | "not-in-category";
  /** The supplier attribute as the app shows it, the supplier's category path, or the number asked for. */
  source: string;
  value: string | null;
  attributeId: string | null;
};

export type CreatePartFromSupplierInput = {
  catalogNumber: string;
  supplierManufacturer?: string;
  partCatalogNumber?: string;
  manufacturerName?: string;
  unitId: string;
  primaryCategoryId?: string | null;
  secondaryCategoryId?: string | null;
  description?: string | null;
  defaultLocationId?: string | null;
  divisible?: boolean;
  minimumStock?: string | null;
  attributeValues?: Record<string, string | string[] | null>;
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
    attributeValues: Record<string, string | string[]>;
    /** From DigiKey's answer (#630), as the dialog fills it in; null when it gives none. */
    lifecycleStatus: PartLifecycleStatus | null;
  };
  warnings: SupplierPartWarning[];
};

/** No supplier result has the number; several TME symbols extend it (#534), listed in the details. */
export class SupplierPartNotFoundError extends Error {
  readonly details: Record<string, string> | undefined;

  constructor(closeMatches: string[] = []) {
    super("supplier-part-not-found");
    this.details =
      closeMatches.length > 0
        ? {
            closeMatches: closeMatches.join(", "),
            suggestion: "Name one of these supplier numbers in catalogNumber."
          }
        : undefined;
  }
}

/** TME gave parameters for a number its search does not list, but no manufacturer (#693). */
export class ManufacturerNameRequiredError extends Error {
  readonly details = {
    suggestion: "The supplier gives no manufacturer for this number: name it in manufacturerName."
  };

  constructor() {
    super("manufacturer-name-required");
  }
}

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

/** The supplier category has several workspace categories (#765): `primaryCategoryId` picks one. */
export class AmbiguousCategoryError extends Error {
  readonly details: Record<string, string>;

  constructor(sourceCategory: string, candidates: SupplierCategoryCandidate[]) {
    super("ambiguous-category");
    this.details = {
      sourceCategory,
      categories: candidates.map(({ id, path }) => `${path} (${id})`).join("; "),
      suggestion:
        "Parts of this supplier category are kept in these categories, the last used first. Name the right one's id in primaryCategoryId."
    };
  }
}

export async function createPartFromSupplierForActor(
  actor: WorkspaceActor,
  input: CreatePartFromSupplierInput
): Promise<CreatePartFromSupplierResult> {
  requireActorPermission(actor, "parts:write");

  const workspaceId = actor.workspace.id;
  const { provider, item, foundAs } = await findSupplierPart(actor, input);
  const notListed = foundAs === "not-listed";
  // A part found by its parameters already carries them: TME is not asked twice.
  const lookedUp = notListed
    ? null
    : await getSupplierPartAttributes({ workspaceId, catalogNumber: item.catalogNumber });
  const sourceAttributes = (lookedUp?.sourceAttributes ?? item.sourceAttributes).map((attribute) => ({
    sourceAttribute: attribute.name,
    sourceValue: attribute.value,
    sourceUnit: attribute.unit,
    sourceFurtherValues: attribute.furtherValues
  }));
  const warnings: SupplierPartWarning[] =
    foundAs === "exact"
      ? []
      : [
          {
            reason: foundAs,
            source: input.catalogNumber.trim(),
            value: notListed ? null : item.catalogNumber,
            attributeId: null
          }
        ];
  const sourceCategoryLabel = item.sourceCategory?.trim() || "(no supplier category)";

  // The dialog's first step: the category and manufacturer suggestions.
  const unscoped = await getSupplierMatchingSuggestions({
    workspaceId,
    provider,
    sourceManufacturerName: item.manufacturerName,
    sourceCategory: item.sourceCategory,
    sourceAttributes,
    targetCategoryId: null,
    anySourceCategory: notListed
  });
  let primaryCategoryId: string | null;

  if (input.primaryCategoryId !== undefined) {
    primaryCategoryId = input.primaryCategoryId || null;
  } else if (unscoped.categoryCandidates.length > 1) {
    throw new AmbiguousCategoryError(sourceCategoryLabel, unscoped.categoryCandidates);
  } else {
    primaryCategoryId = unscoped.suggestedTargetCategoryId;

    if (!primaryCategoryId) {
      warnings.push({
        reason: unscoped.categoryUnavailable ? "category-unavailable" : "unmapped-category",
        source: sourceCategoryLabel,
        value: null,
        attributeId: null
      });
    }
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
          targetCategoryId: primaryCategoryId,
          anySourceCategory: notListed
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
  const values = new Map<string, string | string[]>();
  const valueMappings: SupplierValueMapping[] = [];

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

    if (effective.attribute.type === "CHOICE") {
      // An option with the value's text, else one remembered for it (#695); of several values, each (#763).
      const choices = readSupplierChoice(effective.attribute, row);
      const known = choices.flatMap(({ sourceValue, option, isRemembered }) =>
        option ? [choices.length > 1 || isRemembered ? option.label : sourceValue] : []
      );
      const labels = [...new Set(known)];

      for (const { sourceValue, option, isRemembered } of choices) {
        if (!option) {
          warnings.push({ reason: "invalid-value", source: row.sourceAttribute, value: sourceValue, attributeId: target });
        } else if (isRemembered) {
          valueMappings.push({ sourceAttributeKey: row.sourceAttributeKey, sourceValue, targetOptionId: option.id });
        }
      }

      if (labels.length > 0) {
        values.set(target, labels.length > 1 ? labels : labels[0]);
      }
      continue;
    }

    try {
      parseAttributeValue({
        type: effective.attribute.type,
        rawValue: row.sourceValue,
        baseUnitSymbol: effective.attribute.baseUnitSymbol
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
    if (value === null || [value].flat().every((entry) => entry.trim() === "")) {
      values.delete(attributeId);
    } else {
      values.set(attributeId, value);
    }
  }

  const manufacturerName =
    input.manufacturerName?.trim() || unscoped.suggestedTargetManufacturerName || item.manufacturerName;
  const catalogNumber = input.partCatalogNumber?.trim() || item.manufacturerPartNumber || item.catalogNumber;
  const description = input.description !== undefined ? input.description || null : item.description || null;
  const part = {
    catalogNumber,
    manufacturerName,
    description,
    primaryCategoryId,
    secondaryCategoryId,
    attributeValues: Object.fromEntries(values),
    lifecycleStatus: item.lifecycleStatus ?? null
  };

  const newPart = {
    catalogNumber,
    manufacturerName,
    unitId: input.unitId,
    description,
    primaryCategoryId,
    secondaryCategoryId,
    defaultLocationId: input.defaultLocationId || null,
    divisible: input.divisible,
    minimumStock: input.minimumStock,
    lifecycleStatus: part.lifecycleStatus,
    attributeValues: { values, mode: "patch" as const }
  };

  if (input.dryRun) {
    await assertPartCanBeCreated(actor, newPart);
    return { partId: null, provider, part, warnings };
  }

  // The dialog opens its matching step, and so records a matching, only when there is something
  // to map: a supplier category or an attribute with a value.
  const hasDataToMap = Boolean(item.sourceCategory?.trim()) || rows.length > 0;
  const supplierMatching: SupplierMatchingPayload | null =
    input.recordMatching !== false && hasDataToMap && !notListed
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
            .map(({ row }) => row.sourceAttributeKey),
          valueMappings
        }
      : null;

  const { id } = await createPartForActor(actor, { ...newPart, supplierMatching, supplier: provider });

  return { partId: id, provider, part, warnings };
}

/**
 * The supplier result with exactly the number asked for (and manufacturer, when given): by the
 * supplier's number first, else by the manufacturer's part number. With neither, a TME symbol
 * that exactly one result's symbol extends is a close match (#534), and one that TME only has
 * parameters for is `not-listed` (#693).
 */
async function findSupplierPart(
  actor: WorkspaceActor,
  input: Pick<CreatePartFromSupplierInput, "catalogNumber" | "supplierManufacturer" | "manufacturerName">
): Promise<{
  provider: SupplierProviderKey;
  item: SupplierPartSearchItem;
  foundAs: "exact" | "close-match" | "not-listed";
}> {
  const outcome = await searchSupplierParts({
    actor,
    query: input.catalogNumber.trim(),
    limit: SUPPLIER_SEARCH_PAGE_SIZE
  });

  if (!outcome.ok) {
    throw new Error(outcome.error);
  }

  const wanted = sameText(input.catalogNumber);
  const manufacturer = input.supplierManufacturer ? sameText(input.supplierManufacturer) : null;
  const candidates = outcome.page.page.items.filter(
    (item) => manufacturer === null || sameText(item.manufacturerName) === manufacturer
  );
  const bySupplierNumber = candidates.filter((item) => sameText(item.catalogNumber) === wanted);
  const matches =
    bySupplierNumber.length > 0
      ? bySupplierNumber
      : candidates.filter(
          (item) => item.manufacturerPartNumber !== null && sameText(item.manufacturerPartNumber) === wanted
        );

  if (matches.length === 0) {
    const closeMatches =
      outcome.provider === "tme"
        ? candidates.filter((item) => {
            const number = sameText(item.catalogNumber);
            return number.length > wanted.length && number.startsWith(wanted);
          })
        : [];

    if (closeMatches.length === 1) {
      return { provider: outcome.provider, item: closeMatches[0], foundAs: "close-match" };
    }

    // A symbol the search does list, only by another manufacturer than the one asked for, was found.
    const listed = outcome.page.page.items.some((item) => sameText(item.catalogNumber) === wanted);
    const unlisted = outcome.provider === "tme" && !listed ? await findUnlistedTmePart(actor, input) : null;

    if (unlisted) {
      return { provider: outcome.provider, item: unlisted, foundAs: "not-listed" };
    }

    throw new SupplierPartNotFoundError(closeMatches.map((item) => item.catalogNumber));
  }

  const manufacturers = [...new Set(matches.map((item) => item.manufacturerName))];

  if (manufacturers.length > 1) {
    throw new AmbiguousSupplierPartError(manufacturers);
  }

  return { provider: outcome.provider, item: matches[0], foundAs: "exact" };
}

/**
 * A TME part its search does not list, from the parameters of exactly the number given (#693): one
 * request, sent only after a search that did not find the part. Null when TME has none, or when it
 * names another manufacturer than `supplierManufacturer`.
 */
async function findUnlistedTmePart(
  actor: WorkspaceActor,
  input: Pick<CreatePartFromSupplierInput, "catalogNumber" | "supplierManufacturer" | "manufacturerName">
): Promise<SupplierPartSearchItem | null> {
  const catalogNumber = input.catalogNumber.trim();

  if (catalogNumber.length < TME_MIN_SEARCH_LENGTH) {
    return null;
  }

  const { sourceAttributes } = await getSupplierPartAttributes({
    workspaceId: actor.workspace.id,
    catalogNumber
  });

  if (!sourceAttributes) {
    return null;
  }

  const manufacturer = sourceAttributes
    .find((attribute) => sameText(attribute.name) === TME_MANUFACTURER_PARAMETER)
    ?.value.trim();

  if (manufacturer && input.supplierManufacturer && sameText(input.supplierManufacturer) !== sameText(manufacturer)) {
    return null;
  }

  if (!manufacturer && !input.manufacturerName?.trim()) {
    throw new ManufacturerNameRequiredError();
  }

  return {
    manufacturerName: manufacturer ?? "",
    catalogNumber,
    manufacturerPartNumber: null,
    description: "",
    sourceCategory: null,
    sourceAttributes
  };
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

function sameText(value: string) {
  return value.trim().toLocaleLowerCase("en");
}
