import "server-only";

import { isInstanceAdmin } from "@/server/admin/instanceAdmin";

import { ATTACHMENT_RESPONSE_HEADERS, contentDisposition } from "./feedbackAttachmentPolicy";
import { getFeedbackAttachment } from "./feedbackReports";
import { isFeedbackEnabled } from "./feedbackSetting";

function notFound() {
  return new Response("Not found", {
    status: 404,
    headers: { "Content-Type": "text/plain; charset=utf-8", ...ATTACHMENT_RESPONSE_HEADERS, "Cache-Control": "no-store" }
  });
}

/**
 * The answer for one stored file (#515, ADR 0042): to an instance administrator, its bytes as an
 * image when they are one (shown inline) and as `application/octet-stream` otherwise (downloaded),
 * always with `nosniff`, a sandboxing content security policy and private caching; to anyone else,
 * and for a file that does not exist, "not found".
 */
export async function serveFeedbackAttachment(
  userId: string | null,
  reportId: string,
  attachmentId: string
): Promise<Response> {
  if (!isFeedbackEnabled() || !userId || !(await isInstanceAdmin(userId))) {
    return notFound();
  }

  const file = await getFeedbackAttachment(reportId, attachmentId).catch(() => null);

  if (!file) {
    return notFound();
  }

  return new Response(new Uint8Array(file.bytes), {
    headers: {
      ...ATTACHMENT_RESPONSE_HEADERS,
      "Content-Type": file.type,
      "Content-Length": String(file.bytes.byteLength),
      "Content-Disposition": contentDisposition(file.name, file.image)
    }
  });
}
