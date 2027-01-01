"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import {
  closeDialog,
  DialogActions,
  DialogBody,
  DialogShell,
  getFieldInputClassName,
  LabelWithError,
  openDialog
} from "@/app/dialog-shell";
import { orderEquipmentCopy } from "@/app/order-equipment-copy";
import { StockConditionSelect } from "@/app/stock-condition-select";
import type { ReturnableRecord } from "@/lib/orderEquipment";
import { getReturnSources, returnableQuantity } from "@/lib/purchaseOrderReturns";
import { compareStockConditions, type StockCondition } from "@/lib/stockConditions";
import { getPartBalancesForWorkspace } from "@/server/inventory/entryActions";
import type { StorageLocationListItem } from "@/server/inventory/locationMutations";
import { returnItemForWorkspace } from "@/server/purchase-orders/purchaseOrderActions";
import type { PurchaseOrderItem } from "@/server/purchase-orders/purchaseOrderMutations";

export type PurchaseOrderReturnCopy = {
  title: string;
  body: string;
  /** `{quantity}` is filled in. */
  quantity: string;
  location: string;
  chooseLocation: string;
  /** `{location}` and `{quantity}` are filled in. */
  locationOption: string;
  loadingStock: string;
  noStock: string;
  condition: string;
  chooseCondition: string;
  settlement: string;
  money: string;
  moneyHint: string;
  replacement: string;
  replacementHint: string;
  reason: string;
  reasonPlaceholder: string;
  submit: string;
  quantityRequired: string;
  locationRequired: string;
  conditionRequired: string;
  exceedsReceived: string;
  insufficientStock: string;
  stockReserved: string;
  stockLoadError: string;
};

const fieldClassName =
  "min-h-10 rounded-md border border-[var(--color-border-strong)] bg-[var(--color-bg-elevated)] px-3 py-1.5 text-sm text-[var(--color-text-primary)] outline-none transition hover:border-[var(--color-border-hover)] focus:border-[var(--color-border-hover)] focus:ring-2 focus:ring-[var(--color-ring)]";

/** Chosen for pieces that no record has. */
const NO_RECORD = "none";

type Errors = { quantity?: string; record?: string; location?: string; condition?: string; submit?: string };

/**
 * Sends received pieces of one order item back to the supplier (#423, ADR 0050): how many, where
 * they are now, in which condition, and whether the money comes back or a replacement. Mount it with
 * the item's id as its key while an item is chosen; it opens itself.
 */
