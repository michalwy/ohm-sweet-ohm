"use client";

import {
  createContext,
  forwardRef,
  useCallback,
  useContext,
  type ButtonHTMLAttributes,
  type CSSProperties,
  type MouseEvent,
  type MutableRefObject,
  type ReactNode,
  type SyntheticEvent,
  useEffect,
  useRef
} from "react";

type DialogContextValue = {
  close?: () => void;
};

const DialogContext = createContext<DialogContextValue>({});

type DialogShellProps = {
  children: ReactNode;
  closeLabel: string;
  description?: string;
  title: string;
  titleId: string;
  /** Beside the title: the record's state. */
  titleExtra?: ReactNode;
  widthClassName?: string;
  /** Forces the dialog inner container to a fixed height. Use to prevent height-jumping when list content changes. Omit for dialogs that should size to their content. */
  heightClassName?: string;
  onClose?: () => void;
  onCancel?: (event: SyntheticEvent<HTMLDialogElement, Event>) => void;
  onCloseClick?: (event: MouseEvent<HTMLButtonElement>) => void;
};

type DialogSectionProps = {
  children: ReactNode;
  className?: string;
  style?: CSSProperties;
};

type DialogActionsProps = {
  cancelLabel?: string;
  onCancel?: () => void;
  actionLabel: string;
  onAction?: () => void;
  variant?: "primary" | "destructive";
  disabled?: boolean;
  error?: ReactNode;
  errorAlign?: "center" | "start" | "end";
};

type FieldErrorProps = {
  children?: ReactNode;
  id?: string;
};

type LabelWithErrorProps = {
  error?: ReactNode;
  htmlFor?: string;
  children: ReactNode;
};

type DeleteConfirmationDialogProps = {
  body: string;
  cancelLabel: string;
  confirmLabel: string;
  closeLabel: string;
  deleteLabel: string;
  isPending: boolean;
  itemName: string;
  open: boolean;
  onCancel: () => void;
  onConfirm: () => void;
};

export const DialogShell = forwardRef<HTMLDialogElement, DialogShellProps>(
  function DialogShell(
    {
      children,
      closeLabel,
      description,
      title,
      titleId,
      titleExtra,
      widthClassName = "w-[min(48rem,calc(100vw-3rem))]",
      heightClassName,
      onClose,
      onCancel,
      onCloseClick
    },
    externalRef
  ) {
    const internalRef = useRef<HTMLDialogElement>(null);
    const setRef = useCallback((el: HTMLDialogElement | null) => {
      internalRef.current = el;
      if (typeof externalRef === "function") externalRef(el);
      else if (externalRef) (externalRef as MutableRefObject<HTMLDialogElement | null>).current = el;
    }, [externalRef]);

    return (
      <DialogContext.Provider value={{ close: () => closeDialog(internalRef.current) }}>
        <dialog
          ref={setRef}
          aria-labelledby={titleId}
          className={`fixed inset-0 m-auto max-h-[calc(100vh-2rem)] ${widthClassName} overflow-hidden rounded-lg border border-[var(--color-border)] bg-[var(--color-bg-elevated)] p-0 text-[var(--color-text-primary)] shadow-2xl backdrop:bg-slate-950/40`}
          onClose={onClose}
          onCancel={onCancel}
        >
          <div className={`flex max-h-[calc(100vh-2rem)] min-h-0 flex-col${heightClassName ? ` ${heightClassName}` : ""}`}>
            <div className="flex items-start justify-between gap-4 border-b border-[var(--color-border)] px-5 py-4">
              <div>
                <div className="flex flex-wrap items-center gap-3">
                  <h2 id={titleId} className="text-lg font-semibold text-[var(--color-text-primary)]">
                    {title}
                  </h2>
                  {titleExtra}
                </div>
                {description ? (
                  <p className="mt-1 text-sm leading-6 text-[var(--color-text-muted)]">
                    {description}
                  </p>
                ) : null}
              </div>
              <form method="dialog">
                <button
                  aria-label={closeLabel}
                  className={dialogIconButtonClassName}
                  type="submit"
                  onClick={onCloseClick}
                >
                  <CloseIcon />
                </button>
              </form>
            </div>
            {children}
          </div>
        </dialog>
      </DialogContext.Provider>
    );
  }
);

/**
 * The `onSubmit` of a form in a window: hands over what is in its fields and leaves them alone. Never a
 * form's `action`: React empties the form after it, also when the save was refused (#791).
 */
export function submitForm(save: (formData: FormData) => void) {
  return (event: SyntheticEvent<HTMLFormElement>) => {
    event.preventDefault();
    save(new FormData(event.currentTarget));
  };
}

/**
 * The fields of a small dialog, related ones side by side (#853): up to three in a row, a wide one over two
 * (`sm:col-span-2`), and one under another in a narrow window. Their controls stay in line where a label
 * takes two lines, as with a reason of a refusal.
 */
