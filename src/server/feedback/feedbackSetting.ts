/**
 * Whether this installation takes in-app feedback (#546): a setting of the installation's
 * configuration, `OSO_FEEDBACK_ENABLED=1`, off by default.
 *
 * In-app feedback stores a report in the installation's own database, which helps only where the
 * operator reads those reports. Off, every way to send, follow or administer feedback is gone —
 * the dialog, *My feedback*, the feedback MCP tools, `POST /api/feedback`, the administration panel's
 * section, the feedback triage token level — and the app shows a plain link to the project's
 * issues on GitHub instead. Reports already stored are kept untouched and are there again once the
 * setting is turned on.
 *
 * Read at each call, never cached, so the value is the running process's environment. No Prisma
 * or server infrastructure here, so the rule is unit-testable and client copy can use the link.
 */

/** The configuration setting that turns in-app feedback on. */
export const FEEDBACK_SETTING = "OSO_FEEDBACK_ENABLED";

/** Where reports go when in-app feedback is off: the project's new-issue page, nothing pre-filled. */
export const REPORT_ISSUE_URL = "https://github.com/michalwy/ohm-sweet-ohm/issues/new";

/** The error code of a feedback request refused because the setting is off. */
export const FEEDBACK_DISABLED = "feedback-disabled";

/** True only when `OSO_FEEDBACK_ENABLED=1`; any other value, or none, is off. */
export function isFeedbackEnabled(env: Record<string, string | undefined> = process.env): boolean {
  return env[FEEDBACK_SETTING] === "1";
}

/** Throws `feedback-disabled` unless in-app feedback is on. */
export function requireFeedbackEnabled(env: Record<string, string | undefined> = process.env): void {
  if (!isFeedbackEnabled(env)) {
    throw new Error(FEEDBACK_DISABLED);
  }
}
