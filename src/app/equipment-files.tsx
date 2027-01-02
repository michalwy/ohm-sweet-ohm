"use client";

import { useEffect, useRef, useState } from "react";
import { useInfiniteQuery, useMutation, useQueryClient } from "@tanstack/react-query";

import { DateDisplay } from "@/app/date-display";
import { DetailMessage } from "@/app/detail-panel";
import { DetailTableBar, tableBarButtonClassName } from "@/app/detail-tab-content";
import {
  closeDialog,
  DeleteConfirmationDialog,
  DialogBody,
  DialogFooter,
  DialogPrimaryButton,
  DialogSecondaryButton,
  DialogShell,
  openDialog
} from "@/app/dialog-shell";
import { describeFileRefusal, equipmentCopy } from "@/app/equipment-copy";
import { Tooltip } from "@/app/floating";
import { InlineEdit } from "@/app/inline-edit";
import { InnerList, type InnerListColumn } from "@/app/inner-list";
import { EmptyCell } from "@/app/list-table-cell";
import { RowActionsMenu, type RowAction } from "@/app/row-actions-menu";
import { StoredPicture } from "@/app/stored-picture";
import { equipmentFileUrl, type RecordAddress } from "@/lib/equipmentFiles";
import { formatFileSize } from "@/lib/fileSize";
import { chosenFiles, nextLookAtPictures, type ChosenFile, type Upload } from "@/lib/fileUploads";
import {
  deleteEquipmentFileAction,
  getEquipmentFilesAction,
  saveEquipmentFileAction
} from "@/server/equipment/equipmentActions";
import type { EquipmentFile } from "@/server/equipment/equipmentFiles";
import { FEEDBACK_ATTACHMENT_NAME_MAX } from "@/server/feedback/feedbackAttachmentPolicy";

// The Files tab of the equipment's details panel (#897): the pictures of a record, its other files, and those that are
// on their way. What is stored belongs to the server; what is being sent belongs to the page (`use-file-uploads.ts`).

const copy = equipmentCopy.files;

export const equipmentFilesKey = ({ workspaceSlug, equipmentId }: RecordAddress) =>
  ["equipment", workspaceSlug, "files", equipmentId] as const;

type Notify = (message: string, variant?: "error") => void;

/**
 * Downloads a file, or answers why it cannot be. Asked first, because a browser says nothing useful of a download that
 * is refused. The name it gets is the one the server gives.
 */
async function download(url: string): Promise<string | null> {
  try {
    const { ok, status } = await fetch(url, { method: "HEAD", cache: "no-store" });
    if (!ok) {
      const code = status === 404 ? "stored-file-not-found" : status === 503 ? "files-unavailable" : "internal-error";
      return describeFileRefusal({ error: code });
    }
  } catch {
    return equipmentCopy.requestFailed;
  }
  const link = document.createElement("a");
  link.href = url;
  link.download = "";
  link.click();
  return null;
}

