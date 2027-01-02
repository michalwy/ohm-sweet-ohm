import "server-only";

import type { Readable } from "node:stream";

import type { Prisma, StoredObjectKind } from "@/generated/prisma/client";
import { requireActorPermission, type WorkspaceActor } from "@/server/access-control/actor";
import type { PermissionKey } from "@/server/access-control/permissions";
import { getPgBoss } from "@/server/db/pgBoss";
import { workspaceDb } from "@/server/db/prisma";
import { FEEDBACK_DOWNLOAD_TYPE, safeAttachmentName } from "@/server/feedback/feedbackAttachmentPolicy";
import { reportError } from "@/server/telemetry/telemetry";

import { detectFileKind, FILE_HEAD_BYTES } from "./fileContent";
import { FileStoreUnavailableError, getFileStore, logStoreUnavailable } from "./fileStore";
import { queuePicturePreparation } from "./pictureQueue";
import { withoutHiddenData } from "./pictureContent";
import { SpooledUpload, takeTurns, UPLOADS_AT_ONCE } from "./spooledUpload";
import { attachObjects, giveUpObjects, writeObject } from "./storedObjects";
import { fileTooLarge, StoredFileError } from "./storedFileError";

/**
 * The files people add (#910, ADR 0057): storing, opening and deleting one, and the space they take.
 *
 * A file has no rights of its own: it follows those of the record it belongs to. So every function takes who
 * acts and **the permission of that record**, and asks for it each time. A file of another workspace is not
 * found.
 */

type Access = {
  actor: WorkspaceActor;
  /** What the record that the file belongs to asks for. */
  permission: PermissionKey;
};

/** What of a file is opened: what was added, or one of the smaller versions of a picture. */
export type StoredFileVersion = "original" | "page" | "list";

const OBJECT_KINDS: Record<StoredFileVersion, StoredObjectKind> = {
  original: "CONTENT",
  page: "PAGE_PICTURE",
  list: "LIST_PICTURE"
};

/** What the smaller versions of a picture are written as. */
export const SMALL_PICTURE_TYPE = "image/webp";

/** Per process, as it bounds this process's temporary directory. */
const inTurn = takeTurns(UPLOADS_AT_ONCE);

async function requireStore() {
  const configured = await getFileStore();

  if (!configured) {
    throw new StoredFileError("files-not-offered");
  }

  return configured;
}

/**
 * Stores one file and answers its id. The content is read once, as it comes; `announcedSize` refuses a file
 * that is too large before any of it is read. A picture loses its hidden data here, before the store has it,
 * and is in preparation until its smaller versions are made.
 *
 * `attach` runs in the transaction that makes the file exist: it is where the record takes it.
 */
export async function storeFile({
  actor,
  permission,
  name,
  content,
  announcedSize = null,
  attach
}: Access & {
  name: string;
  content: AsyncIterable<Uint8Array>;
  announcedSize?: number | null;
  attach?: (tx: Prisma.TransactionClient, fileId: string) => Promise<void>;
}): Promise<{ id: string }> {
  requireActorPermission(actor, permission);

  const { store, maxFileBytes } = await requireStore();

  if (announcedSize !== null && announcedSize > maxFileBytes) {
    throw fileTooLarge(maxFileBytes);
  }

  const workspaceId = actor.workspace.id;
  const file = await inTurn(async () => {
    const upload = await SpooledUpload.receive(content, maxFileBytes);

    try {
      const { contentType, parts, size } = await examine(upload);
      const key = await writeObject(store, { kind: "CONTENT", content: upload.stream(parts), size }).catch(
        asUnavailable
      );

      try {
        return await workspaceDb(workspaceId).$transaction(async (tx) => {
          const created = await tx.storedFile.create({
            data: {
              workspaceId,
              name: safeAttachmentName(name),
              contentType,
              size,
              pictureState: contentType === FEEDBACK_DOWNLOAD_TYPE ? null : "PREPARING",
              createdByUserId: actor.user.id
            },
            select: { id: true, pictureState: true }
          });

          await attachObjects(tx, [key], created.id);
          await attach?.(tx, created.id);

          return created;
        });
      } catch (error) {
        await giveUpObjects([key]);
        throw error;
      }
    } finally {
      await upload.close();
    }
  });

  if (file.pictureState !== null) {
    // The worker also looks for pictures nobody told it of, so a queue that is away costs only time.
    await getPgBoss()
      .then((boss) => queuePicturePreparation(boss, { workspaceId, fileId: file.id }))
      .catch((error: unknown) => {
        console.error(JSON.stringify({ event: "picture-preparation-not-queued", fileId: file.id, error: String(error) }));
        reportError(error);
      });
  }

  return { id: file.id };
}

