"use client";

import type { PointerEvent as ReactPointerEvent, ReactNode } from "react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";

import {
  getDetailPanelHeight,
  isFieldBeingEdited,
  isPanelCloseKey,
  parseStoredPanelHeight
} from "@/app/detail-panel-layout";
import { Tooltip } from "@/app/floating";

// The details panel of a list lies under it, full width (#800). Everything about its place is here:
// the height and its limits, the full size and the keys. A page gives the record and what is in it.

const copy = {
  resize: "Resize details panel",
  fullSize: "Fill the list's place",
  restoreSize: "Show the list again"
};

const headerButtonClassName =
  "inline-flex min-h-8 min-w-8 items-center justify-center rounded-md border border-[var(--color-border-strong)] bg-[var(--color-bg-elevated)] px-2 py-1 text-sm font-medium text-[var(--color-text-secondary)] transition hover:border-[var(--color-border-hover)] hover:bg-[var(--color-bg-subtle)] focus:outline-none focus:ring-2 focus:ring-[var(--color-ring-strong)] focus:ring-offset-2";

/**
 * The page area that a list and its details panel share. Its children are one `ListSection`, the
 * `DetailPanel` while a record is open, and the page's dialogs.
 *
 * Under a panel in full size the list is hidden, not removed, so it keeps its scroll position.
 */
export function ListWithDetails({ children }: { children: ReactNode }) {
  return (
    <div className="relative flex min-h-0 flex-1 flex-col gap-3 has-[>[data-full-size]]:[&>section]:invisible">
      {children}
    </div>
  );
}

/**
 * The box of the list itself: the toolbar, then the rows. The box does not cut off what hangs out of
 * it, because a toolbar menu may be higher than a list with a panel under it. `ListTable` and the
 * toolbar round their own corners.
 */
export function ListSection({ children, labelledBy }: { children: ReactNode; labelledBy?: string }) {
  return (
    <section
      aria-labelledby={labelledBy}
      className="flex min-h-0 flex-1 flex-col rounded-lg border border-[var(--color-border)] bg-[var(--color-bg-elevated)] shadow-sm"
    >
      {children}
    </section>
  );
}

/** Sections of the panel side by side where they fit, so that short ones do not take a line each. */
export function DetailColumns({ children }: { children: ReactNode }) {
  return (
    <div className="grid grid-cols-[repeat(auto-fit,minmax(min(24rem,100%),1fr))] items-start gap-4">{children}</div>
  );
}

type DetailPanelProps = {
  /** Where this browser keeps the height somebody dragged, one key for each list. */
  storageKey: string;
  title: ReactNode;
  subtitle?: ReactNode;
  closeLabel: string;
  onClose: () => void;
  children: ReactNode;
};

