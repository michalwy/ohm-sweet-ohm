"use server";

import { requireActorPermission } from "@/server/access-control/actor";
import { resolveWorkspaceActor } from "@/server/auth/currentActor";
import { deleteSupplierMatchings } from "@/server/integrations/matchingManagement";
import { getSupplierMatchingSuggestions } from "@/server/integrations/supplierLookup";
import type { SupplierProviderKey } from "@/server/integrations/types";

export async function getSupplierMatchingSuggestionsForWorkspace(input: {
  workspaceSlug: string;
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
}) {
  const context = await resolveWorkspaceActor({ kind: "session", workspaceSlug: input.workspaceSlug });

  if (!context) {
    return { ok: false as const, error: "database-unavailable" };
  }

  requireActorPermission(context, "parts:write");

  const payload = await getSupplierMatchingSuggestions({
    workspaceId: context.workspace.id,
    provider: input.provider,
    sourceManufacturerName: input.sourceManufacturerName,
    sourceCategory: input.sourceCategory,
    sourceAttributes: input.sourceAttributes,
    targetCategoryId: input.targetCategoryId
  });

  return { ok: true as const, payload };
}

/**
 * The matching dialog's "Forget" (#509): deletes the stored workspace category of a supplier
 * category (`sourceAttributeKey` omitted), only `scopeCategoryId` when given (#765), or a supplier
 * attribute's stored mappings and "ignore" in the scope of the dialog's workspace category; with
 * `sourceValue`, only the option remembered for that value in the workspace attribute
 * `targetAttributeId` (#695). The same as `delete_supplier_matchings`.
 */
export async function forgetSupplierMatchingForWorkspace(input: {
  workspaceSlug: string;
  provider: SupplierProviderKey;
  sourceCategoryKey: string;
  sourceAttributeKey?: string | null;
  scopeCategoryId?: string | null;
  sourceValue?: string;
  targetAttributeId?: string;
}) {
  const context = await resolveWorkspaceActor({ kind: "session", workspaceSlug: input.workspaceSlug });

  if (!context) {
    return { ok: false as const, error: "database-unavailable" };
  }

  requireActorPermission(context, "parts:write");

  if (input.sourceAttributeKey && input.sourceValue) {
    const { deleted } = await deleteSupplierMatchings(context.workspace.id, {
      kind: "value",
      provider: input.provider,
      sourceKey: input.sourceAttributeKey,
      sourceValue: input.sourceValue,
      targetAttributeId: input.targetAttributeId
    });

    return { ok: true as const, deleted };
  }

  const { deleted } = await deleteSupplierMatchings(
    context.workspace.id,
    input.sourceAttributeKey
      ? {
          kind: "attribute",
          provider: input.provider,
          sourceKey: input.sourceCategoryKey,
          sourceAttributeKey: input.sourceAttributeKey,
          scopeCategoryId: input.scopeCategoryId ?? null
        }
      : {
          kind: "category",
          provider: input.provider,
          sourceKey: input.sourceCategoryKey,
          scopeCategoryId: input.scopeCategoryId ?? undefined
        }
  );

  return { ok: true as const, deleted };
}
