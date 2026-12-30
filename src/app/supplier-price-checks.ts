import type { PartSupplierPrices } from "@/server/parts/supplierPrices";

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
