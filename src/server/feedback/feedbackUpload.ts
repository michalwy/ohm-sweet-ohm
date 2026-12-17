import "server-only";

import { auth } from "@/server/auth/auth";

import {
  attachmentLimitError,
  FEEDBACK_ATTACHMENTS_MAX_TOTAL_BYTES,
  FEEDBACK_ATTACHMENT_MAX_FILES,
  FEEDBACK_UPLOAD_HEADER,
  feedbackClientKey
} from "./feedbackAttachmentPolicy";
import { submitFeedback, type FeedbackAttachmentUpload, type SubmitFeedbackError } from "./feedbackReports";

/** Room for the form's own text and the multipart boundaries around 20 MB of files. */
const MAX_REQUEST_BYTES = FEEDBACK_ATTACHMENTS_MAX_TOTAL_BYTES + 1024 * 1024;

export type FeedbackUploadResult = {
  status: number;
  body: { ok: true } | { ok: false; error: SubmitFeedbackError | "forbidden" | "unavailable" };
};

/**
 * A report with files from the dialog (#515): a `submission` field (the JSON the server action
 * takes) and up to 5 `files`. The reporter is the session's user, or nobody, as with the action.
 *
 * The request must carry the dialog's header and must not come from another site
 * (`Sec-Fetch-Site`), so another page cannot send a report as a signed-in user. A body announced
 * larger than the limits allow is refused before it is read.
 */
export async function submitFeedbackUpload(request: Request): Promise<FeedbackUploadResult> {
  const site = request.headers.get("sec-fetch-site");

  if (request.headers.get(FEEDBACK_UPLOAD_HEADER) !== "1" || (site !== null && site !== "same-origin")) {
    return { status: 403, body: { ok: false, error: "forbidden" } };
  }

  const announced = Number(request.headers.get("content-length") ?? "0");

  if (announced > MAX_REQUEST_BYTES) {
    return { status: 413, body: { ok: false, error: "feedback-attachments-too-large" } };
  }

  let form: FormData;

  try {
    form = await request.formData();
  } catch {
    return { status: 400, body: { ok: false, error: "invalid-feedback" } };
  }

  const files = form.getAll("files").filter((value): value is File => typeof value !== "string");
  const limitError =
    files.length > FEEDBACK_ATTACHMENT_MAX_FILES ? "feedback-attachments-too-many" : attachmentLimitError(files.map((file) => file.size));

  if (limitError) {
    return { status: 413, body: { ok: false, error: limitError } };
  }

  let submission: unknown;

  try {
    submission = JSON.parse(String(form.get("submission") ?? ""));
  } catch {
    return { status: 400, body: { ok: false, error: "invalid-feedback" } };
  }

  const attachments: FeedbackAttachmentUpload[] = await Promise.all(
    files.map(async (file) => ({
      name: file.name,
      declaredType: file.type || null,
      bytes: new Uint8Array(await file.arrayBuffer())
    }))
  );

  try {
    const session = await auth.api.getSession({ headers: request.headers });

    await submitFeedback({
      userId: session?.user.id ?? null,
      clientKey: feedbackClientKey(request.headers),
      submission,
      attachments
    });

    return { status: 200, body: { ok: true } };
  } catch (error) {
    const code = error instanceof Error ? error.message : "";

    if (code === "invalid-feedback" || code.startsWith("feedback-attachment")) {
      return { status: 400, body: { ok: false, error: code as SubmitFeedbackError } };
    }

    if (code === "feedback-rate-limited") {
      return { status: 429, body: { ok: false, error: "feedback-rate-limited" } };
    }

    console.error("Feedback could not be saved", error);
    return { status: 500, body: { ok: false, error: "unavailable" } };
  }
}