export function EquipmentFiles({
  canWrite,
  maxBytes,
  record,
  uploads,
  onAdd,
  onDismiss,
  onNotice
}: {
  canWrite: boolean;
  /** How large one file may be in this installation. */
  maxBytes: number;
  record: RecordAddress;
  /** Those of this record. */
  uploads: Upload[];
  onAdd: (files: ChosenFile[]) => void;
  onDismiss: (uploadId: number) => void;
  onNotice: Notify;
}) {
  const { workspaceSlug, equipmentId } = record;
  const queryClient = useQueryClient();
  const input = useRef<HTMLInputElement>(null);
  const [openedId, setOpenedId] = useState<string | null>(null);
  const [toDelete, setToDelete] = useState<EquipmentFile | null>(null);

  const query = useInfiniteQuery({
    queryKey: equipmentFilesKey(record),
    initialPageParam: null as string | null,
    queryFn: async ({ pageParam }) => {
      const result = await getEquipmentFilesAction({ workspaceSlug, id: equipmentId, cursor: pageParam });
      if (!result.ok) throw new Error(result.error);
      return result.data;
    },
    getNextPageParam: (lastPage) => lastPage.nextCursor,
    // So that a picture in preparation appears by itself.
    refetchInterval: ({ state }) => nextLookAtPictures(state.data?.pages.flatMap(({ items }) => items) ?? [], Date.now())
  });

  /** The record says how many files it has and which picture is the main one, in the list too. */
  const readAgain = () => queryClient.invalidateQueries({ queryKey: ["equipment", workspaceSlug] });

  const saveMutation = useMutation({
    mutationFn: (change: { fileId: string; name?: string; isMainPicture?: true }) =>
      saveEquipmentFileAction({ workspaceSlug, id: equipmentId, ...change }),
    // Said at the name that was typed, or in a notice.
    onError: () => undefined
  });

  async function save(change: { fileId: string; name?: string; isMainPicture?: true }): Promise<string | null> {
    const result = await saveMutation.mutateAsync(change).catch(() => ({ ok: false as const, error: "internal-error" }));
    await readAgain();
    return result.ok ? null : describeFileRefusal(result);
  }

  const deleteMutation = useMutation({
    mutationFn: (file: EquipmentFile) => deleteEquipmentFileAction({ workspaceSlug, id: equipmentId, fileId: file.id }),
    onSuccess: async (result) => {
      if (result.ok) onNotice(copy.deletedToast);
      else onNotice(describeFileRefusal(result), "error");
      await readAgain();
    }
  });

  const startDownload = (file: EquipmentFile) =>
    void download(equipmentFileUrl(record, file.id)).then((reason) => reason && onNotice(reason, "error"));

  const files = query.data?.pages.flatMap(({ items }) => items);
  const opened = files?.find(({ id }) => id === openedId);

  return (
    <>
      {canWrite ? (
        <DetailTableBar
          actions={
            // What was chosen is taken at once, so the field never holds anything that a reload could lose.
            <span data-reload-safe>
              <input
                ref={input}
                hidden
                multiple
                aria-label={copy.add}
                type="file"
                onChange={(event) => {
                  const chosen = chosenFiles(event.target.files ?? []);
                  event.target.value = "";
                  if (chosen.length > 0) onAdd(chosen);
                }}
              />
              <button className={tableBarButtonClassName} type="button" onClick={() => input.current?.click()}>
                {copy.add}
              </button>
            </span>
          }
        >
          <p className="text-sm text-[var(--color-text-muted)]">
            {copy.hint.replace("{size}", () => formatFileSize(maxBytes))}
          </p>
        </DetailTableBar>
      ) : null}
      {uploads.length > 0 ? <UploadList uploads={uploads} onDismiss={onDismiss} /> : null}
      {files && files.length > 0 ? (
        <StoredFiles
          canWrite={canWrite}
          files={files}
          record={record}
          onDelete={setToDelete}
          onDownload={startDownload}
          onLost={(reason) => onNotice(reason, "error")}
          onMakeMain={(file) =>
            void save({ fileId: file.id, isMainPicture: true }).then((reason) => reason && onNotice(reason, "error"))
          }
          onOpen={(file) => setOpenedId(file.id)}
          onRename={(file, name) => save({ fileId: file.id, name })}
        />
      ) : uploads.length === 0 || !files ? (
        <DetailMessage>
          {files ? copy.empty : query.isError ? equipmentCopy.requestFailed : copy.loading}
        </DetailMessage>
      ) : null}
      {query.hasNextPage ? (
        <div>
          <button
            className={tableBarButtonClassName}
            disabled={query.isFetchingNextPage}
            type="button"
            onClick={() => void query.fetchNextPage()}
          >
            {copy.showMore}
          </button>
        </div>
      ) : null}
      {opened ? (
        <PictureDialog
          key={opened.id}
          picture={opened}
          record={record}
          onClose={() => setOpenedId(null)}
          onDownload={() => startDownload(opened)}
        />
      ) : null}
      {toDelete ? (
        <DeleteConfirmationDialog
          open
          body={copy.deleteBody}
          cancelLabel={equipmentCopy.cancel}
          closeLabel={equipmentCopy.close}
          confirmLabel={equipmentCopy.delete}
          deleteLabel={equipmentCopy.deleteTitle}
          isPending={deleteMutation.isPending}
          itemName={toDelete.name}
          onCancel={() => setToDelete(null)}
          onConfirm={() => deleteMutation.mutate(toDelete)}
        />
      ) : null}
    </>
  );
}

