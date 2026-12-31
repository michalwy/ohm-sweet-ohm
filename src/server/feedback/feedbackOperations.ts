import { z } from "zod";

import { defineOperation } from "@/server/api/operations";
import { MCP_CALL_MAX_BYTES } from "@/server/mcp/requestBody";

import {
  FEEDBACK_COMMENT_AUTHORS,
  FEEDBACK_COMMENT_MAX,
  FEEDBACK_ISSUE_URL_MAX,
  FEEDBACK_KINDS,
  FEEDBACK_MESSAGE_MAX,
  FEEDBACK_NOTE_MAX,
  FEEDBACK_SOURCES,
  FEEDBACK_STATUSES,
  REPORTER_STATUSES
} from "./feedbackPolicy";
import { FEEDBACK_ATTACHMENT_MAX_FILES, FEEDBACK_ATTACHMENT_NAME_MAX } from "./feedbackAttachmentPolicy";

/**
 * The feedback operations: `send_feedback` for everyone (#352, at the end of this file), and the
 * instance administrator's (#325), offered as `admin_…` MCP tools beside
 * the admin panel's (#324). Pure, so unit tests can load it; the implementations are in
 * `feedbackApi.ts`. As with the other admin operations, `permission` is `null` and every
 * implementation checks the instance administrator itself.
 */

const ADMIN_ONLY = "Instance admins only.";

const feedbackIdInput = z.string().min(1).max(64).describe("From admin_list_feedback.");

export const feedbackReporterSchema = z.object({
  userId: z.string().describe("The reporter's account id."),
  email: z.string().describe("The reporter's email address.")
});

const reporterSchema = feedbackReporterSchema
  .nullable()
  .describe("The signed-in reporter; null when the report was sent anonymously or the account was deleted.");

export const feedbackWorkspaceSchema = z.object({
  id: z.string().describe("The workspace's id."),
  slug: z.string().describe("As in its URL /w/<slug>."),
  name: z.string().describe("The workspace's name.")
});

const workspaceSchema = feedbackWorkspaceSchema
  .nullable()
  .describe("Where the reporter was; null when none (or it was deleted).");

export const feedbackSummarySchema = z.object({
  id: z.string().describe("The report's id."),
  number: z.string().describe("What people call the report by, e.g. 4W8PM; two can share one, so tools take the id."),
  kind: z.enum(FEEDBACK_KINDS).describe("What the reporter said it is: problem, idea or question."),
  status: z
    .enum(FEEDBACK_STATUSES)
    .describe("waiting: on the reporter."),
  message: z.string().describe("The reporter's own words."),
  issueUrl: z.string().nullable().describe("The GitHub issue the report became; null when none."),
  createdAt: z.iso.datetime().describe("When the report was sent (UTC)."),
  updatedAt: z.iso.datetime().describe("In UTC."),
  reporter: reporterSchema,
  workspace: workspaceSchema,
  lastCommentBy: z
    .enum(FEEDBACK_COMMENT_AUTHORS)
    .nullable()
    .describe("Who wrote last; reporter: an answer is due.")
});

export const feedbackCommentSchema = z.object({
  id: z.string(),
  author: z.enum(FEEDBACK_COMMENT_AUTHORS),
  kind: z.enum(["comment", "reopened"]).describe("reopened: the reason for reopening."),
  body: z.string(),
  createdAt: z.iso.datetime()
});

export const feedbackAttachmentSchema = z.object({
  id: z.string(),
  name: z.string(),
  size: z.number().int().describe("Bytes."),
  type: z.string().describe("An image type, or application/octet-stream.")
});

export const feedbackDetailSchema = feedbackSummarySchema.extend({
  path: z
    .string()
    .nullable()
    .describe("The page the report was sent from, path and query, credentials redacted; null when unknown."),
  appVersion: z.string().describe("The OSO version that received the report (\"dev\" outside a release)."),
  context: z
    .object({
      userAgent: z.string().optional(),
      language: z.string().optional(),
      timeZone: z.string().optional(),
      theme: z.string().optional().describe("light or dark."),
      clientTime: z.string().optional().describe("The reporter's clock when sending (ISO 8601)."),
      viewport: z
        .object({ width: z.number().int(), height: z.number().int() })
        .optional()
        .describe("CSS pixels."),
      recentErrors: z
        .array(z.string())
        .optional()
        .describe("Recent script errors, oldest first."),
      source: z
        .enum(FEEDBACK_SOURCES)
        .optional()
        .describe("mcp: sent with send_feedback.")
    })
    .describe("What the browser attached."),
  adminNote: z.string().nullable().describe("The triager's note, never shown to the reporter."),
  fixCommitSha: z.string().nullable().describe("The fix's merge commit on main; null when none."),
  fixCommittedAt: z.iso.datetime().nullable().describe("That commit's committer time."),
  deliveredAt: z.iso.datetime().nullable().describe("When it became Done on this instance; null until then."),
  reporterStatus: z
    .enum(REPORTER_STATUSES)
    .describe("What the reporter sees here; fix_ready while this instance's build lacks the fix."),
  followable: z.boolean().describe("Whether it has a conversation: sent signed in, account still there."),
  comments: z.array(feedbackCommentSchema).describe("The conversation, oldest first."),
  attachments: z
    .array(feedbackAttachmentSchema)
    .describe("Files sent with it; read one with admin_get_feedback_attachment.")
});

