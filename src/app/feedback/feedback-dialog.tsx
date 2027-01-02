"use client";

import { useEffect, useId, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useMutation } from "@tanstack/react-query";

import {
  DialogActions,
  DialogBody,
  DialogFooter,
  DialogPrimaryButton,
  DialogShell,
  closeDialog,
  openDialog
} from "@/app/dialog-shell";
import { feedbackCopy as copy } from "@/app/feedback/feedback-copy";
import { linkButtonClass, solidButtonClass } from "@/app/feedback/feedback-entry-classes";
import { pastedFiles } from "@/app/feedback/pasted-files";
import { NavIcon } from "@/app/nav-icons";
import { SidebarIconItem } from "@/app/sidebar";
import { sidebarIconButtonClass } from "@/app/sidebar-classes";
import { formatFileSize } from "@/lib/fileSize";
import { submitFeedbackAction, type SubmitFeedbackResult } from "@/server/feedback/feedbackActions";
import {
  attachmentLimitError,
  FEEDBACK_ATTACHMENT_MAX_FILES,
  FEEDBACK_UPLOAD_HEADER
} from "@/server/feedback/feedbackAttachmentPolicy";
import {
  cleanFeedbackContext,
  FEEDBACK_KINDS,
  FEEDBACK_MESSAGE_MAX,
  FEEDBACK_RECENT_ERRORS_MAX,
  type FeedbackKind
} from "@/server/feedback/feedbackPolicy";

/**
 * "Send feedback" (#325): a button that opens a dialog for a remark, with diagnostic context
 * attached automatically. Pages render it through `SendFeedback` (`send-feedback.tsx`). `variant` picks the entry point's look: `sidebar` in the workspace
 * sidebar, `link` as a discreet text link on pages anonymous visitors see (sign-in, sign-up),
 * `button` on the reporter's own feedback pages.
 */

const recentErrors: string[] = [];
let listening = false;

/** Keeps the page's last script errors from the first entry point mounted on, for the report. */
function listenForErrors() {
  if (listening || typeof window === "undefined") {
    return;
  }

  listening = true;

  const remember = (text: string) => {
    recentErrors.push(text.slice(0, 500));

    if (recentErrors.length > FEEDBACK_RECENT_ERRORS_MAX) {
      recentErrors.shift();
    }
  };

  window.addEventListener("error", (event) => {
    remember(`${new Date().toISOString()} ${event.message || "Script error"}`);
  });
  window.addEventListener("unhandledrejection", (event) => {
    const reason = event.reason instanceof Error ? event.reason.message : String(event.reason);
    remember(`${new Date().toISOString()} Unhandled rejection: ${reason}`);
  });
}

/** The context as it is stored (#653), so that what the form shows is what is kept and sent. */
function collectContext() {
  const root = document.documentElement;

  return cleanFeedbackContext({
    path: `${window.location.pathname}${window.location.search}`,
    userAgent: navigator.userAgent,
    language: navigator.language,
    timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    theme: root.classList.contains("theme-dark") ? "dark" : "light",
    clientTime: new Date().toISOString(),
    viewport: { width: window.innerWidth, height: window.innerHeight },
    recentErrors: [...recentErrors]
  });
}

/** A report with files goes to the upload route (#515): server actions take at most 1 MB. */
async function sendWithFiles(submission: object, files: File[]): Promise<SubmitFeedbackResult> {
  const form = new FormData();
  form.set("submission", JSON.stringify(submission));
  for (const file of files) {
    form.append("files", file, file.name);
  }

  const response = await fetch("/api/feedback", {
    method: "POST",
    headers: { [FEEDBACK_UPLOAD_HEADER]: "1" },
    body: form
  });

  return (await response.json().catch(() => ({ ok: false, error: "unavailable" }))) as SubmitFeedbackResult;
}

const fieldClass =
  "min-h-9 w-full rounded-md border border-[var(--color-border-strong)] bg-[var(--color-bg-elevated)] px-3 py-1.5 text-sm text-[var(--color-text-primary)] outline-none transition placeholder:text-[var(--color-text-placeholder)] hover:border-[var(--color-border-hover)] focus:border-[var(--color-border-hover)] focus:ring-2 focus:ring-[var(--color-ring)]";

export type FeedbackEntryProps = {
  variant: "sidebar" | "link" | "button";
  label?: string;
  /** What an empty form starts with. */
  initialMessage?: string;
};

