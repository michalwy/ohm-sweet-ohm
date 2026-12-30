"use client";

import { useEffect, useId, useMemo, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import {
  getLocationStockForWorkspace,
  postStockTakeForWorkspace,
  previewStockTakeForWorkspace
} from "@/server/inventory/entryActions";
import type { StockTakeLine, StockTakeProblem } from "@/server/inventory/stockTake";
import {
  DialogActions,
  DialogBody,
  DialogShell,
  closeDialog,
  openDialog
} from "@/app/dialog-shell";
import { STOCK_CONDITION_LABELS } from "@/app/stock-condition-copy";
import { StockConditionSelect } from "@/app/stock-condition-select";
import { STOCK_CONDITIONS, type StockCondition } from "@/lib/stockConditions";
import type { LocationStockItem } from "@/server/inventory/locationStock";
import { PartPickerCombobox, type PartPickerOption } from "@/app/part-picker-combobox";

export type StockTakeCopy = {
  stockTake: string;
  stockTakeTitle: string;
  stockTakeIntro: string;
  stockTakePart: string;
  stockTakeCondition: string;
  stockTakeRecorded: string;
  stockTakeCounted: string;
  stockTakeDifference: string;
  stockTakeAddPart: string;
  stockTakeSearchParts: string;
  stockTakeLoadingParts: string;
  stockTakeNoMatchingParts: string;
  stockTakeNote: string;
  stockTakeReview: string;
  stockTakeNoDifferences: string;
  /** `{count}` is filled in. */
  stockTakePost: string;
  stockTakePreviewTitle: string;
  /** `{reserved}` is filled in. */
  stockTakeProblemReserved: string;
  stockTakeProblemFraction: string;
  stockTakeProblemInvalid: string;
  stockTakeBlocked: string;
  /** `{parts}` is filled in. */
  stockTakeStockChanged: string;
  stockTakeFailed: string;
  /** `{count}` is filled in. */
  stockTakePosted: string;
  cancel: string;
  close: string;
  loadingStock: string;
  loadStockError: string;
};

type Row = {
  partId: string;
  /** A part held in several conditions has a row, and a count, for each (#627). */
  condition: StockCondition;
  catalogNumber: string;
  manufacturerName: string;
  /** The quantity recorded there when the sheet was loaded: what the count is made against. */
  recordedQuantity: string;
  countedQuantity: string;
  /** Added by the user: not recorded there when the sheet was loaded. */
  added: boolean;
};

const rowKey = (row: Pick<Row, "partId" | "condition">) => `${row.partId}:${row.condition}`;

/** The rows of what is recorded: one for each condition of each part. */
function toRows(stock: LocationStockItem[]): Row[] {
  return stock.flatMap((item) =>
    item.conditions.map(({ condition, quantity }) => ({
      partId: item.partId,
      condition,
      catalogNumber: item.catalogNumber,
      manufacturerName: item.manufacturerName,
      recordedQuantity: quantity,
      countedQuantity: quantity,
      added: false
    }))
  );
}

/**
 * Whether a row goes into the posting (#488): a part the user added, or a count that differs from
 * what the sheet showed. An untouched row is not posted, so a movement booked during the count is
 * never reversed by it.
 */
function isCounted(row: Row) {
  const counted = row.countedQuantity.trim();
  if (row.added) return true;
  if (counted === row.recordedQuantity) return false;
  return !(counted !== "" && Number(counted) === Number(row.recordedQuantity));
}

/** The conditions the sheet has no row for yet, "not stated" first: what an added row may be about. */
function freeConditions(rows: Row[], partId: string): StockCondition[] {
  const taken = new Set(rows.filter((row) => row.partId === partId).map((row) => row.condition));
  return ["NOT_STATED" as const, ...STOCK_CONDITIONS.filter((condition) => condition !== "NOT_STATED")].filter(
    (condition) => !taken.has(condition)
  );
}

/**
 * Stock-take of one storage location (#417): every part recorded there with its count, pre-filled
 * with the recorded quantity; parts found there that are not recorded can be added. Reviewing shows
 * the difference per part and what blocks posting; posting records one stock-take adjustment per
 * difference, all of them or none. Only the counts the user changed are sent, each with the
 * recorded quantity it was made against (#488); when stock moved meanwhile the server refuses, and
 * the sheet reloads the recorded quantities, keeping the user's counts. Render it only while open,
 * so every count starts afresh.
 */
export function LocationStockTakeDialog({
  copy,
  locationId,
  locationName,
  open,
  onClose,
  onPosted,
  workspaceSlug
}: {
  copy: StockTakeCopy;
  locationId: string;
  locationName: string;
  open: boolean;
  onClose: () => void;
  onPosted: (message: string) => void;
  workspaceSlug: string;
}) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const queryClient = useQueryClient();
  const [editedRows, setEditedRows] = useState<Row[] | null>(null);
  const [note, setNote] = useState("");
  const [partSearch, setPartSearch] = useState("");
  const [preview, setPreview] = useState<StockTakeLine[] | null>(null);
  const [error, setError] = useState("");

  useEffect(() => {
    if (open) {
      openDialog(dialogRef.current);
    } else {
      closeDialog(dialogRef.current);
    }
  }, [open]);

  const stockQuery = useQuery({
    queryKey: ["stock-take-stock", workspaceSlug, locationId],
    enabled: open,
    staleTime: 0,
    queryFn: async () => {
      const result = await getLocationStockForWorkspace({
        workspaceSlug,
        locationId,
        includeSublocations: false
      });
      if (!result.ok) throw new Error(result.error);
      return result.data;
    }
  });

  // The count starts from what is recorded now; the dialog is mounted afresh for every count.
  const rows = useMemo<Row[] | null>(
    () =>
      editedRows ??
      (stockQuery.data ? toRows(stockQuery.data) : null),
    [editedRows, stockQuery.data]
  );

  const counts = useMemo(
    () =>
      (rows ?? []).filter(isCounted).map((row) => ({
        partId: row.partId,
        condition: row.condition,
        countedQuantity: row.countedQuantity,
        recordedQuantity: row.recordedQuantity
      })),
    [rows]
  );

  function updateRows(next: Row[]) {
    setEditedRows(next);
    setPreview(null);
    setError("");
  }

  function addPart(part: PartPickerOption) {
    setPartSearch("");
    if (!rows) return;
    // A part already on the sheet can be added again for a condition it has no row for yet (#627).
    const condition = freeConditions(rows, part.id)[0];
    if (!condition) return;
    updateRows([
      ...rows,
      {
        partId: part.id,
        condition,
        catalogNumber: part.catalogNumber,
        manufacturerName: part.manufacturerName,
        recordedQuantity: "0",
        countedQuantity: "",
        added: true
      }
    ]);
  }

  /**
   * Stock moved while the user counted (#488): load what is recorded now, keep every count the user
   * changed, and let untouched rows follow the new figures; then say which parts moved.
   */
  async function reloadAfterStockChanged(catalogNumbers: string | undefined) {
    const current = rows ?? [];
    const fresh = await getLocationStockForWorkspace({ workspaceSlug, locationId, includeSublocations: false });
    if (!fresh.ok) {
      setError(copy.stockTakeFailed);
      return;
    }
    const recordedNow = new Map(toRows(fresh.data).map((row) => [rowKey(row), row.recordedQuantity]));
    const kept = current.map((row) => {
      const recorded = recordedNow.get(rowKey(row)) ?? "0";
      return isCounted(row)
        ? { ...row, recordedQuantity: recorded }
        : { ...row, recordedQuantity: recorded, countedQuantity: recorded };
    });
    const known = new Set(kept.map(rowKey));
    const appeared = toRows(fresh.data).filter((row) => !known.has(rowKey(row)));
    updateRows([...kept, ...appeared]);
    setError(copy.stockTakeStockChanged.replace("{parts}", catalogNumbers ?? ""));
  }

  const reviewMutation = useMutation({
    mutationFn: () =>
      counts.length === 0
        ? Promise.resolve({ ok: true as const, data: { posted: false, adjustmentCount: 0, lines: [] }, submittedAt: Date.now() })
        : previewStockTakeForWorkspace({ workspaceSlug, locationId, counts }),
    onSuccess: async (result) => {
      if (!result.ok) {
        if (result.error === "stock-changed-during-count") {
          await reloadAfterStockChanged(result.errorDetails?.catalogNumbers);
          return;
        }
        setError(copy.stockTakeFailed);
        return;
      }
      setPreview(result.data.lines);
    }
  });

  const postMutation = useMutation({
    mutationFn: () =>
      postStockTakeForWorkspace({ workspaceSlug, locationId, counts, note: note.trim() || null }),
    onSuccess: async (result) => {
      if (!result.ok) {
        if (result.error === "stock-changed-during-count") {
          await reloadAfterStockChanged(result.errorDetails?.catalogNumbers);
          return;
        }
        setError(result.error === "stock-take-blocked" ? copy.stockTakeBlocked : copy.stockTakeFailed);
        return;
      }
      await queryClient.invalidateQueries({ queryKey: ["location-stock", workspaceSlug, locationId] });
      onPosted(copy.stockTakePosted.replace("{count}", String(result.data.adjustmentCount)));
      onClose();
    }
  });

  const differing = (preview ?? []).filter((line) => line.difference !== "0" || line.problem);
  const blocked = differing.some((line) => line.problem !== null);
  const adjustmentCount = differing.filter((line) => line.difference !== "0").length;
  const isPending = reviewMutation.isPending || postMutation.isPending;

  function problemText(problem: StockTakeProblem, line: StockTakeLine) {
    if (problem === "stock-reserved-by-build") {
      return copy.stockTakeProblemReserved.replace("{reserved}", line.reservedQuantity);
    }
    return problem === "fractional-quantity-not-allowed"
      ? copy.stockTakeProblemFraction
      : copy.stockTakeProblemInvalid;
  }

  const inputClassName =
    "w-24 rounded-md border border-[var(--color-border-strong)] bg-[var(--color-bg-elevated)] px-2 py-1 text-right text-sm tabular-nums text-[var(--color-text-primary)] outline-none focus:border-[var(--color-border-hover)] focus:ring-2 focus:ring-[var(--color-ring)]";

  return (
    <DialogShell
      ref={dialogRef}
      closeLabel={copy.close}
      title={`${copy.stockTakeTitle}: ${locationName}`}
      titleId={titleId}
      description={copy.stockTakeIntro}
      onClose={onClose}
    >
      <DialogBody className="grid gap-4">
        {stockQuery.isLoading || rows === null ? (
          <p className="text-sm text-[var(--color-text-secondary)]">
            {stockQuery.isError ? copy.loadStockError : copy.loadingStock}
          </p>
        ) : (
          <>
            <table className="flush-table w-full text-left text-sm">
              <thead className="text-[var(--color-text-secondary)]">
                <tr>
                  <th className="py-1 pr-2 font-semibold">{copy.stockTakePart}</th>
                  <th className="py-1 pr-2 font-semibold">{copy.stockTakeCondition}</th>
                  <th className="py-1 pr-2 text-right font-semibold">{copy.stockTakeRecorded}</th>
                  <th className="py-1 pr-2 text-right font-semibold">{copy.stockTakeCounted}</th>
                  <th className="py-1 text-right font-semibold">{copy.stockTakeDifference}</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((row, index) => {
                  const difference = Number(row.countedQuantity) - Number(row.recordedQuantity);
                  const showDifference = row.countedQuantity.trim() !== "" && Number.isFinite(difference);
                  return (
                    <tr key={row.added ? `added:${index}` : rowKey(row)} className="border-t border-[var(--color-border)]">
                      <td className="py-1.5 pr-2">
                        <span className="font-medium text-[var(--color-text-primary)]">{row.catalogNumber}</span>{" "}
                        <span className="text-xs text-[var(--color-text-muted)]">{row.manufacturerName}</span>
                      </td>
                      <td className="py-1.5 pr-2 text-[var(--color-text-secondary)]">
                        {row.added ? (
                          <StockConditionSelect
                            ariaLabel={`${copy.stockTakeCondition}: ${row.catalogNumber}`}
                            className="rounded-md border border-[var(--color-border-strong)] bg-[var(--color-bg-elevated)] px-2 py-1 text-sm text-[var(--color-text-primary)] outline-none focus:border-[var(--color-border-hover)] focus:ring-2 focus:ring-[var(--color-ring)]"
                            conditions={STOCK_CONDITIONS.filter(
                              (condition) =>
                                condition === row.condition || freeConditions(rows, row.partId).includes(condition)
                            )}
                            onChange={(condition) =>
                              updateRows(
                                rows.map((other, otherIndex) =>
                                  otherIndex === index && condition ? { ...other, condition } : other
                                )
                              )
                            }
                            value={row.condition}
                          />
                        ) : (
                          STOCK_CONDITION_LABELS[row.condition]
                        )}
                      </td>
                      <td className="py-1.5 pr-2 text-right tabular-nums">{row.recordedQuantity}</td>
                      <td className="py-1.5 pr-2 text-right">
                        <input
                          aria-label={`${copy.stockTakeCounted}: ${row.catalogNumber}, ${STOCK_CONDITION_LABELS[row.condition]}`}
                          className={inputClassName}
                          inputMode="decimal"
                          type="text"
                          value={row.countedQuantity}
                          onChange={(event) =>
                            updateRows(
                              rows.map((other, otherIndex) =>
                                otherIndex === index ? { ...other, countedQuantity: event.target.value } : other
                              )
                            )
                          }
                        />
                      </td>
                      <td className="py-1.5 text-right tabular-nums text-[var(--color-text-secondary)]">
                        {showDifference && difference !== 0
                          ? `${difference > 0 ? "+" : ""}${Number(difference.toFixed(6))}`
                          : ""}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>

            <div className="grid gap-1">
              <span className="text-sm font-medium text-[var(--color-text-secondary)]">
                {copy.stockTakeAddPart}
              </span>
              <PartPickerCombobox
                workspaceSlug={workspaceSlug}
                inputValue={partSearch}
                selectedPartId={null}
                placeholder={copy.stockTakeSearchParts}
                loadingLabel={copy.stockTakeLoadingParts}
                noMatchesLabel={copy.stockTakeNoMatchingParts}
                onInputChange={setPartSearch}
                onSelect={addPart}
              />
            </div>

            <label className="grid gap-1 text-sm">
              <span className="font-medium text-[var(--color-text-secondary)]">{copy.stockTakeNote}</span>
              <input
                className="rounded-md border border-[var(--color-border-strong)] bg-[var(--color-bg-elevated)] px-3 py-2 text-sm text-[var(--color-text-primary)] outline-none focus:border-[var(--color-border-hover)] focus:ring-2 focus:ring-[var(--color-ring)]"
                type="text"
                value={note}
                onChange={(event) => setNote(event.target.value)}
              />
            </label>

            {preview ? (
              <section className="grid gap-2">
                <h3 className="text-sm font-semibold text-[var(--color-text-primary)]">
                  {copy.stockTakePreviewTitle}
                </h3>
                {differing.length === 0 ? (
                  <p className="text-sm text-[var(--color-text-secondary)]">{copy.stockTakeNoDifferences}</p>
                ) : (
                  <ul className="grid gap-1 text-sm">
                    {differing.map((line) => (
                      <li key={`${line.partId}:${line.condition}`} className="flex justify-between gap-3">
                        <span>
                          <span className="font-medium">{line.catalogNumber}</span>{" "}
                          <span className="text-[var(--color-text-muted)]">
                            {line.condition === "NOT_STATED" ? "" : `${STOCK_CONDITION_LABELS[line.condition]}: `}
                            {line.recordedQuantity} → {line.countedQuantity}
                          </span>
                          {line.problem ? (
                            <span className="ml-2 text-[var(--color-error)]">{problemText(line.problem, line)}</span>
                          ) : null}
                        </span>
                        <span className="tabular-nums">
                          {line.difference.startsWith("-") ? line.difference : `+${line.difference}`}
                        </span>
                      </li>
                    ))}
                  </ul>
                )}
              </section>
            ) : null}
          </>
        )}
      </DialogBody>
      <DialogActions
        cancelLabel={copy.cancel}
        onCancel={onClose}
        actionLabel={
          preview && adjustmentCount > 0 && !blocked
            ? copy.stockTakePost.replace("{count}", String(adjustmentCount))
            : copy.stockTakeReview
        }
        disabled={
          isPending ||
          rows === null ||
          rows.length === 0 ||
          (preview !== null && (blocked || adjustmentCount === 0))
        }
        error={error}
        onAction={() => {
          setError("");
          if (preview && adjustmentCount > 0 && !blocked) {
            postMutation.mutate();
          } else {
            reviewMutation.mutate();
          }
        }}
      />
    </DialogShell>
  );
}
