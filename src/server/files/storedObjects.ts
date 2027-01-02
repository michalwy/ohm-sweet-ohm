import "server-only";

import { randomBytes } from "node:crypto";
import type { Readable } from "node:stream";

import type { Prisma, StoredObjectKind } from "@/generated/prisma/client";
import { prisma } from "@/server/db/prisma";

import type { FileStore } from "./fileStore";

/**
 * The record of each object in the store (#910, ADR 0057 § 2). It is written before the object and removed
 * after it, so an object without a record is never one that is on its way.
 *
 * A record without a file is an object that has to go once its lease has ended. An upload has a day; a file
 * that is deleted leaves its objects like that at once, whatever deleted it.
 */

export const UPLOAD_LEASE_MS = 24 * 60 * 60 * 1000;

const INSTANCE_SETTINGS_ID = "instance";

/** What the names of this installation's objects begin with, so that it never touches another one's. */
export async function getObjectPrefix(): Promise<string> {
  const read = () =>
    prisma.instanceSettings.findUnique({ where: { id: INSTANCE_SETTINGS_ID }, select: { fileStoreId: true } });
  let settings = await read();

  if (!settings) {
    await prisma.instanceSettings.createMany({ data: [{ id: INSTANCE_SETTINGS_ID }], skipDuplicates: true });
    settings = await read();
  }

  if (!settings?.fileStoreId) {
    throw new Error("The installation has no identifier for its file store.");
  }

  return `${settings.fileStoreId}/`;
}

/** Records an object and writes it; its name. What fails is left to be removed. */
export async function writeObject(
  store: FileStore,
  { kind, content, size }: { kind: StoredObjectKind; content: Readable; size: number }
): Promise<string> {
  const key = `${await getObjectPrefix()}${randomBytes(16).toString("hex")}`;

  await prisma.storedObject.create({
    data: { key, store: store.id, kind, size, leaseEndsAt: new Date(Date.now() + UPLOAD_LEASE_MS) }
  });

  try {
    await store.put(key, content, size);
  } catch (error) {
    await giveUpObjects([key]);
    throw error;
  }

  return key;
}

/** Gives written objects to a file, in the transaction that makes them part of it. */
export async function attachObjects(tx: Prisma.TransactionClient, keys: readonly string[], fileId: string): Promise<void> {
  const now = new Date();
  // The lease ends now: once the file is gone, nothing keeps its objects.
  const { count } = await tx.storedObject.updateMany({
    where: { key: { in: [...keys] }, fileId: null, leaseEndsAt: { gt: now } },
    data: { fileId, leaseEndsAt: now }
  });

  if (count !== keys.length) {
    throw new Error("An object of a file was given up before the file was stored.");
  }
}

/** Ends the lease of objects that nothing will use. A failure changes nothing: the lease ends by itself. */
export async function giveUpObjects(keys: readonly string[]): Promise<void> {
  await prisma.storedObject
    .updateMany({ where: { key: { in: [...keys] }, fileId: null }, data: { leaseEndsAt: new Date() } })
    .catch((error: unknown) => {
      console.error(JSON.stringify({ event: "stored-object-give-up-failed", error: String(error) }));
    });
}
