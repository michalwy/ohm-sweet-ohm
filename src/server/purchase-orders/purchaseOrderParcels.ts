import "server-only";

import type { Prisma, PurchaseOrderParcel as PurchaseOrderParcelRow } from "@/generated/prisma/client";
import {
  isSameParcel,
  parcelLink,
  readParcel,
  takesParcels,
  toParcelCarrier,
  type ParcelCarrier,
  type ParcelFields,
  type ParcelInput
} from "@/lib/parcels";
import type { InputIssue } from "@/server/api/operations";
import { createAscendingIds } from "@/server/db/ascendingIds";

/**
 * The parcels of a purchase order (#851). They only say where the order is on its way: writing one touches
 * neither the order's status nor its receipts, items or stock.
 */

export type PurchaseOrderParcel = {
  id: string;
  carrier: ParcelCarrier;
  trackingNumber: string | null;
  /** Where to look at it, worked out from the number, or as pasted for the carrier OTHER. */
  trackingUrl: string | null;
};

/** The order of an order's parcels: as they were added. Those of one save share their time. */
export const PARCEL_ORDER = [{ createdAt: "asc" }, { id: "asc" }] satisfies Prisma.PurchaseOrderParcelOrderByWithRelationInput[];

export const parcelSelect = {
  id: true,
  carrier: true,
  trackingNumber: true,
  trackingUrl: true
} as const satisfies Prisma.PurchaseOrderParcelSelect;

type StoredParcel = Pick<PurchaseOrderParcelRow, keyof typeof parcelSelect>;

export const storedParcelFields = ({ carrier, trackingNumber, trackingUrl }: Omit<StoredParcel, "id">): ParcelFields => ({
  carrier: toParcelCarrier(carrier),
  trackingNumber,
  trackingUrl
});

export function parcelAsRead(row: StoredParcel): PurchaseOrderParcel {
  const fields = storedParcelFields(row);
  return { id: row.id, ...fields, trackingUrl: parcelLink(fields) };
}

export function assertOrderTakesParcels(status: string) {
  if (takesParcels(status)) return;
  throw new Error(status === "CANCELLED" ? "order-cancelled" : "parcels-not-on-draft");
}

/** Parcels that cannot be taken: all of them, each by its place in the call. */
class ParcelsRefusedError extends Error {
  /** Passed on by the API. */
  readonly issues: InputIssue[];

  constructor(refused: Array<{ index: number; field: string; code: string }>) {
    super(refused[0]!.code);
    this.issues = refused.map(({ index, field, code }) => ({
      path: `parcels.${index}.${field}`,
      code,
      message: `Parcel ${index + 1}: ${code.replaceAll("-", " ")}.`
    }));
  }
}

/**
 * Makes these the order's parcels, for the API: one that is there already stays as it is, one that is not
 * sent is removed. Call it under the order's lock, with its status read under it.
 */
export async function replaceParcels(
  tx: Prisma.TransactionClient,
  { workspaceId, orderId, status }: { workspaceId: string; orderId: string; status: string },
  sent: ParcelInput[]
) {
  const read = sent.map(readParcel);
  const refused = read.flatMap((one, index) => (one.ok ? [] : [{ index, field: one.field, code: one.code }]));
  if (refused.length > 0) throw new ParcelsRefusedError(refused);

  const left = await tx.purchaseOrderParcel.findMany({
    where: { purchaseOrderId: orderId },
    orderBy: PARCEL_ORDER,
    select: parcelSelect
  });
  const added = read.flatMap((one) => {
    if (!one.ok) return [];
    const same = left.findIndex((row) => isSameParcel(storedParcelFields(row), one.parcel));
    if (same === -1) return [one.parcel];
    left.splice(same, 1);
    return [];
  });
  if (added.length + left.length === 0) return;

  assertOrderTakesParcels(status);
  if (left.length > 0) await tx.purchaseOrderParcel.deleteMany({ where: { id: { in: left.map(({ id }) => id) } } });
  await addParcels(tx, { workspaceId, orderId }, added);
}

export async function addParcels(
  tx: Prisma.TransactionClient,
  { workspaceId, orderId }: { workspaceId: string; orderId: string },
  parcels: ParcelFields[]
) {
  if (parcels.length === 0) return;
  const ids = createAscendingIds(parcels.length);
  await tx.purchaseOrderParcel.createMany({
    data: parcels.map((parcel, index) => ({ ...parcel, id: ids[index]!, workspaceId, purchaseOrderId: orderId }))
  });
}
