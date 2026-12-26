import type { FeedbackCommentAuthor, ReporterStatus } from "@/server/feedback/feedbackPolicy";

/** User-facing copy of "Send feedback" (#325), in one place so it can be localized later. */
export const feedbackCopy = {
  open: "Send feedback",
  /** Shown instead of every feedback entry point while in-app feedback is off (#546). */
  reportIssue: "Report an issue on GitHub",
  title: "Send feedback",
  description: "Tell the people who build OhmSweetOhm about a problem, an idea or a question.",
  kindLabel: "What is it?",
  kinds: {
    problem: "Problem",
    idea: "Idea",
    question: "Question"
  },
  messageLabel: "Your message",
  messagePlaceholder: "What you did, what you expected, and what happened",
  contextNote:
    "Diagnostic context is attached automatically: the page, the app version, your browser and window size, language, time zone, theme, recent page errors, and your account and workspace when you are signed in.",
  contextDetails: "Show what is attached",
  filesLabel: "Files (optional)",
  filesHelp: "A screenshot or a file that shows the problem: at most 5 files, 10 MB each, 20 MB together. You can also paste one anywhere in this form.",
  fileRemove: "Remove",
  send: "Send",
  cancel: "Cancel",
  close: "Close",
  sent: "Thank you. Your feedback was sent.",
  sentFollow: "Thank you. Your feedback was sent. You can follow it in",
  sentFollowLink: "your report",
  /** Before the number of the report just sent (#723). */
  sentNumber: "Its number is",
  /** For somebody not signed in, who has no page that shows it again. */
  sentNumberOnce: "It is shown only here, so note it down if you may want to mention this report later.",
  number: "Number",
  errors: {
    "invalid-feedback": "Write a message of at most 4000 characters.",
    "feedback-rate-limited": "Too much feedback was sent from here just now. Try again in a few minutes.",
    "feedback-attachments-too-many": "Attach at most 5 files.",
    "feedback-attachment-too-large": "Each file can be at most 10 MB.",
    "feedback-attachments-too-large": "The files can be at most 20 MB together.",
    "feedback-attachment-empty": "One of the files is empty.",
    "feedback-attachments-sign-in": "Sign in to attach files.",
    "feedback-attachments-quota":
      "No more files can be taken right now. Send your message without files, or try again tomorrow.",
    "feedback-disabled": "Feedback is not taken here. Report the issue on GitHub instead.",
    unavailable: "The feedback could not be sent. Try again."
  } as Record<string, string>,
  myFeedback: "My feedback",
  myFeedbackIntro:
    "The feedback you sent while signed in, latest activity first. The people who run OhmSweetOhm may ask you something here; you can answer, and reopen a report within 30 days of it being done or closed.",
  /** Beside the number in the menu, for a screen reader and the tooltip (#654). */
  waitingOnYou: (count: number) =>
    count === 1 ? "1 report waits for your answer" : `${count} reports wait for your answer`,
  backToWorkspaces: "Workspaces",
  backToMyFeedback: "My feedback",
  noReports:
    "Here you follow what became of the feedback you sent while signed in, and answer when you are asked something. You have not sent any yet.",
  /** Only where accounts are kept outside this installation (#652). */
  sentFromHere:
    "This page lists the reports you sent from here. If you also use OhmSweetOhm at another address, what you sent there is listed there.",
  /** Only where the sign-in service sends that mail (#655). */
  mail: "You get an email when somebody writes to you about a report and when a report is done. This covers your reports from everywhere, not only those listed here. You can turn it off in",
  mailAccount: "your account",
  /** Only where the installation deletes closed reports after a time (#668). */
  retention: (days: number) =>
    `A report is deleted, with its files and conversation, ${days === 1 ? "1 day" : `${days} days`} after it was closed.`,
  columnReport: "Report",
  columnKind: "Kind",
  columnStatus: "Status",
  columnLastChange: "Last change",
  sentAt: "Sent",
  /** On a report where the other side wrote last. The app does not know whether it was read. */
  reply: "Reply",
  /** On a report that came through MCP, as the server marked it. */
  viaAssistant: "Sent through an assistant",
  reportTitle: (kind: string) => `Your ${kind.toLowerCase()}`,
  yourMessage: "What you sent",
  sentFiles: "Files",
  conversation: "Conversation",
  assistantNote: "Answers from Support may be written by an AI assistant.",
  noComments: "No replies yet.",
  author: { reporter: "You", admin: "Support" } satisfies Record<FeedbackCommentAuthor, string>,
  reopenedMark: "Reopened",
  status: {
    new: "New",
    accepted: "Accepted",
    in_progress: "In progress",
    waiting: "Waiting on you",
    fix_ready: "Fix ready, awaiting release",
    done: "Done",
    closed: "Closed without change"
  } satisfies Record<ReporterStatus, string>,
  /** What each status means, on the report's page; `reportStatusSentence` picks it (#651). */
  statusSentence: {
    new: "Nobody has looked at it yet.",
    accepted: "It was read and is on our list.",
    in_progress: "Somebody is working on it.",
    waiting: "There is a question for you below.",
    fix_ready: "It reaches you with the next update.",
    done: "It is settled. If something was changed, it is in the version you use.",
    closed: "The conversation says why."
  } satisfies Record<ReporterStatus, string>,
  commentLabel: "Your comment",
  commentSend: "Send comment",
  reopenLabel: "What is still wrong?",
  reopenSend: "Reopen",
  reopenUntil: "You can reopen it until",
  reopenExpired: "It can no longer be reopened. If something is still wrong, send new feedback that names this report.",
  followUpOpen: "Send new feedback about it",
  /** What the form starts with then: enough for the other side to find the old report. */
  followUpMessage: (excerpt: string, number: string) => `About my earlier report ${number} ("${excerpt}"):\n\n`,
  actionErrors: {
    "not-signed-in": "Sign in again.",
    "feedback-not-found": "This report no longer exists.",
    "invalid-comment": "Write at most 4000 characters.",
    "feedback-closed": "This report is done or closed; reopen it instead.",
    "feedback-not-reopenable": "This report can no longer be reopened.",
    "feedback-disabled": "Feedback is not taken here any more.",
    unavailable: "That did not work. Try again."
  } as Record<string, string>
};
