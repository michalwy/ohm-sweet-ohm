import "server-only";

import { Prisma } from "@/generated/prisma/client";
import type { WorkspaceActor } from "@/server/access-control/actor";
import { readWorkspace, workspaceDb } from "@/server/db/prisma";
import { cleanFileName } from "@/server/feedback/feedbackAttachmentPolicy";
import { keepsFiles } from "@/server/files/fileStoreSetting";
import { StoredFileError } from "@/server/files/storedFileError";
import {
  deleteStoredFile,
  openStoredFile,
  storeFile,
  type OpenedFile,
  type StoredFileVersion
} from "@/server/files/storedFiles";
import { decodeListCursor, encodeListCursor, getListPageSize, type ListPage } from "@/server/pagination";

/**
 * The files of an equipment record (#911, ADR 0056): its pictures, the invoice, the warranty card, the manual.
 * They are kept as ADR 0057 says and follow the rights of equipment. A record that is deleted takes them along
 * (the database's CASCADE), and a file of another record or another workspace is not found.
 *
 * A change locks the record's row first, as every change of it does (`equipment.ts`).
 */

const fileSelect = {
  id: true,
  name: true,
  size: true,
  contentType: true,
  pictureState: true,
  createdAt: true,
  createdBy: { select: { name: true } }
} satisfies Prisma.StoredFileSelect;

type FileRow = Prisma.StoredFileGetPayload<{ select: typeof fileSelect }>;
type Db = Pick<Prisma.TransactionClient, "$queryRaw" | "storedFile" | "equipment">;
type OfRecord = { workspaceId: string; equipmentId: string };

export type EquipmentFile = ReturnType<typeof toFile>;

function toFile(row: FileRow, mainPictureId: string | null) {
  return {
    id: row.id,
    name: row.name,
    size: Number(row.size),
    contentType: row.contentType,
    pictureState: row.pictureState,
    isMainPicture: row.id === mainPictureId,
    addedByName: row.createdBy?.name ?? null,
    createdAt: row.createdAt.toISOString()
  };
}

function requireFilesOffered() {
  if (!keepsFiles()) throw new StoredFileError("files-not-offered");
}

async function requireEquipment(db: Db, { workspaceId, equipmentId }: OfRecord) {
  const found = await db.equipment.findFirst({ where: { id: equipmentId, workspaceId }, select: { id: true } });
  if (!found) throw new Error("equipment-not-found");
}

/** What a record says of its files: how many, and which picture is the main one. */
export type FileFacts = Map<string, { fileCount: number; mainPictureId: string | null }>;

/**
 * By record, for those that have files; none where the installation keeps no files. **The main picture** is the
 * one that was chosen, else the first that was added; never one that cannot be shown.
 */
export async function readFileFacts(db: Db, workspaceId: string, equipmentIds: string[]): Promise<FileFacts> {
  if (equipmentIds.length === 0 || !keepsFiles()) return new Map();
  const rows = await db.$queryRaw<Array<{ equipmentId: string; fileCount: number; mainPictureId: string | null }>>`
    SELECT
      file."equipmentId",
      COUNT(*)::int AS "fileCount",
      (ARRAY_AGG(file."id" ORDER BY file."id" = record."mainPictureId" DESC, file."createdAt", file."id")
        FILTER (WHERE file."pictureState" <> 'FAILED'))[1] AS "mainPictureId"
    FROM "StoredFile" file
    JOIN "Equipment" record ON record."id" = file."equipmentId"
    WHERE file."workspaceId" = ${workspaceId} AND file."equipmentId" = ANY(${equipmentIds})
    GROUP BY file."equipmentId"
  `;
  return new Map(rows.map(({ equipmentId, ...facts }) => [equipmentId, facts]));
}

type FileCursor = { createdAt: string; id: string };

/** A page of a record's files in the order they were added, inside the caller's read. */
async function readPage(
  db: Db,
  input: OfRecord & { cursor?: string | null; pageSize?: number | null; sortDir?: "asc" | "desc" }
): Promise<ListPage<EquipmentFile>> {
  const { workspaceId, equipmentId, sortDir = "asc" } = input;
  const limit = getListPageSize(input.pageSize);
  const after = decodeListCursor<FileCursor>(input.cursor);
  const beyond = sortDir === "asc" ? "gt" : "lt";
  const facts = (await readFileFacts(db, workspaceId, [equipmentId])).get(equipmentId);
  const rows = await db.storedFile.findMany({
    where: {
      workspaceId,
      equipmentId,
      ...(after && {
        OR: [{ createdAt: { [beyond]: after.createdAt } }, { createdAt: after.createdAt, id: { [beyond]: after.id } }]
      })
    },
    orderBy: [{ createdAt: sortDir }, { id: sortDir }],
    take: limit + 1,
    select: fileSelect
  });
  const items = rows.slice(0, limit).map((row) => toFile(row, facts?.mainPictureId ?? null));
  const last = items.at(-1);
  const count = facts?.fileCount ?? 0;
  return {
    items,
    nextCursor:
      rows.length > limit && last ? encodeListCursor<FileCursor>({ createdAt: last.createdAt, id: last.id }) : null,
    totalCount: count,
    filteredCount: count
  };
}