/** What the upload is, and which of its bytes are kept. */
async function examine(upload: SpooledUpload) {
  if (upload.size === 0) {
    throw new StoredFileError("file-empty");
  }

  const kind = detectFileKind(await upload.read(0, FILE_HEAD_BYTES));

  if (kind === "heic") {
    throw new StoredFileError("picture-heic-not-supported");
  }

  if (kind === FEEDBACK_DOWNLOAD_TYPE) {
    return { contentType: kind, parts: undefined, size: upload.size };
  }

  return { contentType: kind, ...(await withoutHiddenData(kind, upload)) };
}

function asUnavailable(error: unknown): never {
  if (error instanceof FileStoreUnavailableError) {
    logStoreUnavailable(error);
    throw new StoredFileError("files-unavailable");
  }

  throw error;
}

export type OpenedFile = {
  name: string;
  /** A picture's type, or `application/octet-stream` for what is only downloaded. */
  contentType: string;
  isPicture: boolean;
  size: number;
  /** Read it to its end or destroy it. */
  content: Readable;
};

/**
 * Opens a file. A picture is given out only once it is prepared, in every version: until then it says so,
 * and one that could not be read is never given out.
 */
export async function openStoredFile({
  actor,
  permission,
  fileId,
  version = "original"
}: Access & { fileId: string; version?: StoredFileVersion }): Promise<OpenedFile> {
  requireActorPermission(actor, permission);

  const { store } = await requireStore();
  const file = await workspaceDb(actor.workspace.id).storedFile.findFirst({
    where: { id: fileId, workspaceId: actor.workspace.id },
    select: {
      name: true,
      contentType: true,
      pictureState: true,
      objects: { where: { kind: OBJECT_KINDS[version] }, select: { key: true, size: true } }
    }
  });

  if (!file || (version !== "original" && file.pictureState === null)) {
    throw new StoredFileError("stored-file-not-found");
  }

  if (file.pictureState === "PREPARING") {
    throw new StoredFileError("picture-in-preparation");
  }

  if (file.pictureState === "FAILED") {
    throw new StoredFileError("picture-unreadable");
  }

  const object = file.objects.at(0);

  if (!object) {
    throw new Error("A stored file has no object.");
  }

  const size = Number(object.size);
  const found = await store.get(object.key).catch(asUnavailable);

  if (found?.size !== size) {
    found?.content.destroy();
    // The store answers, and has not what was put there: another store than before, or an older copy of it.
    console.error(JSON.stringify({ event: "stored-object-missing", fileId, store: store.id }));
    throw new StoredFileError("files-unavailable");
  }

  return {
    name: version === "original" ? file.name : `${file.name.replace(/\.[^.]*$/, "") || file.name}.webp`,
    contentType: version === "original" ? file.contentType : SMALL_PICTURE_TYPE,
    isPicture: file.pictureState !== null,
    size,
    content: found.content
  };
}

/**
 * Deletes a file, in the transaction of its caller where one is given. Its record goes now; the worker removes
 * what the store has of it.
 */
export async function deleteStoredFile({
  actor,
  permission,
  fileId,
  tx
}: Access & { fileId: string; tx?: Prisma.TransactionClient }): Promise<void> {
  requireActorPermission(actor, permission);
  await requireStore();

  const { count } = await (tx ?? workspaceDb(actor.workspace.id)).storedFile.deleteMany({
    where: { id: fileId, workspaceId: actor.workspace.id }
  });

  if (count === 0) {
    throw new StoredFileError("stored-file-not-found");
  }
}

/** The bytes of everything that was added to a workspace, without the smaller versions of its pictures. */
export async function getUsedFileBytes(workspaceId: string, db?: Prisma.TransactionClient): Promise<number> {
  const { _sum } = await (db ?? workspaceDb(workspaceId)).storedFile.aggregate({
    where: { workspaceId },
    _sum: { size: true }
  });

  return Number(_sum.size ?? 0);
}