export const adminGetFeedbackAttachmentOperation = defineOperation({
  name: "admin_get_feedback_attachment",
  description: `${ADMIN_ONLY} One file sent with a report: an image as image content; any other file by name, type and size only. Never copy it, or personal data in it, to GitHub.`,
  permission: null,
  input: z.object({
    feedbackId: feedbackIdInput,
    attachmentId: z.string().min(1).max(64).describe("From admin_get_feedback.")
  }),
  output: feedbackAttachmentSchema
});

export const adminListFeedbackOperation = defineOperation({
  name: "admin_list_feedback",
  description: `${ADMIN_ONLY} Feedback reports sent with "Send feedback", newest first. \`status\` narrows them; \`needsAttention\` keeps those that are new or whose reporter wrote last. Open one with admin_get_feedback for its context and conversation.`,
  permission: null,
  input: z.object({
    number: z
      .string()
      .max(20)
      .optional()
      .describe("Only reports with this number, as a person gives it (4W8PM), in any letter case."),
    status: z.enum(FEEDBACK_STATUSES).optional().describe("Only reports with this status."),
    needsAttention: z.boolean().default(false).describe("Only new reports and those whose reporter wrote last."),
    limit: z.number().int().min(1).max(200).default(50).describe("At most this many reports. Default 50.")
  }),
  output: z.object({
    reports: z.array(feedbackSummarySchema).describe("The reports, newest first."),
    total: z.number().int().describe("How many reports match, beyond the limit too.")
  })
});

export const adminGetFeedbackOperation = defineOperation({
  name: "admin_get_feedback",
  description: `${ADMIN_ONLY} One feedback report with everything sent with it (page with credentials redacted), the triage fields and its conversation.`,
  permission: null,
  input: z.object({ feedbackId: feedbackIdInput }),
  output: feedbackDetailSchema
});

export const adminUpdateFeedbackOperation = defineOperation({
  name: "admin_update_feedback",
  description: `${ADMIN_ONLY} Set a report's status, GitHub issue URL, internal note and fix: its merge commit on main (fixCommitSha) with that commit's committer time (fixCommittedAt). A resolved report is Done for its reporter once this instance's build contains the fix. Omitted fields keep their value; empty strings clear them.`,
  permission: null,
  input: z.object({
    feedbackId: feedbackIdInput,
    status: z.enum(FEEDBACK_STATUSES).optional().describe("The new status."),
    issueUrl: z
      .string()
      .max(FEEDBACK_ISSUE_URL_MAX)
      .optional()
      .describe("The GitHub issue URL; \"\" clears it."),
    adminNote: z.string().max(FEEDBACK_NOTE_MAX).optional().describe("The internal note; empty clears it."),
    fixCommitSha: z.string().max(40).optional().describe("The fix's commit SHA; empty clears the fix."),
    fixCommittedAt: z.string().max(40).optional().describe("Its committer time, ISO 8601.")
  }),
  output: feedbackDetailSchema
});

export const adminCommentFeedbackOperation = defineOperation({
  name: "admin_comment_feedback",
  description: `${ADMIN_ONLY} Comment on a report, in its message's language; the reporter reads it under My feedback. Sets waiting (on the reporter) unless status names another; their answer restores the previous status. Not on anonymous reports (feedback-not-followable).`,
  permission: null,
  input: z.object({
    feedbackId: feedbackIdInput,
    body: z.string().max(FEEDBACK_COMMENT_MAX).describe("The comment."),
    status: z.enum(FEEDBACK_STATUSES).optional().describe("The status to set instead of waiting.")
  }),
  output: feedbackDetailSchema
});

const myFeedbackIdInput = z.string().min(1).max(64).describe("From send_feedback or list_my_feedback.");

