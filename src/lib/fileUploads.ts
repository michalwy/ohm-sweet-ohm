import type { FileUploadAnswer } from "@/lib/equipmentFiles";

/**
 * Files on their way from the browser to a record (#897): what can be said before one is sent, and what its answer means.
 * Without React and without a request, so tests cover it.
 */

/** What somebody chose or dropped. A browser hands over a folder as if it were a file, which cannot be read. */
export type ChosenFile = { file: File; isFolder: boolean };

export type Upload = {
  id: number;
  recordId: string;
  name: string;
  state: "waiting" | "sending" | "storing" | "refused";
  /** How much of it has been sent, 0 to 1. */
  sent: number;
  /** Why it was refused, in words. */
  reason?: string;
};

export type UploadRefusal = { error: string; maxBytes?: number };

export const chosenFiles = (files: Iterable<File>): ChosenFile[] =>
  Array.from(files, (file) => ({ file, isFolder: false }));

export function droppedFiles({ files, items }: Pick<DataTransfer, "files" | "items">): ChosenFile[] {
  const dropped = Array.from(items ?? []).flatMap((item) => {
    const file = item.kind === "file" ? item.getAsFile() : null;
    return file ? [{ file, isFolder: item.webkitGetAsEntry?.()?.isDirectory === true }] : [];
  });
  return dropped.length > 0 ? dropped : chosenFiles(files);
}

/** Why a file is not even sent, or null. The server asks the same again. */
export function refuseBeforeSending({ file, isFolder }: ChosenFile, maxBytes: number): UploadRefusal | null {
  if (isFolder) return { error: "file-is-folder" };
  if (file.size === 0) return { error: "file-empty" };
  return file.size > maxBytes ? { error: "file-too-large", maxBytes } : null;
}

/** The answer of the upload. One that is none of ours is from something in front of the app, or a fault. */
export function readUploadAnswer(text: string): FileUploadAnswer {
  try {
    const answer = JSON.parse(text) as Partial<FileUploadAnswer> | null;
    if (answer?.ok === true || (answer?.ok === false && typeof answer.error === "string")) return answer as FileUploadAnswer;
  } catch {
    // Said below.
  }
  return { ok: false, error: "internal-error" };
}

const OFTEN_MS = 2_000;
const SELDOM_MS = 15_000;
const SOON_READY_MS = 60_000;

/**
 * How soon to look again whether a picture is ready, or false when none is waited for. Nearly all are within seconds;
 * one that takes longer waits for a worker, and is asked for seldom.
 */
export function nextLookAtPictures(
  files: ReadonlyArray<{ pictureState: string | null; createdAt: string }>,
  now: number
): number | false {
  const waiting = files.filter(({ pictureState }) => pictureState === "PREPARING");
  if (waiting.length === 0) return false;
  return waiting.some(({ createdAt }) => now - Date.parse(createdAt) < SOON_READY_MS) ? OFTEN_MS : SELDOM_MS;
}