export async function listEquipmentFiles(
  input: OfRecord & { cursor?: string | null; pageSize?: number | null; sortDir?: "asc" | "desc" }
): Promise<ListPage<EquipmentFile>> {
  requireFilesOffered();
  return readWorkspace(input.workspaceId, async (db) => {
    await requireEquipment(db, input);
    return readPage(db, input);
  });
}

/** The first page of a record's files, for the record itself; null where the installation keeps no files. */
export async function readFirstFiles(db: Db, input: OfRecord): Promise<EquipmentFile[] | null> {
  return keepsFiles() ? (await readPage(db, input)).items : null;
}

async function readFile(db: Db, { workspaceId, equipmentId, fileId }: OfRecord & { fileId: string }) {
  await requireEquipment(db, { workspaceId, equipmentId });
  const row = await db.storedFile.findFirst({ where: { id: fileId, workspaceId, equipmentId }, select: fileSelect });
  if (!row) throw new StoredFileError("stored-file-not-found");
  const facts = await readFileFacts(db, workspaceId, [equipmentId]);
  return toFile(row, facts.get(equipmentId)?.mainPictureId ?? null);
}

export async function getEquipmentFile(input: OfRecord & { fileId: string }): Promise<EquipmentFile> {
  requireFilesOffered();
  return readWorkspace(input.workspaceId, (db) => readFile(db, input));
}

type ByActor = { actor: WorkspaceActor; equipmentId: string };

const ofRecord = ({ actor, equipmentId }: ByActor): OfRecord => ({ workspaceId: actor.workspace.id, equipmentId });

/** Opens a file of a record: a picture in the version asked for, anything else as it was added. */
export async function openEquipmentFile(
  input: ByActor & { fileId: string; version?: StoredFileVersion }
): Promise<OpenedFile> {
  await getEquipmentFile({ ...ofRecord(input), fileId: input.fileId });
  return openStoredFile({ ...input, permission: "equipment:read" });
}

/** Adds one file. Its content is read only once the record is known to be there. */
export async function addEquipmentFile(
  input: ByActor & { name: string; content: AsyncIterable<Uint8Array>; announcedSize?: number | null }
): Promise<EquipmentFile> {
  requireFilesOffered();
  const record = ofRecord(input);
  await requireEquipment(workspaceDb(record.workspaceId), record);

  const { id } = await storeFile({
    ...input,
    permission: "equipment:write",
    async attach(tx, fileId) {
      // Held so that the record is not deleted, nor the receipt that made it undone, before this commits.
      const held = await tx.$queryRaw<unknown[]>`
        SELECT id FROM "Equipment" WHERE id = ${record.equipmentId} AND "workspaceId" = ${record.workspaceId} FOR KEY SHARE
      `;
      if (held.length === 0) throw new Error("equipment-not-found");
      await tx.storedFile.update({ where: { id: fileId }, data: { equipmentId: record.equipmentId } });
    }
  });
  return getEquipmentFile({ ...record, fileId: id });
}

async function lockEquipment(tx: Prisma.TransactionClient, { workspaceId, equipmentId }: OfRecord) {
  await tx.$queryRaw`
    SELECT id FROM "Equipment" WHERE id = ${equipmentId} AND "workspaceId" = ${workspaceId} FOR UPDATE
  `;
}

/** Renames a file, or makes a picture the main one. What is not sent stays. */
export async function updateEquipmentFile(
  input: OfRecord & { fileId: string; name?: string; isMainPicture?: true }
): Promise<EquipmentFile> {
  requireFilesOffered();
  const { workspaceId, equipmentId, fileId } = input;
  const name = input.name === undefined ? undefined : cleanFileName(input.name);
  if (name === "") throw new StoredFileError("file-name-required");

  return workspaceDb(workspaceId).$transaction(async (tx) => {
    await lockEquipment(tx, input);
    const file = await readFile(tx, input);
    if (input.isMainPicture) {
      if (file.pictureState === null) throw new StoredFileError("file-not-a-picture");
      if (file.pictureState === "FAILED") throw new StoredFileError("picture-unreadable");
      await tx.equipment.update({ where: { id: equipmentId }, data: { mainPictureId: fileId } });
    }
    if (name !== undefined) await tx.storedFile.update({ where: { id: fileId }, data: { name } });
    return readFile(tx, input);
  });
}

export async function deleteEquipmentFile(input: ByActor & { fileId: string }): Promise<void> {
  requireFilesOffered();
  const record = ofRecord(input);
  await workspaceDb(record.workspaceId).$transaction(async (tx) => {
    await lockEquipment(tx, record);
    await readFile(tx, { ...record, fileId: input.fileId });
    await deleteStoredFile({ ...input, permission: "equipment:write", tx });
  });
}
