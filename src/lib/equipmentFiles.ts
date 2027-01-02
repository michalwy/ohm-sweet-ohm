/**
 * The addresses at which the Equipment page sends and opens the files of a record (#897), with the person's session.
 * The REST API has its own, for tokens. Pure: the page and the route handlers share it.
 */

/** The header an upload from the page carries; another site cannot set it without asking first. */
export const FILE_UPLOAD_HEADER = "x-oso-file";

/** A picture as it was added, or in one of its two smaller sizes. */
export const FILE_VERSIONS = ["original", "page", "list"] as const;
export type FileVersion = (typeof FILE_VERSIONS)[number];

export type RecordAddress = { workspaceSlug: string; equipmentId: string };

export function equipmentFilesUrl({ workspaceSlug, equipmentId }: RecordAddress): string {
  return `/api/workspaces/${encodeURIComponent(workspaceSlug)}/equipment/${encodeURIComponent(equipmentId)}/files`;
}

export function equipmentFileUrl(record: RecordAddress, fileId: string, version: FileVersion = "original"): string {
  const url = `${equipmentFilesUrl(record)}/${encodeURIComponent(fileId)}`;
  return version === "original" ? url : `${url}?version=${version}`;
}

/** What the upload answers. `maxBytes` comes with a file that is too large. */
export type FileUploadAnswer = { ok: true; id: string } | { ok: false; error: string; maxBytes?: number };
