import type { AskedPartSupplierPrices, PartSupplierPrices } from "@/server/parts/supplierPrices";

/**
 * Which "checked" lines the supplier price list shows below its table (#810). A price saved from a
 * supplier's answer carries the time of that ask in the table's "Recorded" column, so the line is
 * left out then. It stays when it says more: the supplier was asked later without answering a price,
 * no price in the list is from its answer, or that price was since replaced by one typed in.
 */
export function supplierChecksToShow({
  prices,
  digikeyCheckedAt,
  tmeCheckedAt
}: Pick<PartSupplierPrices, "prices" | "digikeyCheckedAt" | "tmeCheckedAt">) {
  const unsaid = (provider: "DIGIKEY" | "TME", checkedAt: string | null) =>
    checkedAt !== null &&
    !prices.some((entry) => entry.source === provider && entry.recordedAt >= checkedAt)
      ? checkedAt
      : null;

  return {
    digikeyCheckedAt: unsaid("DIGIKEY", digikeyCheckedAt),
    tmeCheckedAt: unsaid("TME", tmeCheckedAt)
  };
}

const SUPPLIER_NAMES = { DIGIKEY: "DigiKey", TME: "TME" } as const;

/**
 * What "Refresh prices" says about suppliers it did not ask because they had been asked for the part
 * within the last minute (#871), so that their stored prices are not taken for fresh ones; null when
 * there are none.
 */
export function notAskedAgainMessage(suppliers: AskedPartSupplierPrices["notAskedAgain"]) {
  if (suppliers.length === 0) return null;

  const names = suppliers.map((supplier) => SUPPLIER_NAMES[supplier]).join(" and ");
  const verb = suppliers.length === 1 ? "was" : "were";

  return `${names} ${verb} asked for this part less than a minute ago and ${verb} not asked again. Try again in a minute.`;
}
