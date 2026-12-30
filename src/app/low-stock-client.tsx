"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { useMutation } from "@tanstack/react-query";

import { DialogActions, DialogBody, DialogShell, closeDialog, openDialog } from "@/app/dialog-shell";
import {
  ShoppingListTargetFields,
  useShoppingListTarget,
  type ShoppingListTargetCopy
} from "@/app/use-shopping-list-target";
import type { LowStockPart } from "@/server/parts/lowStock";
import { addLowStockToShoppingListForWorkspace } from "@/server/parts/lowStockActions";

const copy = {
  part: "Part",
  manufacturer: "Manufacturer",
  description: "Description",
  minimum: "Minimum",
  inStock: "In stock",
  onOrder: "On order",
  planned: "On shopping lists",
  gap: "Gap",
  selectAll: "Select all",
  selectPart: "Select",
  addSelected: "Add selected to shopping list",
  addOne: "Add to shopping list",
  empty: "No part is below its minimum stock.",
  truncated: (shown: number, total: number) =>
    `Showing ${shown} of ${total} parts below their minimum.`,
  plannedHint:
    "On shopping lists is not subtracted from the gap: check it before adding, so a part is not bought twice.",
  dialogTitle: "Add to shopping list",
  dialogIntro: "Each part's gap is added, as it stands when you add it.",
  add: "Add",
  cancel: "Cancel",
  added: (count: number) => `Added ${count} ${count === 1 ? "part" : "parts"} to the shopping list.`,
  submitError: "The parts could not be added to the shopping list.",
  chooseSL: "Shopping list",
  createNewSL: "Create new list",
  slName: "List name",
  slNamePlaceholder: "e.g. Restock",
  loadingLabel: "Loading…"
} satisfies ShoppingListTargetCopy & Record<string, unknown>;

export function LowStockClient({
  parts,
  totalCount,
  canWriteShoppingLists,
  workspaceSlug
}: {
  parts: LowStockPart[];
  totalCount: number;
  canWriteShoppingLists: boolean;
  workspaceSlug: string;
}) {
  const router = useRouter();
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [dialogPartIds, setDialogPartIds] = useState<string[] | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  if (parts.length === 0) {
    return <p className="text-sm text-[var(--color-text-muted)]">{notice ?? copy.empty}</p>;
  }

  const allSelected = selected.size === parts.length;

  function toggle(partId: string) {
    setSelected((current) => {
      const next = new Set(current);
      if (next.has(partId)) next.delete(partId);
      else next.add(partId);
      return next;
    });
  }

  return (
    <div className="grid gap-4">
      {notice ? (
        <p className="rounded-md border border-[var(--color-border)] bg-[var(--color-bg-subtle)] px-3 py-2 text-sm text-[var(--color-text-secondary)]">
          {notice}
        </p>
      ) : null}
      {canWriteShoppingLists ? (
        <div>
          <button
            className="rounded-md bg-[var(--color-action-primary)] px-3 py-1.5 text-sm font-medium text-white disabled:opacity-50"
            disabled={selected.size === 0}
            type="button"
            onClick={() => setDialogPartIds([...selected])}
          >
            {copy.addSelected}
          </button>
        </div>
      ) : null}
      <table className="flush-table w-full border-collapse text-sm">
        <thead>
          <tr className="border-b border-[var(--color-border-strong)] text-left text-xs uppercase tracking-wide text-[var(--color-text-muted)]">
            {canWriteShoppingLists ? (
              <th className="w-8 py-1 pr-2">
                <input
                  aria-label={copy.selectAll}
                  checked={allSelected}
                  type="checkbox"
                  onChange={() =>
                    setSelected(allSelected ? new Set() : new Set(parts.map((part) => part.partId)))
                  }
                />
              </th>
            ) : null}
            <th className="py-1 pr-2">{copy.part}</th>
            <th className="py-1 pr-2">{copy.manufacturer}</th>
            <th className="py-1 pr-2">{copy.description}</th>
            <th className="py-1 pr-2 text-right">{copy.minimum}</th>
            <th className="py-1 pr-2 text-right">{copy.inStock}</th>
            <th className="py-1 pr-2 text-right">{copy.onOrder}</th>
            <th className="py-1 pr-2 text-right">{copy.planned}</th>
            <th className="py-1 pr-2 text-right">{copy.gap}</th>
            {canWriteShoppingLists ? <th className="py-1" /> : null}
          </tr>
        </thead>
        <tbody>
          {parts.map((part) => (
            <tr className="border-b border-[var(--color-border)]" key={part.partId}>
              {canWriteShoppingLists ? (
                <td className="py-2 pr-2">
                  <input
                    aria-label={`${copy.selectPart} ${part.catalogNumber}`}
                    checked={selected.has(part.partId)}
                    type="checkbox"
                    onChange={() => toggle(part.partId)}
                  />
                </td>
              ) : null}
              <td className="py-2 pr-2">
                <Link
                  className="font-medium text-[var(--color-text-primary)] hover:underline"
                  href={`/w/${encodeURIComponent(workspaceSlug)}/parts?selectedPartId=${part.partId}&pinnedId=${part.partId}`}
                >
                  {part.catalogNumber}
                </Link>
              </td>
              <td className="py-2 pr-2">{part.manufacturerName}</td>
              <td className="py-2 pr-2 text-[var(--color-text-secondary)]">{part.description}</td>
              <td className="py-2 pr-2 text-right">{part.minimumStock}</td>
              <td className="py-2 pr-2 text-right">{part.currentStock}</td>
              <td className="py-2 pr-2 text-right">{part.onOrderQuantity}</td>
              <td className="py-2 pr-2 text-right">{part.plannedQuantity}</td>
              <td className="py-2 pr-2 text-right font-semibold">{part.gap}</td>
              {canWriteShoppingLists ? (
                <td className="py-2 text-right">
                  <button
                    className="text-sm text-[var(--color-action-primary)] hover:underline"
                    type="button"
                    onClick={() => setDialogPartIds([part.partId])}
                  >
                    {copy.addOne}
                  </button>
                </td>
              ) : null}
            </tr>
          ))}
        </tbody>
      </table>
      <p className="text-xs text-[var(--color-text-muted)]">{copy.plannedHint}</p>
      {parts.length < totalCount ? (
        <p className="text-xs text-[var(--color-text-muted)]">{copy.truncated(parts.length, totalCount)}</p>
      ) : null}
      <AddToShoppingListDialog
        partIds={dialogPartIds}
        workspaceSlug={workspaceSlug}
        onClose={() => setDialogPartIds(null)}
        onAdded={(count) => {
          setNotice(copy.added(count));
          setSelected(new Set());
          setDialogPartIds(null);
          router.refresh();
        }}
      />
    </div>
  );
}

