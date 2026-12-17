import "server-only";

import { Prisma } from "@/generated/prisma/client";
import {
  actorHasPermission,
  requireActorPermission,
  type WorkspaceActor
} from "@/server/access-control/actor";
import { prisma } from "@/server/db/prisma";
import { parseDecimalInput } from "@/server/numbers";
import { getWorkspaceDigiKeyIntegration, searchDigiKeyParts } from "@/server/integrations/digikey";
import {
  fetchTmeProductPrices,
  getWorkspaceTmeIntegration,
  searchTmeParts
} from "@/server/integrations/tme";
import type { SupplierItemPrices } from "@/server/integrations/types";
import {
  ensureOrganizationWithRole,
  normalizeOrganizationName
} from "@/server/organizations/organizations";

/**
 * The supplier price list of a part (#421, the owner's decision Q18): per supplier, quantity breaks
 * in one currency with the date they were recorded. Typed in by hand, or saved from what DigiKey
 * or TME answers, replacing that supplier's earlier entry.
 *
 * DigiKey and TME are asked for prices only under the owner's rules of 2026-12-16 (recorded on
 * #421, extended to TME on 2026-12-17 in #483): prices are read from the answers OSO already
 * receives; an extra request is sent only when a part is opened or the user asks to refresh its
 * prices, never in bulk; and a part is not asked again within 24 hours (`PartSupplierPriceCheck`,
 * per supplier). For DigiKey the extra request is the same keyword search the add-part dialog
 * sends, whose answer carries prices. TME's search answer has none, so for TME it is the dialog's
 * search followed by TME's price request (`/products/data`) for the symbols that match the part.
 */

export const PRICE_CHECK_INTERVAL_MS = 24 * 60 * 60 * 1000;

export type PriceBreak = { minQuantity: string; unitPrice: string };

export type PartSupplierPriceEntry = {
  id: string;
  supplierId: string;
  supplierName: string;
  source: "MANUAL" | "DIGIKEY" | "TME";
  currency: string;
  supplierSku: string | null;
  recordedAt: string;
  breaks: PriceBreak[];
};

export type PartSupplierPrices = {
  partId: string;
  prices: PartSupplierPriceEntry[];
  /** When the part was last asked of DigiKey; null when never. */
  digikeyCheckedAt: string | null;
  /** When the part was last asked of TME; null when never. */
  tmeCheckedAt: string | null;
};

const LOOKUP_SUPPLIER_NAMES = { DIGIKEY: "DigiKey", TME: "TME" } as const;

const priceSelect = {
  id: true,
  supplierId: true,
  source: true,
  currency: true,
  supplierSku: true,
  recordedAt: true,
  supplier: { select: { name: true } },
  breaks: { select: { minQuantity: true, unitPrice: true }, orderBy: { minQuantity: "asc" } }
} satisfies Prisma.PartSupplierPriceSelect;

type SelectedPrice = Prisma.PartSupplierPriceGetPayload<{ select: typeof priceSelect }>;

function toEntry(price: SelectedPrice): PartSupplierPriceEntry {
  return {
    id: price.id,
    supplierId: price.supplierId,
    supplierName: price.supplier.name,
    source: price.source,
    currency: price.currency,
    supplierSku: price.supplierSku,
    recordedAt: price.recordedAt.toISOString(),
    breaks: price.breaks.map((row) => ({
      minQuantity: row.minQuantity.toString(),
      unitPrice: row.unitPrice.toFixed(4)
    }))
  };
}

/** The part's price list, by supplier name; `part-not-found` for another workspace's part. */
export async function getPartSupplierPrices(
  actor: WorkspaceActor,
  partId: string
): Promise<PartSupplierPrices> {
  requireActorPermission(actor, "parts:read");
  await assertPart(actor.workspace.id, partId);

  const [prices, checks] = await Promise.all([
    prisma.partSupplierPrice.findMany({
      where: { workspaceId: actor.workspace.id, partId },
      orderBy: { supplier: { name: "asc" } },
      select: priceSelect
    }),
    prisma.partSupplierPriceCheck.findMany({
      where: { partId },
      select: { provider: true, checkedAt: true }
    })
  ]);
  const checkedAt = (provider: "DIGIKEY" | "TME") =>
    checks.find((check) => check.provider === provider)?.checkedAt.toISOString() ?? null;

  return {
    partId,
    prices: prices.map(toEntry),
    digikeyCheckedAt: checkedAt("DIGIKEY"),
    tmeCheckedAt: checkedAt("TME")
  };
}

