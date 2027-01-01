"use server";


import { toActionErrorCode } from "@/server/actionErrors";
import type { WorkspaceActor } from "@/server/access-control/actor";
import { resolveWorkspaceActor } from "@/server/auth/currentActor";
import { workspaceDb } from "@/server/db/prisma";
import { getPartCategories } from "@/server/parts/categories";
import {
  getPartReplacements,
  type PartsListItem
} from "@/server/parts/getParts";
import { getEffectivePartCategoryAttributes } from "@/server/parts/attributes";
import { getUnreadablePartFigures, withoutPartFigures } from "@/server/parts/partFigurePermissions";
import { readShownAttributeValues } from "@/server/parts/shownAttributeValues";
import {
  createPartForActor,
  deletePartForActor,
  InvalidAttributeValueError,
  PartInUseError,
  setPartArchivedForActor,
  updatePartForActor,
  type PartFields,
  type RefusedAttributeValue,
  type SupplierMatchingPayload
} from "@/server/parts/partMutations";
import { UnitChangeNotConfirmedError, type UnitChange } from "@/server/parts/unitChange";
import { IGNORE_SUPPLIER_ATTRIBUTE } from "@/server/integrations/matchingKeys";
import type { SupplierProviderKey } from "@/server/integrations/types";

export type PartMutationResult =
  | {
      ok: true;
      part: PartsListItem;
      submittedAt: number;
    }
  | {
      ok: false;
      error: string;
      /** The values `invalid-attribute-value` refuses (#624). */
      refusedValues?: RefusedAttributeValue[];
      /** What `unit-change-not-confirmed` asks about (#709). */
      unitChange?: UnitChange;
      submittedAt: number;
    };

export type PartDeleteResult =
  | {
      ok: true;
      id: string;
      submittedAt: number;
    }
  | {
      ok: false;
      error: string;
      submittedAt: number;
    };

export async function createPart(
  formData: FormData
): Promise<PartMutationResult> {
  const workspaceSlug = getRequiredFormValue(formData, "workspaceSlug");
  const fields = getPartFormFields(formData);

  if (!workspaceSlug || !fields) {
    return getFormErrorState("missing-required-fields");
  }

  try {
    const context = await resolveWorkspaceActor({ kind: "session", workspaceSlug });

    if (!context) {
      return getFormErrorState("database-unavailable");
    }

    const { id } = await createPartForActor(context, {
      ...fields,
      attributeValues: { values: getSubmittedAttributeValues(formData), mode: "form" },
      supplierMatching: getSupplierMatchingPayload(formData)
    });

    return await getPartResult(id, context);
  } catch (error) {
    return getPartFormFailure(error);
  }
}

export async function updatePart(
  formData: FormData
): Promise<PartMutationResult> {
  const workspaceSlug = getRequiredFormValue(formData, "workspaceSlug");
  const id = getRequiredFormValue(formData, "id");
  const fields = getPartFormFields(formData);

  if (!workspaceSlug || !id || !fields) {
    return getFormErrorState("missing-required-fields");
  }

  try {
    const context = await resolveWorkspaceActor({ kind: "session", workspaceSlug });

    if (!context) {
      return getFormErrorState("database-unavailable");
    }

    await updatePartForActor(context, {
      id,
      ...fields,
      attributeValues: { values: getSubmittedAttributeValues(formData), mode: "form" },
      confirmUnitChange:
        formData.has("confirmUnitChange") && getRequiredFormValue(formData, "confirmUnitChange") === "true"
    });

    return await getPartResult(id, context);
  } catch (error) {
    return getPartFormFailure(error);
  }
}

