/**
 * Files attached to a feedback report (#515, ADR 0042): the limits, and what a file is. Pure, so the
 * dialog checks the same limits before sending and unit tests can load it.
 */

export const FEEDBACK_ATTACHMENT_MAX_FILES = 5;
export const FEEDBACK_ATTACHMENT_MAX_BYTES = 10 * 1024 * 1024;
export const FEEDBACK_ATTACHMENTS_MAX_TOTAL_BYTES = 20 * 1024 * 1024;
export const FEEDBACK_ATTACHMENT_NAME_MAX = 200;

/**
 * What the files of one report sent over MCP may weigh together, before base64 (#644). Lower than the
 * dialog's limit, because the files travel inside the call: base64 makes 8,000,000 characters of
 * them, and the MCP server reads at most 8 MiB of one call (`MCP_CALL_MAX_BYTES`).
 */
export const FEEDBACK_MCP_ATTACHMENTS_MAX_TOTAL_BYTES = 6_000_000;

/**
 * Quotas over time (#536), so the files a reporter, or every reporter together, may leave in the
 * database are bounded, not only one report's: what one account may attach in a rolling day, and
 * what the instance keeps of files on reports nobody has triaged yet (status `new`). A report over
 * either is refused with `feedback-attachments-quota`.
 */
export const FEEDBACK_ATTACHMENT_USER_DAILY_BYTES = 60 * 1024 * 1024;
export const FEEDBACK_ATTACHMENT_PENDING_MAX_BYTES = 200 * 1024 * 1024;

/** A file's size for people, in the units of the limits above (1 MB is 1,048,576 bytes). */
export function formatFileSize(bytes: number): string {
  return bytes < 1024 * 1024 ? `${Math.max(1, Math.round(bytes / 1024))} KB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

/** How many uploads the instance reads at once (#536); one more is answered "try again" unread. */
export const FEEDBACK_UPLOAD_CONCURRENCY = 2;

/** The types a file is shown as an image under; anything else is only downloaded. */
export const FEEDBACK_IMAGE_TYPES = ["image/png", "image/jpeg", "image/webp", "image/gif"] as const;
export type FeedbackImageType = (typeof FEEDBACK_IMAGE_TYPES)[number];

export const FEEDBACK_DOWNLOAD_TYPE = "application/octet-stream";

/** The header the dialog's upload sends; a cross-site form cannot set it without a preflight. */
export const FEEDBACK_UPLOAD_HEADER = "x-oso-feedback";

export type FeedbackAttachmentError =
  | "feedback-attachments-too-many"
  | "feedback-attachment-too-large"
  | "feedback-attachments-too-large"
  | "feedback-attachment-empty"
  /** The files of a report sent over MCP are over the lower limit that holds there (#644). */
  | "feedback-attachments-over-mcp-limit"
  /** Files are taken from signed-in reporters only (#536); an anonymous report is text only. */
  | "feedback-attachments-sign-in"
  /** The reporter's daily quota, or the instance's quota of untriaged files, is used up (#536). */
  | "feedback-attachments-quota";

/**
 * Whether files of these sizes may be sent with one report: at most 5, none empty or over 10 MB, at
 * most 20 MB together. The first rule broken, or null.
 */
export function attachmentLimitError(sizes: readonly number[]): FeedbackAttachmentError | null {
  if (sizes.length > FEEDBACK_ATTACHMENT_MAX_FILES) {
    return "feedback-attachments-too-many";
  }

  if (sizes.some((size) => size <= 0)) {
    return "feedback-attachment-empty";
  }

  if (sizes.some((size) => size > FEEDBACK_ATTACHMENT_MAX_BYTES)) {
    return "feedback-attachment-too-large";
  }

  if (sizes.reduce((sum, size) => sum + size, 0) > FEEDBACK_ATTACHMENTS_MAX_TOTAL_BYTES) {
    return "feedback-attachments-too-large";
  }

  return null;
}

/** The limit that holds only over MCP (#644), asked before the ones every report has. */
export function mcpAttachmentLimitError(sizes: readonly number[]): FeedbackAttachmentError | null {
  return sizes.reduce((sum, size) => sum + size, 0) > FEEDBACK_MCP_ATTACHMENTS_MAX_TOTAL_BYTES
    ? "feedback-attachments-over-mcp-limit"
    : null;
}

function startsWith(bytes: Uint8Array, prefix: readonly number[], offset = 0) {
  return bytes.length >= offset + prefix.length && prefix.every((byte, index) => bytes[offset + index] === byte);
}

const ascii = (text: string) => [...text].map((char) => char.charCodeAt(0));

/**
 * The image type the bytes are, by their signature, or null. What the browser or the file name says
 * is never asked: a file is an image only when its content is one, so an SVG, an HTML page or a
 * file with a false type is never shown as an image.
 */
export function detectImageType(bytes: Uint8Array): FeedbackImageType | null {
  if (startsWith(bytes, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) {
    return "image/png";
  }

  if (startsWith(bytes, [0xff, 0xd8, 0xff])) {
    return "image/jpeg";
  }

  if (startsWith(bytes, ascii("GIF87a")) || startsWith(bytes, ascii("GIF89a"))) {
    return "image/gif";
  }

  if (startsWith(bytes, ascii("RIFF")) && startsWith(bytes, ascii("WEBP"), 8)) {
    return "image/webp";
  }

  return null;
}

/** The type a stored file is served as: its image type, or a download. */
export function servedContentType(bytes: Uint8Array): string {
  return detectImageType(bytes) ?? FEEDBACK_DOWNLOAD_TYPE;
}

/**
 * A file name safe to store and to offer back: the last path segment, without control characters,
 * at most 200 characters; "attachment" when nothing is left.
 */
export function safeAttachmentName(name: string): string {
  const base = name.split(/[\\/]/).pop() ?? "";
  const clean = base.replace(/[\u0000-\u001f\u007f]/g, "").trim();

  return clean.slice(0, FEEDBACK_ATTACHMENT_NAME_MAX) || "attachment";
}

/**
 * A `Content-Disposition` header for a stored file: `inline` for an image, `attachment` otherwise,
 * with the name as RFC 6266 / RFC 5987 parameters (an ASCII fallback and the UTF-8 name).
 */
export function contentDisposition(name: string, inline: boolean): string {
  const fallback = name.replace(/[^\x20-\x7e]|["\\]/g, "_");
  const encoded = encodeURIComponent(name).replace(/['()*]/g, (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`);

  return `${inline ? "inline" : "attachment"}; filename="${fallback}"; filename*=UTF-8''${encoded}`;
}