/**
 * Sets a part's price at one supplier by hand, replacing that supplier's entry; no breaks removes
 * it. Breaks need distinct quantities above 0 and prices of 0 or more, kept with 4 decimals
 * (`invalid-price-break`); the currency is a 3-letter code (`invalid-currency`); the supplier is an
 * organization of the workspace (`organization-not-found`).
 */
export async function setPartSupplierPrice(
  actor: WorkspaceActor,
  input: {
    partId: string;
    supplierId: string;
    currency: string;
    supplierSku?: string | null;
    breaks: PriceBreak[];
  },
  now = new Date()
): Promise<PartSupplierPrices> {
  requireActorPermission(actor, "parts:write");

  const workspaceId = actor.workspace.id;
  await assertPart(workspaceId, input.partId);

  const supplier = await prisma.organization.findFirst({
    where: { id: input.supplierId, workspaceId },
    select: { id: true }
  });

  if (!supplier) {
    throw new Error("organization-not-found");
  }

  if (input.breaks.length === 0) {
    await prisma.partSupplierPrice.deleteMany({
      where: { workspaceId, partId: input.partId, supplierId: supplier.id }
    });
  } else {
    const currency = input.currency.trim().toUpperCase();

    if (!/^[A-Z]{3}$/.test(currency)) {
      throw new Error("invalid-currency");
    }

    await writePrice({
      workspaceId,
      partId: input.partId,
      supplierId: supplier.id,
      source: "MANUAL",
      prices: {
        currency,
        supplierSku: input.supplierSku?.trim() || null,
        breaks: parseBreaks(input.breaks)
      },
      recordedAt: now
    });
  }

  return getPartSupplierPrices(actor, input.partId);
}

/**
 * Saves the prices a DigiKey or TME lookup answered (#421) for the workspace's parts among the
 * answer's products: a product is a part when its catalog number matches (ignoring case) and, if
 * more than one part has that number, its manufacturer's name too. `onlyPartId` limits it to one
 * part. Each saved part counts as asked for the next 24 hours. Never throws: a lookup's answer
 * stands whether or not its prices could be saved.
 */
export async function savePricesFromLookup(input: {
  workspaceId: string;
  provider: "DIGIKEY" | "TME";
  items: Array<{ manufacturerName: string; catalogNumber: string; prices?: SupplierItemPrices | null }>;
  onlyPartId?: string;
  now?: Date;
}): Promise<string[]> {
  try {
    const priced = input.items.filter((item) => item.prices && item.prices.breaks.length > 0);

    if (priced.length === 0) {
      return [];
    }

    const parts = await prisma.part.findMany({
      where: {
        workspaceId: input.workspaceId,
        ...(input.onlyPartId ? { id: input.onlyPartId } : {}),
        OR: priced.map((item) => ({
          catalogNumber: { equals: item.catalogNumber, mode: "insensitive" as const }
        }))
      },
      select: { id: true, catalogNumber: true, manufacturer: { select: { name: true } } }
    });

    if (parts.length === 0) {
      return [];
    }

    const supplier = await ensureOrganizationWithRole({
      workspaceId: input.workspaceId,
      name: LOOKUP_SUPPLIER_NAMES[input.provider],
      role: "supplier"
    });
    const now = input.now ?? new Date();
    const saved: string[] = [];

    for (const part of parts) {
      const sameNumber = priced.filter(
        (item) => item.catalogNumber.toLowerCase() === part.catalogNumber.toLowerCase()
      );
      const byManufacturer = sameNumber.find(
        (item) =>
          normalizeOrganizationName(item.manufacturerName) ===
          normalizeOrganizationName(part.manufacturer.name)
      );
      const partsWithNumber = parts.filter(
        (other) => other.catalogNumber.toLowerCase() === part.catalogNumber.toLowerCase()
      ).length;
      const match = byManufacturer ?? (partsWithNumber === 1 ? sameNumber[0] : undefined);

      if (!match?.prices) {
        continue;
      }

      await writePrice({
        workspaceId: input.workspaceId,
        partId: part.id,
        supplierId: supplier.id,
        source: input.provider,
        prices: { ...match.prices, breaks: parseBreaks(match.prices.breaks.map(toPlainBreak)) },
        recordedAt: now
      });
      await recordCheck(input.workspaceId, part.id, input.provider, now);
      saved.push(part.id);
    }

    return saved;
  } catch (error) {
    console.error("[supplierPrices] Saving a lookup's prices failed:", error);
    return [];
  }
}