export function DetailPanel({
  storageKey,
  title,
  subtitle,
  closeLabel,
  onClose,
  children
}: DetailPanelProps) {
  const panelRef = useRef<HTMLElement>(null);
  const dragStartRef = useRef<{ pointerY: number; height: number } | null>(null);
  // The height the list and the panel share, null until it is measured.
  const [available, setAvailable] = useState<number | null>(null);
  const [wantedHeight, setWantedHeight] = useState<number | null>(null);
  const [isFullSize, setIsFullSize] = useState(false);

  const height = available === null ? null : getDetailPanelHeight(available, wantedHeight);

  useLayoutEffect(() => {
    const container = panelRef.current?.parentElement;
    if (!container) return undefined;

    const observer = new ResizeObserver(() => setAvailable(container.clientHeight));
    observer.observe(container);
    // Before the first paint, so the panel does not jump to its height.
    setAvailable(container.clientHeight);
    setWantedHeight(parseStoredPanelHeight(window.localStorage.getItem(storageKey)));

    return () => observer.disconnect();
  }, [storageKey]);

  useEffect(() => {
    function handleKeyDown(event: KeyboardEvent) {
      if (
        isPanelCloseKey({
          key: event.key,
          defaultPrevented: event.defaultPrevented,
          isComposing: event.isComposing,
          isLayerOpen: document.querySelector("dialog[open], [popover='auto']:popover-open") !== null,
          isFieldBeingEdited: isFieldBeingEdited(event.target instanceof HTMLElement ? event.target : null)
        })
      ) {
        onClose();
      }
    }

    // On the window, after every menu and dropdown on the page had the key.
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [onClose]);

  function getDraggedHeight(event: ReactPointerEvent) {
    const start = dragStartRef.current;
    if (!start || available === null) return null;
    return getDetailPanelHeight(available, start.height + start.pointerY - event.clientY);
  }

  function handleDragStart(event: ReactPointerEvent<HTMLDivElement>) {
    if (event.button !== 0 || height === null) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    dragStartRef.current = { pointerY: event.clientY, height };
  }

  function handleDrag(event: ReactPointerEvent) {
    const nextHeight = getDraggedHeight(event);
    if (nextHeight !== null) setWantedHeight(nextHeight);
  }

  function handleDragEnd(event: ReactPointerEvent) {
    const nextHeight = getDraggedHeight(event);
    const moved = dragStartRef.current !== null && dragStartRef.current.pointerY !== event.clientY;
    dragStartRef.current = null;
    // Only a drag is remembered: a height cut to a low window comes back with the window.
    if (nextHeight !== null && moved) {
      setWantedHeight(nextHeight);
      window.localStorage.setItem(storageKey, String(nextHeight));
    }
  }

  const sizeLabel = isFullSize ? copy.restoreSize : copy.fullSize;

  return (
    <aside
      ref={panelRef}
      className={`flex flex-col ${isFullSize ? "absolute inset-0" : "relative shrink-0"} ${
        height === null ? "invisible" : ""
      }`}
      data-full-size={isFullSize ? "" : undefined}
      style={isFullSize ? undefined : { height: height ?? "45%" }}
    >
      {isFullSize ? null : (
        <div
          aria-label={copy.resize}
          aria-orientation="horizontal"
          className="absolute inset-x-0 -top-3 z-10 flex h-4 cursor-row-resize touch-none select-none items-center justify-center"
          role="separator"
          onPointerCancel={() => {
            dragStartRef.current = null;
          }}
          onPointerDown={handleDragStart}
          onPointerMove={handleDrag}
          onPointerUp={handleDragEnd}
        >
          <div className="h-1 w-16 rounded-full bg-[var(--color-border-strong)]" />
        </div>
      )}
      <div className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-lg border border-[var(--color-border)] bg-[var(--color-bg-elevated)] shadow-sm">
        <div className="flex shrink-0 items-center gap-2 border-b border-[var(--color-border)] px-4 py-2">
          <div className="flex min-w-0 flex-1 items-baseline gap-3">
            <div className="min-w-0 max-w-[60%] shrink-0 break-words text-sm font-semibold text-[var(--color-text-primary)]">{title}</div>
            {subtitle ? (
              <div className="min-w-0 break-words text-sm text-[var(--color-text-secondary)]">{subtitle}</div>
            ) : null}
          </div>
          <Tooltip label={sizeLabel}>
            <button
              aria-label={sizeLabel}
              className={headerButtonClassName}
              type="button"
              onClick={() => setIsFullSize((current) => !current)}
            >
              <svg aria-hidden="true" className="h-4 w-4" fill="none" viewBox="0 0 20 20">
                <path
                  d={
                    isFullSize
                      ? "M8.5 3.5v5h-5M8.5 8.5l-5-5M11.5 16.5v-5h5M11.5 11.5l5 5"
                      : "M11.5 3.5h5v5M16.5 3.5l-5.5 5.5M8.5 16.5h-5v-5M3.5 16.5 9 11"
                  }
                  stroke="currentColor"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  strokeWidth="1.5"
                />
              </svg>
            </button>
          </Tooltip>
          <Tooltip label={closeLabel}>
            <button aria-label={closeLabel} className={headerButtonClassName} type="button" onClick={onClose}>
              ×
            </button>
          </Tooltip>
        </div>
        <div className="grid min-h-0 grid-cols-[minmax(0,1fr)] gap-4 overflow-y-auto px-4 py-4">{children}</div>
      </div>
    </aside>
  );
}
