"use client";

import { useId, useState, useTransition } from "react";
import { useRouter } from "next/navigation";

import { feedbackCopy as copy } from "@/app/feedback/feedback-copy";
import { commentOnMyFeedbackAction, reopenMyFeedbackAction } from "@/server/feedback/myFeedbackActions";

const fieldClass =
  "min-h-24 w-full rounded-md border border-[var(--color-border-strong)] bg-[var(--color-bg-elevated)] px-3 py-1.5 text-sm text-[var(--color-text-primary)] outline-none transition hover:border-[var(--color-border-hover)] focus:border-[var(--color-border-hover)] focus:ring-2 focus:ring-[var(--color-ring)]";
const submitClass =
  "inline-flex min-h-9 w-fit items-center justify-center rounded-md border border-[var(--color-action-primary)] bg-[var(--color-action-primary)] px-3 py-1.5 text-sm font-semibold text-white transition hover:border-[var(--color-action-primary-hover)] hover:bg-[var(--color-action-primary-hover)] focus:outline-none focus:ring-2 focus:ring-[var(--color-action-focus)] focus:ring-offset-2 disabled:opacity-60";

/** The reporter's comment box on an open report, or Reopen on a done or closed one (#514). */
export function MyFeedbackActions({
  feedbackId,
  canComment,
  canReopen,
  reopenUntil
}: {
  feedbackId: string;
  canComment: boolean;
  canReopen: boolean;
  reopenUntil: string | null;
}) {
  const router = useRouter();
  const bodyId = useId();
  const [body, setBody] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  if (!canComment && !canReopen) {
    return <p className="text-sm text-[var(--color-text-muted)]">{copy.reopenExpired}</p>;
  }

  const reopening = !canComment;

  return (
    <form
      className="grid gap-3"
      onSubmit={(event) => {
        event.preventDefault();
        setError(null);
        startTransition(async () => {
          const result = reopening
            ? await reopenMyFeedbackAction(feedbackId, body)
            : await commentOnMyFeedbackAction(feedbackId, body);

          if (!result.ok) {
            setError(copy.actionErrors[result.error] ?? copy.actionErrors.unavailable);
            return;
          }

          setBody("");
          router.refresh();
        });
      }}
    >
      <label className="text-sm font-medium text-[var(--color-text-secondary)]" htmlFor={bodyId}>
        {reopening ? copy.reopenLabel : copy.commentLabel}
      </label>
      <textarea
        className={fieldClass}
        disabled={pending}
        id={bodyId}
        maxLength={4000}
        value={body}
        onChange={(event) => setBody(event.target.value)}
      />
      {reopening && reopenUntil ? (
        <p className="text-xs text-[var(--color-text-muted)]">{copy.reopenUntil(reopenUntil)}</p>
      ) : null}
      {error ? <p className="text-sm text-[var(--color-error)]">{error}</p> : null}
      <button className={submitClass} disabled={pending || body.trim() === ""} type="submit">
        {reopening ? copy.reopenSend : copy.commentSend}
      </button>
    </form>
  );
}
