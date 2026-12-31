"use server";

import { toActionErrorCode } from "@/server/actionErrors";
import { getAuthorizedSessionActor } from "@/server/auth/currentActor";
import {
  getPartSupplierPricesOnOpen,
  refreshPartSupplierPrices,
  setPartSupplierPrice,
  type AskedPartSupplierPrices,
  type PartSupplierPrices,
  type PriceBreak
} from "@/server/parts/supplierPrices";

export type SupplierPriceActionResult<T> = { ok: true; data: T } | { ok: false; error: string };

function failure(error: unknown): { ok: false; error: string } {
  return {
    ok: false,
    error: toActionErrorCode(error, "database-unavailable")
  };
}

/**
 * The part panel's price list (#421, #483). Opening a part asks DigiKey and TME for the part's
 * prices, each when the workspace has it set up and the part was not asked of it within 24 hours
 * (the owner's rules of 2026-12-16 on #421, extended to TME on #483); otherwise it only reads.
 */
export async function getPartPricesOnOpenForWorkspace(input: {
  workspaceSlug: string;
  partId: string;
}): Promise<SupplierPriceActionResult<AskedPartSupplierPrices>> {
  try {
    const actor = await getAuthorizedSessionActor(input.workspaceSlug, "parts:read");
    return { ok: true, data: await getPartSupplierPricesOnOpen(actor, input.partId) };
  } catch (error) {
    return failure(error);
  }
}

/** The panel's "Refresh prices": the same, but asks again a minute after the last ask (#871). */
export async function refreshPartPricesForWorkspace(input: {
  workspaceSlug: string;
  partId: string;
}): Promise<SupplierPriceActionResult<AskedPartSupplierPrices>> {
  try {
    const actor = await getAuthorizedSessionActor(input.workspaceSlug, "parts:read");
    return { ok: true, data: await refreshPartSupplierPrices(actor, input.partId) };
  } catch (error) {
    return failure(error);
  }
}

/** Sets or, with no breaks, removes a part's price at one supplier, typed in by hand. */
export async function setPartPriceForWorkspace(input: {
  workspaceSlug: string;
  partId: string;
  supplierId: string;
  currency: string;
  supplierSku: string | null;
  breaks: PriceBreak[];
}): Promise<SupplierPriceActionResult<PartSupplierPrices>> {
  try {
    const actor = await getAuthorizedSessionActor(input.workspaceSlug, "parts:write");
    return {
      ok: true,
      data: await setPartSupplierPrice(actor, {
        partId: input.partId,
        supplierId: input.supplierId,
        currency: input.currency,
        supplierSku: input.supplierSku,
        breaks: input.breaks
      })
    };
  } catch (error) {
    return failure(error);
  }
}
