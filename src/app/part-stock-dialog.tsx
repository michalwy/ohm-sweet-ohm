"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import {
  createInventoryEntryForWorkspace,
  getPartBalancesForWorkspace
} from "@/server/inventory/entryActions";
import { getLocationsForWorkspace } from "@/server/inventory/locationActions";
import type { PartsListItem } from "@/server/parts/getParts";
import { compareStockConditions, STOCK_CONDITIONS, type StockCondition } from "@/lib/stockConditions";
import { fromOrderDateFieldValue } from "@/lib/orderDateField";
import { formatStockReservedMessage } from "@/lib/stockReservedMessage";
import {
  INVENTORY_ADJUSTMENT_REASONS,
  type InventoryAdjustmentReason
} from "@/lib/adjustmentReasons";
import {
  DialogActions,
  DialogBody,
  DialogShell,
  closeDialog,
  openDialog
} from "@/app/dialog-shell";
import { StockConditionSelect } from "@/app/stock-condition-select";
import { buildTree } from "@/app/tree-picker-utils";
import {
  LocationTreeSelect,
  formLocationSelectButtonClassName,
  type LocationTreeItem,
  type LocationTreeSelectCopy
} from "@/app/location-tree-select";

type Copy = {
  cancel: string;
  close: string;
  stock: string;
  quantity: string;
  location: string;
  fromLocation: string;
  toLocation: string;
  note: string;
  occurredAt: string;
  occurredAtHelp: string;
  occurredAtInFuture: string;
  addMovement: string;
  stockEntryType: string;
  receipt: string;
  issue: string;
  transfer: string;
  adjustment: string;
  changeCondition: string;
  stockCondition: string;
  stockNewCondition: string;
  chooseStockCondition: string;
  /** `{currency}` is filled in. */
  salvagedUnitCost: string;
  salvagedUnitCostHint: string;
  stockConditionRequired: string;
  stockNewConditionRequired: string;
  stockInvalidUnitCost: string;
  adjustmentReason: string;
  chooseAdjustmentReason: string;
  adjustmentReasonLabels: Record<InventoryAdjustmentReason, string>;
  stockAdjustmentReasonRequired: string;
  /** Lost or damaged lowers the stock, found raises it (#416). */
  stockAdjustmentReasonSign: string;
  noLocations: string;
  stockSaved: string;
  stockActionInvalid: string;
  stockInsufficientStock: string;
  /** `{free}`, `{requested}`, `{part}`, `{location}` and `{builds}` are filled in (#409). */
  stockReservedByBuild: string;
  stockInvalidQuantity: string;
  stockInvalidAdjustmentQuantity: string;
  stockFractionalQuantityNotAllowed: string;
  stockLocationArchived: string;
  stockLocationNotAssignable: string;
  chooseLocation: string;
  searchLocations: string;
  noMatchingLocations: string;
  expandLocation: string;
  collapseLocation: string;
  available: string;
};

function locationTreeSelectCopy(copy: Copy): LocationTreeSelectCopy {
  return {
    chooseLocation: copy.chooseLocation,
    searchLocations: copy.searchLocations,
    noMatchingLocations: copy.noMatchingLocations,
    expandLocation: copy.expandLocation,
    collapseLocation: copy.collapseLocation
  };
}

function collectLocationIdsWithStock(
  tree: LocationTreeItem[],
  availableQuantityByLocationId: Map<string, string>,
  keep: Set<string>
): boolean {
  let anyKept = false;

  for (const node of tree) {
    const childKept = collectLocationIdsWithStock(node.children, availableQuantityByLocationId, keep);
    const ownQuantity = Number(availableQuantityByLocationId.get(node.id) ?? 0);
    const shouldKeep = ownQuantity > 0 || childKept;
    if (shouldKeep) {
      keep.add(node.id);
    }
    anyKept = anyKept || shouldKeep;
  }

  return anyKept;
}

