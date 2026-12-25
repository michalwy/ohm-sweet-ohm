"use server";

import { getAuthorizedSessionActor } from "@/server/auth/currentActor";
import {
  getSupplierPartAttributes,
  searchSupplierParts
} from "@/server/integrations/supplierLookup";
import type { SupplierPartSearchResult } from "@/server/integrations/types";

/*
 * Looking a part up at DigiKey or TME needs `parts:write` (the owner, 2026-12-25, #707), as the same
 * operations do over the API and MCP. A refused person gets the answer of a lookup that failed, and
 * the supplier is not asked.
 */

export async function searchSupplierPartsForWorkspace(input: {
  workspaceSlug: string;
  query: string;
  limit?: number;
  offset?: number;
}): Promise<SupplierPartSearchResult> {
  try {
    const context = await getAuthorizedSessionActor(input.workspaceSlug, "parts:write");
    const outcome = await searchSupplierParts({
      actor: context,
      query: input.query,
      limit: input.limit,
      offset: input.offset
    });

    return outcome.ok ? outcome.page : { ok: false, error: outcome.error };
  } catch {
    return {
      ok: false,
      error: "search-request-failed"
    };
  }
}

export async function getSupplierPartAttributesForWorkspace(input: {
  workspaceSlug: string;
  catalogNumber: string;
}) {
  try {
    const context = await getAuthorizedSessionActor(input.workspaceSlug, "parts:write");
    const { sourceAttributes } = await getSupplierPartAttributes({
      workspaceId: context.workspace.id,
      catalogNumber: input.catalogNumber
    });

    if (!sourceAttributes) {
      return {
        ok: false as const,
        reason: "use-search-fallback" as const
      };
    }

    return {
      ok: true as const,
      sourceAttributes
    };
  } catch {
    return {
      ok: false as const,
      reason: "use-search-fallback" as const
    };
  }
}
