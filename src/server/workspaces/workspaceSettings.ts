import "server-only";

import { Prisma } from "@/generated/prisma/client";

import { workspaceDb } from "@/server/db/prisma";
import { parseDecimalInput } from "@/server/numbers";

/**
 * The workspace's ordering defaults (Settings → Ordering, #286): the server action and the API
 * share the rules.
 */

export type PriceEntryMode = "net" | "gross";

/**
 * A default tax rate as entered: blank or `null` clears it; otherwise a percentage from 0 up to
 * (not including) 100, or `invalid-tax-rate`.
 */
export function parseDefaultTaxRate(raw: string | null): Prisma.Decimal | null {
  if (raw === null || raw.trim() === "") {
    return null;
  }

  // A plain decimal only (#456).
  const value = parseDecimalInput(raw, "invalid-tax-rate");

  if (value.lessThan(0) || value.greaterThanOrEqualTo(100)) {
    throw new Error("invalid-tax-rate");
  }

  return value;
}

export async function updateWorkspaceOrderingDefaultsForWorkspace(
  workspaceId: string,
  input: { defaultPriceEntryMode: PriceEntryMode; defaultTaxRate: Prisma.Decimal | null }
) {
  await workspaceDb(workspaceId).workspace.update({
    where: { id: workspaceId },
    data: {
      defaultPriceEntryMode: input.defaultPriceEntryMode,
      defaultTaxRate: input.defaultTaxRate
    }
  });
}

/**
 * The workspace's fallback default location (Settings → Inventory, #39): preselected wherever a
 * part's own default location would be, when the part has none. `null` clears it; otherwise it
 * must be a location of this workspace that is not archived — the rule of a part's own default
 * location — or `invalid-default-location`.
 */
export async function updateWorkspaceDefaultLocationForWorkspace(
  workspaceId: string,
  defaultLocationId: string | null
) {
  if (defaultLocationId !== null) {
    const location = await workspaceDb(workspaceId).storageLocation.findFirst({
      where: { id: defaultLocationId, workspaceId, isArchived: false },
      select: { id: true }
    });

    if (!location) {
      throw new Error("invalid-default-location");
    }
  }

  await workspaceDb(workspaceId).workspace.update({
    where: { id: workspaceId },
    data: { defaultLocationId }
  });
}