const myFeedbackSummarySchema = z.object({
  id: z.string().describe("The report's id."),
  // Optional, though every answer has it: during an update a copy of the release before may answer.
  number: z.string().optional().describe("Its number, to name it to people, e.g. 4W8PM; tools take the id."),
  kind: z.enum(FEEDBACK_KINDS).describe("problem, idea or question."),
  message: z.string().describe("The start of what you sent; get_my_feedback has it whole."),
  status: z
    .enum(REPORTER_STATUSES)
    .describe(
      "As you see it. waiting: answer with comment_on_my_feedback; fix_ready: arrives with this instance's next update."
    ),
  createdAt: z.iso.datetime().describe("When you sent it (UTC)."),
  updatedAt: z.iso.datetime().describe("When it last changed."),
  lastCommentBy: z.enum(FEEDBACK_COMMENT_AUTHORS).nullable().describe("Who wrote last; admin means a reply to read.")
});

export const myFeedbackSchema = myFeedbackSummarySchema.extend({
  message: z.string().describe("What you sent, whole."),
  comments: z.array(feedbackCommentSchema).describe("The conversation, oldest first."),
  canComment: z.boolean(),
  canReopen: z.boolean(),
  reopenUntil: z.iso.datetime().nullable().describe("Reopenable until; null while open.")
});

export const listMyFeedbackOperation = defineOperation({
  name: "list_my_feedback",
  description:
    "Your feedback reports sent signed in, latest activity first: the start of each message and its status.",
  permission: null,
  input: z.object({
    limit: z.number().int().min(1).max(200).default(50).describe("At most this many. Default 50.")
  }),
  output: z.object({
    reports: z.array(myFeedbackSummarySchema).describe("Your reports."),
    total: z.number().int().describe("How many you have sent.")
  })
});

export const getMyFeedbackOperation = defineOperation({
  name: "get_my_feedback",
  description: "One of your feedback reports: the whole message, its conversation and what you can do now.",
  permission: null,
  input: z.object({ feedbackId: myFeedbackIdInput }),
  output: myFeedbackSchema
});

export const commentOnMyFeedbackOperation = defineOperation({
  name: "comment_on_my_feedback",
  description:
    "Comment on one of your open reports, e.g. to answer a question. A done or closed one is reopened instead (feedback-closed).",
  permission: null,
  input: z.object({
    feedbackId: myFeedbackIdInput,
    body: z.string().max(FEEDBACK_COMMENT_MAX).describe("Your comment.")
  }),
  output: myFeedbackSchema
});

export const reopenMyFeedbackOperation = defineOperation({
  name: "reopen_my_feedback",
  description:
    "Reopen one of your done or closed reports within 30 days, saying what is still wrong.",
  permission: null,
  input: z.object({
    feedbackId: myFeedbackIdInput,
    body: z.string().max(FEEDBACK_COMMENT_MAX).describe("Why you reopen it.")
  }),
  output: myFeedbackSchema
});

/**
 * Sending feedback over MCP (#352): what the app's "Send feedback" dialog does, for the connection's
 * user, in the connection's workspace. Any connection may send, a read-only one too, as anyone may
 * in the app; `permission` is `null` and the implementation needs nothing but the actor. The answer
 * names the report, so the assistant can open the one it has just sent with `get_my_feedback` (#650).
 * The description tells the assistant what belongs in a report and to say what it sent: the user
 * sees no form here, and the report leaves under their name.
 */
export const sendFeedbackOperation = defineOperation({
  name: "send_feedback",
  description:
    "Send feedback to the people who run this OSO instance: a problem, an idea or a question about the app, not about the user's data in it. It goes out in the user's name, with the workspace, marked as sent through MCP. Leave out other people's names, addresses and the like unless the user wants them in. Tell the user what you sent. Follow it with get_my_feedback. Errors: invalid-feedback (empty or too long), feedback-rate-limited (too many in a short time; try later).",
  permission: null,
  // Files travel as base64, so the size of the call is what bounds them.
  maxTextLength: MCP_CALL_MAX_BYTES,
  input: z.object({
    kind: z.enum(FEEDBACK_KINDS).describe("What it is: problem, idea or question."),
    message: z
      .string()
      .trim()
      .min(1)
      .max(FEEDBACK_MESSAGE_MAX)
      .describe(`The feedback in the user's words, at most ${FEEDBACK_MESSAGE_MAX} characters.`),
    attachments: z
      .array(z.object({ name: z.string().min(1).max(FEEDBACK_ATTACHMENT_NAME_MAX), contentBase64: z.string() }))
      .max(FEEDBACK_ATTACHMENT_MAX_FILES)
      .optional()
      .describe("Files, e.g. a screenshot: at most 5, 6,000,000 bytes together before base64.")
  }),
  output: z.object({
    saved: z.literal(true).describe("The report was saved."),
    id: z.string().describe("The report's id."),
    number: z.string().optional().describe("Its number, to name it to people; tools take the id."),
    status: z.enum(REPORTER_STATUSES).describe("As get_my_feedback gives it.")
  })
});