export function FeedbackButton({
  variant,
  label = copy.open,
  initialMessage = "",
  workspaceSlug,
  signedIn = false,
  addedByServer
}: FeedbackEntryProps & {
  workspaceSlug?: string;
  /** A signed-in reporter can follow the report in My feedback (#514) and attach files (#536). */
  signedIn?: boolean;
  /** What the server adds to the report by itself, shown with the rest (#653). */
  addedByServer: { account?: string; workspace?: string; appVersion: string };
}) {
  const router = useRouter();
  const dialogRef = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const kindId = useId();
  const messageId = useId();
  const filesId = useId();
  const [files, setFiles] = useState<File[]>([]);
  const [kind, setKind] = useState<FeedbackKind>("problem");
  const [message, setMessage] = useState("");
  const [context, setContext] = useState<ReturnType<typeof collectContext> | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  /** Set once the report is saved; `reportId` for a signed-in reporter, who can open it. */
  const [sent, setSent] = useState<{ number?: string; reportId?: string } | null>(null);
  const [isOpen, setIsOpen] = useState(false);

  useEffect(listenForErrors, []);

  const mutation = useMutation({
    mutationFn: () => {
      const submission = { kind, message, workspaceSlug, context: context ?? collectContext() };

      return files.length > 0 ? sendWithFiles(submission, files) : submitFeedbackAction(submission);
    },
    onSuccess: (result) => {
      if (!result.ok) {
        setErrorMsg(copy.errors[result.error] ?? copy.errors.unavailable);
        return;
      }

      setSent({ number: result.number, reportId: result.reportId });
      setKind("problem");
      setMessage("");
      setFiles([]);
    },
    onError: () => setErrorMsg(copy.errors.unavailable)
  });

  function open() {
    setErrorMsg(null);
    setSent(null);
    setMessage((current) => (current.trim() === "" ? initialMessage : current));
    setContext(collectContext());
    openDialog(dialogRef.current);
    setIsOpen(true);
  }

  function close() {
    if (!mutation.isPending) {
      closeDialog(dialogRef.current);
    }
  }

  const takesPaste = isOpen && !sent && !mutation.isPending;

  // On the document, not on the form (#653): with no field in focus a paste goes to the page's body.
  useEffect(() => {
    if (!takesPaste) return;

    function handlePaste(event: ClipboardEvent) {
      const pasted = pastedFiles(event.clipboardData);

      if (pasted.length === 0) return;

      event.preventDefault();

      if (signedIn) {
        setFiles((current) => [...current, ...pasted]);
      } else {
        setErrorMsg(copy.errors["feedback-attachments-sign-in"]);
      }
    }

    document.addEventListener("paste", handlePaste);
    return () => document.removeEventListener("paste", handlePaste);
  }, [takesPaste, signedIn]);

  const filesError = attachmentLimitError(files.map((file) => file.size));
  const canSend =
    message.trim().length > 0 && message.length <= FEEDBACK_MESSAGE_MAX && !filesError && !mutation.isPending;

  return (
    <>
      {variant === "sidebar" ? (
        <SidebarIconItem label={label}>
          <button className={sidebarIconButtonClass} type="button" onClick={open}>
            <NavIcon name="chat" />
            <span className="sr-only">{label}</span>
          </button>
        </SidebarIconItem>
      ) : (
        <button className={variant === "link" ? linkButtonClass : solidButtonClass} type="button" onClick={open}>
          {label}
        </button>
      )}

      <DialogShell
        ref={dialogRef}
        closeLabel={copy.close}
        description={copy.description}
        title={copy.title}
        titleId={titleId}
        widthClassName="w-[min(36rem,calc(100vw-3rem))]"
        onClose={() => {
          setIsOpen(false);
          // The reporter's own list shows the new report; elsewhere there is nothing to renew.
          if (sent && variant === "button") router.refresh();
        }}
        onCloseClick={close}
      >
        {sent ? (
          <>
            <DialogBody>
              <p className="text-sm leading-6 text-[var(--color-text-secondary)]">
                {sent.reportId ? (
                  <>
                    {copy.sentFollow}{" "}
                    <Link
                      className="font-medium underline underline-offset-2"
                      href={`/feedback/${sent.reportId}`}
                      onClick={() => closeDialog(dialogRef.current)}
                    >
                      {copy.sentFollowLink}
                    </Link>
                    .
                  </>
                ) : (
                  copy.sent
                )}
              </p>
              {/* None from a copy of the app that is one release older, during an update. */}
              {sent.number ? (
                <p className="mt-2 text-sm leading-6 text-[var(--color-text-secondary)]">
                  {copy.sentNumber}{" "}
                  <strong className="font-mono text-[var(--color-text-primary)]">{sent.number}</strong>.
                  {sent.reportId ? null : ` ${copy.sentNumberOnce}`}
                </p>
              ) : null}
            </DialogBody>
            <DialogFooter>
              <DialogPrimaryButton type="button" onClick={() => closeDialog(dialogRef.current)}>
                {copy.close}
              </DialogPrimaryButton>
            </DialogFooter>
          </>
        ) : (
          <form
            onSubmit={(event) => {
              event.preventDefault();
              setErrorMsg(null);
              if (canSend) mutation.mutate();
            }}
          >
            <DialogBody>
              <div className="grid gap-4">
                <div className="grid gap-1.5">
                  <label className="text-sm font-medium text-[var(--color-text-secondary)]" htmlFor={kindId}>
                    {copy.kindLabel}
                  </label>
                  <select
                    className={fieldClass}
                    disabled={mutation.isPending}
                    id={kindId}
                    value={kind}
                    onChange={(event) => setKind(event.target.value as FeedbackKind)}
                  >
                    {FEEDBACK_KINDS.map((value) => (
                      <option key={value} value={value}>
                        {copy.kinds[value]}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="grid gap-1.5">
                  <label className="text-sm font-medium text-[var(--color-text-secondary)]" htmlFor={messageId}>
                    {copy.messageLabel}
                  </label>
                  <textarea
                    className={`${fieldClass} min-h-36 resize-y`}
                    data-dialog-initial-focus
                    disabled={mutation.isPending}
                    id={messageId}
                    maxLength={FEEDBACK_MESSAGE_MAX}
                    placeholder={copy.messagePlaceholder}
                    value={message}
                    onChange={(event) => setMessage(event.target.value)}
                  />
                </div>
                {/* Files only from a signed-in reporter (#536); an anonymous report is text only. */}
                {signedIn ? (
                  <div className="grid gap-1.5">
                    <label className="text-sm font-medium text-[var(--color-text-secondary)]" htmlFor={filesId}>
                      {copy.filesLabel}
                    </label>
                    <input
                      className="text-sm text-[var(--color-text-secondary)] file:mr-3 file:rounded-md file:border file:border-[var(--color-border-strong)] file:bg-[var(--color-bg-elevated)] file:px-3 file:py-1 file:text-sm"
                      disabled={mutation.isPending || files.length >= FEEDBACK_ATTACHMENT_MAX_FILES}
                      id={filesId}
                      multiple
                      type="file"
                      onChange={(event) => {
                        const chosen = [...(event.target.files ?? [])];
                        event.target.value = "";
                        setFiles((current) => [...current, ...chosen]);
                      }}
                    />
                    <p className="text-xs text-[var(--color-text-muted)]">{copy.filesHelp}</p>
                    {files.length > 0 ? (
                      <ul className="grid gap-1">
                        {files.map((file, index) => (
                          <li key={`${file.name}-${index}`} className="flex items-center justify-between gap-2 text-xs">
                            <span className="truncate text-[var(--color-text-secondary)]">
                              {file.name} · {formatFileSize(file.size)}
                            </span>
                            <button
                              className={linkButtonClass}
                              disabled={mutation.isPending}
                              type="button"
                              onClick={() => setFiles((current) => current.filter((_, at) => at !== index))}
                            >
                              {copy.fileRemove}
                            </button>
                          </li>
                        ))}
                      </ul>
                    ) : null}
                    {filesError ? <p className="text-xs text-[var(--color-error)]">{copy.errors[filesError]}</p> : null}
                  </div>
                ) : null}
                <div className="text-xs leading-5 text-[var(--color-text-muted)]">
                  <p>{copy.contextNote}</p>
                  {context ? (
                    <details className="mt-1">
                      <summary className="cursor-pointer select-none">{copy.contextDetails}</summary>
                      <pre className="mt-1 max-h-40 overflow-auto rounded-md bg-[var(--color-bg-subtle)] p-2 font-mono text-[11px] whitespace-pre-wrap break-all">
                        {JSON.stringify({ ...context, ...addedByServer }, null, 2)}
                      </pre>
                    </details>
                  ) : null}
                </div>
                {errorMsg ? (
                  <p className="rounded-md border border-[var(--color-error-border)] bg-[var(--color-error-soft)] px-3 py-2 text-sm text-[var(--color-error)]">
                    {errorMsg}
                  </p>
                ) : null}
              </div>
            </DialogBody>
            <DialogActions cancelLabel={copy.cancel} actionLabel={copy.send} disabled={!canSend} />
          </form>
        )}
      </DialogShell>
    </>
  );
}
