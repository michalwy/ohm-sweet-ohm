"use client";

import { useEffect, useId, useRef, useState, type FocusEvent, type KeyboardEvent, type ReactNode } from "react";

import { EmptyCell } from "@/app/list-table-cell";
import {
  inlineEditKey,
  inlineRefusal,
  stepInlineEdit,
  type InlineEditEvent,
  type InlineEditState
} from "@/lib/inlineEdit";

type InlineEditProps = {
  /** Its name, and of which line it is: "Quantity: NE555P". */
  label: string;
  /** The stored text, as the field opens with it; empty when there is none. */
  value: string;
  /** How the value is shown, when that is not the text itself. */
  children?: ReactNode;
  /** A value that cannot be edited is plain text. */
  canEdit: boolean;
  /**
   * Saves what was typed and answers why it was not taken, or null. It answers once the new value is read
   * again. `saveAgain` sends what is in the field then, for a save that something else was in the way of.
   */
  onSave: (text: string, saveAgain: () => void) => Promise<string | null>;
  /** A refused text went away with its field, as when another record was opened: nobody may have seen why. */
  onLost: (reason: string) => void;
  align?: "right";
  /** Figures: `font-mono`, as in a table. */
  isMono?: boolean;
  inputMode?: "decimal";
  maxLength?: number;
  /** The id of a `datalist`. */
  suggestions?: string;
  /** A text of several lines. */
  isLong?: boolean;
};

/**
 * One value of a preview that is edited where it stands and saved at once (#807): with a click, or with Enter
 * on it. Leaving the field or Enter saves, Escape brings the old value back, and a refused text stays with
 * the reason. The rules are in `src/lib/inlineEdit.ts`. Give it a `key` with the record's id where the same
 * place shows one record after another.
 */
export function InlineEdit(props: InlineEditProps) {
  if (props.canEdit) return <InlineField {...props} />;
  return <InlineText {...props}>{props.children ?? props.value}</InlineText>;
}

function InlineText({ align, children, isLong, isMono }: Pick<InlineEditProps, "align" | "children" | "isLong" | "isMono">) {
  return (
    <span
      className={`block ${isMono ? "font-mono" : ""} ${align === "right" ? "text-right" : ""} ${
        isLong ? "max-w-prose whitespace-pre-wrap" : ""
      }`}
    >
      {children || <EmptyCell />}
    </span>
  );
}

