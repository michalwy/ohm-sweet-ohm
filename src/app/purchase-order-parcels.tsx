"use client";

import { useEffect, useId, useRef, useState, type KeyboardEvent } from "react";

import { DetailMessage } from "@/app/detail-panel";
import { DetailTableBar, tableBarButtonClassName } from "@/app/detail-tab-content";
import { DeleteConfirmationDialog } from "@/app/dialog-shell";
import { ParcelLink } from "@/app/parcel-link";
import { RemoveLineButton } from "@/app/remove-line-button";
import { PARCEL_CARRIERS, parcelCarrierName, takesParcels, type ParcelField } from "@/lib/parcels";
import { parcelTexts, seenParcel, type ParcelTexts } from "@/lib/purchaseOrderForm";
import type { PurchaseOrderDetail } from "@/server/purchase-orders/purchaseOrderMutations";
import type { PurchaseOrderParcel } from "@/server/purchase-orders/purchaseOrderParcels";
import type { SavePurchaseOrderInput } from "@/server/purchase-orders/purchaseOrderSave";

export type PurchaseOrderParcelsCopy = {
  title: string;
  carrier: string;
  trackingNumber: string;
  trackingLink: string;
  trackingLinkPlaceholder: string;
  /** The text of a link that has no number. */
  trackingPage: string;
  none: string;
  notOnDraft: string;
  add: string;
  edit: string;
  remove: string;
  removeBody: string;
  save: string;
  saving: string;
  cancel: string;
  confirmRemove: string;
  /** Said in place of a parcel that somebody else removed while it was edited. */
  gone: string;
};

export type ParcelRefusal = { fields: string[]; reason: string };

/** Saves parcels of an order and answers why they were not taken, or null. */
export type SaveParcels = (
  orderId: string,
  parcels: NonNullable<SavePurchaseOrderInput["parcels"]>
) => Promise<ParcelRefusal | null>;

/**
 * The parcels of an order in its preview (#851): each with its link, and changed where it stands. A number is
 * one of its carrier, so the row is edited and saved whole. Give it a `key` with the order's id.
 */
