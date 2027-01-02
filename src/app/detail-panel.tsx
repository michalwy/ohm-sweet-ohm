"use client";

import type {
  DragEvent as ReactDragEvent,
  KeyboardEvent as ReactKeyboardEvent,
  PointerEvent as ReactPointerEvent,
  ReactNode
} from "react";
import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";

import {
  detailPanelStorageKey,
  getActiveTab,
  getDetailPanelHeight,
  isFieldBeingEdited,
  isPanelCloseKey,
  nextTabIndex,
  parseStoredPanelHeight
} from "@/app/detail-panel-layout";
import { Tooltip } from "@/app/floating";
import { RowActionsMenu, type RowAction } from "@/app/row-actions-menu";

// The details panel of a list lies under it, full width (#800), with one header for all of them (#801).
// Everything about its place is here: the height and its limits, the full size, the tabs and the keys.
// A page gives the record, what can be done with it and what is in it.

const copy = {
  resize: "Resize details panel",
  fullSize: "Fill the list's place",
  restoreSize: "Show the list again"
};

const buttonClassName =
  "inline-flex min-h-8 min-w-8 items-center justify-center whitespace-nowrap rounded-md border py-1 text-sm transition focus:outline-none focus:ring-2 focus:ring-[var(--color-ring-strong)] focus:ring-offset-2 disabled:cursor-not-allowed";
const plainButtonClassName = `${buttonClassName} border-[var(--color-border-strong)] bg-[var(--color-bg-elevated)] font-medium text-[var(--color-text-secondary)] hover:border-[var(--color-border-hover)] hover:bg-[var(--color-bg-hover)] disabled:bg-[var(--color-bg-subtle)] disabled:text-[var(--color-text-placeholder)]`;
const mainButtonClassName = `${buttonClassName} border-transparent bg-[var(--color-accent)] font-semibold text-white hover:brightness-95 disabled:opacity-60`;

// `content-start`: in a panel higher than its content the free height stays under it. A grid left to itself
// shares that height out among its rows, which put a gap between a tab's line of text and its list (#861).
const contentClassName = "grid grid-cols-[minmax(0,1fr)] content-start gap-4 px-4 py-4";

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

/** What a section or a tab says in place of its rows: that they load, that there are none, that it failed. */
export function DetailMessage({ children }: { children: ReactNode }) {
  return (
    <p className="rounded-md border border-[var(--color-border)] bg-[var(--color-bg-subtle)] px-3 py-2 text-sm text-[var(--color-text-secondary)]">
      {children}
    </p>
  );
}

export type DetailPanelTab = {
  id: string;
  label: string;
  /** Number of entries in it; left out where there is none, or while it loads. */
  count?: number;
  /** The content is one table that reaches the panel's edges. */
  flush?: boolean;
  content: ReactNode;
};

export type DetailPanelAction = {
  label: string;
  disabled?: boolean;
  onSelect: () => void;
};

export type DetailPanelProps = {
  /** Names the list in what this browser remembers for its panel: the height and the tab. */
  listKey: string;
  workspaceSlug: string;
  title: ReactNode;
  /** What else names the record, such as its number. Cut to one line, so never a description or notes (#864). */
  subtitle?: string;
  /** The record's state, as a badge beside its name. */
  state?: ReactNode;
  /** The one figure worth seeing in every tab, such as what an order costs; before the actions. */
  figure?: { label: string; value: string };
  /** The actions used most, as buttons in this order. */
  actions?: DetailPanelAction[];
  /** The one action that matters most now, always the last button, in the accent colour. */
  mainAction?: DetailPanelAction;
  /** The rest, in the "⋯" menu; archive and delete always go there. */
  menuActions?: RowAction[];
  /** The record's key figures: in sight on every tab, over what scrolls. A line or two, the panel may be low. */
  summary?: ReactNode;
  /** Files can be dropped anywhere on the panel (#897). It then opens the tab that shows what becomes of them. */
  fileDrop?: { tabId: string; label: string; onDrop: (data: DataTransfer) => void };
  closeLabel: string;
  onClose: () => void;
} & (
  | {
      /** Only those the person may see. */
      tabs: DetailPanelTab[];
      children?: undefined;
    }
  | { tabs?: undefined; children: ReactNode }
);