function InlineField({
  align,
  children,
  inputMode,
  isLong = false,
  isMono,
  label,
  maxLength,
  suggestions,
  value,
  onLost,
  onSave
}: InlineEditProps) {
  const [state, setState] = useState<InlineEditState>({ kind: "shown" });
  // What the next event starts from, also one that comes before the page is drawn again.
  const current = useRef(state);
  const latest = useRef({ value, onLost, onSave });
  const isMounted = useRef(false);
  const button = useRef<HTMLButtonElement>(null);
  const field = useRef<HTMLInputElement & HTMLTextAreaElement>(null);
  /** What takes the focus once the button and the field have changed places. */
  const nextFocus = useRef<"select" | "field" | "button" | null>(null);
  const reasonId = useId();

  useEffect(() => {
    latest.current = { value, onLost, onSave };
  });

  useEffect(() => {
    isMounted.current = true;
    return () => {
      isMounted.current = false;
      const reason = inlineRefusal(current.current);
      if (reason) latest.current.onLost(reason);
    };
  }, []);

  useEffect(() => {
    const wanted = nextFocus.current;
    nextFocus.current = null;
    if (wanted === "button") button.current?.focus();
    else if (wanted) field.current?.focus();
    if (wanted === "select") field.current?.select();
  }, [state.kind]);

  function send(event: InlineEditEvent) {
    const { state: next, save } = stepInlineEdit(current.current, event, latest.current.value);
    current.current = next;
    setState(next);
    if (save !== undefined) void submit(save);
  }

  async function submit(text: string) {
    const reason = await latest.current.onSave(text, () => {
      if (isMounted.current) send({ type: "again" });
    });
    if (!isMounted.current) {
      if (reason !== null) latest.current.onLost(reason);
      return;
    }
    // Back into the field only for somebody who is still here.
    if (reason !== null && button.current && document.activeElement === button.current) nextFocus.current = "field";
    send(reason === null ? { type: "saved" } : { type: "refused", reason });
  }

  function handleKeyDown(event: KeyboardEvent) {
    const { key, shiftKey } = event;
    const type = inlineEditKey({ key, shiftKey, isComposing: event.nativeEvent.isComposing }, isLong);
    if (!type) return;
    // Escape is taken here, so that it does not close the preview as well.
    event.preventDefault();
    nextFocus.current = "button";
    send({ type });
  }

  const textClassName = `${isMono ? "font-mono" : ""} ${align === "right" ? "text-right" : "text-left"}`;
  const boxClassName = "-mx-1.5 -my-0.5 w-[calc(100%+0.75rem)] rounded border px-1.5 py-0.5";

  if (state.kind !== "typing") {
    const isSaving = state.kind === "saving";
    const shown = isSaving ? state.text : (children ?? value);
    return (
      <button
        ref={button}
        aria-busy={isSaving || undefined}
        aria-label={`${label}, ${(isSaving ? state.text : value) || "no value"}`}
        className={`${boxClassName} ${textClassName} block cursor-text border-transparent outline-none transition hover:border-[var(--color-border-strong)] hover:bg-[var(--color-bg-elevated)] focus-visible:border-[var(--color-border-hover)] focus-visible:bg-[var(--color-bg-elevated)] focus-visible:ring-2 focus-visible:ring-[var(--color-ring)] ${
          isSaving ? "opacity-60" : ""
        } ${isLong ? "max-w-prose whitespace-pre-wrap" : ""}`}
        type="button"
        onClick={() => {
          nextFocus.current = "select";
          send({ type: "open" });
        }}
      >
        {shown || <EmptyCell />}
      </button>
    );
  }

  const reason = inlineRefusal(state);
  const attributes = {
    ref: field,
    "aria-describedby": reason ? reasonId : undefined,
    "aria-invalid": reason ? true : undefined,
    "aria-label": label,
    className: `${boxClassName} ${textClassName} col-start-1 row-start-1 min-w-0 bg-[var(--color-bg-elevated)] text-[var(--color-text-primary)] outline-none focus:ring-2 focus:ring-[var(--color-ring)] ${
      reason ? "border-[var(--color-error)]" : "border-[var(--color-border-hover)]"
    } ${isLong ? "field-sizing-content min-h-20 resize-y whitespace-pre-wrap" : ""}`,
    maxLength,
    value: state.text,
    onBlur: (event: FocusEvent) => {
      // Another window of the system took the focus, not another place of the page.
      if (document.activeElement !== event.target) send({ type: "leave" });
    },
    onChange: (event: { target: { value: string } }) => send({ type: "input", text: event.target.value }),
    onKeyDown: handleKeyDown
  };

  return (
    <span className={`block ${isLong ? "max-w-prose" : ""}`}>
      <span className="grid min-w-20">
        {/* The value under the field keeps the column as wide as it was. */}
        <span aria-hidden="true" className={`invisible col-start-1 row-start-1 ${textClassName} ${isLong ? "whitespace-pre-wrap" : ""}`}>
          {children ?? value}
        </span>
        {isLong ? (
          <textarea {...attributes} rows={3} />
        ) : (
          <input {...attributes} autoComplete="off" inputMode={inputMode} list={suggestions} size={1} type="text" />
        )}
      </span>
      {reason ? (
        <span
          className="mt-1 block min-w-40 whitespace-normal text-left font-sans text-xs font-medium text-[var(--color-error)]"
          id={reasonId}
          role="alert"
        >
          {reason}
        </span>
      ) : null}
    </span>
  );
}
