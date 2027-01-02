import { formatFileSize } from "@/server/feedback/feedbackAttachmentPolicy";

/**
 * Why a file is not stored or not given out (#910). The code is the error's message, as everywhere in the
 * domain; the REST and MCP adapters pass `publicMessage` and `details` on. Pure, so unit tests can load it.
 */

/** The most pixels a picture may have: 50 megapixels, as the largest pictures of most phones. */
export const PICTURE_MAX_PIXELS = 8192 * 6144;

const MESSAGES = {
  "files-not-offered": "This installation of OhmSweetOhm keeps no files.",
  "files-unavailable": "Files are not available right now. Try again later.",
  "stored-file-not-found": "There is no such file.",
  "file-empty": "The file is empty.",
  "file-name-required": "A file needs a name.",
  "file-too-large": "The file is too large.",
  "picture-heic-not-supported": "HEIC pictures cannot be stored. Save the picture as JPEG and add that.",
  "picture-too-many-pixels": "The picture has more than 50 megapixels. Save a smaller version and add that.",
  "picture-unreadable": "The picture is damaged or cannot be read.",
  "file-not-a-picture": "Only a picture can be the main one.",
  "file-over-mcp-limit":
    "Over MCP a file can have at most 6,000,000 bytes, counted before base64. Nothing was done. Use the REST API for larger ones.",
  "invalid-file-content": "contentBase64 is not valid base64.",
  "picture-in-preparation": "The picture is in preparation. Try again in a moment."
} as const;

export type StoredFileErrorCode = keyof typeof MESSAGES;

export class StoredFileError extends Error {
  readonly publicMessage: string;

  constructor(
    readonly code: StoredFileErrorCode,
    readonly details: Record<string, string> = {},
    publicMessage?: string
  ) {
    super(code);
    this.name = "StoredFileError";
    this.publicMessage = publicMessage ?? MESSAGES[code];
  }
}

/** A file over the installation's limit; the error names the limit. */
export function fileTooLarge(maxFileBytes: number): StoredFileError {
  return new StoredFileError(
    "file-too-large",
    { maxBytes: String(maxFileBytes) },
    `The file is too large: one file may have at most ${formatFileSize(maxFileBytes)}.`
  );
}
