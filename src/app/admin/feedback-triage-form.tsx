"use client";

import { useId, useState, useTransition } from "react";
import { useRouter } from "next/navigation";

import { adminCopy as copy } from "@/app/admin/admin-copy";
import { usePageRenewal } from "@/app/page-renewal-provider";
import { commentFeedbackAction, updateFeedbackAction } from "@/server/admin/adminActions";
import { FEEDBACK_STATUSES, type FeedbackStatus } from "@/server/feedback/feedbackPolicy";

const fieldClass =
  "min-h-9 w-full rounded-md border border-[var(--color-border-strong)] bg-[var(--color-bg-elevated)] px-3 py-1.5 text-sm text-[var(--color-text-primary)] outline-none transition placeholder:text-[var(--color-text-placeholder)] hover:border-[var(--color-border-hover)] focus:border-[var(--color-border-hover)] focus:ring-2 focus:ring-[var(--color-ring)]";
const labelClass = "text-sm font-medium text-[var(--color-text-secondary)]";
const submitClass =
  "inline-flex min-h-9 w-fit items-center justify-center rounded-md border border-[var(--color-action-primary)] bg-[var(--color-action-primary)] px-3 py-1.5 text-sm font-semibold text-white transition hover:border-[var(--color-action-primary-hover)] hover:bg-[var(--color-action-primary-hover)] focus:outline-none focus:ring-2 focus:ring-[var(--color-action-focus)] focus:ring-offset-2 disabled:opacity-60";

type Message = { error: boolean; text: string } | null;

function StatusMessage({ message }: { message: Message }) {
  return message ? (
    <p className={`text-sm ${message.error ? "text-[var(--color-error)]" : "text-[var(--color-text-secondary)]"}`}>
      {message.text}
    </p>
  ) : null;
}

/** A report's status, GitHub issue URL (#325), internal note and fix commit (#514). */
export function FeedbackTriageForm({
  feedbackId,
  status: initialStatus,
  issueUrl: initialIssueUrl,
  adminNote: initialNote,
  fixCommitSha: initialSha,
  fixCommittedAt: initialTime
}: {
  feedbackId: string;
  status: FeedbackStatus;
  issueUrl: string;
  adminNote: string;
  fixCommitSha: string;
  fixCommittedAt: string;
}) {
  const router = useRouter();
  const statusId = useId();
  const issueId = useId();
  const noteId = useId();
  const shaId = useId();
  const timeId = useId();
  const [status, setStatus] = useState<FeedbackStatus>(initialStatus);
  const [issueUrl, setIssueUrl] = useState(initialIssueUrl);
  const [adminNote, setAdminNote] = useState(initialNote);
  const [fixCommitSha, setFixCommitSha] = useState(initialSha);
  const [fixCommittedAt, setFixCommittedAt] = useState(initialTime);
  const [message, setMessage] = useState<Message>(null);
  const [pending, startTransition] = useTransition();
  const renewal = usePageRenewal();

  return (
    <form
      className="grid gap-4"
      onSubmit={(event) => {
        event.preventDefault();
        const form = event.currentTarget;
        setMessage(null);
        startTransition(async () => {
          try {
            if (await renewal.holdsBackSave(form)) return;

            const result = await updateFeedbackAction(feedbackId, {
              status,
              issueUrl,
              adminNote,
              fixCommitSha,
              fixCommittedAt
            });

            if (!result.ok) {
              setMessage({ error: true, text: copy.errors[result.error] ?? copy.errors.unavailable });
              return;
            }

            setIssueUrl(result.data.issueUrl ?? "");
            setMessage({ error: false, text: copy.saved });
            router.refresh();
          } catch (error) {
            setMessage({ error: true, text: copy.errors.unavailable });
            renewal.saveFailed(error, true);
          }
        });
      }}
    >
      <div className="grid gap-1.5">
        <label className={labelClass} htmlFor={statusId}>
          {copy.triageStatus}
        </label>
        <select
          className={fieldClass}
          disabled={pending}
          id={statusId}
          value={status}
          onChange={(event) => setStatus(event.target.value as FeedbackStatus)}
        >
          {FEEDBACK_STATUSES.map((value) => (
            <option key={value} value={value}>
              {copy.feedbackStatus[value]}
            </option>
          ))}
        </select>
      </div>
      <div className="grid gap-1.5">
        <label className={labelClass} htmlFor={issueId}>
          {copy.triageIssueUrl}
        </label>
        <input
          className={fieldClass}
          disabled={pending}
          id={issueId}
          placeholder={copy.triageIssuePlaceholder}
          type="url"
          value={issueUrl}
          onChange={(event) => setIssueUrl(event.target.value)}
        />
      </div>
      <div className="grid gap-1.5">
        <label className={labelClass} htmlFor={shaId}>
          {copy.triageFixSha}
        </label>
        <input
          className={`${fieldClass} font-mono`}
          disabled={pending}
          id={shaId}
          type="text"
          value={fixCommitSha}
          onChange={(event) => setFixCommitSha(event.target.value)}
        />
        <label className={labelClass} htmlFor={timeId}>
          {copy.triageFixTime}
        </label>
        <input
          className={`${fieldClass} font-mono`}
          disabled={pending}
          id={timeId}
          placeholder="2026-12-17T10:00:00Z"
          type="text"
          value={fixCommittedAt}
          onChange={(event) => setFixCommittedAt(event.target.value)}
        />
        <p className="text-xs text-[var(--color-text-muted)]">{copy.triageFixHelp}</p>
      </div>
      <div className="grid gap-1.5">
        <label className={labelClass} htmlFor={noteId}>
          {copy.triageNote}
        </label>
        <textarea
          className={`${fieldClass} min-h-20`}
          disabled={pending}
          id={noteId}
          value={adminNote}
          onChange={(event) => setAdminNote(event.target.value)}
        />
      </div>
      <StatusMessage message={message} />
      <button className={submitClass} disabled={pending} type="submit">
        {copy.save}
      </button>
    </form>
  );
}

