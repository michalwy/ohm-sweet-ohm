"use client";

import { useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent, type Ref } from "react";

import { FloatingLayer, Tooltip } from "@/app/floating";
import { nextMenuIndex } from "@/app/row-actions-menu-keys";

// The "⋯" menu at the end of a list row (#777) and of a details panel's buttons (#801): the operations
// a person rarely needs and should not hit by accident, such as archive and delete. A closed menu is one
// button; its entries are rendered only while it is open, in the browser's top layer, so a scrolling
// table does not cut them off.

const copy = {
  moreActions: "More actions"
};

const iconPaths = {
  archive: "M3.5 4.5h13v3h-13v-3Zm1 3v8h11v-8M8 10.5h4",
  unarchive: "M3.5 4.5h13v3h-13v-3Zm1 3v8h11v-8M10 14.5v-4.5m-2 2 2-2 2 2",
  delete:
    "M5.5 6h9m-7.5 0V4.75A1.75 1.75 0 0 1 8.75 3h2.5A1.75 1.75 0 0 1 13 4.75V6m-6.5 0 .6 9.1A1.75 1.75 0 0 0 8.84 16.75h2.32a1.75 1.75 0 0 0 1.74-1.65L13.5 6M8.75 8.5v5m2.5-5v5"
};

export type RowAction = {
  /** Left out where the words say enough; the words of all entries stay in one line. */
  icon?: keyof typeof iconPaths;
  label: string;
  /** Shown as dangerous. */
  destructive?: boolean;
  disabled?: boolean;
  onSelect: () => void;
};

const triggerSizeClassNames = {
  /** Beside the buttons of a table row. */
  sm: "min-h-8 px-2.5 py-1",
  /** Beside the buttons of a tree row. */
  md: "min-h-9 px-3 py-1.5"
};

/** The entries of an open menu. A disabled one can be reached, so a screen reader can tell of it. */
export function RowActionsMenuList({
  actions,
  id,
  menuRef,
  onKeyDown,
  onSelect
}: {
  actions: RowAction[];
  id: string;
  menuRef?: Ref<HTMLDivElement>;
  onKeyDown?: (event: KeyboardEvent<HTMLDivElement>) => void;
  onSelect: (action: RowAction) => void;
}) {
  const hasIcons = actions.some((action) => action.icon);

  return (
    <div ref={menuRef} aria-label={copy.moreActions} id={id} role="menu" onKeyDown={onKeyDown}>
      {actions.map((action) => (
        <button
          key={action.label}
          aria-disabled={action.disabled ? true : undefined}
          className={`flex min-h-9 w-full items-center gap-2 whitespace-nowrap rounded px-3 py-1.5 text-left text-sm font-medium focus:outline-none focus-visible:ring-2 focus-visible:ring-inset ${
            action.disabled
              ? "cursor-not-allowed text-[var(--color-text-placeholder)] focus-visible:ring-[var(--color-ring-strong)]"
              : action.destructive
                ? "text-[var(--color-error)] hover:bg-[var(--color-error-soft)] focus-visible:bg-[var(--color-error-soft)] focus-visible:ring-[var(--color-error-border)]"
                : "text-[var(--color-text-secondary)] hover:bg-[var(--color-bg-subtle)] focus-visible:bg-[var(--color-bg-subtle)] focus-visible:ring-[var(--color-ring-strong)]"
          }`}
          role="menuitem"
          tabIndex={-1}
          type="button"
          onClick={() => {
            if (!action.disabled) onSelect(action);
          }}
        >
          {hasIcons ? (
            <svg
              aria-hidden="true"
              className="h-4 w-4 shrink-0"
              fill="none"
              viewBox="0 0 20 20"
              xmlns="http://www.w3.org/2000/svg"
            >
              {action.icon ? (
                <path
                  d={iconPaths[action.icon]}
                  stroke="currentColor"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  strokeWidth="1.5"
                />
              ) : null}
            </svg>
          ) : null}
          {action.label}
        </button>
      ))}
    </div>
  );
}

/**
 * The "⋯" button and its menu. Arrow keys, Home and End move through it, Enter or Space chooses,
 * Escape and Tab close it; a click elsewhere, a scroll or a resize closes it too. When no action is
 * available the button itself is disabled.
 */
