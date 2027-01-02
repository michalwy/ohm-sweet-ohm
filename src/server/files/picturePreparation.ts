import "server-only";

import { createWriteStream } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";

import { instanceTaskDb, workspaceDb } from "@/server/db/prisma";

import { FileStoreUnavailableError, getFileStore, logStoreUnavailable, type FileStore } from "./fileStore";
import { PICTURE_MAX_PIXELS } from "./storedFileError";
import { attachObjects, giveUpObjects, writeObject } from "./storedObjects";

/**
 * Makes the two smaller versions of each picture, in the worker (#910, ADR 0057 § 5). One picture at a time
 * in a worker: what decoding takes depends on the pixels, up to about 400 MB for the largest that is taken.
 */

/** Every five minutes, for the pictures no job was queued for or whose store was away. */
export const PICTURE_PREPARATION_CRON = "*/5 * * * *";

/** The longer side of each version, in pixels. */
export const PAGE_PICTURE_PIXELS = 1600;
export const LIST_PICTURE_PIXELS = 320;

/** A picture that stopped the worker this often is not tried again. */
const MAX_ATTEMPTS = 5;

/** One waiting this long has lost its job. */
const LOST_AFTER_MS = 2 * 60 * 1000;

/** `waits`: the store is away, so there is no use in trying the next one. */
type Outcome = "prepared" | "failed" | "gone" | "waits";

export async function preparePicture(workspaceId: string, fileId: string): Promise<Outcome> {
  const configured = await getFileStore();

  if (!configured) {
    return "waits";
  }

  const db = workspaceDb(workspaceId);
  // Counted before the work, so that a picture that takes the whole worker down is counted too.
  const { count } = await db.storedFile.updateMany({
    where: { id: fileId, workspaceId, pictureState: "PREPARING", pictureAttempts: { lt: MAX_ATTEMPTS } },
    data: { pictureAttempts: { increment: 1 } }
  });

  if (count === 0) {
    return (await giveUp(workspaceId, fileId, "too many attempts")) ? "failed" : "gone";
  }

  const object = await db.storedObject.findFirst({ where: { fileId, kind: "CONTENT" }, select: { key: true } });

  if (!object) {
    return "gone";
  }

  const folder = await mkdtemp(path.join(tmpdir(), "oso-picture-"));

  try {
    const original = path.join(folder, "original");
    const found = await configured.store.get(object.key);

    if (!found) {
      console.error(JSON.stringify({ event: "stored-object-missing", fileId, store: configured.store.id }));
      return "failed";
    }

    await pipeline(found.content, createWriteStream(original)).catch((error: unknown) => {
      throw new FileStoreUnavailableError("get", error);
    });

    const versions = await makeSmallVersions(original).catch((error: unknown) => ({ error: String(error) }));

    if ("error" in versions) {
      return (await giveUp(workspaceId, fileId, versions.error)) ? "failed" : "gone";
    }

    return (await keep(configured.store, workspaceId, fileId, versions)) ? "prepared" : "gone";
  } catch (error) {
    if (!(error instanceof FileStoreUnavailableError)) {
      throw error;
    }

    logStoreUnavailable(error);
    // Not the picture's fault.
    await db.storedFile.updateMany({
      where: { id: fileId, workspaceId, pictureAttempts: { gt: 0 } },
      data: { pictureAttempts: { decrement: 1 } }
    });

    return "waits";
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
}

/** Says that a picture could not be read; false when it is gone or was prepared meanwhile. */
async function giveUp(workspaceId: string, fileId: string, reason: string): Promise<boolean> {
  const { count } = await workspaceDb(workspaceId).storedFile.updateMany({
    where: { id: fileId, workspaceId, pictureState: "PREPARING" },
    data: { pictureState: "FAILED" }
  });

  if (count > 0) {
    console.warn(JSON.stringify({ event: "picture-not-prepared", fileId, reason }));
  }

  return count > 0;
}

/**
 * The picture at `original`, turned the way it is shown, in two sizes; never larger than it is. Of an
 * animation, its first picture.
 */
async function makeSmallVersions(original: string): Promise<{ page: Buffer; list: Buffer }> {
  // Loaded only when there is a picture, for its memory.
  const { default: sharp } = await import("sharp");

  sharp.cache(false);
  sharp.concurrency(1);

  const inside = (pixels: number) =>
    ({ width: pixels, height: pixels, fit: "inside", withoutEnlargement: true }) as const;
  const page = await sharp(original, {
    limitInputPixels: PICTURE_MAX_PIXELS,
    sequentialRead: true,
    // Most programs show a picture with a small fault; one that breaks off is refused.
    failOn: "truncated"
  })
    .autoOrient()
    .resize(inside(PAGE_PICTURE_PIXELS))
    .webp({ quality: 82 })
    .toBuffer();
  const list = await sharp(page).resize(inside(LIST_PICTURE_PIXELS)).webp({ quality: 80 }).toBuffer();

  return { page, list };
}

async function keep(
  store: FileStore,
  workspaceId: string,
  fileId: string,
  { page, list }: { page: Buffer; list: Buffer }
): Promise<boolean> {
  const keys: string[] = [];
  let isKept = false;

  try {
    for (const [kind, bytes] of [["PAGE_PICTURE", page], ["LIST_PICTURE", list]] as const) {
      keys.push(await writeObject(store, { kind, content: Readable.from([bytes], { objectMode: false }), size: bytes.length }));
    }

    isKept = await workspaceDb(workspaceId).$transaction(async (tx) => {
      const { count } = await tx.storedFile.updateMany({
        where: { id: fileId, workspaceId, pictureState: "PREPARING" },
        data: { pictureState: "READY" }
      });

      if (count > 0) {
        await attachObjects(tx, keys, fileId);
      }

      return count > 0;
    });
  } finally {
    if (!isKept) {
      await giveUpObjects(keys);
    }
  }

  return isKept;
}

/** Prepares the pictures that wait without a job. Returns how many it prepared. */
export async function prepareWaitingPictures(now: Date = new Date()): Promise<number> {
  const waiting = await instanceTaskDb("picture-preparation").storedFile.findMany({
    where: { pictureState: "PREPARING", createdAt: { lte: new Date(now.getTime() - LOST_AFTER_MS) } },
    orderBy: [{ pictureAttempts: "asc" }, { createdAt: "asc" }],
    select: { id: true, workspaceId: true },
    // No more than a job has time for; the next run takes the rest.
    take: 50
  });
  let prepared = 0;

  for (const { id, workspaceId } of waiting) {
    const outcome = await preparePicture(workspaceId, id);

    if (outcome === "waits") {
      break;
    }

    prepared += outcome === "prepared" ? 1 : 0;
  }

  return prepared;
}
