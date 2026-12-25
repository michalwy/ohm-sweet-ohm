import { feedbackCopy as copy } from "@/app/feedback/feedback-copy";
import type { FeedbackCommentAuthor, ReporterStatus } from "@/server/feedback/feedbackPolicy";

/** How a report's status looks to its reporter (#651): amber is for their own move and nothing else. */
const toneClass: Partial<Record<ReporterStatus, string>> = {
  waiting: "bg-[var(--color-warning-soft)] text-[var(--color-warning)]",
  done: "bg-[var(--color-success-soft)] text-[var(--color-success)]"
};

const quietClass = "bg-[var(--color-bg-muted)] text-[var(--color-text-secondary)]";

export function ReportStatus({ status }: { status: ReporterStatus }) {
  return (
    <span className={`inline-block rounded px-1.5 py-0.5 text-xs font-medium ${toneClass[status] ?? quietClass}`}>
      {copy.status[status]}
    </span>
  );
}

/**
 * The sentence that says what a status means (#651). "The conversation says why" is said of a closed
 * report only when the other side has written in it; otherwise there is nothing to say.
 */
export function reportStatusSentence(
  status: ReporterStatus,
  comments: readonly { author: FeedbackCommentAuthor }[]
): string | null {
  if (status === "closed" && !comments.some((comment) => comment.author === "admin")) {
    return null;
  }

  return copy.statusSentence[status];
}