/** What is on its way, and what was refused, until it is dismissed. */
export function UploadList({ uploads, onDismiss }: { uploads: Upload[]; onDismiss: (id: number) => void }) {
  return (
    <ul
      aria-label={copy.uploadsLabel}
      className="divide-y divide-[var(--color-border)] rounded-md border border-[var(--color-border)] text-sm"
    >
      {uploads.map(({ id, name, reason, sent, state }) => (
        <li key={id} className="flex min-h-10 items-center gap-3 px-3 py-1.5">
          <span className="w-64 shrink-0 truncate text-[var(--color-text-primary)]" title={name}>
            {name}
          </span>
          {state === "refused" ? (
            <>
              <span className="min-w-0 flex-1 text-[var(--color-error)]" role="alert">
                {reason}
              </span>
              <button
                aria-label={copy.dismiss.replace("{name}", () => name)}
                className="rounded px-2 py-1 text-[var(--color-text-muted)] hover:bg-[var(--color-bg-hover)] hover:text-[var(--color-text-secondary)]"
                type="button"
                onClick={() => onDismiss(id)}
              >
                ×
              </button>
            </>
          ) : (
            <>
              <span
                aria-label={name}
                aria-valuemax={100}
                aria-valuemin={0}
                aria-valuenow={Math.round(sent * 100)}
                className="h-1.5 max-w-96 flex-1 overflow-hidden rounded-full bg-[var(--color-bg-muted)]"
                role="progressbar"
              >
                <span
                  className="block h-full rounded-full bg-[var(--color-accent)] transition-[width]"
                  style={{ width: `${Math.round(sent * 100)}%` }}
                />
              </span>
              <span className="whitespace-nowrap tabular-nums text-[var(--color-text-muted)]">
                {state === "sending" ? `${Math.round(sent * 100)}%` : copy.uploadStates[state]}
              </span>
            </>
          )}
        </li>
      ))}
    </ul>
  );
}

/** The pictures of a record, then its other files. Without `canWrite` nothing here changes anything. */
export function StoredFiles({
  canWrite,
  files,
  record,
  onDelete,
  onDownload,
  onLost,
  onMakeMain,
  onOpen,
  onRename
}: {
  canWrite: boolean;
  files: EquipmentFile[];
  record: RecordAddress;
  onDelete: (file: EquipmentFile) => void;
  onDownload: (file: EquipmentFile) => void;
  onLost: (reason: string) => void;
  onMakeMain: (file: EquipmentFile) => void;
  onOpen: (file: EquipmentFile) => void;
  onRename: (file: EquipmentFile, name: string) => Promise<string | null>;
}) {
  const pictures = files.filter(({ pictureState }) => pictureState !== null);
  const others = files.filter(({ pictureState }) => pictureState === null);
  const deletion = (file: EquipmentFile): RowAction => ({
    icon: "delete",
    label: equipmentCopy.delete,
    destructive: true,
    onSelect: () => onDelete(file)
  });
  const name = (file: EquipmentFile) => (
    <InlineEdit
      key={file.id}
      canEdit={canWrite}
      label={copy.name}
      maxLength={FEEDBACK_ATTACHMENT_NAME_MAX}
      value={file.name}
      onLost={onLost}
      onSave={(text) => onRename(file, text)}
    >
      <span className="block truncate" title={file.name}>
        {file.name}
      </span>
    </InlineEdit>
  );
  const columns: InnerListColumn<EquipmentFile>[] = [
    {
      id: "name",
      label: copy.name,
      isAlwaysShown: true,
      grows: true,
      defaultWidth: 240,
      cellClassName: "text-[var(--color-text-primary)]",
      sortBy: (file) => file.name,
      cell: name
    },
    {
      id: "size",
      label: copy.size,
      align: "right",
      defaultWidth: 100,
      sortBy: ({ size }) => size,
      cell: ({ size }) => formatFileSize(size)
    },
    {
      id: "added",
      label: copy.added,
      defaultWidth: 130,
      sortBy: ({ createdAt }) => createdAt,
      cell: ({ createdAt }) => <DateDisplay value={createdAt} />
    },
    {
      id: "addedBy",
      label: copy.addedBy,
      defaultWidth: 160,
      defaultVisible: false,
      sortBy: ({ addedByName }) => addedByName,
      cell: ({ addedByName }) => addedByName ?? <EmptyCell />
    }
  ];

  return (
    <>
      {pictures.length > 0 ? (
        <ul aria-label={copy.pictures} className="grid grid-cols-[repeat(auto-fill,minmax(11rem,1fr))] gap-4">
          {pictures.map((picture) => (
            <li key={picture.id} className="grid min-w-0 max-w-64 content-start gap-1.5 text-sm">
              <PicturePlace picture={picture} record={record} onOpen={() => onOpen(picture)} />
              <div className="flex items-start gap-2">
                <div className="min-w-0 flex-1 text-[var(--color-text-primary)]">
                  {name(picture)}
                  {picture.isMainPicture ? (
                    <span className="text-xs text-[var(--color-text-muted)]">{copy.mainPicture}</span>
                  ) : null}
                </div>
                {canWrite ? (
                  <RowActionsMenu
                    actions={[
                      ...(picture.isMainPicture || picture.pictureState === "FAILED"
                        ? []
                        : [{ label: copy.makeMain, onSelect: () => onMakeMain(picture) }]),
                      ...(picture.pictureState === "READY"
                        ? [{ label: copy.download, onSelect: () => onDownload(picture) }]
                        : []),
                      deletion(picture)
                    ]}
                  />
                ) : null}
              </div>
            </li>
          ))}
        </ul>
      ) : null}
      {others.length > 0 ? (
        <InnerList
          columns={columns}
          end={{
            width: canWrite ? 104 : 56,
            cell: (file) => (
              <div className="flex justify-end gap-2">
                <Tooltip label={copy.download}>
                  <button
                    aria-label={`${copy.download}: ${file.name}`}
                    className="min-h-8 rounded-md border border-[var(--color-border-strong)] bg-[var(--color-bg-elevated)] px-2.5 py-1 text-[var(--color-text-secondary)] transition hover:border-[var(--color-border-hover)] hover:bg-[var(--color-bg-hover)] focus:outline-none focus:ring-2 focus:ring-[var(--color-ring-strong)] focus:ring-offset-2"
                    type="button"
                    onClick={() => onDownload(file)}
                  >
                    <svg aria-hidden="true" className="h-4 w-4" fill="none" viewBox="0 0 20 20">
                      <path
                        d="M10 3.5v9m0 0 3.5-3.5M10 12.5 6.5 9M4 16.5h12"
                        stroke="currentColor"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                        strokeWidth="1.5"
                      />
                    </svg>
                  </button>
                </Tooltip>
                {canWrite ? <RowActionsMenu actions={[deletion(file)]} /> : null}
              </div>
            )
          }}
          getRowKey={({ id }) => id}
          label={copy.others}
          listKey="equipment-files"
          rows={others}
        />
      ) : null}
    </>
  );
}