function AddToShoppingListDialog({
  partIds,
  workspaceSlug,
  onClose,
  onAdded
}: {
  partIds: string[] | null;
  workspaceSlug: string;
  onClose: () => void;
  onAdded: (count: number) => void;
}) {
  const open = partIds !== null;
  const dialogRef = useRef<HTMLDialogElement>(null);
  const target = useShoppingListTarget({ workspaceSlug, open });
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (open) openDialog(dialogRef.current);
    else closeDialog(dialogRef.current);
  }, [open]);

  const mutation = useMutation({
    mutationFn: async () => {
      const resolved = await target.resolveListId();
      if (!resolved.ok) return { ok: false as const };
      return addLowStockToShoppingListForWorkspace({
        workspaceSlug,
        listId: resolved.listId,
        partIds: partIds ?? []
      });
    },
    onSuccess: (result) => {
      if (!result.ok) {
        setError(copy.submitError);
        return;
      }
      setError(null);
      onAdded(result.addedCount);
    },
    onError: () => setError(copy.submitError)
  });

  return (
    <DialogShell
      ref={dialogRef}
      closeLabel={copy.cancel}
      title={copy.dialogTitle}
      titleId="low-stock-to-sl-dialog-title"
      widthClassName="w-[min(32rem,calc(100vw-3rem))]"
      onClose={onClose}
      onCloseClick={onClose}
    >
      <form
        className="flex min-h-0 flex-1 flex-col overflow-hidden"
        onSubmit={(event) => {
          event.preventDefault();
          mutation.mutate();
        }}
      >
        <DialogBody className="grid gap-4">
          <p className="text-sm text-[var(--color-text-secondary)]">{copy.dialogIntro}</p>
          {target.isLoading ? (
            <p className="text-sm text-[var(--color-text-muted)]">{copy.loadingLabel}</p>
          ) : (
            <ShoppingListTargetFields state={target} copy={copy} />
          )}
        </DialogBody>
        <DialogActions
          actionLabel={copy.add}
          cancelLabel={copy.cancel}
          onCancel={onClose}
          disabled={mutation.isPending || target.isLoading}
          error={error}
        />
      </form>
    </DialogShell>
  );
}