export async function deletePart(formData: FormData): Promise<PartDeleteResult> {
  const workspaceSlug = getRequiredFormValue(formData, "workspaceSlug");
  const id = getRequiredFormValue(formData, "id");

  if (!workspaceSlug || !id) {
    return getDeleteErrorState("missing-required-fields");
  }

  try {
    const context = await resolveWorkspaceActor({ kind: "session", workspaceSlug });

    if (!context) {
      return getDeleteErrorState("database-unavailable");
    }

    await deletePartForActor(context, id);
  } catch (error) {
    // A part with stock or history, or one something refers to (`part-in-use`), can only be archived
    // (#410, #696): the dialog offers that instead.
    return getDeleteErrorState(
      error instanceof PartInUseError && error.reason === "stock-or-history"
        ? "part-has-stock-or-history"
        : getPartFormError(error)
    );
  }

  return {
    ok: true,
    id,
    submittedAt: Date.now()
  };
}

/** Archives (`isArchived` "true") or unarchives a part (#410); returns the part as the list shows it. */
export async function setPartArchived(formData: FormData): Promise<PartMutationResult> {
  const workspaceSlug = getRequiredFormValue(formData, "workspaceSlug");
  const id = getRequiredFormValue(formData, "id");
  const isArchived = getRequiredFormValue(formData, "isArchived");

  if (!workspaceSlug || !id || (isArchived !== "true" && isArchived !== "false")) {
    return getFormErrorState("missing-required-fields");
  }

  try {
    const context = await resolveWorkspaceActor({ kind: "session", workspaceSlug });

    if (!context) {
      return getFormErrorState("database-unavailable");
    }

    await setPartArchivedForActor(context, id, isArchived === "true");

    return await getPartResult(id, context);
  } catch (error) {
    return getFormErrorState(getPartFormError(error));
  }
}

/** The part dialog's fields, or null when a required one is missing. */
function getPartFormFields(formData: FormData): PartFields | null {
  const unitId = getRequiredFormValue(formData, "unitId");
  const catalogNumber = getRequiredFormValue(formData, "catalogNumber");
  const manufacturerName = getRequiredFormValue(formData, "manufacturerName");

  if (!unitId || !catalogNumber || !manufacturerName) {
    return null;
  }

  return {
    unitId,
    catalogNumber,
    description: getOptionalFormValue(formData, "description"),
    manufacturerName,
    primaryCategoryId: getOptionalFormValue(formData, "primaryCategoryId"),
    secondaryCategoryId: getOptionalFormValue(formData, "secondaryCategoryId"),
    defaultLocationId: getOptionalFormValue(formData, "defaultLocationId"),
    divisible: getOptionalBooleanFormValue(formData, "divisible"),
    // Left out of the form, the minimum stays as it is; sent empty, it is cleared (#415).
    minimumStock: formData.has("minimumStock")
      ? getOptionalFormValue(formData, "minimumStock")
      : undefined,
    // The same for the lifecycle status: sent empty, it is unknown again (#628).
    lifecycleStatus: formData.has("lifecycleStatus")
      ? getOptionalFormValue(formData, "lifecycleStatus")
      : undefined,
    // And for the part that replaces it (#629).
    replacedById: formData.has("replacedById")
      ? getOptionalFormValue(formData, "replacedById")
      : undefined
  };
}

function getPartFormFailure(error: unknown): PartMutationResult {
  return {
    ...getFormErrorState(getPartFormError(error)),
    ...(error instanceof InvalidAttributeValueError ? { refusedValues: error.refused } : {}),
    ...(error instanceof UnitChangeNotConfirmedError ? { unitChange: error.change } : {})
  };
}

/** A domain error code as the dialog shows it; anything unexpected is "database-unavailable". */
function getPartFormError(error: unknown) {
  return toActionErrorCode(error, "database-unavailable");
}

async function getPartResult(id: string, actor: WorkspaceActor) {
  const part = await getPartListItem({ id, workspaceId: actor.workspace.id });

  return part
    ? getFormSuccessState(withoutPartFigures(part, getUnreadablePartFigures(actor)))
    : getFormErrorState("database-unavailable");
}

