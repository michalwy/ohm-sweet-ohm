/** User-facing copy of "Send feedback" (#325), in one place so it can be localized later. */
export const feedbackCopy = {
  open: "Send feedback",
  /** Shown instead of every feedback entry point while in-app feedback is off (#546). */
  reportIssue: "Report an issue on GitHub",
  title: "Send feedback",
  description: "Tell the people who build OhmSweetOhm about a problem, an idea or a question.",
  kindLabel: "What is it?",
  kinds: {
    problem: "A problem",
    idea: "An idea",
    question: "A question"
  },
  messageLabel: "Your message",
  messagePlaceholder: "What did you do, what did you expect, and what happened?",
  contextNote:
    "Diagnostic context is attached automatically: the page, the app version, your browser and window size, language, time zone, theme, recent page errors, and your account and workspace when you are signed in.",
  contextDetails: "Show what is attached",
  filesLabel: "Files (optional)",
  filesHelp: "A screenshot or a file that shows the problem: at most 5 files, 10 MB each, 20 MB together.",
  fileRemove: "Remove",
  send: "Send",
  cancel: "Cancel",
  close: "Close",
  sent: "Thank you. Your feedback was sent.",
  sentFollow: "Thank you. Your feedback was sent. You can follow it in",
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
  backToWorkspaces: "Workspaces",
  backToMyFeedback: "My feedback",
  noReports: "You have not sent any feedback while signed in.",
  columnSent: "Sent",
  columnKind: "Kind",
  columnStatus: "Status",
  columnMessage: "Message",
  newReply: "New reply",
  reportTitle: (kind: string) => `Your ${kind.toLowerCase()}`,
  yourMessage: "What you sent",
  conversation: "Conversation",
  noComments: "No replies yet.",
  author: { reporter: "You", admin: "OhmSweetOhm" } as Record<string, string>,
  reopenedMark: "Reopened",
  status: {
    new: "New",
    accepted: "Accepted",
    in_progress: "In progress",
    waiting: "Waiting on you",
    fix_ready: "Fix ready, awaiting release",
    done: "Done",
    closed: "Closed without change"
  } as Record<string, string>,
  statusHelp: {
    waiting: "They asked you something: answer below.",
    fix_ready: "A fix is ready and reaches this instance with its next update.",
    done: "The fix runs here now.",
    closed: "Closed without a change."
  } as Record<string, string>,
  commentLabel: "Your comment",
  commentSend: "Send comment",
  reopenLabel: "What is still wrong?",
  reopenSend: "Reopen",
  reopenUntil: (date: string) => `You can reopen it until ${date}.`,
  reopenExpired: "It can no longer be reopened. Send new feedback that mentions this one.",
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
