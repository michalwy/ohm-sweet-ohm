"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";

import { closeDialog, DialogActions, DialogBody, DialogShell, LabelWithError, openDialog } from "@/app/dialog-shell";
import { LocationTreeSelect, type LocationTreeSelectCopy } from "@/app/location-tree-select";
import { orderEquipmentCopy } from "@/app/order-equipment-copy";
import { ReceiveEquipmentFields } from "@/app/purchase-order-receive-equipment";
import { buildTree } from "@/app/tree-picker-utils";
import { countPiecesWithoutRecord, readReceivedEquipment, startReceivedEquipment } from "@/lib/orderEquipment";
import type { StorageLocationListItem } from "@/server/inventory/locationMutations";
import { addReceivedToEquipmentForWorkspace } from "@/server/purchase-orders/purchaseOrderActions";
import type { PurchaseOrderDetail, PurchaseOrderItem } from "@/server/purchase-orders/purchaseOrderMutations";

const copy = orderEquipmentCopy.add;

/**
 * Makes equipment records of an item's pieces that were received without one (#896): what becomes of them and
 * where they are. Mount it with the item's id as its key; it opens itself.
 */
export function PurchaseOrderAddEquipmentDialog({
  closeLabel,
  getErrorMessage,
  item,
  locationCopy,
  locations,
  onAdded,
  onClose,
  onRateRequired,
  order,
  workspaceSlug
}: {
  closeLabel: string;
  getErrorMessage: (error: string) => string;
  item: PurchaseOrderItem;
  locationCopy: LocationTreeSelectCopy;
  locations: StorageLocationListItem[];
  onAdded: () => void;
  onClose: () => void;
  /** Asks for a rate that nobody has, then runs `retry`. */
  onRateRequired: (details: { from: string; to: string; date: string }, retry: () => void) => void;
  order: PurchaseOrderDetail;
  workspaceSlug: string;
}) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const queryClient = useQueryClient();
  const pieces = countPiecesWithoutRecord(order, item);
  const [texts, setTexts] = useState(() =>
    startReceivedEquipment(order, { ...item, outstandingQuantity: String(pieces) })
  );
  const [locationId, setLocationId] = useState("");
  const [errors, setErrors] = useState<{ location?: string; submit?: string }>({});
  const locationTree = useMemo(() => buildTree(locations), [locations]);
  const makesRecords = texts.records !== "EXISTING";

  useEffect(() => {
    openDialog(dialogRef.current);
  }, []);

  const addMutation = useMutation({
    mutationFn: addReceivedToEquipmentForWorkspace,
    onSuccess: (result, variables) => {
      if (!result.ok) {
        if (result.error === "exchange-rate-unavailable" && result.errorDetails) {
          onRateRequired(result.errorDetails, () => addMutation.mutate(variables));
          return;
        }
        setErrors({ submit: getErrorMessage(result.error) });
        return;
      }
      void queryClient.invalidateQueries({ queryKey: ["equipment", workspaceSlug] });
      onAdded();
      closeDialog(dialogRef.current);
    }
  });

  function submit() {
    const read = readReceivedEquipment(texts, pieces);
    const missing = {
      ...(read.ok ? {} : { submit: getErrorMessage(read.code) }),
      ...(makesRecords && !locationId ? { location: copy.locationRequired } : {})
    };
    setErrors(missing);
    if (!read.ok || Object.keys(missing).length > 0) return;
    addMutation.mutate({
      workspaceSlug,
      orderId: order.id,
      itemId: item.id,
      equipment: read.equipment,
      locationId: makesRecords ? locationId : null,
      timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone
    });
  }

  return (
    <DialogShell
      ref={dialogRef}
      closeLabel={closeLabel}
      title={`${copy.title}: ${item.description ?? ""}`}
      titleId="add-equipment-dialog-title"
      description={(pieces === 1 ? copy.bodyOne : copy.body).replace("{quantity}", String(pieces))}
      widthClassName="w-[min(40rem,calc(100vw-3rem))]"
      onClose={onClose}
    >
      <form
        className="flex min-h-0 flex-1 flex-col overflow-hidden"
        onSubmit={(event) => {
          event.preventDefault();
          submit();
        }}
      >
        <DialogBody className="grid gap-4">
          <ReceiveEquipmentFields
            goesBackInto={null}
            item={item}
            pieces={pieces}
            texts={texts}
            workspaceSlug={workspaceSlug}
            onChange={setTexts}
          />
          {makesRecords ? (
            <>
              <p className="text-xs text-[var(--color-text-muted)]">{copy.warrantyHint}</p>
              <div className="grid gap-2">
                <LabelWithError error={errors.location}>{copy.location}</LabelWithError>
                <LocationTreeSelect
                  className="w-full"
                  copy={locationCopy}
                  locationTree={locationTree}
                  locations={locations}
                  name="add-equipment-location"
                  selectedId={locationId}
                  onSelectedIdChange={setLocationId}
                />
              </div>
            </>
          ) : null}
        </DialogBody>
        <DialogActions
          actionLabel={copy.submit}
          disabled={addMutation.isPending || pieces === 0}
          error={errors.submit}
        />
      </form>
    </DialogShell>
  );
}