/** "true" or "false"; anything else (or nothing) leaves the setting to its default. */
function getOptionalBooleanFormValue(formData: FormData, name: string) {
  const value = formData.get(name);

  if (value === "true") return true;
  if (value === "false") return false;
  return null;
}

function getRequiredFormValue(formData: FormData, name: string) {
  const value = formData.get(name);

  if (typeof value !== "string") {
    return "";
  }

  return value.trim();
}

function getOptionalFormValue(formData: FormData, name: string) {
  const value = getRequiredFormValue(formData, name);

  return value || null;
}

function getSubmittedAttributeValues(formData: FormData) {
  const submittedValues = new Map<string, string[]>();

  for (const [name, value] of formData.entries()) {
    if (!name.startsWith("attributeValue:") || typeof value !== "string") {
      continue;
    }

    const attributeId = name.slice("attributeValue:".length);

    // A field for each option of an attribute that allows several (#762), an empty one for none.
    submittedValues.set(attributeId, [...(submittedValues.get(attributeId) ?? []), value.trim()]);
  }

  return submittedValues;
}

function getSupplierMatchingPayload(
  formData: FormData
): SupplierMatchingPayload | null {
  const rawPayload = formData.get("supplierMatchingPayload");

  if (typeof rawPayload !== "string" || !rawPayload.trim()) {
    return null;
  }

  try {
    const parsed = JSON.parse(rawPayload) as Partial<SupplierMatchingPayload>;

    if (
      parsed.mode !== "create-from-suggestion" ||
      !isSupplierProviderKey(parsed.provider) ||
      typeof parsed.sourceCategoryKey !== "string" ||
      typeof parsed.sourceManufacturerKey !== "string" ||
      !Array.isArray(parsed.attributeMappings)
    ) {
      return null;
    }

    const targetCategoryId =
      typeof parsed.targetCategoryId === "string" && parsed.targetCategoryId
        ? parsed.targetCategoryId
        : null;
    const mappings = parsed.attributeMappings.filter(
      (item): item is { sourceAttributeKey: string; targetAttributeId: string } =>
        typeof item?.sourceAttributeKey === "string" &&
        item.sourceAttributeKey.length > 0 &&
        typeof item?.targetAttributeId === "string" &&
        item.targetAttributeId.length > 0
    );
    // A row the user marked "ignore" (#509) is learned as such, not as an attribute.
    const attributeMappings = mappings
      .filter((item) => item.targetAttributeId !== IGNORE_SUPPLIER_ATTRIBUTE)
      .map((item) => ({
        sourceAttributeKey: item.sourceAttributeKey,
        targetAttributeId: item.targetAttributeId
      }));
    const ignoredSourceAttributeKeys = mappings
      .filter((item) => item.targetAttributeId === IGNORE_SUPPLIER_ATTRIBUTE)
      .map((item) => item.sourceAttributeKey);

    return {
      mode: "create-from-suggestion",
      provider: parsed.provider,
      sourceCategoryKey: parsed.sourceCategoryKey,
      sourceManufacturerKey: parsed.sourceManufacturerKey,
      targetCategoryId,
      attributeMappings,
      ignoredSourceAttributeKeys,
      // Absent from a page opened before #695.
      valueMappings: (Array.isArray(parsed.valueMappings) ? parsed.valueMappings : []).filter(
        (item) =>
          typeof item?.sourceAttributeKey === "string" &&
          typeof item?.sourceValue === "string" &&
          typeof item?.targetOptionId === "string"
      )
    };
  } catch {
    return null;
  }
}

function isSupplierProviderKey(value: unknown): value is SupplierProviderKey {
  return value === "digikey" || value === "mouser" || value === "tme";
}


function getFormSuccessState(part: PartsListItem): PartMutationResult {
  return {
    ok: true,
    part,
    submittedAt: Date.now()
  };
}

function getFormErrorState(error: string): Extract<PartMutationResult, { ok: false }> {
  return {
    ok: false,
    error,
    submittedAt: Date.now()
  };
}

