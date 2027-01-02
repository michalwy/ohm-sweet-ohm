import type { Readable } from "node:stream";

import { createDirectoryStore } from "./directoryStore";
import { readFileStoreSetting, type FileStoreSetting } from "./fileStoreSetting";

/**
 * Where the contents of files are (#910, ADR 0057). Everything that touches a store goes through this
 * interface, so that another kind, or another way to hand a large file over, needs no change elsewhere.
 *
 * A name (`key`) is made by `storedObjects.ts`, random, and written once. Every method throws
 * `FileStoreUnavailableError` when the store does not answer as it should.
 */
export type FileStore = {
  /** Which store it is, kept with each object: its kind, and the bucket of one that has buckets. */
  readonly id: string;
  /** Writes an object of `size` bytes. It is there whole or not at all. */
  put(key: string, content: Readable, size: number): Promise<void>;
  /** Opens an object, or null when the store has none of that name. */
  get(key: string): Promise<{ content: Readable; size: number } | null>;
  /** Deletes an object; one that is not there is as good as deleted. */
  remove(key: string): Promise<void>;
  /** Every object whose name begins with `prefix`, in pages. */
  list(prefix: string): AsyncIterable<{ key: string; modifiedAt: Date }[]>;
};

/** The names the app gives: two parts of letters, digits and dashes, so that none leads out of a directory. */
const KEY = /^[A-Za-z0-9-]+\/[A-Za-z0-9-]+(\.part)?$/;

export function isKey(name: string): boolean {
  return KEY.test(name);
}

export function assertKey(key: string): void {
  if (!isKey(key)) {
    throw new Error("Not a name of a stored object.");
  }
}

/** The store did not do what it was asked. The cause is for the log; it is never shown. */
export class FileStoreUnavailableError extends Error {
  constructor(
    readonly operation: string,
    cause: unknown
  ) {
    super("The file store did not answer as it should.", { cause });
    this.name = "FileStoreUnavailableError";
  }

  /** What may be said of the cause: its kind, without an address, a path or a name. */
  get reason(): string {
    const cause = this.cause as { name?: unknown; code?: unknown; $metadata?: { httpStatusCode?: unknown } } | undefined;

    return [cause?.name, cause?.code, cause?.$metadata?.httpStatusCode]
      .filter((part) => typeof part === "string" || typeof part === "number")
      .join(" ");
  }
}

export function logStoreUnavailable(error: FileStoreUnavailableError): void {
  console.error(
    JSON.stringify({ event: "file-store-unavailable", operation: error.operation, reason: error.reason || "unknown" })
  );
}

let opened: { setting: string; store: FileStore } | null = null;

/** The configured store with the rest of the setting, or null where files are off. */
export async function getFileStore(): Promise<(Omit<FileStoreSetting, "store"> & { store: FileStore }) | null> {
  const { setting } = readFileStoreSetting();

  if (!setting) {
    return null;
  }

  const described = JSON.stringify(setting.store);

  if (opened?.setting !== described) {
    opened = {
      setting: described,
      store:
        setting.store.kind === "directory"
          ? createDirectoryStore(setting.store)
          : // Loaded only where it is used: it is large.
            (await import("./s3Store")).createS3Store(setting.store)
    };
  }

  return { ...setting, store: opened.store };
}