export const dialogFieldGridClassName = "grid grid-cols-1 items-end gap-4 sm:grid-cols-3";

/**
 * The size of a large dialog, one that holds tables: a record with its lines, the shortage analysis (#863). As
 * wide as the screen allows, and never higher than three fifths of that, so it is not square on a high screen
 * (#846). A narrow window gives it all its height, because three fifths would leave no lines.
 */
export const largeDialogWidthClassName = "w-[min(140rem,calc(100vw-3rem))]";
export const largeDialogHeightClassName =
  "h-[calc(100vh-2rem)] lg:h-[min(calc(100vh-2rem),max(44rem,calc(min(140rem,100vw-3rem)*0.6)))]";

export function DialogBody({
  children,
  className = "",
  style
}: DialogSectionProps) {
  return (
    <div
      className={`min-h-0 overflow-auto px-5 py-4 ${className}`}
      style={style}
    >
      {children}
    </div>
  );
}

export function DialogFooter({
  children,
  className = "items-center justify-end gap-3"
}: DialogSectionProps) {
  return (
    <div
      className={`flex shrink-0 border-t border-[var(--color-border)] px-5 py-4 ${className}`}
    >
      {children}
    </div>
  );
}

export function DialogSecondaryButton({
  children,
  type = "button",
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement>) {
  return (
    <button
      type={type}
      className="min-h-9 rounded-md border border-[var(--color-border-strong)] bg-[var(--color-bg-elevated)] px-3 py-1.5 text-sm font-medium text-[var(--color-text-secondary)] transition hover:border-[var(--color-border-hover)] hover:bg-[var(--color-bg-hover)] focus:outline-none focus:ring-2 focus:ring-[var(--color-ring-strong)] focus:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-60"
      {...props}
    >
      {children}
    </button>
  );
}

export function DialogPrimaryButton({
  children,
  type = "submit",
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement>) {
  return (
    <button
      type={type}
      className="min-h-9 rounded-md bg-[var(--color-accent)] px-4 py-1.5 text-sm font-semibold text-white transition hover:brightness-95 disabled:cursor-not-allowed disabled:opacity-60"
      {...props}
    >
      {children}
    </button>
  );
}

export function DialogDestructiveButton({
  children,
  type = "button",
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement>) {
  return (
    <button
      type={type}
      className="min-h-9 rounded-md border border-[var(--color-error-border)] bg-[var(--color-bg-elevated)] px-3 py-1.5 text-sm font-medium text-[var(--color-error)] transition hover:bg-[var(--color-error-soft)] focus:outline-none focus:ring-2 focus:ring-[var(--color-error-border)] focus:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-60"
      {...props}
    >
      {children}
    </button>
  );
}

export function DialogActions({
  cancelLabel = "Cancel",
  onCancel: onCancelProp,
  actionLabel,
  onAction,
  variant = "primary",
  disabled,
  error,
  errorAlign = "center"
}: DialogActionsProps) {
  const ctx = useContext(DialogContext);
  const handleCancel = () => {
    onCancelProp?.();
    ctx.close?.();
  };
  const ActionButton = variant === "destructive" ? DialogDestructiveButton : DialogPrimaryButton;
  return (
    <DialogFooter>
      <DialogSecondaryButton onClick={handleCancel}>
        {cancelLabel}
      </DialogSecondaryButton>
      <div className="relative">
        <ErrorBubble align={errorAlign}>{error}</ErrorBubble>
        <ActionButton
          disabled={disabled}
          type={onAction ? "button" : "submit"}
          onClick={onAction}
        >
          {actionLabel}
        </ActionButton>
      </div>
    </DialogFooter>
  );
}

export function FieldError({ children, id }: FieldErrorProps) {
  if (!children) {
    return null;
  }

  return (
    <p
      id={id}
      className="text-xs font-medium leading-5 text-[var(--color-error)]"
    >
      {children}
    </p>
  );
}

export function LabelWithError({ error, htmlFor, children }: LabelWithErrorProps) {
  return (
    <div className="flex min-h-5 items-start justify-between gap-2 text-sm font-medium text-[var(--color-text-secondary)]">
      {htmlFor ? <label htmlFor={htmlFor}>{children}</label> : <span>{children}</span>}
      {error ? (
        <span className="text-xs font-medium leading-5 text-[var(--color-error)]">
          {error}
        </span>
      ) : null}
    </div>
  );
}

export function ErrorBubble({
  align = "center",
  children
}: {
  align?: "center" | "start" | "end";
  children?: ReactNode;
}) {
  if (!children) {
    return null;
  }

  const alignmentClassName =
    align === "start"
      ? "left-0"
      : align === "end"
        ? "right-0"
        : "left-1/2 -translate-x-1/2";

  return (
    <div
      className={`pointer-events-none absolute bottom-full z-20 mb-2 w-max max-w-64 rounded-md border border-[var(--color-error-border)] bg-[var(--color-bg-elevated)] px-2 py-1 text-xs font-medium text-[var(--color-error)] shadow-md ${alignmentClassName}`}
    >
      {children}
    </div>
  );
}

export function getFieldInputClassName(className: string, hasError: boolean) {
  return hasError
    ? `${className} !border-[var(--color-error)] !bg-[var(--color-error-soft)]/30 hover:!border-[var(--color-error)] focus:!border-[var(--color-error)] focus:!ring-[var(--color-error-soft)]`
    : className;
}

export function DeleteConfirmationDialog({
  body,
  cancelLabel,
  confirmLabel,
  closeLabel,
  deleteLabel,
  isPending,
  itemName,
  open,
  onCancel,
  onConfirm
}: DeleteConfirmationDialogProps) {
  const dialogRef = useRef<HTMLDialogElement>(null);

  function closeConfirmationDialog() {
    const dialog = dialogRef.current;

    if (dialog?.open) {
      dialog.close();
    }

    onCancel();
  }

  useEffect(() => {
    const dialog = dialogRef.current;

    if (!dialog) {
      return;
    }

    if (open && !dialog.open) {
      openDialog(dialog);
      return;
    }

    if (!open && dialog.open) {
      dialog.close();
    }
  }, [open]);

  return (
    <DialogShell
      ref={dialogRef}
      closeLabel={closeLabel}
      title={`${deleteLabel} ${itemName}?`}
      titleId="delete-confirmation-dialog-title"
      widthClassName="w-[min(32rem,calc(100vw-3rem))]"
      onClose={onCancel}
      onCloseClick={closeConfirmationDialog}
    >
      <DialogBody>
        <p className="text-sm leading-6 text-[var(--color-text-secondary)]">{body}</p>
      </DialogBody>
      <DialogFooter>
        <DialogSecondaryButton
          data-dialog-initial-focus
          disabled={isPending}
          onClick={closeConfirmationDialog}
        >
          {cancelLabel}
        </DialogSecondaryButton>
        <DialogDestructiveButton
          disabled={isPending}
          onClick={() => {
            const dialog = dialogRef.current;

            if (dialog?.open) {
              dialog.close();
            }

            onConfirm();
          }}
        >
          {confirmLabel}
        </DialogDestructiveButton>
      </DialogFooter>
    </DialogShell>
  );
}

export function observeDialogContentHeight(
  element: HTMLElement | null,
  onHeightChange: (height: number) => void
) {
  if (!element) {
    return undefined;
  }

  function updateHeight() {
    onHeightChange(Math.ceil(element?.scrollHeight ?? 0));
  }

  updateHeight();

  const resizeObserver = new ResizeObserver(updateHeight);

  resizeObserver.observe(element);

  return () => resizeObserver.disconnect();
}

export function getDialogBodyHeightStyle(
  contentHeight: number | null
): CSSProperties | undefined {
  return contentHeight
    ? { height: `${contentHeight + dialogBodyVerticalPadding}px` }
    : undefined;
}

export function openDialog(dialog: HTMLDialogElement | null) {
  if (!dialog || dialog.open) {
    return;
  }

  try {
    dialog.showModal();
  } catch {
    dialog.setAttribute("open", "");
  }

  window.requestAnimationFrame(() => focusFirstDialogField(dialog));
}

export function closeDialog(dialog: HTMLDialogElement | null) {
  if (!dialog?.open) {
    return;
  }

  dialog.close();
}

export function focusFirstDialogField(dialog: HTMLDialogElement) {
  const firstField = dialog.querySelector<HTMLElement>(
    [
      "input:not([type='hidden']):not(:disabled)",
      "select:not(:disabled)",
      "textarea:not(:disabled)",
      // A select of our own is a button.
      "button[data-dialog-field]:not(:disabled)"
    ].join(",")
  );

  const fallbackControl = dialog.querySelector<HTMLElement>(
    "[data-dialog-initial-focus]"
  );

  (firstField ?? fallbackControl)?.focus();
}

function CloseIcon() {
  return (
    <svg
      aria-hidden="true"
      className="h-4 w-4"
      fill="none"
      viewBox="0 0 16 16"
    >
      <path
        d="M4 4l8 8M12 4l-8 8"
        stroke="currentColor"
        strokeLinecap="round"
        strokeWidth="1.75"
      />
    </svg>
  );
}

const dialogIconButtonClassName =
  "grid h-8 w-8 place-items-center rounded-md border border-transparent text-[var(--color-text-muted)] transition hover:border-[var(--color-border)] hover:bg-[var(--color-bg-hover)] hover:text-[var(--color-text-primary)] focus:outline-none focus:ring-2 focus:ring-[var(--color-ring-strong)] focus:ring-offset-2";
const dialogBodyVerticalPadding = 32;