/** The tabs of a panel: arrow keys, Home and End choose, and one of them is a stop for Tab. */
function DetailTabs({
  activeId,
  idPrefix,
  tabs,
  onChoose
}: {
  activeId: string | undefined;
  idPrefix: string;
  tabs: DetailPanelTab[];
  onChoose: (id: string) => void;
}) {
  const listRef = useRef<HTMLDivElement>(null);

  function handleKeyDown(event: ReactKeyboardEvent, index: number) {
    if (event.altKey || event.ctrlKey || event.metaKey) return;
    const next = nextTabIndex(event.key, index, tabs.length);
    const nextTab = next === null ? undefined : tabs[next];
    if (next === null || !nextTab) return;

    event.preventDefault();
    listRef.current?.querySelectorAll<HTMLElement>('[role="tab"]')[next]?.focus();
    onChoose(nextTab.id);
  }

  return (
    <div ref={listRef} className="-mb-px flex self-stretch" role="tablist">
      {tabs.map((tab, index) => {
        const isActive = tab.id === activeId;
        return (
          <button
            key={tab.id}
            aria-controls={isActive ? `${idPrefix}-panel` : undefined}
            aria-selected={isActive}
            className={`inline-flex min-h-12 items-center gap-2 whitespace-nowrap border-b-2 px-2 text-sm font-medium transition focus:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[var(--color-ring-strong)] ${
              isActive
                ? "border-[var(--color-accent)] text-[var(--color-text-primary)]"
                : "border-transparent text-[var(--color-text-secondary)] hover:text-[var(--color-text-primary)]"
            }`}
            id={`${idPrefix}-tab-${tab.id}`}
            role="tab"
            tabIndex={isActive ? 0 : -1}
            type="button"
            onClick={() => onChoose(tab.id)}
            onKeyDown={(event) => handleKeyDown(event, index)}
          >
            {tab.label}
            {tab.count === undefined ? null : (
              <span className="font-normal tabular-nums text-[var(--color-text-muted)]">{tab.count}</span>
            )}
          </button>
        );
      })}
    </div>
  );
}

