"use client";

import { useEffect, useRef, useState, type InputHTMLAttributes, type MouseEvent, type ReactNode } from "react";

import {
  closeDialog,
  DeleteConfirmationDialog,
  DialogFooter,
  DialogPrimaryButton,
  DialogSecondaryButton,
  DialogShell,
  focusFirstDialogField,
  getFieldInputClassName,
  LabelWithError,
  openDialog
} from "@/app/dialog-shell";
import { recordEditCopy as copy } from "@/app/record-edit-copy";

// The large dialog that edits a whole record: its own fields, its lines as tables, and one save (#805).
// The frame, the counting of changes in words, the question before they are lost and the way to what was
// refused are here; the record's fields, what counts as a change and what a save sends belong to the
// record (`purchase-order-dialog.tsx`). The tables are made of `line-edit-table.tsx`.

// As wide as the screen allows, and never higher than three fifths of that, so it is not square on a high
// screen (#846). A narrow window gives it all its height, because three fifths would leave no lines.
const widthClassName = "w-[min(140rem,calc(100vw-3rem))]";
const heightClassName = "h-[calc(100vh-2rem)] lg:h-[min(calc(100vh-2rem),max(44rem,calc(min(140rem,100vw-3rem)*0.6)))]";

type RecordEditDialogProps = {
  title: string;
  titleId: string;
  /** Beside the title: the record's state. */
  state?: ReactNode;
  closeLabel: string;
  /** What stands in place of the content until the record is read, or when it cannot be. */
  placeholder?: ReactNode;
  /** The record's own fields: they stay in sight over the lines. */
  fields: ReactNode;
  /** The tables of the lines; only they scroll. */
  children: ReactNode;
  /** The record's totals, at the bottom left. */
  figures?: ReactNode;
  changeCount: number;
  saveLabel: string;
  canSave: boolean;
  isSaving: boolean;
  error?: string | null;
  /** Goes up with every refused save, and leads to the first place that is marked. */
  refusedSaves: number;
  onSave: () => void;
  /** Called once it is closed, never with unsaved changes that nobody agreed to lose. */
  onClose: () => void;
};

/**
 * Mount it while it is open; it opens itself. It has no form, so that Enter in a table goes down a row
 * and never saves half of what somebody is typing.
 */
export function RecordEditDialog({
  title,
  titleId,
  state,
  closeLabel,
  placeholder,
  fields,
  children,
  figures,
  changeCount,
  saveLabel,
  canSave,
  isSaving,
  error,
  refusedSaves,
  onSave,
  onClose
}: RecordEditDialogProps) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const isClosing = useRef(false);
  const [isAsking, setIsAsking] = useState(false);
  const isReady = !placeholder;

  useEffect(() => {
    openDialog(dialogRef.current);
  }, []);

  useEffect(() => {
    if (isReady && dialogRef.current) focusFirstDialogField(dialogRef.current);
  }, [isReady]);

  const shownRefusal = useRef(0);
  useEffect(() => {
    // While it saves, nothing in the window takes the focus.
    if (isSaving || refusedSaves === shownRefusal.current) return;
    shownRefusal.current = refusedSaves;
    const marked = dialogRef.current?.querySelector<HTMLElement>('[aria-invalid="true"], [data-line-reason]');
    marked?.focus();
    marked?.scrollIntoView({ block: "nearest" });
  }, [isSaving, refusedSaves]);

  function close() {
    isClosing.current = true;
    closeDialog(dialogRef.current);
    onClose();
  }

  function requestClose() {
    if (isSaving) return;
    if (changeCount > 0) setIsAsking(true);
    else close();
  }

  return (
    <>
      <DialogShell
        ref={dialogRef}
        closeLabel={closeLabel}
        heightClassName={heightClassName}
        title={title}
        titleExtra={state}
        titleId={titleId}
        widthClassName={widthClassName}
        onCancel={(event) => {
          event.preventDefault();
          requestClose();
        }}
        onClose={() => {
          if (isClosing.current) return;
          // A browser closes a dialog on a second Escape without asking the page.
          if (changeCount > 0 || isSaving) {
            openDialog(dialogRef.current);
            requestClose();
          } else {
            close();
          }
        }}
        onCloseClick={(event: MouseEvent) => {
          event.preventDefault();
          requestClose();
        }}
      >
        {isReady ? (
          <div className="flex min-h-0 flex-1 flex-col" inert={isSaving}>
            <div className="max-h-[45vh] shrink-0 overflow-auto border-b border-[var(--color-border)] px-5 py-4">{fields}</div>
            <div className="min-h-0 flex-1 overflow-auto">{children}</div>
          </div>
        ) : (
          <div className="flex min-h-0 flex-1 items-center justify-center p-5 text-sm text-[var(--color-text-muted)]">
            {placeholder}
          </div>
        )}
        <DialogFooter className="flex-wrap items-center justify-between gap-x-6 gap-y-2">
          <div className="min-w-0 text-sm text-[var(--color-text-secondary)]">{isReady ? figures : null}</div>
          <div className="ml-auto flex flex-wrap items-center justify-end gap-3">
            {error ? (
              <p className="max-w-xl text-sm font-medium text-[var(--color-error)]" role="alert">
                {error}
              </p>
            ) : null}
            {changeCount > 0 ? (
              <span className="text-sm text-[var(--color-text-muted)]">
                {changeCount === 1 ? copy.oneUnsaved : copy.manyUnsaved.replace("{count}", String(changeCount))}
              </span>
            ) : null}
            <DialogSecondaryButton disabled={isSaving} onClick={requestClose}>
              {copy.cancel}
            </DialogSecondaryButton>
            <DialogPrimaryButton disabled={!isReady || !canSave || isSaving} type="button" onClick={onSave}>
              {isSaving ? copy.saving : saveLabel}
            </DialogPrimaryButton>
          </div>
        </DialogFooter>
      </DialogShell>

      <DeleteConfirmationDialog
        body={copy.discardBody}
        cancelLabel={copy.keepEditing}
        closeLabel={closeLabel}
        confirmLabel={copy.discard}
        deleteLabel={copy.discard}
        isPending={false}
        itemName={changeCount === 1 ? copy.oneChange : copy.manyChanges.replace("{count}", String(changeCount))}
        open={isAsking}
        onCancel={() => setIsAsking(false)}
        onConfirm={close}
      />
    </>
  );
}