function getStockActionErrorMessage(
  copy: Copy,
  error: string,
  entryType: EntryType,
  details: Record<string, string> | undefined
) {
  if (error === "invalid-occurred-date-in-future") {
    return copy.occurredAtInFuture;
  }
  if (error === "insufficient-stock") {
    return copy.stockInsufficientStock;
  }
  if (error === "stock-reserved-by-build") {
    return formatStockReservedMessage(copy.stockReservedByBuild, details);
  }
  if (error === "invalid-quantity") {
    // Only an adjustment may be negative; every other movement needs a quantity above zero.
    return entryType === "ADJUSTMENT" ? copy.stockInvalidAdjustmentQuantity : copy.stockInvalidQuantity;
  }
  if (error === "fractional-quantity-not-allowed") {
    return copy.stockFractionalQuantityNotAllowed;
  }
  if (error === "location-archived") {
    return copy.stockLocationArchived;
  }
  if (error === "location-not-assignable") {
    return copy.stockLocationNotAssignable;
  }
  if (error === "stock-condition-required") {
    return copy.stockConditionRequired;
  }
  if (error === "invalid-condition-change") {
    return copy.stockNewConditionRequired;
  }
  if (error === "invalid-unit-cost") {
    return copy.stockInvalidUnitCost;
  }
  if (error === "invalid-adjustment-reason") {
    return copy.stockAdjustmentReasonRequired;
  }
  if (error === "invalid-adjustment-reason-sign") {
    return copy.stockAdjustmentReasonSign;
  }
  return copy.stockActionInvalid;
}

/** `CONDITION` turns pieces into another condition where they lie: a transfer that moves nothing (#627). */
type EntryType = "RECEIPT" | "ISSUE" | "TRANSFER" | "ADJUSTMENT" | "CONDITION";

const fieldClassName =
  "min-h-10 rounded-md border border-[var(--color-border-strong)] bg-[var(--color-bg-elevated)] px-3 py-1.5 text-sm text-[var(--color-text-primary)] outline-none";