/** The administrator's comment to the reporter, optionally with the status to set (#514). */
export function FeedbackCommentForm({ feedbackId }: { feedbackId: string }) {
  const router = useRouter();
  const bodyId = useId();
  const statusId = useId();
  const [body, setBody] = useState("");
  const [status, setStatus] = useState<FeedbackStatus | "">("");
  const [message, setMessage] = useState<Message>(null);
  const [pending, startTransition] = useTransition();
  const renewal = usePageRenewal();

  return (
    <form
      className="grid gap-3"
      onSubmit={(event) => {
        event.preventDefault();
        const form = event.currentTarget;
        setMessage(null);
        startTransition(async () => {
          try {
            if (await renewal.holdsBackSave(form)) return;

            const result = await commentFeedbackAction(feedbackId, { body, status: status || undefined });

            if (!result.ok) {
              setMessage({ error: true, text: copy.errors[result.error] ?? copy.errors.unavailable });
              return;
            }

            setBody("");
            setStatus("");
            setMessage({ error: false, text: copy.commentSent });
            router.refresh();
          } catch (error) {
            setMessage({ error: true, text: copy.errors.unavailable });
            renewal.saveFailed(error, true);
          }
        });
      }}
    >
      <label className={labelClass} htmlFor={bodyId}>
        {copy.commentLabel}
      </label>
      <textarea
        className={`${fieldClass} min-h-24`}
        disabled={pending}
        id={bodyId}
        maxLength={4000}
        value={body}
        onChange={(event) => setBody(event.target.value)}
      />
      <label className={labelClass} htmlFor={statusId}>
        {copy.commentStatusLabel}
      </label>
      <select
        className={fieldClass}
        disabled={pending}
        id={statusId}
        value={status}
        onChange={(event) => setStatus(event.target.value as FeedbackStatus | "")}
      >
        <option value="">{copy.commentStatusDefault}</option>
        {FEEDBACK_STATUSES.filter((value) => value !== "waiting").map((value) => (
          <option key={value} value={value}>
            {copy.feedbackStatus[value]}
          </option>
        ))}
      </select>
      <StatusMessage message={message} />
      <button className={submitClass} disabled={pending || body.trim() === ""} type="submit">
        {copy.commentSend}
      </button>
    </form>
  );
}
