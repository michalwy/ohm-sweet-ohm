import "server-only";

import { Prisma } from "@/generated/prisma/client";
import {
  actorHasPermission,
  requireActorPermission,
  type WorkspaceActor
} from "@/server/access-control/actor";
import { workspaceDb } from "@/server/db/prisma";
import { parseDecimalInput } from "@/server/numbers";
import { getWorkspaceDigiKeyIntegration, searchDigiKeyParts } from "@/server/integrations/digikey";
import { normalizeSourceManufacturerKey } from "@/server/integrations/matchingKeys";
import {
  fetchTmeProductPrices,
  getWorkspaceTmeIntegration,
  searchTmeParts
} from "@/server/integrations/tme";
import { fillLifecycleStatusFromDigiKey } from "@/server/parts/digikeyLifecycleFill";
import { getSupplierProductFinder } from "@/server/parts/supplierProductMatch";
import type { SupplierItemPrices, SupplierPartSearchItem } from "@/server/integrations/types";
import {
  ensureOrganizationWithRole,
  normalizeOrganizationName
} from "@/server/organizations/organizations";
import { reportError } from "@/server/telemetry/telemetry";

/**
 * The supplier price list of a part (#421, the owner's decision Q18): per supplier, quantity breaks
 * in one currency with the date they were recorded. Typed in by hand, or saved from what DigiKey
 * or TME answers, replacing that supplier's earlier entry.
 *
 * DigiKey and TME are asked for prices only under the owner's rules of 2026-12-16 (recorded on
 * #421, extended to TME on 2026-12-17 in #483) and 2026-12-31 (#871): prices are read from the
 * answers OSO already receives; an extra request is sent only when a part is opened or the user asks
 * to refresh its prices, never in bulk; opening a part does not ask a supplier it was asked of within
 * 24 hours, and a refresh does not within one minute (`PartSupplierPriceCheck`, per supplier). For DigiKey the extra request is the same keyword search the add-part dialog
 * sends, whose answer carries prices. TME's search answer has none, so for TME it is TME's price
 * request (`/products/data`) for the TME symbol the part was last priced by, else the dialog's
 * search followed by the price request for the symbols that match the part (#541).
 */

/** Opening a part asks a supplier again only this long after it was last asked for that part. */
export const PRICE_CHECK_INTERVAL_MS = 24 * 60 * 60 * 1000;

/**
 * A manual refresh asks again only this long after the last ask (the owner, 2026-12-31, #871): a
 * double click or a looping assistant does not send requests in series.
 */
export const PRICE_REFRESH_INTERVAL_MS = 60 * 1000;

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

type LookupProvider = keyof typeof LOOKUP_SUPPLIER_NAMES;

