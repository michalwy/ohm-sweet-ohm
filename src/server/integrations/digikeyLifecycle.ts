import type { PartLifecycleStatus } from "@/lib/partLifecycle";

/**
 * A DigiKey product's status as a part's lifecycle status (#630), read from the search answer OSO
 * already receives; pure. Only the texts below say something about the manufacturer's production.
 * Any other text is unknown (`null`), and so is "Discontinued at Digi-Key": it is about DigiKey's
 * own offer (the owner, 2026-12-25, #630).
 */
const LIFECYCLE_BY_PRODUCT_STATUS = new Map<string, PartLifecycleStatus>([
  ["active", "ACTIVE"],
  ["not for new designs", "NRND"],
  ["last time buy", "LAST_TIME_BUY"],
  ["obsolete", "OBSOLETE"]
]);

/** `ProductStatus` is `{ Id, Status }` in the API's version 4 and a plain text in older answers. */
export function readDigiKeyLifecycleStatus(product: Record<string, unknown>): PartLifecycleStatus | null {
  const field = product.ProductStatus;
  const text = typeof field === "object" && field !== null ? (field as Record<string, unknown>).Status : field;

  return typeof text === "string"
    ? (LIFECYCLE_BY_PRODUCT_STATUS.get(text.trim().replace(/\s+/g, " ").toLowerCase()) ?? null)
    : null;
}
