import "server-only";

import { Readable } from "node:stream";

import { ATTACHMENT_RESPONSE_HEADERS, contentDisposition } from "@/server/feedback/feedbackAttachmentPolicy";

import type { OpenedFile } from "./storedFiles";

/**
 * A file in a request and in an answer (#910), for the route handlers of whatever has files. A file is the
 * body of its request, alone, so that it is read as it comes. **The address of an answer has to be left out of
 * the headers in `next.config.mjs`**, as that of feedback files is: those would replace the ones here.
 */

/** What `storeFile` takes from a request. A length that is no number is as good as none: what comes is counted. */
export function fileOfRequest(request: Request): { content: AsyncIterable<Uint8Array>; announcedSize: number | null } {
  const announced = request.headers.get("content-length")?.trim() ?? "";

  return {
    content: request.body ?? Readable.from([]),
    announcedSize: /^\d+$/.test(announced) ? Number(announced) : null
  };
}

/** The answer with an opened file: a picture to be shown, anything else to be downloaded (ADR 0042). */
export function fileResponse(file: OpenedFile): Response {
  return new Response(Readable.toWeb(file.content) as ReadableStream<Uint8Array>, {
    headers: {
      ...ATTACHMENT_RESPONSE_HEADERS,
      "Content-Type": file.contentType,
      "Content-Length": String(file.size),
      "Content-Disposition": contentDisposition(file.name, file.isPicture)
    }
  });
}