const placeClassName =
  "flex h-36 w-full items-center justify-center overflow-hidden rounded-md border border-[var(--color-border)] bg-[var(--color-bg-subtle)] text-center text-xs text-[var(--color-text-muted)]";

/** A small picture that opens large, or why there is none to see. */
function PicturePlace({ picture, record, onOpen }: { picture: EquipmentFile; record: RecordAddress; onOpen: () => void }) {
  if (picture.pictureState !== "READY") {
    return <p className={`${placeClassName} px-3`}>{picture.pictureState === "FAILED" ? copy.failed : copy.preparing}</p>;
  }
  return (
    <button
      aria-label={copy.open.replace("{name}", () => picture.name)}
      className={`${placeClassName} transition hover:border-[var(--color-border-hover)] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-ring-strong)]`}
      type="button"
      onClick={onOpen}
    >
      <StoredPicture
        alt=""
        className="max-h-full max-w-full object-contain"
        fallback={<span className="px-3">{copy.unavailable}</span>}
        src={equipmentFileUrl(record, picture.id, "list")}
      />
    </button>
  );
}

/** Mount it while it is open. */
function PictureDialog({
  picture,
  record,
  onClose,
  onDownload
}: {
  picture: EquipmentFile;
  record: RecordAddress;
  onClose: () => void;
  onDownload: () => void;
}) {
  const dialogRef = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    openDialog(dialogRef.current);
  }, []);

  return (
    <DialogShell
      ref={dialogRef}
      closeLabel={equipmentCopy.close}
      title={picture.name}
      titleId="equipment-picture-title"
      widthClassName="w-fit min-w-96 max-w-[calc(100vw-3rem)]"
      onClose={onClose}
    >
      <DialogBody className="flex items-center justify-center">
        <StoredPicture
          alt={picture.name}
          className="max-h-[calc(100vh-14rem)] min-h-24 max-w-full object-contain"
          fallback={<p className="py-10 text-sm text-[var(--color-text-muted)]">{copy.unavailable}</p>}
          src={equipmentFileUrl(record, picture.id, "page")}
        />
      </DialogBody>
      <DialogFooter>
        <DialogSecondaryButton onClick={onDownload}>{copy.download}</DialogSecondaryButton>
        <DialogPrimaryButton data-dialog-initial-focus type="button" onClick={() => closeDialog(dialogRef.current)}>
          {equipmentCopy.close}
        </DialogPrimaryButton>
      </DialogFooter>
    </DialogShell>
  );
}
