import path from "node:path";

/**
 * Where this installation keeps the files people add (#910, ADR 0057): nowhere, unless its configuration
 * names a store. A wrong or half-made setting is the same as none, so the app runs on without files; the
 * log then names the setting, never its value (`warnOfFileStoreSetting`).
 *
 * Read at each call, never cached. Pure: no Prisma and no `server-only`, so unit tests and the worker load it.
 */

export const FILE_STORE_SETTING = "OSO_FILE_STORE";
export const FILE_STORE_DIRECTORY_SETTING = "OSO_FILE_STORE_DIRECTORY";
export const FILE_STORE_S3_ENDPOINT_SETTING = "OSO_FILE_STORE_S3_ENDPOINT";
export const FILE_STORE_S3_REGION_SETTING = "OSO_FILE_STORE_S3_REGION";
export const FILE_STORE_S3_BUCKET_SETTING = "OSO_FILE_STORE_S3_BUCKET";
export const FILE_STORE_S3_KEY_ID_SETTING = "OSO_FILE_STORE_S3_ACCESS_KEY_ID";
export const FILE_STORE_S3_SECRET_SETTING = "OSO_FILE_STORE_S3_SECRET_ACCESS_KEY";
export const FILE_STORE_CLEAN_UP_SETTING = "OSO_FILE_STORE_CLEAN_UP";
export const FILE_MAX_MB_SETTING = "OSO_FILE_MAX_MB";

const ALL_SETTINGS = [
  FILE_STORE_DIRECTORY_SETTING,
  FILE_STORE_S3_ENDPOINT_SETTING,
  FILE_STORE_S3_REGION_SETTING,
  FILE_STORE_S3_BUCKET_SETTING,
  FILE_STORE_S3_KEY_ID_SETTING,
  FILE_STORE_S3_SECRET_SETTING,
  FILE_STORE_CLEAN_UP_SETTING,
  FILE_MAX_MB_SETTING
] as const;

export const DEFAULT_FILE_MAX_MB = 25;
/** What an S3-compatible store takes in one request is 5 GB; this stays below it. */
const LARGEST_FILE_MAX_MB = 4096;

const MB = 1024 * 1024;

export type DirectoryStoreSetting = { kind: "directory"; directory: string };

export type S3StoreSetting = {
  kind: "s3";
  endpoint: string;
  region: string;
  bucket: string;
  accessKeyId: string;
  secretAccessKey: string;
};

/**
 * What becomes of files in the store that no record names: `on` removes them, unless there are unusually
 * many; `off` leaves them; `all` removes them however many there are.
 */
export type CleanUpSetting = "on" | "off" | "all";

export type FileStoreSetting = {
  store: DirectoryStoreSetting | S3StoreSetting;
  maxFileBytes: number;
  cleanUp: CleanUpSetting;
};

export type FileStoreSettingProblem = { setting: string; reason: string };

type Env = Readonly<Record<string, string | undefined>>;

class WrongSetting extends Error {
  constructor(
    readonly setting: string,
    readonly reason: string
  ) {
    super(setting);
  }
}

/** The setting, or null where files are off; `problem` says what is wrong when they are off by mistake. */
export function readFileStoreSetting(env: Env = process.env): {
  setting: FileStoreSetting | null;
  problem: FileStoreSettingProblem | null;
} {
  const text = (name: string) => env[name]?.trim() ?? "";
  const required = (name: string) => {
    const value = text(name);

    if (!value) {
      throw new WrongSetting(name, `Needed with this value of ${FILE_STORE_SETTING}, and not set.`);
    }

    return value;
  };

  try {
    const kind = text(FILE_STORE_SETTING);

    if (!kind) {
      const other = ALL_SETTINGS.find((name) => text(name));

      if (other) {
        throw new WrongSetting(FILE_STORE_SETTING, `Not set, although ${other} is.`);
      }

      return { setting: null, problem: null };
    }

    return {
      setting: { store: readStore(kind, text, required), maxFileBytes: readMaxBytes(text), cleanUp: readCleanUp(text) },
      problem: null
    };
  } catch (error) {
    if (error instanceof WrongSetting) {
      return { setting: null, problem: { setting: error.setting, reason: error.reason } };
    }

    throw error;
  }
}

function readStore(
  kind: string,
  text: (name: string) => string,
  required: (name: string) => string
): FileStoreSetting["store"] {
  if (kind === "directory") {
    const directory = required(FILE_STORE_DIRECTORY_SETTING);

    if (!path.isAbsolute(directory)) {
      throw new WrongSetting(FILE_STORE_DIRECTORY_SETTING, "Not a whole path from the root.");
    }

    return { kind, directory: path.resolve(directory) };
  }

  if (kind === "s3") {
    return {
      kind,
      endpoint: readEndpoint(required(FILE_STORE_S3_ENDPOINT_SETTING)),
      region: text(FILE_STORE_S3_REGION_SETTING) || "us-east-1",
      bucket: readBucket(required(FILE_STORE_S3_BUCKET_SETTING)),
      accessKeyId: required(FILE_STORE_S3_KEY_ID_SETTING),
      secretAccessKey: required(FILE_STORE_S3_SECRET_SETTING)
    };
  }

  throw new WrongSetting(FILE_STORE_SETTING, 'Neither "directory" nor "s3".');
}

function readEndpoint(value: string): string {
  const url = URL.canParse(value) ? new URL(value) : null;

  if (!url || !/^https?:$/.test(url.protocol) || url.username || url.password || url.search || url.hash) {
    throw new WrongSetting(FILE_STORE_S3_ENDPOINT_SETTING, "Not a plain http or https address.");
  }

  return url.toString();
}

function readBucket(value: string): string {
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]+$/.test(value)) {
    throw new WrongSetting(FILE_STORE_S3_BUCKET_SETTING, "Not the name of a bucket.");
  }

  return value;
}

function readMaxBytes(text: (name: string) => string): number {
  const raw = text(FILE_MAX_MB_SETTING);

  if (!raw) {
    return DEFAULT_FILE_MAX_MB * MB;
  }

  const megabytes = /^\d{1,6}$/.test(raw) ? Number(raw) : 0;

  if (megabytes < 1 || megabytes > LARGEST_FILE_MAX_MB) {
    throw new WrongSetting(FILE_MAX_MB_SETTING, `Not a whole number from 1 to ${LARGEST_FILE_MAX_MB}.`);
  }

  return megabytes * MB;
}

function readCleanUp(text: (name: string) => string): CleanUpSetting {
  const raw = text(FILE_STORE_CLEAN_UP_SETTING) || "on";

  if (raw !== "on" && raw !== "off" && raw !== "all") {
    throw new WrongSetting(FILE_STORE_CLEAN_UP_SETTING, 'None of "on", "off" and "all".');
  }

  return raw;
}

/** Whether this installation keeps files, and so offers anything about them. */
export function keepsFiles(env: Env = process.env): boolean {
  return readFileStoreSetting(env).setting !== null;
}

/** Says once, as a process starts, what is wrong with the setting, without its value. */
export function warnOfFileStoreSetting(env: Env = process.env): void {
  const { problem } = readFileStoreSetting(env);

  if (problem) {
    console.warn(JSON.stringify({ event: "setting-ignored", ...problem, effect: "No files can be stored or opened." }));
  }
}