export function PurchaseOrderReturnDialog({
  closeLabel,
  copy,
  equipment,
  getErrorMessage,
  item,
  locations,
  onClose,
  onReturned,
  orderId,
  workspaceSlug
}: {
  closeLabel: string;
  copy: PurchaseOrderReturnCopy;
  /** The records the item's pieces are in (#895); none for what is no equipment. */
  equipment: ReturnableRecord[];
  /** The page's message for an error that is not about the return itself. */
  getErrorMessage: (error: string) => string;
  item: PurchaseOrderItem;
  locations: StorageLocationListItem[];
  onClose: () => void;
  onReturned: () => void;
  orderId: string;
  workspaceSlug: string;
}) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const queryClient = useQueryClient();
  const [quantity, setQuantity] = useState("");
  const [chosenLocationId, setChosenLocationId] = useState("");
  const [chosenCondition, setChosenCondition] = useState<StockCondition | "">("");
  const [replacement, setReplacement] = useState(false);
  const [reason, setReason] = useState("");
  const [errors, setErrors] = useState<Errors>({});
  const partId = item.partId;
  const [chosenRecordId, setChosenRecordId] = useState("");
  const inRecords = equipment.reduce((sum, record) => sum + record.quantity, 0);
  // Received by a release that made no records, or its record is gone.
  const withoutRecord = item.isEquipment ? Number(returnableQuantity(item)) - inRecords : 0;
  // One record needs no choice; several are asked for, never guessed.
  const recordId = chosenRecordId || (equipment.length === 1 && withoutRecord <= 0 ? equipment[0]!.equipmentId : "");
  const record = equipment.find(({ equipmentId }) => equipmentId === recordId);
  const upTo = record ? String(record.quantity) : recordId === NO_RECORD ? String(withoutRecord) : returnableQuantity(item);

  useEffect(() => {
    openDialog(dialogRef.current);
  }, []);

  const stockQuery = useQuery({
    queryKey: ["part-balances", workspaceSlug, partId, "return-dialog"],
    enabled: partId !== null,
    // The pieces may have moved since the dialog was last open.
    staleTime: 0,
    queryFn: async () => {
      const result = await getPartBalancesForWorkspace({ workspaceSlug, partId: partId! });
      if (!result.ok) throw new Error(result.error);
      return result.data.balances;
    }
  });
  const sources = useMemo(() => getReturnSources(stockQuery.data ?? [], locations), [stockQuery.data, locations]);

  // One place or one condition needs no choice; several are asked for, never guessed (#627).
  const locationId = chosenLocationId || (sources.length === 1 ? sources[0]!.locationId : "");
  const held = new Map(
    (sources.find((source) => source.locationId === locationId)?.conditions ?? []).map((row) => [row.condition, row.quantity])
  );
  const heldConditions = [...held.keys()].sort(compareStockConditions);
  const condition = chosenCondition || (heldConditions.length === 1 ? heldConditions[0]! : "");

  const returnMutation = useMutation({
    mutationFn: returnItemForWorkspace,
    onSuccess: (result) => {
      if (!result.ok) {
        setErrors({ submit: getReturnErrorMessage(result.error) });
        void stockQuery.refetch();
        return;
      }
      void queryClient.invalidateQueries({ queryKey: ["part-balances", workspaceSlug, partId] });
      void queryClient.invalidateQueries({ queryKey: ["part-inventory-history", workspaceSlug, partId] });
      void queryClient.invalidateQueries({ queryKey: ["equipment", workspaceSlug] });
      onReturned();
      closeDialog(dialogRef.current);
    }
  });

  function getReturnErrorMessage(error: string) {
    if (error === "invalid-quantity") return copy.quantityRequired;
    if (error === "return-exceeds-received") return copy.exceedsReceived;
    if (error === "insufficient-stock") return copy.insufficientStock;
    if (error === "stock-reserved-by-build") return copy.stockReserved;
    if (error === "stock-condition-required") return copy.conditionRequired;
    return getErrorMessage(error);
  }

  function submit() {
    const missing: Errors = {
      ...(!(Number(quantity) > 0)
        ? { quantity: copy.quantityRequired }
        : recordId && Number(quantity) > Number(upTo)
          ? { quantity: orderEquipmentCopy.returned.exceedsRecord }
          : {}),
      ...(equipment.length === 0 || recordId ? {} : { record: orderEquipmentCopy.returned.recordRequired }),
      ...(partId === null || locationId ? {} : { location: copy.locationRequired }),
      ...(partId === null || !locationId || condition ? {} : { condition: copy.conditionRequired })
    };
    setErrors(missing);
    if (Object.keys(missing).length > 0) return;
    returnMutation.mutate({
      workspaceSlug,
      orderId,
      itemId: item.id,
      quantity: quantity.trim(),
      locationId: partId === null ? null : locationId,
      condition: partId === null || !condition ? null : condition,
      equipmentId: record?.equipmentId ?? null,
      replacement,
      reason: reason.trim() || null
    });
  }

  return (
    <DialogShell
      ref={dialogRef}
      closeLabel={closeLabel}
      title={`${copy.title}: ${item.partCatalogNumber ?? item.description ?? ""}`}
      titleId="return-dialog-title"
      description={item.isEquipment ? orderEquipmentCopy.returned.body : copy.body}
      widthClassName="w-[min(32rem,calc(100vw-3rem))]"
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
          {equipment.length > 0 ? (
            <div className="grid gap-2">
              <LabelWithError error={errors.record} htmlFor="po-return-record">
                {orderEquipmentCopy.returned.record}
              </LabelWithError>
              <select
                id="po-return-record"
                className={getFieldInputClassName(fieldClassName, Boolean(errors.record))}
                value={recordId}
                onChange={(event) => {
                  const chosen = equipment.find(({ equipmentId }) => equipmentId === event.target.value);
                  setChosenRecordId(event.target.value);
                  if (chosen?.quantity === 1) setQuantity("1");
                }}
              >
                <option value="">{orderEquipmentCopy.returned.chooseRecord}</option>
                {equipment.map(({ equipmentId, name, quantity: held }) => (
                  <option key={equipmentId} value={equipmentId}>
                    {orderEquipmentCopy.returned.recordOption
                      .replace("{name}", () => name)
                      .replace("{quantity}", String(held))}
                  </option>
                ))}
                {withoutRecord > 0 ? <option value={NO_RECORD}>{orderEquipmentCopy.returned.noRecord}</option> : null}
              </select>
            </div>
          ) : null}
          <div className="grid gap-2">
            <LabelWithError error={errors.quantity} htmlFor="po-return-quantity">
              {copy.quantity.replace("{quantity}", upTo)}
            </LabelWithError>
            <input
              id="po-return-quantity"
              type="text"
              inputMode="decimal"
              value={quantity}
              onChange={(event) => setQuantity(event.target.value)}
              className={getFieldInputClassName(fieldClassName, Boolean(errors.quantity))}
            />
          </div>

          {partId === null ? null : (
            <div className="grid gap-2">
              <LabelWithError error={errors.location} htmlFor="po-return-location">
                {copy.location}
              </LabelWithError>
              {stockQuery.isError ? (
                <p className="text-sm text-[var(--color-error)]">{copy.stockLoadError}</p>
              ) : stockQuery.isSuccess && sources.length === 0 ? (
                <p className="text-sm text-amber-700">{copy.noStock}</p>
              ) : (
                <select
                  id="po-return-location"
                  className={getFieldInputClassName(fieldClassName, Boolean(errors.location))}
                  disabled={!stockQuery.isSuccess}
                  value={locationId}
                  onChange={(event) => {
                    setChosenLocationId(event.target.value);
                    setChosenCondition("");
                  }}
                >
                  <option value="">{stockQuery.isSuccess ? copy.chooseLocation : copy.loadingStock}</option>
                  {sources.map((source) => (
                    <option key={source.locationId} value={source.locationId}>
                      {copy.locationOption
                        .replace("{location}", () => source.path)
                        .replace("{quantity}", source.availableQuantity)}
                    </option>
                  ))}
                </select>
              )}
            </div>
          )}

          {heldConditions.length > 0 ? (
            <div className="grid gap-2">
              <LabelWithError error={errors.condition}>{copy.condition}</LabelWithError>
              <StockConditionSelect
                ariaLabel={copy.condition}
                className={getFieldInputClassName(fieldClassName, Boolean(errors.condition))}
                conditions={heldConditions}
                onChange={setChosenCondition}
                placeholder={heldConditions.length > 1 ? copy.chooseCondition : undefined}
                quantities={held}
                value={condition}
              />
            </div>
          ) : null}

          <fieldset className="grid gap-2">
            <legend className="mb-2 text-sm font-medium text-[var(--color-text-secondary)]">{copy.settlement}</legend>
            {[
              { value: false, label: copy.money, hint: copy.moneyHint },
              { value: true, label: copy.replacement, hint: copy.replacementHint }
            ].map((option) => (
              <label key={option.label} className="flex items-start gap-2 text-sm text-[var(--color-text-primary)]">
                <input
                  type="radio"
                  name="po-return-settlement"
                  className="mt-1 accent-[var(--color-accent)]"
                  checked={replacement === option.value}
                  onChange={() => setReplacement(option.value)}
                />
                <span>
                  {option.label}
                  <span className="block text-xs text-[var(--color-text-muted)]">{option.hint}</span>
                </span>
              </label>
            ))}
          </fieldset>

          <div className="grid gap-2">
            <label className="text-sm font-medium text-[var(--color-text-secondary)]" htmlFor="po-return-reason">
              {copy.reason}
            </label>
            <input
              id="po-return-reason"
              type="text"
              value={reason}
              placeholder={copy.reasonPlaceholder}
              onChange={(event) => setReason(event.target.value)}
              className={fieldClassName}
            />
          </div>
        </DialogBody>
        <DialogActions
          actionLabel={copy.submit}
          disabled={returnMutation.isPending || (partId !== null && sources.length === 0)}
          error={errors.submit}
        />
      </form>
    </DialogShell>
  );
}
