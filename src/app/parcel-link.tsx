import type { PurchaseOrderParcel } from "@/server/purchase-orders/purchaseOrderParcels";

/**
 * A parcel's number as a link to where it is tracked (#851). The page opens beside the app and is not told
 * where the click came from. In a list, a click on it does not open the row.
 */
export function ParcelLink({
  parcel: { trackingNumber, trackingUrl },
  noNumberLabel
}: {
  parcel: Pick<PurchaseOrderParcel, "trackingNumber" | "trackingUrl">;
  /** What a link without a number is called. */
  noNumberLabel: string;
}) {
  const text = trackingNumber ?? noNumberLabel;
  if (!trackingUrl) return <span className="break-all">{text}</span>;
  return (
    <a
      className="break-all text-[var(--color-accent)] underline-offset-2 hover:underline"
      href={trackingUrl}
      rel="noopener noreferrer"
      target="_blank"
      title={trackingUrl}
      onClick={(event) => event.stopPropagation()}
      onKeyDown={(event) => event.stopPropagation()}
    >
      {text}
    </a>
  );
}