export function DetailPanel({
  listKey,
  workspaceSlug,
  title,
  subtitle,
  state,
  figure,
  actions = [],
  mainAction,
  menuActions = [],
  summary,
  fileDrop,
  closeLabel,
  onClose,
  tabs,
  children
}: DetailPanelProps) {
  const idPrefix = useId();
  const panelRef = useRef<HTMLElement>(null);
  const dragStartRef = useRef<{ pointerY: number; height: number } | null>(null);
  // The height the list and the panel share, null until it is measured.
  const [available, setAvailable] = useState<number | null>(null);
  const [wantedHeight, setWantedHeight] = useState<number | null>(null);
  const [isFullSize, setIsFullSize] = useState(false);
  const [chosenTabId, setChosenTabId] = useState<string | null>(null);
  const [isUnderFiles, setIsUnderFiles] = useState(false);

  const heightKey = detailPanelStorageKey(listKey, "height", workspaceSlug);
  const tabKey = detailPanelStorageKey(listKey, "tab", workspaceSlug);
  const activeTab = tabs ? getActiveTab(tabs, chosenTabId) : undefined;

  const height = available === null ? null : getDetailPanelHeight(available, wantedHeight);

  useLayoutEffect(() => {
    const container = panelRef.current?.parentElement;
    if (!container) return undefined;

    const observer = new ResizeObserver(() => setAvailable(container.clientHeight));
    observer.observe(container);
    // Before the first paint, so the panel jumps neither to its height nor to its tab.
    setAvailable(container.clientHeight);
    setWantedHeight(parseStoredPanelHeight(window.localStorage.getItem(heightKey)));
    setChosenTabId(window.localStorage.getItem(tabKey));

    return () => observer.disconnect();
  }, [heightKey, tabKey]);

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
      window.localStorage.setItem(heightKey, String(nextHeight));
    }
  }

  function chooseTab(id: string) {
    setChosenTabId(id);
    window.localStorage.setItem(tabKey, id);
  }

  // A text or a column that is dragged is not ours.
  const holdsFiles = (event: ReactDragEvent) => fileDrop !== undefined && event.dataTransfer.types.includes("Files");

  function handleFileDragOver(event: ReactDragEvent) {
    if (!holdsFiles(event)) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = "copy";
    setIsUnderFiles(true);
  }

  function handleFileDragLeave(event: ReactDragEvent<HTMLElement>) {
    // Not when it only moves from one thing in the panel to the next.
    if (!(event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget))) setIsUnderFiles(false);
  }

  function handleFileDrop(event: ReactDragEvent) {
    setIsUnderFiles(false);
    if (!fileDrop || !holdsFiles(event)) return;
    event.preventDefault();
    chooseTab(fileDrop.tabId);
    fileDrop.onDrop(event.dataTransfer);
  }

  const sizeLabel = isFullSize ? copy.restoreSize : copy.fullSize;

  const contentHeightClassName = summary ? "min-h-32 flex-1" : "min-h-0";
  const content = activeTab ? (
    <div
      key={activeTab.id}
      aria-labelledby={`${idPrefix}-tab-${activeTab.id}`}
      className={`${contentHeightClassName} overflow-y-auto focus:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[var(--color-ring-strong)] ${
        activeTab.flush ? "" : contentClassName
      }`}
      id={`${idPrefix}-panel`}
      role="tabpanel"
      tabIndex={0}
    >
      {activeTab.content}
    </div>
  ) : (
    <div className={`${contentHeightClassName} overflow-y-auto ${contentClassName}`}>{children}</div>
  );

  return (
    <aside
      ref={panelRef}
      className={`flex flex-col ${isFullSize ? "absolute inset-0" : "relative shrink-0"} ${
        height === null ? "invisible" : ""
      }`}
      data-detail-panel=""
      data-full-size={isFullSize ? "" : undefined}
      style={isFullSize ? undefined : { height: height ?? "45%" }}
      onDragLeave={handleFileDragLeave}
      onDragOver={handleFileDragOver}
      onDrop={handleFileDrop}
    >
      {fileDrop && isUnderFiles ? (
        <div className="pointer-events-none absolute inset-0 z-20 flex items-center justify-center rounded-lg border-2 border-dashed border-[var(--color-accent)] bg-[var(--color-accent-soft)] px-4 text-center text-sm font-semibold text-[var(--color-text-primary)] opacity-95">
          {fileDrop.label}
        </div>
      ) : null}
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
        {/* One line; only in a window too narrow for all of it do the tabs or the buttons take another. */}
        <div className="flex shrink-0 flex-wrap items-center gap-x-4 border-b border-[var(--color-border)] px-4">
          <div className="flex min-h-12 min-w-0 flex-1 basis-40 items-center gap-2 text-sm">
            <span
              className="min-w-0 truncate font-semibold text-[var(--color-text-primary)]"
              title={typeof title === "string" ? title : undefined}
            >
              {title}
            </span>
            {subtitle ? (
              // Gives way before the name does.
              <span className="min-w-0 shrink-[999] truncate text-[var(--color-text-secondary)]" title={subtitle}>
                {subtitle}
              </span>
            ) : null}
            {state ? <span className="inline-flex shrink-0 items-center gap-2">{state}</span> : null}
          </div>
          {tabs ? (
            <DetailTabs activeId={activeTab?.id} idPrefix={idPrefix} tabs={tabs} onChoose={chooseTab} />
          ) : null}
          <div className="ml-auto flex items-center gap-2 py-2">
            {figure ? (
              <span
                className="mr-1 whitespace-nowrap font-mono text-sm font-semibold text-[var(--color-text-primary)]"
                title={figure.label}
              >
                <span className="sr-only">{figure.label}: </span>
                {figure.value}
              </span>
            ) : null}
            {actions.map((action) => (
              <button
                key={action.label}
                className={`${plainButtonClassName} px-3`}
                disabled={action.disabled}
                type="button"
                onClick={action.onSelect}
              >
                {action.label}
              </button>
            ))}
            {mainAction ? (
              <button
                className={`${mainButtonClassName} px-3`}
                disabled={mainAction.disabled}
                type="button"
                onClick={mainAction.onSelect}
              >
                {mainAction.label}
              </button>
            ) : null}
            {menuActions.length > 0 ? <RowActionsMenu actions={menuActions} /> : null}
            <Tooltip label={sizeLabel}>
              <button
                aria-label={sizeLabel}
                className={`${plainButtonClassName} px-2`}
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
              <button aria-label={closeLabel} className={`${plainButtonClassName} px-2`} type="button" onClick={onClose}>
                ×
              </button>
            </Tooltip>
          </div>
        </div>
        {summary ? (
          // Only in a panel too low for the figures and a few lines under them does all of it scroll.
          <div className="flex min-h-0 flex-1 flex-col overflow-y-auto">
            <div className="shrink-0 border-b border-[var(--color-border)]">{summary}</div>
            {content}
          </div>
        ) : (
          content
        )}
      </div>
    </aside>
  );
}