function getDeleteErrorState(error: string): PartDeleteResult {
  return {
    ok: false,
    error,
    submittedAt: Date.now()
  };
}

async function getPartListItem({
  id,
  workspaceId
}: {
  id: string;
  workspaceId: string;
}) {
  const [part, categories, valuesByPartId] = await Promise.all([
    workspaceDb(workspaceId).part.findFirst({
      where: {
        id,
        workspaceId
      },
      select: {
        id: true,
        unitId: true,
        currentStock: true,
        reservedQty: true,
        allocatedQty: true,
        plannedQty: true,
        onOrderQty: true,
        inProductionQty: true,
        catalogNumber: true,
        description: true,
        manufacturer: {
          select: {
            name: true,
            isInternal: true
          }
        },
        assembledByDesign: {
          select: { id: true }
        },
        variantOfDesign: { select: { id: true } },
        isArchived: true,
        divisible: true,
        minimumStock: true,
        lifecycleStatus: true,
        replacedById: true,
        createdAt: true,
        primaryCategoryId: true,
        secondaryCategoryId: true,
        defaultLocation: {
          select: {
            id: true,
            name: true
          }
        }
      }
    }),
    getPartCategories(workspaceId),
    readShownAttributeValues(workspaceDb(workspaceId), [id])
  ]);

  if (!part) {
    return null;
  }

  const categoryPathsById = new Map(
    categories.map((category) => [category.id, category.path])
  );
  const replacementsByPartId = await getPartReplacements({ workspaceId, parts: [part] });
  const valueAttributeId = part.primaryCategoryId
    ? (
        await getEffectivePartCategoryAttributes({
          workspaceId,
          categoryId: part.primaryCategoryId
        })
      ).find((effectiveAttribute) => effectiveAttribute.isValue)?.attribute.id ??
      null
    : null;
  const attributeValues = valuesByPartId.get(part.id) ?? [];

  return {
    id: part.id,
    unitId: part.unitId,
    catalogNumber: part.catalogNumber,
    description: part.description,
    manufacturerName: part.manufacturer.name,
    isAssembled: part.assembledByDesign !== null || part.variantOfDesign !== null,
    isArchived: part.isArchived,
    divisible: part.divisible,
    minimumStock: part.minimumStock?.toString() ?? null,
    lifecycleStatus: part.lifecycleStatus,
    ...replacementsByPartId.get(part.id)!,
    valueDisplayValue: valueAttributeId
      ? attributeValues.find(
          (attributeValue) => attributeValue.attributeId === valueAttributeId
        )?.displayValue ?? null
      : null,
    primaryCategoryId: part.primaryCategoryId,
    primaryCategoryPath: part.primaryCategoryId
      ? categoryPathsById.get(part.primaryCategoryId) ?? null
      : null,
    secondaryCategoryId: part.secondaryCategoryId,
    secondaryCategoryPath: part.secondaryCategoryId
      ? categoryPathsById.get(part.secondaryCategoryId) ?? null
      : null,
    defaultLocationId: part.defaultLocation?.id ?? null,
    defaultLocationName: part.defaultLocation?.name ?? null,
    currentStock: part.currentStock.toString(),
    reservedQuantity: part.reservedQty.toString(),
    allocatedQuantity: part.allocatedQty.toString(),
    availableQuantity: part.currentStock.minus(part.reservedQty).toString(),
    balanceQuantity: part.currentStock
      .minus(part.reservedQty)
      .plus(part.onOrderQty)
      .plus(part.inProductionQty)
      .minus(part.allocatedQty)
      .toString(),
    plannedQuantity: part.plannedQty.toString(),
    onOrderQuantity: part.onOrderQty.toString(),
    inProductionQuantity: part.inProductionQty.toString(),
    avgNetCost: null,
    avgGrossCost: null,
    createdAt: part.createdAt.toISOString(),
    attributeValues
  };
}
