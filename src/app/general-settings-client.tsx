"use client";

import { useRef, useState } from "react";
import { useMutation } from "@tanstack/react-query";

import {
  DialogBody,
  DialogDestructiveButton,
  DialogFooter,
  DialogSecondaryButton,
  DialogShell,
  openDialog,
  closeDialog
} from "@/app/dialog-shell";
import { UsageCountingClient } from "@/app/usage-counting-client";
import { formatFileSize } from "@/server/feedback/feedbackAttachmentPolicy";
import {
  archiveWorkspace,
  loadStarterDictionaries,
  resetWorkspaceToDemoPreset
} from "@/server/workspaces/actions";

type GeneralSettingsClientProps = {
  canArchive: boolean;
  canReset: boolean;
  canLoadStarterDictionaries: boolean;
  /** Null where this installation does not count use, or this person may not change it (#659). */
  usageCounting: { isOn: boolean } | null;
  /** Null where this installation keeps no files (#910). */
  usedFileBytes: number | null;
  workspaceName: string;
  workspaceSlug: string;
};

const copy = {
  workspaceName: "Workspace name",
  workspaceSlug: "Workspace URL",
  usedFileSpace: "Space used by files",
  noFiles: "No files yet",
  dangerZone: "Danger zone",
  archiveWorkspace: "Archive workspace",
  archiveIntro:
    "Archiving removes this workspace from your active list and makes it inaccessible to members. All data is preserved and the workspace can be restored from the Workspaces page.",
  confirmTitle: "Archive workspace?",
  confirmBody:
    "This removes the workspace from your active list and makes it inaccessible to members. All data is preserved. You can restore it from the Workspaces page.",
  confirmArchive: "Archive",
  resetWorkspace: "Reset to demo data",
  resetIntro:
    "Replace all workspace data with a fresh demo preset. All current parts, inventory, categories, locations, purchase orders, and shopping lists will be permanently deleted.",
  resetConfirmTitle: "Reset workspace to demo data?",
  resetConfirmBody:
    "This will permanently delete all current workspace data — parts, inventory entries, purchase orders, shopping lists, categories, locations, attributes, and organizations. This cannot be undone. The workspace itself (name, URL, and members) will be preserved.",
  presetPartsOnly: "Parts & designs",
  presetPartsAndOrders: "Parts, designs, POs & shopping lists",
  resetButton: "Reset workspace",
  cancel: "Cancel",
  close: "Close",
  permissionDenied: "You do not have permission to archive this workspace.",
  unavailable: "Archiving failed. Please try again.",
  resetPermissionDenied: "You do not have permission to reset this workspace.",
  resetUnavailable: "Reset failed. Please try again.",
  starterDictionaries: "Load starter dictionaries",
  starterDictionariesIntro:
    "Add categories, attributes, common manufacturers/suppliers, and extra stock units to this workspace. Safe to run more than once — existing data is never duplicated or overwritten, and no parts or stock are added.",
  starterDictionariesButton: "Load starter dictionaries",
  starterDictionariesSuccess: "Starter dictionaries loaded.",
  starterDictionariesPermissionDenied: "You do not have permission to modify this workspace.",
  starterDictionariesUnavailable: "Loading starter dictionaries failed. Please try again."
};

