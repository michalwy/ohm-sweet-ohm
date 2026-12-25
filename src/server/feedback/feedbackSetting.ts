/**
 * Whether this installation takes in-app feedback (#546): a setting of the installation's
 * configuration, `OSO_FEEDBACK_ENABLED=1`, off by default.
 *
 * In-app feedback stores a report in the installation's own database, which helps only where the
 * operator reads those reports. Off, every way to send, follow or administer feedback is gone —
 * the dialog, *My feedback*, the feedback MCP tools, `POST /api/feedback`, the administration panel's
 * section, the feedback triage token level — and the app shows a plain link to the project's
 * issues on GitHub instead. Turning it off deletes no report: those stored are there again once the
 * setting is turned on. How long closed ones are kept is a setting of its own
 * (`OSO_FEEDBACK_RETENTION_DAYS`, #668), off by default.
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

/** How many days a closed report is kept (#668); not set, reports are kept for good. */
export const FEEDBACK_RETENTION_SETTING = "OSO_FEEDBACK_RETENTION_DAYS";

/**
 * The days a closed report is kept, or null for good. Only a whole number above zero counts;
 * `ignored` says that there is another value, which is taken as not set.
 */
export function readFeedbackRetention(env: Record<string, string | undefined> = process.env): {
  days: number | null;
  ignored: boolean;
} {
  const raw = env[FEEDBACK_RETENTION_SETTING]?.trim() ?? "";
  const days = /^\d+$/.test(raw) ? Number(raw) : 0;

  return Number.isSafeInteger(days) && days > 0 ? { days, ignored: false } : { days: null, ignored: raw !== "" };
}

/** A report closed at this moment or before is deleted at `now` (#668); a very long time reaches back to 1970. */
export function feedbackRetentionCutoff(days: number, now: Date): Date {
  return new Date(Math.max(0, now.getTime() - days * 24 * 60 * 60 * 1000));
}