export type AskedPartSupplierPrices = PartSupplierPrices & {
  /** Whether any supplier was asked now. */
  asked: boolean;
  /** The suppliers that were not asked because they had been asked for this part too recently. */
  notAskedAgain: LookupProvider[];
  /** Whether DigiKey's answer filled in the part's empty lifecycle status (#630). */
  lifecycleStatusFilled: boolean;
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
    workspaceDb(actor.workspace.id).partSupplierPrice.findMany({
      where: { workspaceId: actor.workspace.id, partId },
      orderBy: { supplier: { name: "asc" } },
      select: priceSelect
    }),
    workspaceDb(actor.workspace.id).partSupplierPriceCheck.findMany({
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

  const supplier = await workspaceDb(workspaceId).organization.findFirst({
    where: { id: input.supplierId, workspaceId },
    select: { id: true }
  });

  if (!supplier) {
    throw new Error("organization-not-found");
  }

  if (input.breaks.length === 0) {
    await workspaceDb(workspaceId).partSupplierPrice.deleteMany({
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
 * answer's products: a product is a part when it has the part's catalog number and its manufacturer
 * (`getSupplierProductFinder`); a number that only other manufacturers' products have saves nothing
 * (the owner, 2026-12-25, #708). `onlyPartId` limits it to one part. Each saved part counts as asked
 * now. Never throws: a lookup's answer stands whether or not its prices could be
 * saved.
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

    const parts = await workspaceDb(input.workspaceId).part.findMany({
      where: {
        workspaceId: input.workspaceId,
        ...(input.onlyPartId ? { id: input.onlyPartId } : {}),
        OR: priced.map((item) => ({
          catalogNumber: { equals: item.catalogNumber, mode: "insensitive" as const }
        }))
      },
      select: { id: true, catalogNumber: true, manufacturerId: true, manufacturer: { select: { name: true } } }
    });

    if (parts.length === 0) {
      return [];
    }

    const findProduct = await getSupplierProductFinder(
      input.workspaceId,
      input.provider === "DIGIKEY" ? "digikey" : "tme",
      parts
    );
    const matches = parts.flatMap((part) => {
      const prices = findProduct(part, priced)?.prices;
      return prices ? [{ partId: part.id, prices }] : [];
    });

    if (matches.length === 0) {
      return [];
    }

    const supplier = await ensureOrganizationWithRole({
      workspaceId: input.workspaceId,
      name: LOOKUP_SUPPLIER_NAMES[input.provider],
      role: "supplier"
    });
    const now = input.now ?? new Date();
    const saved: string[] = [];

    for (const { partId, prices } of matches) {
      await savePartPrices(input.workspaceId, partId, input.provider, prices, now, supplier.id);
      saved.push(partId);
    }

    return saved;
  } catch (error) {
    console.error("[supplierPrices] Saving a lookup's prices failed:", error);
    reportError(error);
    return [];
  }
}

/**
 * The price list of a part that is being opened (#421, #483): each supplier is asked unless it was
 * asked for this part within 24 hours.
 */
export function getPartSupplierPricesOnOpen(
  actor: WorkspaceActor,
  partId: string,
  now = new Date()
): Promise<AskedPartSupplierPrices> {
  return askSuppliersForPrices(actor, partId, PRICE_CHECK_INTERVAL_MS, now);
}

/**
 * A refresh of a part's prices that somebody asked for: "Refresh prices", REST or MCP. Each supplier
 * is asked unless it was asked for this part within the last minute (#871); `notAskedAgain` names the
 * ones left out, so the caller can say that their prices are not from now.
 */
export function refreshPartSupplierPrices(
  actor: WorkspaceActor,
  partId: string,
  now = new Date()
): Promise<AskedPartSupplierPrices> {
  return askSuppliersForPrices(actor, partId, PRICE_REFRESH_INTERVAL_MS, now);
}

/**
 * Asks DigiKey and TME for one part's prices: each supplier only when the workspace has it set up and
 * it was not asked for the part within `intervalMs`. DigiKey gets the add-part dialog's keyword search
 * for the part's catalog number; TME gets its price request for the symbol the part was last priced
 * by, else the dialog's search and then the price request for the TME symbols that are the part
 * (`askTmeForPrices`, #541). Each check is recorded whether or not a price came back, so a part a
 * supplier does not sell is not asked again on every opening. Only a member who may add parts
 * (`parts:write`, which a supplier search needs) makes a supplier be asked; for anyone else it reads
 * the stored list. Returns the price list as it stands afterwards.
 */
async function askSuppliersForPrices(
  actor: WorkspaceActor,
  partId: string,
  intervalMs: number,
  now: Date
): Promise<AskedPartSupplierPrices> {
  requireActorPermission(actor, "parts:read");

  const workspaceId = actor.workspace.id;
  const part = await assertPart(workspaceId, partId);

  if (!actorHasPermission(actor, "parts:write")) {
    return {
      ...(await getPartSupplierPrices(actor, partId)),
      asked: false,
      notAskedAgain: [],
      lifecycleStatusFilled: false
    };
  }

  const [digikey, tme] = await Promise.all([
    getWorkspaceDigiKeyIntegration(workspaceId),
    getWorkspaceTmeIntegration(workspaceId)
  ]);
  const [askDigiKey, askTme] = await Promise.all([
    Boolean(digikey) && claimCheck(workspaceId, partId, "DIGIKEY", intervalMs, now),
    Boolean(tme) && claimCheck(workspaceId, partId, "TME", intervalMs, now)
  ]);
  const notAskedAgain: LookupProvider[] = [];
  if (digikey && !askDigiKey) notAskedAgain.push("DIGIKEY");
  if (tme && !askTme) notAskedAgain.push("TME");

  const [lifecycleStatusFilled] = await Promise.all([
    askDigiKey ? askDigiKeyForPrices(actor, part, now) : false,
    askTme ? askTmeForPrices(workspaceId, part, now) : null
  ]);

  return {
    ...(await getPartSupplierPrices(actor, partId)),
    asked: askDigiKey || askTme,
    notAskedAgain,
    lifecycleStatusFilled
  };
}

/**
 * Whether the supplier may be asked for the part now, recorded as asked in the same step and before
 * asking: of two asks at the same moment the database lets one through.
 */
async function claimCheck(
  workspaceId: string,
  partId: string,
  provider: LookupProvider,
  intervalMs: number,
  now: Date
): Promise<boolean> {
  const checks = workspaceDb(workspaceId).partSupplierPriceCheck;
  const first = await checks.createMany({
    data: [{ workspaceId, partId, provider, checkedAt: now }],
    skipDuplicates: true
  });

  if (first.count > 0) {
    return true;
  }

  const again = await checks.updateMany({
    where: { workspaceId, partId, provider, checkedAt: { lte: new Date(now.getTime() - intervalMs) } },
    data: { checkedAt: now }
  });

  return again.count > 0;
}

/** Saves what DigiKey answers for one part; whether that filled in its empty lifecycle status. */
async function askDigiKeyForPrices(
  actor: WorkspaceActor,
  part: PartForPrices,
  now: Date
): Promise<boolean> {
  const workspaceId = actor.workspace.id;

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

      const filled = await fillLifecycleStatusFromDigiKey(actor, {
        items: result.page.items,
        onlyPartId: part.id
      });
      return filled.length > 0;
    }
  } catch (error) {
    console.error("[supplierPrices] Asking DigiKey for a part's prices failed:", error);
    reportError(error);
  }

  return false;
}

/**
 * TME's prices for one part (#483, #541; the owner approved the symbols sent on 2026-12-17). A part
 * is named by the manufacturer's part number (#534) or, if older, by TME's symbol, so:
 *
 * 1. The TME symbol the part was last priced by (its TME entry's supplier SKU) is asked first, with
 *    no search; when TME prices it, that is the answer.
 * 2. Otherwise the dialog's search for the part's catalog number, and one price request for the
 *    results that are the part (`tmeSymbolsForPart`); the first of them TME prices is saved.
 */
async function askTmeForPrices(
  workspaceId: string,
  part: PartForPrices,
  now: Date
) {
  try {
    const stored = await workspaceDb(workspaceId).partSupplierPrice.findFirst({
      where: { workspaceId, partId: part.id, source: "TME", supplierSku: { not: null } },
      select: { supplierSku: true }
    });
    const storedSymbol = stored?.supplierSku?.trim() || null;

    if (storedSymbol) {
      const prices = await fetchTmeProductPrices({ workspaceId, symbols: [storedSymbol] });
      const found = prices.get(storedSymbol);

      if (found) {
        await savePartPrices(workspaceId, part.id, "TME", found, now);
      }

      // Priced, but not said to be net or gross (null, #875): the earlier entry stays, and asking
      // further would not help.
      if (found !== undefined) {
        return;
      }
    }

    const result = await searchTmeParts({ workspaceId, query: part.catalogNumber, limit: 10 });

    if (!result.ok) {
      return;
    }

    const mappedManufacturerKeys = await workspaceDb(workspaceId).supplierManufacturerMappingStat.findMany({
      where: { workspaceId, provider: "tme", targetManufacturerId: part.manufacturerId },
      select: { sourceManufacturerKey: true }
    });
    const symbols = tmeSymbolsForPart(result.page.items, {
      catalogNumber: part.catalogNumber,
      manufacturerName: part.manufacturerName,
      mappedManufacturerKeys: mappedManufacturerKeys.map((row) => row.sourceManufacturerKey)
    }).filter((symbol) => symbol.toLowerCase() !== storedSymbol?.toLowerCase());

    if (symbols.length === 0) {
      return;
    }

    const prices = await fetchTmeProductPrices({ workspaceId, symbols });
    const found = symbols.map((symbol) => prices.get(symbol)).find(Boolean);

    if (found) {
      await savePartPrices(workspaceId, part.id, "TME", found, now);
    }
  } catch (error) {
    console.error("[supplierPrices] Asking TME for a part's prices failed:", error);
    reportError(error);
  }
}

/**
 * The TME symbols among search results that are the part, most likely first (#541). A result is the
 * part when its symbol is the part's catalog number (a part named by TME's symbol), or when its
 * manufacturer's part number is (a part named by its MPN; the search was for that number, so a
 * result for which TME lists several carries it, #626). A result made by the part's manufacturer —
 * the same name, or a TME manufacturer the workspace's stored matching maps to it — comes first. A result by symbol is taken whatever its manufacturer, as before #541,
 * since a TME symbol names one product; one by MPN alone only when its manufacturer is the part's,
 * or when every such result is by one manufacturer, since several manufacturers make parts with
 * the same number.
 */
export function tmeSymbolsForPart(
  items: readonly Pick<SupplierPartSearchItem, "catalogNumber" | "manufacturerPartNumber" | "manufacturerName">[],
  part: { catalogNumber: string; manufacturerName: string; mappedManufacturerKeys?: readonly string[] }
): string[] {
  const wanted = part.catalogNumber.trim().toLowerCase();
  const partMaker = normalizeOrganizationName(part.manufacturerName);
  const mapped = new Set(part.mappedManufacturerKeys ?? []);
  const sameMaker = (item: (typeof items)[number]) =>
    normalizeOrganizationName(item.manufacturerName) === partMaker ||
    mapped.has(normalizeSourceManufacturerKey(item.manufacturerName));

  const bySymbol = items.filter((item) => item.catalogNumber.trim().toLowerCase() === wanted);
  const byMpn = items.filter(
    (item) =>
      item.catalogNumber.trim().toLowerCase() !== wanted &&
      item.manufacturerPartNumber?.trim().toLowerCase() === wanted
  );
  const byMpnSameMaker = byMpn.filter(sameMaker);
  const byMpnOneMaker =
    byMpnSameMaker.length === 0 &&
    new Set(byMpn.map((item) => normalizeOrganizationName(item.manufacturerName))).size === 1
      ? byMpn
      : [];

  const ordered = [
    ...bySymbol.filter(sameMaker),
    ...byMpnSameMaker,
    ...bySymbol.filter((item) => !sameMaker(item)),
    ...byMpnOneMaker
  ].map((item) => item.catalogNumber.trim());

  return [...new Set(ordered)];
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

type PartForPrices = {
  id: string;
  catalogNumber: string;
  manufacturerId: string;
  manufacturerName: string;
};

async function assertPart(workspaceId: string, partId: string): Promise<PartForPrices> {
  const part = await workspaceDb(workspaceId).part.findFirst({
    where: { id: partId, workspaceId },
    select: { id: true, catalogNumber: true, manufacturerId: true, manufacturer: { select: { name: true } } }
  });

  if (!part) {
    throw new Error("part-not-found");
  }

  return {
    id: part.id,
    catalogNumber: part.catalogNumber,
    manufacturerId: part.manufacturerId,
    manufacturerName: part.manufacturer.name
  };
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

  await workspaceDb(input.workspaceId).$transaction(async (tx) => {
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

/**
 * Saves what DigiKey or TME answered as the part's entry at that supplier (the organization named
 * after it, created on first use) and counts the part as asked.
 */
async function savePartPrices(
  workspaceId: string,
  partId: string,
  provider: "DIGIKEY" | "TME",
  prices: SupplierItemPrices,
  now: Date,
  supplierId?: string
) {
  const supplier =
    supplierId ??
    (
      await ensureOrganizationWithRole({
        workspaceId,
        name: LOOKUP_SUPPLIER_NAMES[provider],
        role: "supplier"
      })
    ).id;

  await writePrice({
    workspaceId,
    partId,
    supplierId: supplier,
    source: provider,
    prices: { ...prices, breaks: parseBreaks(prices.breaks.map(toPlainBreak)) },
    recordedAt: now
  });
  await recordCheck(workspaceId, partId, provider, now);
}

async function recordCheck(
  workspaceId: string,
  partId: string,
  provider: "DIGIKEY" | "TME",
  checkedAt: Date
) {
  await workspaceDb(workspaceId).partSupplierPriceCheck.upsert({
    where: { partId_provider: { partId, provider } },
    create: { workspaceId, partId, provider, checkedAt },
    update: { checkedAt }
  });
}