export function PurchaseOrderParcels({
  canWrite,
  closeLabel,
  copy,
  order,
  onSave
}: {
  canWrite: boolean;
  closeLabel: string;
  copy: PurchaseOrderParcelsCopy;
  order: Pick<PurchaseOrderDetail, "id" | "status" | "parcels">;
  onSave: SaveParcels;
}) {
  /** The parcel being edited, by its id; "new" for one being added. */
  const [editing, setEditing] = useState<string | null>(null);
  const [pendingRemove, setPendingRemove] = useState<PurchaseOrderParcel | null>(null);
  const [isRemoving, setIsRemoving] = useState(false);
  const [removeRefusal, setRemoveRefusal] = useState<string | null>(null);
  const addButton = useRef<HTMLButtonElement>(null);
  const { parcels } = order;
  const canChange = canWrite && takesParcels(order.status);

  // A refused save reads the order again, and with it the row and its reason may be gone.
  const isEditedGone = editing !== null && editing !== "new" && !parcels.some(({ id }) => id === editing);
  const notice = removeRefusal ?? (isEditedGone ? copy.gone : null);

  function stopEditing() {
    setEditing(null);
    addButton.current?.focus();
  }

  async function remove(parcel: PurchaseOrderParcel) {
    setIsRemoving(true);
    const refusal = await onSave(order.id, { removed: [{ id: parcel.id, seen: seenParcel(parcel) }] });
    setIsRemoving(false);
    setPendingRemove(null);
    setRemoveRefusal(refusal?.reason ?? null);
  }

  return (
    <>
      <DetailTableBar
        flush
        actions={
          canChange ? (
            <button
              ref={addButton}
              className={tableBarButtonClassName}
              type="button"
              onClick={() => {
                setRemoveRefusal(null);
                setEditing("new");
              }}
            >
              {copy.add}
            </button>
          ) : null
        }
      />
      {notice ? (
        <p className="px-4 py-2 text-sm font-medium text-[var(--color-error)]" role="alert">
          {notice}
        </p>
      ) : null}
      {parcels.length === 0 && editing !== "new" ? (
        <div className="p-4">
          <DetailMessage>{order.status === "DRAFT" ? copy.notOnDraft : copy.none}</DetailMessage>
        </div>
      ) : (
        <table className="w-full text-left text-sm [&_td:first-child]:pl-4 [&_td:last-child]:pr-4 [&_th:first-child]:pl-4 [&_th:last-child]:pr-4">
          <thead className="sticky top-0 z-10 bg-[var(--color-bg-subtle)] text-[var(--color-text-secondary)]">
            <tr>
              <th className="w-64 px-3 py-2 font-semibold">{copy.carrier}</th>
              <th className="px-3 py-2 font-semibold">{copy.trackingNumber}</th>
              {canChange ? <th className="w-48 px-3 py-2" /> : null}
            </tr>
          </thead>
          <tbody>
            {parcels.map((parcel) =>
              editing === parcel.id && canChange ? (
                <ParcelEditRow
                  key={parcel.id}
                  copy={copy}
                  start={parcelTexts(parcel)}
                  onCancel={stopEditing}
                  onSave={(set) => onSave(order.id, { changed: [{ id: parcel.id, seen: seenParcel(parcel), set }] })}
                  onSaved={stopEditing}
                />
              ) : (
                <tr key={parcel.id} className="border-t border-[var(--color-border)] first:border-t-0">
                  <td className="px-3 py-2 text-[var(--color-text-primary)]">{parcelCarrierName(parcel.carrier)}</td>
                  <td className="px-3 py-2">
                    <ParcelLink noNumberLabel={copy.trackingPage} parcel={parcel} />
                  </td>
                  {canChange ? (
                    <td className="whitespace-nowrap px-3 py-2 text-right">
                      <span className="inline-flex items-center gap-2">
                        <button
                          aria-label={`${copy.edit}: ${parcelName(parcel)}`}
                          className={rowButtonClassName}
                          type="button"
                          onClick={() => {
                            setRemoveRefusal(null);
                            setEditing(parcel.id);
                          }}
                        >
                          {copy.edit}
                        </button>
                        <RemoveLineButton label={copy.remove} onClick={() => setPendingRemove(parcel)} />
                      </span>
                    </td>
                  ) : null}
                </tr>
              )
            )}
            {editing === "new" && canChange ? (
              <ParcelEditRow
                copy={copy}
                start={{ carrier: parcels.at(-1)?.carrier ?? PARCEL_CARRIERS[0], trackingNumber: "", trackingUrl: "" }}
                onCancel={stopEditing}
                onSave={(set) => onSave(order.id, { added: [set] })}
                onSaved={stopEditing}
              />
            ) : null}
          </tbody>
        </table>
      )}
      {canChange ? (
        <DeleteConfirmationDialog
          body={copy.removeBody}
          cancelLabel={copy.cancel}
          closeLabel={closeLabel}
          confirmLabel={copy.confirmRemove}
          deleteLabel={copy.remove}
          isPending={isRemoving}
          itemName={pendingRemove ? parcelName(pendingRemove) : ""}
          open={pendingRemove !== null}
          onCancel={() => setPendingRemove(null)}
          onConfirm={() => {
            if (pendingRemove) void remove(pendingRemove);
          }}
        />
      ) : null}
    </>
  );
}

const rowButtonClassName =
  "min-h-7 whitespace-nowrap rounded border border-[var(--color-border-strong)] bg-[var(--color-bg-elevated)] px-2 py-0.5 text-xs font-medium text-[var(--color-text-secondary)] transition hover:border-[var(--color-border-hover)] hover:bg-[var(--color-bg-hover)] disabled:cursor-not-allowed disabled:opacity-60";

