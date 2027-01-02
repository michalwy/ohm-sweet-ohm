import "server-only";

import { prisma } from "@/server/db/prisma";
import type { JobKind } from "@/server/jobs/jobClasses";
import { reportError } from "@/server/telemetry/telemetry";

import { FileStoreUnavailableError, getFileStore, isKey, logStoreUnavailable } from "./fileStore";
import { getObjectPrefix, UPLOAD_LEASE_MS } from "./storedObjects";

/**
 * Takes out of the store what is no longer wanted there (#910, ADR 0057 § 6), in the worker. Two jobs,
 * because they know different things: the first has a record that says that an object is to go; the second
 * looks for objects that have no record, which only happens when something went wrong.
 */

export const FILE_REMOVAL_JOB = "file-removal" satisfies JobKind;
export const FILE_REMOVAL_CRON = "*/10 * * * *";

export const FILE_CLEAN_UP_JOB = "file-clean-up" satisfies JobKind;
/** Daily at 04:10 UTC, after the other nightly jobs. */
export const FILE_CLEAN_UP_CRON = "10 4 * * *";

/** After this many tries, about three hours, and again after each as many more, the log says so as an error. */
export const MANY_REMOVAL_ATTEMPTS = 20;

/** The store is away when this many in a row fail; the rest waits for the next run. */
const FAILURES_IN_A_ROW = 5;
const BATCH = 500;

/** More objects without a record than this are not an accident of an upload: somebody has to look. */
export const UNUSUALLY_MANY = 50;

/**
 * Deletes every object whose record names no file and whose lease has ended. The record goes after the
 * object, so a run that stops in between is repeated by the next. Returns how many went.
 */
export async function removeUnusedObjects(now: Date = new Date()): Promise<number> {
  const configured = await getFileStore();

  if (!configured) {
    return 0;
  }

  const due = { fileId: null, leaseEndsAt: { lte: now } };
  const tried = new Set<string>();
  const failed: string[] = [];
  let removed = 0;
  let failuresInRow = 0;

  for (;;) {
    const batch = await prisma.storedObject.findMany({
      // Those that failed most often last, so that they hold nothing else up.
      where: due,
      orderBy: [{ removalAttempts: "asc" }, { leaseEndsAt: "asc" }, { key: "asc" }],
      select: { key: true },
      take: BATCH
    });
    const fresh = batch.filter(({ key }) => !tried.has(key));

    for (const { key } of fresh) {
      tried.add(key);

      if (await removeObject(configured.store.remove(key))) {
        await prisma.storedObject.deleteMany({ where: { key, fileId: null } });
        removed += 1;
        failuresInRow = 0;
        continue;
      }

      failed.push(key);
      failuresInRow += 1;
      await prisma.storedObject.updateMany({ where: { key }, data: { removalAttempts: { increment: 1 } } });

      if (failuresInRow >= FAILURES_IN_A_ROW) {
        // The others were not tried, and would have failed as well.
        await prisma.storedObject.updateMany({
          where: { ...due, key: { notIn: failed } },
          data: { removalAttempts: { increment: 1 } }
        });
        await sayWhatStays(due);
        return removed;
      }
    }

    if (batch.length < BATCH || fresh.length === 0) {
      await sayWhatStays(due);
      return removed;
    }
  }
}

async function removeObject(removing: Promise<void>): Promise<boolean> {
  try {
    await removing;

    return true;
  } catch (error) {
    if (!(error instanceof FileStoreUnavailableError)) {
      throw error;
    }

    logStoreUnavailable(error);

    return false;
  }
}

async function sayWhatStays(due: { fileId: null; leaseEndsAt: { lte: Date } }): Promise<void> {
  const groups = await prisma.storedObject.groupBy({
    by: ["removalAttempts"],
    where: { ...due, removalAttempts: { gte: MANY_REMOVAL_ATTEMPTS } },
    _count: true
  });

  if (groups.some(({ removalAttempts }) => removalAttempts % MANY_REMOVAL_ATTEMPTS === 0)) {
    console.error(
      JSON.stringify({
        event: "stored-files-not-deleted",
        count: groups.reduce((sum, group) => sum + group._count, 0),
        attempts: Math.max(...groups.map(({ removalAttempts }) => removalAttempts))
      })
    );
    reportError(new Error("Stored files could not be deleted after many tries."));
  }
}

/**
 * Deletes the objects of this installation that are older than a day and have no record. It looks at all of
 * them first and deletes none when there are unusually many: after the database was brought back to an
 * earlier day, every file added since looks like that. Returns how many went.
 */
export async function cleanUpFileStore(now: Date = new Date()): Promise<number> {
  const configured = await getFileStore();

  if (!configured || configured.cleanUp === "off") {
    return 0;
  }

  const { store, cleanUp } = configured;
  const cutoff = now.getTime() - UPLOAD_LEASE_MS;

  try {
    const unrecorded: string[] = [];

    for await (const page of store.list(await getObjectPrefix())) {
      const keys = page.filter(({ key, modifiedAt }) => isKey(key) && modifiedAt.getTime() < cutoff).map(({ key }) => key);
      const recorded = new Set(
        (await prisma.storedObject.findMany({ where: { key: { in: keys } }, select: { key: true } })).map(({ key }) => key)
      );

      unrecorded.push(...keys.filter((key) => !recorded.has(key)));
    }

    if (unrecorded.length > UNUSUALLY_MANY && cleanUp !== "all") {
      console.error(JSON.stringify({ event: "file-clean-up-stopped", count: unrecorded.length, most: UNUSUALLY_MANY }));
      reportError(new Error("Unusually many stored files have no record; none was deleted."));
      return 0;
    }

    for (const key of unrecorded) {
      await store.remove(key);
    }

    return unrecorded.length;
  } catch (error) {
    if (!(error instanceof FileStoreUnavailableError)) {
      throw error;
    }

    logStoreUnavailable(error);

    return 0;
  }
}
