"use server";

import "server-only";

import { headers } from "next/headers";

import { getCurrentSession } from "@/server/auth/currentContext";

import { feedbackClientKey } from "./feedbackAttachmentPolicy";
import { submitFeedback, type SubmitFeedbackError } from "./feedbackReports";
import { FEEDBACK_DISABLED } from "./feedbackSetting";
import { reportError } from "@/server/telemetry/telemetry";

/**
 * "Send feedback" (#325), for anyone: signed in, or anonymous on the sign-in and sign-up pages. The
 * reporter is the session's user when there is one; the browser cannot name another. The answer
 * says whether the report was saved, its number (#723) and, to a signed-in reporter, its id (#653);
 * nothing else about any report can be read back here.
 */

export type SubmitFeedbackResult =
  | { ok: true; number: string; reportId?: string }
  | { ok: false; error: SubmitFeedbackError | typeof FEEDBACK_DISABLED | "unavailable" };

export async function submitFeedbackAction(submission: unknown): Promise<SubmitFeedbackResult> {
  try {
    const [session, requestHeaders] = await Promise.all([getCurrentSession(), headers()]);

    const sent = await submitFeedback({
      userId: session?.user.id ?? null,
      clientKey: feedbackClientKey(requestHeaders),
      submission
    });

    return { ok: true, number: sent.number, ...(sent.id ? { reportId: sent.id } : {}) };
  } catch (error) {
    if (error instanceof Error && error.message === FEEDBACK_DISABLED) {
      return { ok: false, error: FEEDBACK_DISABLED };
    }

    if (error instanceof Error && (error.message === "invalid-feedback" || error.message === "feedback-rate-limited")) {
      return { ok: false, error: error.message === "invalid-feedback" ? "invalid-feedback" : "feedback-rate-limited" };
    }

    console.error("Feedback could not be saved", error);
    reportError(error);
    return { ok: false, error: "unavailable" };
  }
}