const fieldClassName =
  "min-h-10 w-full rounded-md border border-[var(--color-border-strong)] bg-[var(--color-bg-elevated)] px-3 py-1.5 text-sm text-[var(--color-text-primary)] outline-none transition hover:border-[var(--color-border-hover)] focus:border-[var(--color-border-hover)] focus:ring-2 focus:ring-[var(--color-ring)] disabled:cursor-not-allowed disabled:border-[var(--color-border)] disabled:bg-[var(--color-bg-subtle)] disabled:text-[var(--color-text-muted)]";

/** One text field of the record itself, with its name and why it was refused over it. */
export function RecordTextField({
  id,
  label,
  error,
  value,
  onValueChange,
  ...input
}: {
  id: string;
  label: string;
  error?: string;
  value: string;
  onValueChange: (value: string) => void;
} & Pick<InputHTMLAttributes<HTMLInputElement>, "disabled" | "inputMode" | "maxLength" | "placeholder" | "type">) {
  return (
    <div className="grid grid-cols-1 content-start gap-2">
      <LabelWithError error={error} htmlFor={id}>
        {label}
      </LabelWithError>
      <input
        {...input}
        aria-invalid={error ? true : undefined}
        autoComplete="off"
        className={getFieldInputClassName(fieldClassName, Boolean(error))}
        id={id}
        value={value}
        onChange={(event) => onValueChange(event.target.value)}
      />
    </div>
  );
}

/** One field of the record that is chosen from a short list. */
export function RecordSelectField({
  id,
  label,
  error,
  options,
  value,
  onValueChange
}: {
  id: string;
  label: string;
  error?: string;
  options: Array<{ value: string; label: string }>;
  value: string;
  onValueChange: (value: string) => void;
}) {
  return (
    <div className="grid grid-cols-1 content-start gap-2">
      <LabelWithError error={error} htmlFor={id}>
        {label}
      </LabelWithError>
      <select
        aria-invalid={error ? true : undefined}
        className={getFieldInputClassName(fieldClassName, Boolean(error))}
        id={id}
        value={value}
        onChange={(event) => onValueChange(event.target.value)}
      >
        {options.map((option) => (
          <option key={option.value} value={option.value}>
            {option.label}
          </option>
        ))}
      </select>
    </div>
  );
}

/**
 * The record's long text. It takes the height that its place in the grid gives it; beside fields of one line it
 * `startsAsOneLine`, as high as they are, and grows with what is typed.
 */
export function RecordNotesField({
  id,
  label,
  error,
  placeholder,
  startsAsOneLine = false,
  value,
  onValueChange
}: {
  id: string;
  label: string;
  error?: string;
  placeholder?: string;
  startsAsOneLine?: boolean;
  value: string;
  onValueChange: (value: string) => void;
}) {
  return (
    <div className="flex h-full flex-col gap-2">
      <LabelWithError error={error} htmlFor={id}>
        {label}
      </LabelWithError>
      <textarea
        aria-invalid={error ? true : undefined}
        className={getFieldInputClassName(
          `${fieldClassName} resize-none ${startsAsOneLine ? "field-sizing-content py-[0.5625rem]" : "min-h-16 flex-1"}`,
          Boolean(error)
        )}
        id={id}
        placeholder={placeholder}
        rows={startsAsOneLine ? 1 : undefined}
        value={value}
        onChange={(event) => onValueChange(event.target.value)}
      />
    </div>
  );
}

/** A fact of the record that cannot change here, in line with the fields. */
export function RecordFixedField({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="grid grid-cols-1 content-start gap-2">
      <LabelWithError>{label}</LabelWithError>
      <div className="flex min-h-10 items-center rounded-md border border-[var(--color-border)] bg-[var(--color-bg-subtle)] px-3 py-1 text-sm text-[var(--color-text-muted)]">
        {children}
      </div>
    </div>
  );
}