/**
 * Asks DigiKey and TME for a part's prices when the part is opened or its prices are refreshed
 * (#421, #483): each supplier only when the workspace has it set up and the part was not asked of
 * it within 24 hours. DigiKey gets the add-part dialog's keyword search for the part's catalog
 * number; TME gets the dialog's search and then its price request for the TME symbols whose
 * catalog number is the part's. Each check is recorded whether or not a price came back, so a part
 * a supplier does not sell is not asked again for a day. Only a member who may add parts
 * (`parts:write`, which a supplier search needs) makes a supplier be asked; for anyone else it
 * reads the stored list. Returns the price list as it stands afterwards; `asked` says whether any
 * supplier was asked.
 */
export async function refreshPartSupplierPrices(
  actor: WorkspaceActor,
  partId: string,
  now = new Date()
): Promise<PartSupplierPrices & { asked: boolean }> {
  requireActorPermission(actor, "parts:read");

  const workspaceId = actor.workspace.id;
  const part = await assertPart(workspaceId, partId);

  if (!actorHasPermission(actor, "parts:write")) {
    return { ...(await getPartSupplierPrices(actor, partId)), asked: false };
  }

  const [digikey, tme, checks] = await Promise.all([
    getWorkspaceDigiKeyIntegration(workspaceId),
    getWorkspaceTmeIntegration(workspaceId),
    prisma.partSupplierPriceCheck.findMany({
      where: { partId },
      select: { provider: true, checkedAt: true }
    })
  ]);
  const due = (provider: "DIGIKEY" | "TME") => {
    const check = checks.find((row) => row.provider === provider);
    return !check || now.getTime() - check.checkedAt.getTime() >= PRICE_CHECK_INTERVAL_MS;
  };
  const askDigiKey = Boolean(digikey) && due("DIGIKEY");
  const askTme = Boolean(tme) && due("TME");

  // Recorded before asking, so two opens at once do not both ask.
  if (askDigiKey) await recordCheck(workspaceId, partId, "DIGIKEY", now);
  if (askTme) await recordCheck(workspaceId, partId, "TME", now);

  await Promise.all([
    askDigiKey ? askDigiKeyForPrices(workspaceId, part, now) : null,
    askTme ? askTmeForPrices(workspaceId, part, now) : null
  ]);

  return { ...(await getPartSupplierPrices(actor, partId)), asked: askDigiKey || askTme };
}

async function askDigiKeyForPrices(
  workspaceId: string,
  part: { id: string; catalogNumber: string },
  now: Date
) {
  try {
    const result = await searchDigiKeyParts({ workspaceId, query: part.catalogNumber, limit: 10 });

    if (result.ok) {
      await savePricesFromLookup({
        workspaceId,
        provider: "DIGIKEY",
        items: result.page.items,
        onlyPartId: part.id,
        now
      });
    }
  } catch (error) {
    console.error("[supplierPrices] Asking DigiKey for a part's prices failed:", error);
  }
}

async function askTmeForPrices(
  workspaceId: string,
  part: { id: string; catalogNumber: string },
  now: Date
) {
  try {
    const result = await searchTmeParts({ workspaceId, query: part.catalogNumber, limit: 10 });

    if (!result.ok) {
      return;
    }

    const candidates = result.page.items.filter(
      (item) => item.catalogNumber.toLowerCase() === part.catalogNumber.toLowerCase()
    );

    if (candidates.length === 0) {
      return;
    }

    const prices = await fetchTmeProductPrices({
      workspaceId,
      symbols: candidates.map((item) => item.catalogNumber)
    });

    await savePricesFromLookup({
      workspaceId,
      provider: "TME",
      items: candidates.map((item) => ({ ...item, prices: prices.get(item.catalogNumber) ?? null })),
      onlyPartId: part.id,
      now
    });
  } catch (error) {
    console.error("[supplierPrices] Asking TME for a part's prices failed:", error);
  }
}