/** Headers every attachment answer carries, so nothing a reporter sent renders as a page of OSO. */
export const ATTACHMENT_RESPONSE_HEADERS = {
  "X-Content-Type-Options": "nosniff",
  "Content-Security-Policy": "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; sandbox",
  "Cross-Origin-Resource-Policy": "same-origin",
  "Cache-Control": "private, max-age=300",
  "Referrer-Policy": "no-referrer"
} as const;

/**
 * The key an anonymous reporter is rate-limited by: their address (#536). Every proxy appends the
 * address it saw to `X-Forwarded-For`, so the last value is the one the nearest proxy wrote and the
 * earlier ones are whatever the client sent; the last value is taken. Without the header,
 * `X-Real-IP`. A client can still claim any address when nothing appends in front of the app, which
 * is why anonymous reports also have an instance-wide limit (`FEEDBACK_ANONYMOUS_RATE_LIMIT`).
 */
export function feedbackClientKey(requestHeaders: Headers): string {
  const forwarded = requestHeaders.get("x-forwarded-for")?.split(",").at(-1)?.trim();

  return forwarded || requestHeaders.get("x-real-ip")?.trim() || "unknown";
}

/**
 * Reads a request body of at most `maxBytes` (#536): the size is counted while the body arrives,
 * whatever the request announced, and reading stops as soon as it is over. Null when it is over (or
 * has no body); otherwise the bytes.
 */
export async function readBoundedBody(request: Request, maxBytes: number): Promise<Uint8Array<ArrayBuffer> | null> {
  if (!request.body) {
    return null;
  }

  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;

  for (;;) {
    const { done, value } = await reader.read();

    if (done) {
      break;
    }

    total += value.byteLength;

    if (total > maxBytes) {
      await reader.cancel().catch(() => undefined);
      return null;
    }

    chunks.push(value);
  }

  const bytes = new Uint8Array(total);
  let offset = 0;

  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }

  return bytes;
}

/**
 * A counter of uploads being read (#536): `tryAcquire` takes a slot when one is free and answers
 * whether it did; `release` gives it back.
 */
export function createConcurrencyGate(limit: number) {
  let active = 0;

  return {
    tryAcquire(): boolean {
      if (active >= limit) {
        return false;
      }

      active += 1;
      return true;
    },
    release(): void {
      active = Math.max(0, active - 1);
    }
  };
}
