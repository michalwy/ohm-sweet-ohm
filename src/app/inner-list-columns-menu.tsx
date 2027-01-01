"use client";

import { useEffect, useId, useRef, useState, type KeyboardEvent } from "react";

import { FloatingLayer, Tooltip } from "@/app/floating";
import { ColumnCheckbox } from "@/app/list-page-toolbar";
import type { ListColumnDefinition, UseListTableConfigurationResult } from "@/app/list-table-config";

const copy = {
  configureList: "Configure list",
  visibleColumns: "Visible columns"
};

/**
 * Chooses the columns of a list inside a panel or a dialog (#30): an icon at the end of its heading, because such
 * a list has no toolbar. Escape and a click elsewhere close it, and it stays open while columns are switched.
 */
export function InnerListColumnsMenu({
  columns,
  label,
  settings
}: {
  columns: ListColumnDefinition[];
  /** The list's name, for a screen reader. */
  label: string;
  settings: Pick<UseListTableConfigurationResult, "columnVisibility" | "setColumnVisible">;
}) {
  const menuId = useId();
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);

  useEffect(() => {
    if (!open) return;
    menuRef.current?.querySelector("input")?.focus({ preventScroll: true });

    const isInside = (target: EventTarget | null) =>
      target instanceof Node && (menuRef.current?.contains(target) || triggerRef.current?.contains(target));
    function handlePointerDown(event: PointerEvent) {
      if (!isInside(event.target)) setOpen(false);
    }
    // After a scroll the menu would no longer stand next to its button; its own does not count.
    function handleMove(event: Event) {
      if (!isInside(event.target)) setOpen(false);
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

  function closeToTrigger() {
    triggerRef.current?.focus({ preventScroll: true });
    setOpen(false);
  }

  function handleKeyDown(event: KeyboardEvent) {
    // In a form, Enter in a box would send it.
    if (open && event.key === "Enter" && event.target instanceof HTMLInputElement) event.preventDefault();
    if (!open || event.key !== "Escape") return;
    // The key is spent: the panel or the dialog around the list stays open.
    event.preventDefault();
    event.stopPropagation();
    closeToTrigger();
  }

  return (
    <span className="inline-flex" onKeyDown={handleKeyDown}>
      <Tooltip disabled={open} label={copy.configureList}>
        <button
          ref={triggerRef}
          aria-controls={open ? menuId : undefined}
          aria-expanded={open}
          aria-label={`${copy.configureList}: ${label}`}
          className="inline-flex h-6 w-6 items-center justify-center rounded text-[var(--color-text-muted)] transition hover:bg-[var(--color-bg-hover)] hover:text-[var(--color-text-primary)] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-ring-strong)]"
          type="button"
          onClick={() => (open ? closeToTrigger() : setOpen(true))}
        >
          <svg aria-hidden="true" className="h-4 w-4" fill="none" viewBox="0 0 20 20">
            <path
              d="M3.5 4.5h13v11h-13v-11Zm4.3 0v11m4.4-11v11"
              stroke="currentColor"
              strokeLinecap="round"
              strokeLinejoin="round"
              strokeWidth="1.5"
            />
          </svg>
        </button>
      </Tooltip>
      <FloatingLayer
        isInPlace
        anchorRef={triggerRef}
        className="rounded-md border border-[var(--color-border)] bg-[var(--color-bg-elevated)] p-2 text-left text-sm font-normal text-[var(--color-text-primary)] shadow-lg"
        open={open}
        role="presentation"
        side="bottom"
      >
        <div
          ref={menuRef}
          aria-label={`${copy.visibleColumns}: ${label}`}
          className="max-h-[50vh] min-w-52 overflow-y-auto"
          id={menuId}
          role="group"
        >
          <p className="px-2 py-1 text-xs font-semibold uppercase tracking-wide text-[var(--color-text-muted)]">
            {copy.visibleColumns}
          </p>
          <div className="grid gap-1">
            {columns.map((column) => (
              <ColumnCheckbox
                key={column.id}
                column={column}
                columnVisibility={settings.columnVisibility}
                setColumnVisible={settings.setColumnVisible}
              />
            ))}
          </div>
        </div>
      </FloatingLayer>
    </span>
  );
}