export function GeneralSettingsClient({
  canArchive,
  canReset,
  canLoadStarterDictionaries,
  usageCounting,
  usedFileBytes,
  workspaceName,
  workspaceSlug
}: GeneralSettingsClientProps) {
  const archiveDialogRef = useRef<HTMLDialogElement>(null);
  const resetDialogRef = useRef<HTMLDialogElement>(null);
  const [archiveErrorMsg, setArchiveErrorMsg] = useState<string | null>(null);
  const [resetErrorMsg, setResetErrorMsg] = useState<string | null>(null);
  const [resetPreset, setResetPreset] = useState<"parts-only" | "parts-and-orders">("parts-only");
  const [starterDictionariesErrorMsg, setStarterDictionariesErrorMsg] = useState<string | null>(null);
  const [starterDictionariesSuccessMsg, setStarterDictionariesSuccessMsg] = useState<string | null>(null);

  const archiveMutation = useMutation({
    mutationFn: () => archiveWorkspace(workspaceSlug),
    onSuccess: (result) => {
      closeDialog(archiveDialogRef.current);
      if (!result.ok) {
        setArchiveErrorMsg(
          result.error === "workspace-permission-denied"
            ? copy.permissionDenied
            : copy.unavailable
        );
        return;
      }
      window.location.assign(result.redirectTo);
    }
  });

  const resetMutation = useMutation({
    mutationFn: () => resetWorkspaceToDemoPreset(workspaceSlug, resetPreset),
    onSuccess: (result) => {
      closeDialog(resetDialogRef.current);
      if (!result.ok) {
        setResetErrorMsg(
          result.error === "workspace-permission-denied"
            ? copy.resetPermissionDenied
            : copy.resetUnavailable
        );
        return;
      }
      window.location.assign(`/w/${workspaceSlug}/parts`);
    }
  });

  const starterDictionariesMutation = useMutation({
    mutationFn: () => loadStarterDictionaries(workspaceSlug),
    onSuccess: (result) => {
      if (!result.ok) {
        setStarterDictionariesSuccessMsg(null);
        setStarterDictionariesErrorMsg(
          result.error === "workspace-permission-denied"
            ? copy.starterDictionariesPermissionDenied
            : copy.starterDictionariesUnavailable
        );
        return;
      }
      setStarterDictionariesErrorMsg(null);
      setStarterDictionariesSuccessMsg(copy.starterDictionariesSuccess);
    }
  });

  return (
    <div className="max-w-lg space-y-8">
      <div className="space-y-4">
        <div className="grid gap-1">
          <p className="text-sm font-medium text-[var(--color-text-secondary)]">{copy.workspaceName}</p>
          <p className="text-sm text-[var(--color-text-primary)]">{workspaceName}</p>
        </div>
        <div className="grid gap-1">
          <p className="text-sm font-medium text-[var(--color-text-secondary)]">{copy.workspaceSlug}</p>
          <p className="font-mono text-sm text-[var(--color-text-muted)]">/w/{workspaceSlug}</p>
        </div>
        {usedFileBytes !== null && (
          <div className="grid gap-1">
            <p className="text-sm font-medium text-[var(--color-text-secondary)]">{copy.usedFileSpace}</p>
            <p className="text-sm text-[var(--color-text-primary)]">
              {usedFileBytes === 0 ? copy.noFiles : formatFileSize(usedFileBytes)}
            </p>
          </div>
        )}
      </div>

      {canLoadStarterDictionaries && (
        <div className="rounded-lg border border-[var(--color-border)] p-4">
          <p className="text-sm font-medium text-[var(--color-text-secondary)]">{copy.starterDictionaries}</p>
          <p className="mt-1 text-sm leading-6 text-[var(--color-text-secondary)]">{copy.starterDictionariesIntro}</p>
          {starterDictionariesErrorMsg && (
            <p className="mt-3 rounded-md border border-[var(--color-error-border)] bg-[var(--color-error-soft)] px-3 py-2 text-sm text-[var(--color-error)]">
              {starterDictionariesErrorMsg}
            </p>
          )}
          {starterDictionariesSuccessMsg && (
            <p className="mt-3 rounded-md border border-[var(--color-success-border)] bg-[var(--color-success-soft)] px-3 py-2 text-sm text-[var(--color-success)]">
              {starterDictionariesSuccessMsg}
            </p>
          )}
          <button
            className="mt-3 min-h-9 rounded-md border border-[var(--color-border-strong)] bg-[var(--color-bg-elevated)] px-3 py-1.5 text-sm font-medium text-[var(--color-text-primary)] transition hover:border-[var(--color-border-hover)] hover:bg-[var(--color-bg-hover)] focus:outline-none focus:ring-2 focus:ring-[var(--color-ring)] focus:ring-offset-2 disabled:opacity-60"
            type="button"
            disabled={starterDictionariesMutation.isPending}
            onClick={() => starterDictionariesMutation.mutate()}
          >
            {copy.starterDictionariesButton}
          </button>
        </div>
      )}

      {usageCounting && <UsageCountingClient initialIsOn={usageCounting.isOn} workspaceSlug={workspaceSlug} />}

      {(canArchive || canReset) && (
        <div className="rounded-lg border border-[var(--color-error-border)] p-4 space-y-6">
          <p className="text-sm font-semibold text-[var(--color-text-primary)]">{copy.dangerZone}</p>

          {canReset && (
            <div>
              <p className="text-sm font-medium text-[var(--color-text-secondary)]">{copy.resetWorkspace}</p>
              <p className="mt-1 text-sm leading-6 text-[var(--color-text-secondary)]">{copy.resetIntro}</p>
              {resetErrorMsg && (
                <p className="mt-3 rounded-md border border-[var(--color-error-border)] bg-[var(--color-error-soft)] px-3 py-2 text-sm text-[var(--color-error)]">
                  {resetErrorMsg}
                </p>
              )}
              <button
                className="mt-3 min-h-9 rounded-md border border-[var(--color-error-border)] bg-[var(--color-bg-elevated)] px-3 py-1.5 text-sm font-medium text-[var(--color-error)] transition hover:bg-[var(--color-error-soft)] focus:outline-none focus:ring-2 focus:ring-[var(--color-error-border)] focus:ring-offset-2"
                type="button"
                onClick={() => openDialog(resetDialogRef.current)}
              >
                {copy.resetWorkspace}
              </button>
            </div>
          )}

          {canArchive && (
            <div>
              <p className="text-sm font-medium text-[var(--color-text-secondary)]">{copy.archiveWorkspace}</p>
              <p className="mt-1 text-sm leading-6 text-[var(--color-text-secondary)]">{copy.archiveIntro}</p>
              {archiveErrorMsg && (
                <p className="mt-3 rounded-md border border-[var(--color-error-border)] bg-[var(--color-error-soft)] px-3 py-2 text-sm text-[var(--color-error)]">
                  {archiveErrorMsg}
                </p>
              )}
              <button
                className="mt-3 min-h-9 rounded-md border border-[var(--color-error-border)] bg-[var(--color-bg-elevated)] px-3 py-1.5 text-sm font-medium text-[var(--color-error)] transition hover:bg-[var(--color-error-soft)] focus:outline-none focus:ring-2 focus:ring-[var(--color-error-border)] focus:ring-offset-2"
                type="button"
                onClick={() => openDialog(archiveDialogRef.current)}
              >
                {copy.archiveWorkspace}
              </button>
            </div>
          )}
        </div>
      )}

      <DialogShell
        ref={archiveDialogRef}
        closeLabel={copy.close}
        title={copy.confirmTitle}
        titleId="archive-workspace-dialog-title"
        widthClassName="w-[min(32rem,calc(100vw-3rem))]"
        onClose={() => {
          if (!archiveMutation.isPending) setArchiveErrorMsg(null);
        }}
        onCloseClick={() => closeDialog(archiveDialogRef.current)}
      >
        <DialogBody>
          <p className="text-sm leading-6 text-[var(--color-text-secondary)]">{copy.confirmBody}</p>
        </DialogBody>
        <DialogFooter>
          <DialogSecondaryButton
            data-dialog-initial-focus
            disabled={archiveMutation.isPending}
            onClick={() => closeDialog(archiveDialogRef.current)}
          >
            {copy.cancel}
          </DialogSecondaryButton>
          <DialogDestructiveButton
            disabled={archiveMutation.isPending}
            onClick={() => archiveMutation.mutate()}
          >
            {copy.confirmArchive}
          </DialogDestructiveButton>
        </DialogFooter>
      </DialogShell>

      <DialogShell
        ref={resetDialogRef}
        closeLabel={copy.close}
        title={copy.resetConfirmTitle}
        titleId="reset-workspace-dialog-title"
        widthClassName="w-[min(36rem,calc(100vw-3rem))]"
        onClose={() => {
          if (!resetMutation.isPending) setResetErrorMsg(null);
        }}
        onCloseClick={() => closeDialog(resetDialogRef.current)}
      >
        <DialogBody className="space-y-4">
          <p className="text-sm leading-6 text-[var(--color-text-secondary)]">{copy.resetConfirmBody}</p>
          <fieldset className="space-y-2">
            <legend className="text-sm font-medium text-[var(--color-text-secondary)]">Select preset</legend>
            <label className="flex items-center gap-2 text-sm text-[var(--color-text-secondary)] cursor-pointer">
              <input
                type="radio"
                name="reset-preset"
                value="parts-only"
                checked={resetPreset === "parts-only"}
                onChange={() => setResetPreset("parts-only")}
                disabled={resetMutation.isPending}
              />
              {copy.presetPartsOnly}
            </label>
            <label className="flex items-center gap-2 text-sm text-[var(--color-text-secondary)] cursor-pointer">
              <input
                type="radio"
                name="reset-preset"
                value="parts-and-orders"
                checked={resetPreset === "parts-and-orders"}
                onChange={() => setResetPreset("parts-and-orders")}
                disabled={resetMutation.isPending}
              />
              {copy.presetPartsAndOrders}
            </label>
          </fieldset>
          {resetErrorMsg && (
            <p className="rounded-md border border-[var(--color-error-border)] bg-[var(--color-error-soft)] px-3 py-2 text-sm text-[var(--color-error)]">
              {resetErrorMsg}
            </p>
          )}
        </DialogBody>
        <DialogFooter>
          <DialogSecondaryButton
            data-dialog-initial-focus
            disabled={resetMutation.isPending}
            onClick={() => closeDialog(resetDialogRef.current)}
          >
            {copy.cancel}
          </DialogSecondaryButton>
          <DialogDestructiveButton
            disabled={resetMutation.isPending}
            onClick={() => resetMutation.mutate()}
          >
            {copy.resetButton}
          </DialogDestructiveButton>
        </DialogFooter>
      </DialogShell>
    </div>
  );
}
