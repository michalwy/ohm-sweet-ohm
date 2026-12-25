import { feedbackCopy as copy } from "@/app/feedback/feedback-copy";

/**
 * What My feedback says about its own reach (#652). Where accounts are kept outside this
 * installation, a person can have workspaces in other installations too, whose reports are not
 * here; with accounts of its own there is nothing to say.
 */
export function myFeedbackNotes(external: object | null): string[] {
  return external ? [copy.sentFromHere] : [];
}
