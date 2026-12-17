"use client";

import { useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { useMutation } from "@tanstack/react-query";

import { adminCopy as copy } from "@/app/admin/admin-copy";
import { DialogActions, DialogBody, DialogShell, closeDialog, openDialog } from "@/app/dialog-shell";
import {
  deleteUserAction,
  deleteUserDataAction,
  deleteUserPermanentlyAction,
  restoreUserAction
} from "@/server/admin/adminActions";
import type { AccountState } from "@/server/admin/accountDeletionPolicy";

/** `user`: the soft deletion (#513); `permanent` and `data` are final and typed to confirm (#324). */
type Mode = "data" | "user" | "permanent";

const buttonBaseClass =
  "inline-flex min-h-9 items-center justify-center rounded-md border bg-[var(--color-bg-elevated)] px-3 py-1.5 text-sm font-medium transition focus:outline-none focus:ring-2 focus:ring-offset-2 disabled:opacity-60";
const destructiveButtonClass = `${buttonBaseClass} border-[var(--color-error-border)] text-[var(--color-error)] hover:bg-[var(--color-error-soft)] focus:ring-[var(--color-error-border)]`;
const neutralButtonClass = `${buttonBaseClass} border-[var(--color-border-strong)] text-[var(--color-text-primary)] hover:bg-[var(--color-bg-subtle)] focus:ring-[var(--color-ring)]`;

const titles: Record<Mode, string> = {
  data: copy.deleteDataTitle,
  user: copy.deleteUserTitle,
  permanent: copy.deleteUserPermanentlyTitle
};

/**
 * An account's actions in the admin panel: delete it softly, restorable for `restoreDays` (#513);
 * restore it; delete it permanently now, or delete its data — the last two behind a typed
 * confirmation of its email (#324).
 */
export function AdminUserActions({
  userId,
  email,
  state,
  solelyOwnedCount,
  restoreDays
}: {
  userId: string;
  email: string;
  state: AccountState;
  solelyOwnedCount: number;
  restoreDays: number;
}) {
  const router = useRouter();
  const dialogRef = useRef<HTMLDialogElement>(null);
  const [mode, setMode] = useState<Mode>("data");
  const [confirmInput, setConfirmInput] = useState("");
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [restoreError, setRestoreError] = useState<string | null>(null);

  const mutation = useMutation({
    mutationFn: async () => {
      if (mode === "data") {
        return deleteUserDataAction(userId);
      }

      return mode === "user" ? deleteUserAction(userId) : deleteUserPermanentlyAction(userId, confirmInput);
    },
    onSuccess: (result) => {
      if (!result.ok) {
        setErrorMsg(copy.errors[result.error] ?? copy.errors.unavailable);
        return;
      }

      closeDialog(dialogRef.current);

      if (mode === "permanent") {
        router.push("/admin");
      }

      router.refresh();
    }
  });

  const restore = useMutation({
    mutationFn: () => restoreUserAction(userId),
    onSuccess: (result) => {
      setRestoreError(result.ok ? null : (copy.errors[result.error] ?? copy.errors.unavailable));
      router.refresh();
    }
  });

  function open(nextMode: Mode) {
    setMode(nextMode);
    setConfirmInput("");
    setErrorMsg(null);
    openDialog(dialogRef.current);
  }

  function close() {
    if (!mutation.isPending) {
      closeDialog(dialogRef.current);
    }
  }

  const typed = mode !== "user";
  const canConfirm =
    !mutation.isPending && (!typed || confirmInput.trim().toLowerCase() === email.toLowerCase());

  if (state === "purging") {
    return null;
  }

  return (
    <div className="flex shrink-0 flex-col items-end gap-2">
      <div className="flex items-center gap-2">
        {state === "active" ? (
          <>
            <button className={destructiveButtonClass} type="button" onClick={() => open("data")}>
              {copy.deleteData}
            </button>
            <button className={destructiveButtonClass} type="button" onClick={() => open("user")}>
              {copy.deleteUser}
            </button>
          </>
        ) : (
          <button
            className={neutralButtonClass}
            disabled={restore.isPending}
            type="button"
            onClick={() => restore.mutate()}
          >
            {copy.restoreUser}
          </button>
        )}
        <button className={destructiveButtonClass} type="button" onClick={() => open("permanent")}>
          {copy.deleteUserPermanently}
        </button>
      </div>
      {restoreError ? <p className="text-sm text-[var(--color-error)]">{restoreError}</p> : null}

      <DialogShell
        ref={dialogRef}
        closeLabel={copy.close}
        title={titles[mode]}
        titleId="admin-delete-user-dialog-title"
        widthClassName="w-[min(34rem,calc(100vw-3rem))]"
        onCloseClick={close}
      >
        <form
          onSubmit={(event) => {
            event.preventDefault();
            if (canConfirm) mutation.mutate();
          }}
        >
          <DialogBody>
            <p className="text-sm leading-6 text-[var(--color-text-secondary)]">
              {mode === "data"
                ? copy.deleteDataBody(solelyOwnedCount)
                : mode === "user"
                  ? copy.deleteUserBody(restoreDays)
                  : copy.deleteUserPermanentlyBody}
            </p>
            {typed ? (
              <div className="mt-4 grid gap-1.5">
                <label
                  className="text-sm font-medium text-[var(--color-text-secondary)]"
                  htmlFor="admin-delete-confirm-input"
                >
                  {copy.confirmInstruction}
                </label>
                <input
                  autoComplete="off"
                  className="min-h-9 rounded-md border border-[var(--color-border-strong)] bg-[var(--color-bg-elevated)] px-3 py-1.5 text-sm text-[var(--color-text-primary)] outline-none transition placeholder:text-[var(--color-text-placeholder)] hover:border-[var(--color-border-hover)] focus:border-[var(--color-border-hover)] focus:ring-2 focus:ring-[var(--color-ring)]"
                  data-dialog-initial-focus
                  disabled={mutation.isPending}
                  id="admin-delete-confirm-input"
                  placeholder={copy.confirmPlaceholder}
                  type="text"
                  value={confirmInput}
                  onChange={(event) => setConfirmInput(event.target.value)}
                />
              </div>
            ) : null}
            {errorMsg ? (
              <p className="mt-3 rounded-md border border-[var(--color-error-border)] bg-[var(--color-error-soft)] px-3 py-2 text-sm text-[var(--color-error)]">
                {errorMsg}
              </p>
            ) : null}
          </DialogBody>
          <DialogActions actionLabel={copy.delete} variant="destructive" disabled={!canConfirm} />
        </form>
      </DialogShell>
    </div>
  );
}