/** The break that prices `quantity`: the largest from-quantity not above it, else the smallest. */
export function selectPriceBreak<T extends { minQuantity: Prisma.Decimal }>(
  breaks: readonly T[],
  quantity: Prisma.Decimal
): T | null {
  const sorted = [...breaks].sort((a, b) => a.minQuantity.comparedTo(b.minQuantity));
  const applicable = sorted.filter((row) => row.minQuantity.lessThanOrEqualTo(quantity));

  return applicable.at(-1) ?? sorted[0] ?? null;
}

async function assertPart(workspaceId: string, partId: string) {
  const part = await prisma.part.findFirst({
    where: { id: partId, workspaceId },
    select: { id: true, catalogNumber: true }
  });

  if (!part) {
    throw new Error("part-not-found");
  }

  return part;
}

/**
 * Price breaks as stored: the minimum quantity and the unit price are plain decimals (#496), read by
 * the rule every number the application takes follows (`parseDecimalInput`, #456); anything else,
 * an oversized number included, is `invalid-price-break`, as is a minimum quantity that is not above
 * zero once rounded to what is stored, or a negative price.
 */
function parseBreaks(breaks: readonly PriceBreak[]) {
  const parsed = breaks.map((row) => {
    const minQuantity = parseDecimalInput(String(row.minQuantity), "invalid-price-break");
    const unitPrice = parseDecimalInput(String(row.unitPrice), "invalid-price-break", 4);

    if (minQuantity.lessThanOrEqualTo(0) || unitPrice.isNegative()) {
      throw new Error("invalid-price-break");
    }

    return { minQuantity, unitPrice };
  });

  if (new Set(parsed.map((row) => row.minQuantity.toString())).size !== parsed.length) {
    throw new Error("invalid-price-break");
  }

  return parsed.map((row) => ({ minQuantity: row.minQuantity.toString(), unitPrice: row.unitPrice.toString() }));
}

/**
 * A supplier's answer carries numbers, which JavaScript may write in exponent notation (`1e-7`);
 * they are written plainly before being read as a price break (#496), so such a price is kept.
 */
function toPlainBreak(row: PriceBreak): PriceBreak {
  return { minQuantity: toPlainNumber(row.minQuantity), unitPrice: toPlainNumber(row.unitPrice) };
}

function toPlainNumber(raw: string) {
  try {
    const value = new Prisma.Decimal(String(raw).trim());
    return value.isFinite() ? value.toFixed() : raw;
  } catch {
    return raw;
  }
}

async function writePrice(input: {
  workspaceId: string;
  partId: string;
  supplierId: string;
  source: "MANUAL" | "DIGIKEY" | "TME";
  prices: SupplierItemPrices;
  recordedAt: Date;
}) {
  const breaks = input.prices.breaks.map((row) => ({
    minQuantity: new Prisma.Decimal(row.minQuantity),
    unitPrice: new Prisma.Decimal(row.unitPrice).toDecimalPlaces(4)
  }));

  await prisma.$transaction(async (tx) => {
    const price = await tx.partSupplierPrice.upsert({
      where: { partId_supplierId: { partId: input.partId, supplierId: input.supplierId } },
      create: {
        workspaceId: input.workspaceId,
        partId: input.partId,
        supplierId: input.supplierId,
        source: input.source,
        currency: input.prices.currency,
        supplierSku: input.prices.supplierSku,
        recordedAt: input.recordedAt
      },
      update: {
        source: input.source,
        currency: input.prices.currency,
        supplierSku: input.prices.supplierSku,
        recordedAt: input.recordedAt
      },
      select: { id: true }
    });

    await tx.partSupplierPriceBreak.deleteMany({ where: { priceId: price.id } });
    await tx.partSupplierPriceBreak.createMany({
      data: breaks.map((row) => ({ priceId: price.id, ...row }))
    });
  });
}

async function recordCheck(
  workspaceId: string,
  partId: string,
  provider: "DIGIKEY" | "TME",
  checkedAt: Date
) {
  await prisma.partSupplierPriceCheck.upsert({
    where: { partId_provider: { partId, provider } },
    create: { workspaceId, partId, provider, checkedAt },
    update: { checkedAt }
  });
}