export function RowActionsMenu({
  actions,
  size = "sm"
}: {
  actions: RowAction[];
  size?: keyof typeof triggerSizeClassNames;
}) {
  const menuId = useId();
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const openAtRef = useRef<"first" | "last">("first");
  const [open, setOpen] = useState(false);

  function getItems() {
    return Array.from(menuRef.current?.querySelectorAll<HTMLElement>('[role="menuitem"]') ?? []);
  }

  function openAt(place: "first" | "last") {
    openAtRef.current = place;
    setOpen(true);
  }

  function closeToTrigger() {
    triggerRef.current?.focus({ preventScroll: true });
    setOpen(false);
  }

  // The layer below has already been placed and made visible: its layout effect runs first.
  useLayoutEffect(() => {
    if (!open) return;
    const items = getItems();
    items[openAtRef.current === "last" ? items.length - 1 : 0]?.focus({ preventScroll: true });
  }, [open]);

  useEffect(() => {
    if (!open) return;
    function handlePointerDown(event: PointerEvent) {
      const target = event.target;
      // A click on the button closes the menu by itself.
      if (target instanceof Node && (menuRef.current?.contains(target) || triggerRef.current?.contains(target))) return;
      setOpen(false);
    }
    // After a scroll the menu would no longer sit next to its button.
    function handleMove() {
      if (menuRef.current?.contains(document.activeElement)) triggerRef.current?.focus({ preventScroll: true });
      setOpen(false);
    }
    window.addEventListener("pointerdown", handlePointerDown, true);
    window.addEventListener("scroll", handleMove, true);
    window.addEventListener("resize", handleMove);
    return () => {
      window.removeEventListener("pointerdown", handlePointerDown, true);
      window.removeEventListener("scroll", handleMove, true);
      window.removeEventListener("resize", handleMove);
    };
  }, [open]);

  // Key presses stop here in both handlers: the row would take Enter, Space and the arrows as its own.
  function handleTriggerKeyDown(event: KeyboardEvent<HTMLButtonElement>) {
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      event.stopPropagation();
      openAt(event.key === "ArrowDown" ? "first" : "last");
    } else if (event.key === "Enter" || event.key === " ") {
      event.stopPropagation();
    }
  }

  function handleMenuKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    event.stopPropagation();

    if (event.key === "Escape") {
      event.preventDefault();
      closeToTrigger();
      return;
    }
    if (event.key === "Tab") {
      // From the button the browser itself goes on to the next or previous control.
      closeToTrigger();
      return;
    }

    const items = getItems();
    const current = items.findIndex((item) => item === document.activeElement);
    const next = nextMenuIndex(event.key, current, items.length);
    if (next !== null) {
      event.preventDefault();
      items[next]?.focus({ preventScroll: true });
    }
  }

  return (
    <>
      <Tooltip disabled={open} label={copy.moreActions}>
        <button
          ref={triggerRef}
          aria-controls={open ? menuId : undefined}
          aria-expanded={open}
          aria-haspopup="menu"
          aria-label={copy.moreActions}
          className={`${triggerSizeClassNames[size]} rounded-md border border-[var(--color-border-strong)] bg-[var(--color-bg-elevated)] text-sm font-medium text-[var(--color-text-secondary)] transition hover:border-[var(--color-border-hover)] hover:bg-[var(--color-bg-subtle)] focus:outline-none focus:ring-2 focus:ring-[var(--color-ring-strong)] focus:ring-offset-2 disabled:cursor-not-allowed disabled:bg-[var(--color-bg-subtle)] disabled:text-[var(--color-text-placeholder)]`}
          disabled={actions.every((action) => action.disabled)}
          type="button"
          onClick={(event) => {
            event.stopPropagation();
            if (open) closeToTrigger();
            else openAt("first");
          }}
          onKeyDown={handleTriggerKeyDown}
        >
          <svg
            aria-hidden="true"
            className="h-4 w-4"
            fill="currentColor"
            viewBox="0 0 20 20"
            xmlns="http://www.w3.org/2000/svg"
          >
            <circle cx="4.5" cy="10" r="1.5" />
            <circle cx="10" cy="10" r="1.5" />
            <circle cx="15.5" cy="10" r="1.5" />
          </svg>
        </button>
      </Tooltip>
      <FloatingLayer
        anchorRef={triggerRef}
        className="min-w-40 rounded-md border border-[var(--color-border)] bg-[var(--color-bg-elevated)] p-1 text-[var(--color-text-primary)] shadow-lg"
        open={open}
        role="presentation"
        side="bottom"
      >
        <RowActionsMenuList
          actions={actions}
          id={menuId}
          menuRef={menuRef}
          onKeyDown={handleMenuKeyDown}
          onSelect={(action) => {
            // The focus goes back first, so a dialog the action opens returns it to the button.
            closeToTrigger();
            action.onSelect();
          }}
        />
      </FloatingLayer>
    </>
  );
}