const parcelName = ({ carrier, trackingNumber }: PurchaseOrderParcel) =>
  [parcelCarrierName(carrier), trackingNumber].filter(Boolean).join(" ");

/** One parcel being typed in. Enter saves and Escape leaves it as it was, as in any value of a preview. */
function ParcelEditRow({
  copy,
  start,
  onCancel,
  onSave,
  onSaved
}: {
  copy: PurchaseOrderParcelsCopy;
  start: ParcelTexts;
  onCancel: () => void;
  onSave: (parcel: ParcelTexts) => Promise<ParcelRefusal | null>;
  onSaved: () => void;
}) {
  const [text, setText] = useState(start);
  const [isSaving, setIsSaving] = useState(false);
  const [refusal, setRefusal] = useState<ParcelRefusal | null>(null);
  const numberField = useRef<HTMLInputElement>(null);
  const reasonId = useId();

  useEffect(() => numberField.current?.focus(), []);

  async function save() {
    if (isSaving) return;
    setIsSaving(true);
    const refused = await onSave(text);
    setIsSaving(false);
    setRefusal(refused);
    if (!refused) onSaved();
  }

  function handleKeyDown(event: KeyboardEvent) {
    if (event.nativeEvent.isComposing) return;
    if (event.key === "Escape") {
      // Taken here, so that it does not close the preview as well.
      event.preventDefault();
      onCancel();
    } else if (event.key === "Enter" && event.target instanceof HTMLInputElement) {
      event.preventDefault();
      void save();
    }
  }

  const field = (name: ParcelField, label: string) => {
    const isInvalid = refusal?.fields.includes(name) ?? false;
    return {
      "aria-describedby": isInvalid ? reasonId : undefined,
      "aria-invalid": isInvalid || undefined,
      "aria-label": label,
      className: `min-h-8 w-full min-w-0 rounded border bg-[var(--color-bg-elevated)] px-2 py-1 text-sm text-[var(--color-text-primary)] outline-none transition placeholder:text-[var(--color-text-placeholder)] focus:border-[var(--color-border-hover)] focus:ring-2 focus:ring-[var(--color-ring)] ${
        isInvalid ? "border-[var(--color-error)]" : "border-[var(--color-border-strong)]"
      }`,
      disabled: isSaving,
      value: text[name],
      onChange: ({ target }: { target: { value: string } }) => setText((now) => ({ ...now, [name]: target.value }))
    };
  };

  return (
    <tr className="border-t border-[var(--color-border)] align-top first:border-t-0" onKeyDown={handleKeyDown}>
      <td className="px-3 py-1.5">
        <select {...field("carrier", copy.carrier)}>
          {PARCEL_CARRIERS.map((carrier) => (
            <option key={carrier} value={carrier}>
              {parcelCarrierName(carrier)}
            </option>
          ))}
        </select>
      </td>
      <td className="px-3 py-1.5">
        <div className="flex gap-2">
          <input {...field("trackingNumber", copy.trackingNumber)} ref={numberField} autoComplete="off" placeholder={copy.trackingNumber} />
          {text.carrier === "OTHER" ? (
            <input
              {...field("trackingUrl", copy.trackingLink)}
              autoComplete="off"
              inputMode="url"
              placeholder={copy.trackingLinkPlaceholder}
            />
          ) : null}
        </div>
        {refusal ? (
          <p className="mt-1 text-xs font-medium text-[var(--color-error)]" id={reasonId} role="alert">
            {refusal.reason}
          </p>
        ) : null}
      </td>
      <td className="whitespace-nowrap px-3 py-1.5 text-right">
        <span className="inline-flex items-center gap-2">
          <button className={rowButtonClassName} disabled={isSaving} type="button" onClick={() => void save()}>
            {isSaving ? copy.saving : copy.save}
          </button>
          <button className={rowButtonClassName} disabled={isSaving} type="button" onClick={onCancel}>
            {copy.cancel}
          </button>
        </span>
      </td>
    </tr>
  );
}
