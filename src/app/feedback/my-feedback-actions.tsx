"use client";

import { useId, useState, useTransition, type ReactNode } from "react";
import { useRouter } from "next/navigation";

import { feedbackCopy as copy } from "@/app/feedback/feedback-copy";
import { solidButtonClass } from "@/app/feedback/feedback-entry-classes";
import { LocalTime } from "@/app/local-time";
import { usePageRenewal } from "@/app/page-renewal-provider";
import { commentOnMyFeedbackAction, reopenMyFeedbackAction } from "@/server/feedback/myFeedbackActions";

const fieldClass =
  "min-h-24 w-full rounded-md border border-[var(--color-border-strong)] bg-[var(--color-bg-elevated)] px-3 py-1.5 text-sm text-[var(--color-text-primary)] outline-none transition hover:border-[var(--color-border-hover)] focus:border-[var(--color-border-hover)] focus:ring-2 focus:ring-[var(--color-ring)]";

/**
 * The reporter's comment box on an open report, or Reopen on a done or closed one (#514). One that
 * can no longer be reopened offers a new report that names it (#651).
 */
export function MyFeedbackActions({
  feedbackId,
  canComment,
  canReopen,
  reopenUntil,
  followUp
}: {
  feedbackId: string;
  canComment: boolean;
  canReopen: boolean;
  reopenUntil: string | null;
  /** The way to a new report about this one. */
  followUp: ReactNode;
}) {
  const router = useRouter();
  const bodyId = useId();
  const [body, setBody] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const renewal = usePageRenewal();

  if (!canComment && !canReopen) {
    return (
      <div className="grid justify-items-start gap-3">
        <p className="text-sm text-[var(--color-text-muted)]">{copy.reopenExpired}</p>
        {followUp}
      </div>
    );
  }

  const reopening = !canComment;

  return (
    <form
      className="grid gap-3"
      onSubmit={(event) => {
        event.preventDefault();
        setError(null);
        startTransition(async () => {
          try {
            const result = reopening
              ? await reopenMyFeedbackAction(feedbackId, body)
              : await commentOnMyFeedbackAction(feedbackId, body);

            if (!result.ok) {
              setError(copy.actionErrors[result.error] ?? copy.actionErrors.unavailable);
              return;
            }

            setBody("");
            router.refresh();
          } catch (error) {
            setError(copy.actionErrors.unavailable);
            renewal.saveFailed(error, true);
          }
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
        <p className="text-xs text-[var(--color-text-muted)]">
          {copy.reopenUntil} <LocalTime value={reopenUntil} />.
        </p>
      ) : null}
      {error ? <p className="text-sm text-[var(--color-error)]">{error}</p> : null}
      <button className={solidButtonClass} disabled={pending || body.trim() === ""} type="submit">
        {reopening ? copy.reopenSend : copy.commentSend}
      </button>
    </form>
  );
}
