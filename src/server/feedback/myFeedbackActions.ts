"use server";

import "server-only";

import { revalidatePath } from "next/cache";

import { toActionErrorCode } from "@/server/actionErrors";
import { getCurrentSession } from "@/server/auth/currentContext";

import { commentOnMyFeedback, reopenMyFeedback } from "./feedbackConversation";

/**
 * The reporter's actions on their own reports (#514): a comment, and reopening a done or closed
 * report. Each acts for the signed-in user on a report of theirs only; anyone else's, like one that
 * does not exist, is `feedback-not-found`. Every export of this module is a server action.
 */

export type MyFeedbackActionError =
  | "not-signed-in"
  | "feedback-not-found"
  | "invalid-comment"
  | "feedback-closed"
  | "feedback-not-reopenable"
  | "feedback-disabled"
  | "unavailable";

export type MyFeedbackActionResult = { ok: true } | { ok: false; error: MyFeedbackActionError };

const known = new Set<string>(["feedback-not-found", "invalid-comment", "feedback-closed", "feedback-not-reopenable", "feedback-disabled"]);

async function asReporter(
  feedbackId: string,
  run: (userId: string, feedbackId: string) => Promise<unknown>
): Promise<MyFeedbackActionResult> {
  const session = await getCurrentSession();

  if (!session) {
    return { ok: false, error: "not-signed-in" };
  }

  try {
    await run(session.user.id, String(feedbackId));
    // Every page: the menu counts the reports that wait for an answer (#654).
    revalidatePath("/", "layout");

    return { ok: true };
  } catch (error) {
    const code = toActionErrorCode(error, "unavailable");

    return { ok: false, error: known.has(code) ? (code as MyFeedbackActionError) : "unavailable" };
  }
}

export async function commentOnMyFeedbackAction(feedbackId: string, body: string): Promise<MyFeedbackActionResult> {
  return asReporter(feedbackId, (userId, id) => commentOnMyFeedback(userId, id, String(body ?? "")));
}

export async function reopenMyFeedbackAction(feedbackId: string, body: string): Promise<MyFeedbackActionResult> {
  return asReporter(feedbackId, (userId, id) => reopenMyFeedback(userId, id, String(body ?? "")));
}
