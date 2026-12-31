import "server-only";

import { auth } from "@/server/auth/auth";
import { readBoundedBody } from "@/server/boundedBody";
import { consumeRateLimit } from "@/server/db/rateLimits";

import {
  attachmentLimitError,
  createConcurrencyGate,
  FEEDBACK_ATTACHMENTS_MAX_TOTAL_BYTES,
  FEEDBACK_ATTACHMENT_MAX_FILES,
  FEEDBACK_UPLOAD_CONCURRENCY,
  FEEDBACK_UPLOAD_HEADER,
  feedbackClientKey
} from "./feedbackAttachmentPolicy";
import { FEEDBACK_RATE_LIMIT } from "./feedbackPolicy";
import { submitFeedback, type FeedbackAttachmentUpload, type SubmitFeedbackError } from "./feedbackReports";
import { FEEDBACK_DISABLED, isFeedbackEnabled } from "./feedbackSetting";
import { reportError } from "@/server/telemetry/telemetry";

/** Room for the form's own text and the multipart boundaries around 20 MB of files. */
const MAX_REQUEST_BYTES = FEEDBACK_ATTACHMENTS_MAX_TOTAL_BYTES + 1024 * 1024;

/**
 * Uploads read per account, asked before a body is read (#536); `submitFeedback` counts reports.
 * Counted in the database, shared by every copy of the app (#550).
 */
const allowUpload = (key: string) => consumeRateLimit(`feedback-upload:${key}`, FEEDBACK_RATE_LIMIT);
/**
 * Uploads this process reads at once (#536). Deliberately per process (#550): it bounds this
 * process's memory, so each copy has its own.
 */
const reading = createConcurrencyGate(FEEDBACK_UPLOAD_CONCURRENCY);

export type FeedbackUploadResult = {
  status: number;
  body: { ok: true; number: string; reportId?: string } | { ok: false; error: SubmitFeedbackError | typeof FEEDBACK_DISABLED | "forbidden" | "unavailable" };
};

/**
 * A report with files from the dialog (#515): a `submission` field (the JSON the server action
 * takes) and up to 5 `files`. The reporter is the session's user.
 *
 * The request must carry the dialog's header and must not come from another site
 * (`Sec-Fetch-Site`), so another page cannot send a report as a signed-in user.
 *
 * Refused with 404 `feedback-disabled` while in-app feedback is off (#546). Before a byte of the
 * body is read (#536): a size the request announces must be within the limits;
 * the reporter must be signed in (an anonymous report is text only, through the server action) and
 * within their rate limit; and one of the few reading slots must be free. The body is then read
 * with its size counted as it arrives, so a body over the limit — announced or not — is cut off at
 * the limit, not buffered whole.
 */
export async function submitFeedbackUpload(request: Request): Promise<FeedbackUploadResult> {
  // Off (#546), the endpoint refuses before it looks at anything else.
  if (!isFeedbackEnabled()) {
    return { status: 404, body: { ok: false, error: FEEDBACK_DISABLED } };
  }

  const site = request.headers.get("sec-fetch-site");

  if (request.headers.get(FEEDBACK_UPLOAD_HEADER) !== "1" || (site !== null && site !== "same-origin")) {
    return { status: 403, body: { ok: false, error: "forbidden" } };
  }

  // A proxy may forward a body without its length; the count while reading is what holds.
  const announced = request.headers.get("content-length");

  if (announced !== null && !/^\d+$/.test(announced.trim())) {
    return { status: 400, body: { ok: false, error: "invalid-feedback" } };
  }

  if (announced !== null && Number(announced) > MAX_REQUEST_BYTES) {
    return { status: 413, body: { ok: false, error: "feedback-attachments-too-large" } };
  }

  let userId: string;
  let allowed: boolean;

  try {
    const session = await auth.api.getSession({ headers: request.headers });

    if (!session) {
      return { status: 403, body: { ok: false, error: "feedback-attachments-sign-in" } };
    }

    userId = session.user.id;
    allowed = await allowUpload(`user:${userId}`);
  } catch (error) {
    console.error("Feedback could not be saved", error);
    reportError(error, { route: "/api/feedback" });
    return { status: 500, body: { ok: false, error: "unavailable" } };
  }

  if (!allowed) {
    return { status: 429, body: { ok: false, error: "feedback-rate-limited" } };
  }

  if (!reading.tryAcquire()) {
    return { status: 503, body: { ok: false, error: "unavailable" } };
  }

  try {
    return await readAndSubmit(request, userId);
  } finally {
    reading.release();
  }
}

async function readAndSubmit(request: Request, userId: string): Promise<FeedbackUploadResult> {
  const body = await readBoundedBody(request, MAX_REQUEST_BYTES).catch(() => null);

  if (!body) {
    return { status: 413, body: { ok: false, error: "feedback-attachments-too-large" } };
  }

  let form: FormData;

  try {
    form = await new Response(body, {
      headers: { "content-type": request.headers.get("content-type") ?? "" }
    }).formData();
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
    const sent = await submitFeedback({
      userId,
      clientKey: feedbackClientKey(request.headers),
      submission,
      attachments
    });

    return { status: 200, body: { ok: true, number: sent.number, reportId: sent.id } };
  } catch (error) {
    const code = error instanceof Error ? error.message : "";

    if (code === "feedback-attachments-quota") {
      return { status: 413, body: { ok: false, error: code } };
    }

    if (code === "invalid-feedback" || code.startsWith("feedback-attachment")) {
      return { status: 400, body: { ok: false, error: code as SubmitFeedbackError } };
    }

    if (code === "feedback-rate-limited") {
      return { status: 429, body: { ok: false, error: "feedback-rate-limited" } };
    }

    console.error("Feedback could not be saved", error);
    reportError(error, { route: "/api/feedback" });
    return { status: 500, body: { ok: false, error: "unavailable" } };
  }
}