export function PartStockDialog({
  canReadInventory,
  canWriteInventory,
  copy,
  open,
  onClose,
  onSuccess,
  part,
  primaryCurrency,
  workspaceSlug
}: {
  canReadInventory: boolean;
  canWriteInventory: boolean;
  copy: Copy;
  open: boolean;
  onClose: () => void;
  onSuccess: (msg: string) => void;
  part: PartsListItem | null;
  primaryCurrency: string;
  workspaceSlug: string;
}) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const queryClient = useQueryClient();
  const [entryType, setEntryType] = useState<EntryType>("RECEIPT");
  const [quantity, setQuantity] = useState("");
  const [fromLocationId, setFromLocationId] = useState("");
  const [toLocationId, setToLocationId] = useState("");
  const [note, setNote] = useState("");
  const [occurredAt, setOccurredAt] = useState("");
  const [adjustmentReason, setAdjustmentReason] = useState<InventoryAdjustmentReason | "">("");
  // "" until one is chosen: then the only condition held at the location counts, if there is one.
  const [condition, setCondition] = useState<StockCondition | "">("");
  const [toCondition, setToCondition] = useState<StockCondition | "">("");
  const [salvagedUnitCost, setSalvagedUnitCost] = useState("");
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [submitErrorDetails, setSubmitErrorDetails] = useState<Record<string, string> | undefined>();

  useEffect(() => {
    if (!open) {
      return;
    }
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setEntryType("RECEIPT");
    setQuantity("");
    setFromLocationId("");
    setToLocationId("");
    setNote("");
    setOccurredAt("");
    setAdjustmentReason("");
    setCondition("");
    setToCondition("");
    setSalvagedUnitCost("");
    setSubmitError(null);
  }, [open, part?.id]);

  const locationsQuery = useQuery({
    queryKey: ["locations-all", workspaceSlug, "stock-dialog"],
    enabled: open && canReadInventory,
    queryFn: async () => {
      const result = await getLocationsForWorkspace({ workspaceSlug });
      if (!result.ok) {
        throw new Error(result.error);
      }
      return result.data.filter((location) => !location.isArchived);
    }
  });
  const locations = useMemo(() => locationsQuery.data ?? [], [locationsQuery.data]);
  const locationTree = useMemo(() => buildTree(locations), [locations]);

  const balancesQuery = useQuery({
    queryKey: ["part-balances", workspaceSlug, part?.id, "stock-dialog"],
    enabled: open && canReadInventory && Boolean(part),
    queryFn: async () => {
      const result = await getPartBalancesForWorkspace({ workspaceSlug, partId: part!.id });
      if (!result.ok) {
        throw new Error(result.error);
      }
      return result.data;
    }
  });
  // A change of condition moves nothing, so pieces a build has reserved can be changed too.
  const showsAllStock = entryType === "CONDITION";
  const availableQuantityByLocationId = useMemo(() => {
    const map = new Map<string, string>();
    for (const balance of balancesQuery.data?.balances ?? []) {
      map.set(balance.locationId, showsAllStock ? balance.quantity : balance.availableQuantity);
    }
    return map;
  }, [balancesQuery.data, showsAllStock]);

  const fromLocations = useMemo(() => {
    const keep = new Set<string>();
    collectLocationIdsWithStock(locationTree, availableQuantityByLocationId, keep);
    return locations
      .filter((location) => keep.has(location.id))
      .map((location) => ({
        ...location,
        isAssignable:
          location.isAssignable && Number(availableQuantityByLocationId.get(location.id) ?? 0) > 0
      }));
  }, [locations, locationTree, availableQuantityByLocationId]);
  const fromLocationTree = useMemo(() => buildTree(fromLocations), [fromLocations]);

  function describeFromLocation(location: { id: string }) {
    const quantity = availableQuantityByLocationId.get(location.id);
    if (quantity === undefined || Number(quantity) <= 0) {
      return undefined;
    }
    return `${showsAllStock ? copy.stock : copy.available}: ${quantity}`;
  }

  // The conditions held where the movement takes its pieces from (#627); an adjustment names one
  // location, which is also where it changes the stock.
  const sourceLocationId = entryType === "ADJUSTMENT" ? toLocationId : fromLocationId;
  const heldConditions = useMemo(
    () =>
      new Map(
        (balancesQuery.data?.balances.find((balance) => balance.locationId === sourceLocationId)?.conditions ?? [])
          .filter((held) => Number(held.quantity) > 0)
          .map((held) => [held.condition, held.quantity])
      ),
    [balancesQuery.data, sourceLocationId]
  );
  const onlyHeldCondition = heldConditions.size === 1 ? [...heldConditions.keys()][0]! : "";
  const effectiveCondition: StockCondition | "" =
    condition ||
    (entryType === "RECEIPT" || (entryType === "ADJUSTMENT" && heldConditions.size === 0)
      ? "NOT_STATED"
      : onlyHeldCondition);
  const showCondition =
    entryType === "RECEIPT" ||
    (entryType === "ADJUSTMENT" && Boolean(toLocationId)) ||
    (entryType === "CONDITION" && heldConditions.size > 0) ||
    heldConditions.size > 1;
  // Pieces found or miscounted may be in any condition; the other movements take what is there.
  const conditionChoices =
    entryType === "RECEIPT" || entryType === "ADJUSTMENT"
      ? STOCK_CONDITIONS
      : [...heldConditions.keys()].sort(compareStockConditions);
  const showSalvagedUnitCost = entryType === "RECEIPT" && effectiveCondition === "SALVAGED";

  function changeEntryType(next: EntryType) {
    setEntryType(next);
    setCondition("");
    setToCondition("");
    setSubmitError(null);
  }

  const movementMutation = useMutation({
    mutationFn: createInventoryEntryForWorkspace,
    onSuccess: async (result) => {
      if (!result.ok) {
        setSubmitError(result.error);
        setSubmitErrorDetails(result.errorDetails);
        return;
      }
      setQuantity("");
      setFromLocationId("");
      setToLocationId("");
      setNote("");
      setOccurredAt("");
      setAdjustmentReason("");
      setCondition("");
      setToCondition("");
      setSalvagedUnitCost("");
      setSubmitError(null);
      await Promise.all([
        queryClient.invalidateQueries({
          queryKey: ["part-balances", workspaceSlug, part?.id]
        }),
        queryClient.invalidateQueries({
          queryKey: ["part-balances", workspaceSlug, part?.id, "details-panel"]
        }),
        queryClient.invalidateQueries({
          queryKey: ["parts-list", workspaceSlug]
        }),
        queryClient.invalidateQueries({
          queryKey: ["part-inventory-history", workspaceSlug, part?.id]
        })
      ]);
      onSuccess(copy.stockSaved);
    }
  });

  function resetAndClose() {
    setSubmitError(null);
    onClose();
  }

  function submit() {
    if (!part) {
      return;
    }

    // An adjustment in the dialog always says why (#416): the reason is chosen, never assumed.
    if (entryType === "ADJUSTMENT" && !adjustmentReason) {
      setSubmitError("invalid-adjustment-reason");
      setSubmitErrorDetails(undefined);
      return;
    }

    // Several conditions at the location: the user says which pieces, the app never guesses (#627).
    if (showCondition && !effectiveCondition) {
      setSubmitError("stock-condition-required");
      setSubmitErrorDetails(undefined);
      return;
    }
    if (entryType === "CONDITION" && (!toCondition || toCondition === effectiveCondition)) {
      setSubmitError("invalid-condition-change");
      setSubmitErrorDetails(undefined);
      return;
    }

    movementMutation.mutate({
      workspaceSlug,
      partId: part.id,
      entryType: entryType === "CONDITION" ? "TRANSFER" : entryType,
      quantity,
      fromLocationId: showFromLocation ? fromLocationId || null : null,
      toLocationId: entryType === "CONDITION" ? fromLocationId || null : showToLocation ? toLocationId || null : null,
      condition: showCondition && effectiveCondition ? effectiveCondition : null,
      toCondition: entryType === "CONDITION" && toCondition ? toCondition : null,
      unitCost: showSalvagedUnitCost ? salvagedUnitCost.trim() || null : null,
      adjustmentReason: entryType === "ADJUSTMENT" && adjustmentReason ? adjustmentReason : null,
      note: note || null,
      occurredAt: fromOrderDateFieldValue(occurredAt)
    });
  }

  const showFromLocation = entryType === "ISSUE" || entryType === "TRANSFER" || entryType === "CONDITION";
  const showToLocation =
    entryType === "RECEIPT" || entryType === "TRANSFER" || entryType === "ADJUSTMENT";

  useEffect(() => {
    if (!dialogRef.current) {
      return;
    }
    if (open) {
      openDialog(dialogRef.current);
      return;
    }
    closeDialog(dialogRef.current);
  }, [open]);

  return (
    <DialogShell
      ref={dialogRef}
      closeLabel={copy.close}
      title={part ? `${copy.stock}: ${part.manufacturerName} ${part.catalogNumber}` : copy.stock}
      titleId="part-stock-dialog-title"
      widthClassName="w-[min(44rem,calc(100vw-3rem))]"
      onClose={resetAndClose}
    >
      <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
        <DialogBody className="grid gap-4">
          <section className="grid gap-3">
            <label className="grid gap-1 text-sm">
              <span className="font-medium text-[var(--color-text-secondary)]">{copy.stockEntryType}</span>
              <select
                className="min-h-10 rounded-md border border-[var(--color-border-strong)] bg-[var(--color-bg-elevated)] px-3 py-1.5 text-sm text-[var(--color-text-primary)] outline-none"
                disabled={!canWriteInventory}
                onChange={(event) => changeEntryType(event.currentTarget.value as EntryType)}
                value={entryType}
              >
                <option value="RECEIPT">{copy.receipt}</option>
                <option value="ISSUE">{copy.issue}</option>
                <option value="TRANSFER">{copy.transfer}</option>
                <option value="ADJUSTMENT">{copy.adjustment}</option>
                <option value="CONDITION">{copy.changeCondition}</option>
              </select>
            </label>

            <label className="grid gap-1 text-sm">
              <span className="font-medium text-[var(--color-text-secondary)]">{copy.quantity}</span>
              <input
                className="min-h-10 rounded-md border border-[var(--color-border-strong)] bg-[var(--color-bg-elevated)] px-3 py-1.5 text-sm text-[var(--color-text-primary)] outline-none"
                disabled={!canWriteInventory}
                onChange={(event) => setQuantity(event.currentTarget.value)}
                value={quantity}
              />
            </label>

            {showFromLocation ? (
              <div className="grid gap-1 text-sm">
                <span className="font-medium text-[var(--color-text-secondary)]">
                  {entryType === "CONDITION" ? copy.location : copy.fromLocation}
                </span>
                <LocationTreeSelect
                  locations={fromLocations}
                  locationTree={fromLocationTree}
                  copy={locationTreeSelectCopy(copy)}
                  name="from-location-picker"
                  selectedId={fromLocationId}
                  onSelectedIdChange={(id) => {
                    setFromLocationId(id);
                    setCondition("");
                  }}
                  clearable={true}
                  onClear={() => {
                    setFromLocationId("");
                    setCondition("");
                  }}
                  emptyLabel={copy.location}
                  disabled={!canWriteInventory}
                  describeLocation={describeFromLocation}
                  buttonClassName={formLocationSelectButtonClassName}
                  className="w-full"
                />
              </div>
            ) : null}

            {showToLocation ? (
              <div className="grid gap-1 text-sm">
                <span className="font-medium text-[var(--color-text-secondary)]">{copy.toLocation}</span>
                <LocationTreeSelect
                  locations={locations}
                  locationTree={locationTree}
                  copy={locationTreeSelectCopy(copy)}
                  name="to-location-picker"
                  selectedId={toLocationId}
                  onSelectedIdChange={(id) => {
                    setToLocationId(id);
                    if (entryType === "ADJUSTMENT") setCondition("");
                  }}
                  clearable={true}
                  onClear={() => {
                    setToLocationId("");
                    if (entryType === "ADJUSTMENT") setCondition("");
                  }}
                  emptyLabel={copy.location}
                  disabled={!canWriteInventory}
                  buttonClassName={formLocationSelectButtonClassName}
                  className="w-full"
                />
              </div>
            ) : null}

            {showCondition ? (
              <label className="grid gap-1 text-sm">
                <span className="font-medium text-[var(--color-text-secondary)]">{copy.stockCondition}</span>
                <StockConditionSelect
                  className={fieldClassName}
                  conditions={conditionChoices}
                  disabled={!canWriteInventory}
                  onChange={setCondition}
                  placeholder={effectiveCondition ? undefined : copy.chooseStockCondition}
                  quantities={entryType === "RECEIPT" ? undefined : heldConditions}
                  value={effectiveCondition}
                />
              </label>
            ) : null}

            {entryType === "CONDITION" ? (
              <label className="grid gap-1 text-sm">
                <span className="font-medium text-[var(--color-text-secondary)]">{copy.stockNewCondition}</span>
                <StockConditionSelect
                  className={fieldClassName}
                  conditions={STOCK_CONDITIONS.filter((choice) => choice !== effectiveCondition)}
                  disabled={!canWriteInventory}
                  onChange={setToCondition}
                  placeholder={copy.chooseStockCondition}
                  value={toCondition === effectiveCondition ? "" : toCondition}
                />
              </label>
            ) : null}

            {showSalvagedUnitCost ? (
              <label className="grid gap-1 text-sm">
                <span className="font-medium text-[var(--color-text-secondary)]">
                  {copy.salvagedUnitCost.replace("{currency}", primaryCurrency)}
                </span>
                <input
                  className={fieldClassName}
                  disabled={!canWriteInventory}
                  inputMode="decimal"
                  onChange={(event) => setSalvagedUnitCost(event.currentTarget.value)}
                  value={salvagedUnitCost}
                />
                <span className="text-xs text-[var(--color-text-muted)]">{copy.salvagedUnitCostHint}</span>
              </label>
            ) : null}

            {entryType === "ADJUSTMENT" ? (
              <label className="grid gap-1 text-sm">
                <span className="font-medium text-[var(--color-text-secondary)]">{copy.adjustmentReason}</span>
                <select
                  className="min-h-10 rounded-md border border-[var(--color-border-strong)] bg-[var(--color-bg-elevated)] px-3 py-1.5 text-sm text-[var(--color-text-primary)] outline-none"
                  disabled={!canWriteInventory}
                  onChange={(event) =>
                    setAdjustmentReason(event.currentTarget.value as InventoryAdjustmentReason | "")
                  }
                  value={adjustmentReason}
                >
                  <option value="">{copy.chooseAdjustmentReason}</option>
                  {INVENTORY_ADJUSTMENT_REASONS.map((reason) => (
                    <option key={reason} value={reason}>
                      {copy.adjustmentReasonLabels[reason]}
                    </option>
                  ))}
                </select>
              </label>
            ) : null}

            <label className="grid gap-1 text-sm">
              <span className="font-medium text-[var(--color-text-secondary)]">{copy.note}</span>
              <input
                className="min-h-10 rounded-md border border-[var(--color-border-strong)] bg-[var(--color-bg-elevated)] px-3 py-1.5 text-sm text-[var(--color-text-primary)] outline-none"
                disabled={!canWriteInventory}
                onChange={(event) => setNote(event.currentTarget.value)}
                value={note}
              />
            </label>

            <label className="grid justify-items-start gap-1 text-sm">
              <span className="font-medium text-[var(--color-text-secondary)]">{copy.occurredAt}</span>
              <input
                className={fieldClassName}
                disabled={!canWriteInventory}
                onChange={(event) => setOccurredAt(event.currentTarget.value)}
                type="datetime-local"
                value={occurredAt}
              />
              <span className="text-xs text-[var(--color-text-muted)]">{copy.occurredAtHelp}</span>
            </label>
          </section>
        </DialogBody>
        <DialogActions
          actionLabel={copy.addMovement}
          disabled={!canWriteInventory || movementMutation.isPending || !part}
          error={submitError ? getStockActionErrorMessage(copy, submitError, entryType, submitErrorDetails) : undefined}
          errorAlign="end"
          onAction={submit}
        />
      </div>
    </DialogShell>
  );
}
