"use client";

import { useEffect, useId, useRef, useState, type CSSProperties, type KeyboardEvent } from "react";
import { createPortal } from "react-dom";

import { getFloatingPanelStyle } from "@/app/tree-picker-utils";

export const multiChoiceFilterCopy = { all: "All" };

type MultiChoiceFilterControlProps = {
  label: string;
  options: Array<{ id: string; label: string }>;
  /** In the order of the options. None means all. */
  chosen: string[];
  onChange: (chosen: string[]) => void;
  disabled?: boolean;
};

/** A filter that takes several choices, such as a list's status (#881): a button that says them, and a list to tick. */
export function MultiChoiceFilterControl({
  label,
  options,
  chosen,
  onChange,
  disabled = false
}: MultiChoiceFilterControlProps) {
  const id = useId();
  const buttonRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const [panelStyle, setPanelStyle] = useState<CSSProperties | null>(null);
  const isOpen = panelStyle !== null;

  const chosenText =
    options
      .filter((option) => chosen.includes(option.id))
      .map((option) => option.label)
      .join(", ") || multiChoiceFilterCopy.all;

  useEffect(() => {
    if (!isOpen) return undefined;

    function handlePointerDown(event: PointerEvent) {
      const target = event.target as Node;
      if (!panelRef.current?.contains(target) && !buttonRef.current?.contains(target)) setPanelStyle(null);
    }

    function handleKeyDown(event: globalThis.KeyboardEvent) {
      if (event.key !== "Escape") return;
      // The key is spent: a details panel under the list stays open.
      event.preventDefault();
      setPanelStyle(null);
      buttonRef.current?.focus();
    }

    function reposition() {
      setPanelStyle(getFloatingPanelStyle(buttonRef.current));
    }

    document.addEventListener("pointerdown", handlePointerDown);
    document.addEventListener("keydown", handleKeyDown);
    window.addEventListener("resize", reposition);
    window.addEventListener("scroll", reposition, true);

    return () => {
      document.removeEventListener("pointerdown", handlePointerDown);
      document.removeEventListener("keydown", handleKeyDown);
      window.removeEventListener("resize", reposition);
      window.removeEventListener("scroll", reposition, true);
    };
  }, [isOpen]);

  useEffect(() => {
    if (isOpen) panelRef.current?.querySelector("input")?.focus();
  }, [isOpen]);

  function toggle(optionId: string) {
    onChange(
      options
        .map((option) => option.id)
        .filter((candidate) => (candidate === optionId) !== chosen.includes(candidate))
    );
  }

  function handlePanelKeyDown(event: KeyboardEvent) {
    if (event.key === "Tab") {
      // The list stands at the end of the page; from the button the key leads to the next filter.
      setPanelStyle(null);
      buttonRef.current?.focus();
      return;
    }

    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
    event.preventDefault();
    const boxes = [...(panelRef.current?.querySelectorAll("input") ?? [])];
    const step = event.key === "ArrowDown" ? 1 : -1;
    const current = boxes.indexOf(document.activeElement as HTMLInputElement);
    boxes[(current + step + boxes.length) % boxes.length]?.focus();
  }

  const rowClassName =
    "flex min-h-8 cursor-pointer items-center gap-2 rounded px-2 text-sm text-[var(--color-text-secondary)] hover:bg-[var(--color-bg-hover)]";

  return (
    <div className="grid min-w-0 max-w-44 grow basis-32 grid-cols-[minmax(0,1fr)] gap-1.5 text-sm font-medium text-[var(--color-text-secondary)]">
      <span id={`${id}-label`}>{label}</span>
      <button
        ref={buttonRef}
        aria-controls={isOpen ? `${id}-list` : undefined}
        aria-expanded={isOpen}
        aria-labelledby={`${id}-label ${id}-chosen`}
        className="grid min-h-9 w-full grid-cols-[1fr_auto] items-center gap-2 rounded-md border border-[var(--color-border-strong)] bg-[var(--color-bg-elevated)] px-3 py-1.5 text-left text-sm font-normal text-[var(--color-text-primary)] outline-none transition hover:border-[var(--color-border-hover)] focus:border-[var(--color-border-hover)] focus:ring-2 focus:ring-[var(--color-ring)] disabled:cursor-not-allowed disabled:bg-[var(--color-bg-subtle)] disabled:text-[var(--color-text-placeholder)]"
        disabled={disabled}
        title={chosenText}
        type="button"
        onClick={() => setPanelStyle(isOpen ? null : getFloatingPanelStyle(buttonRef.current))}
        onKeyDown={(event) => {
          if (event.key !== "ArrowDown" || isOpen) return;
          event.preventDefault();
          setPanelStyle(getFloatingPanelStyle(buttonRef.current));
        }}
      >
        <span className="truncate" id={`${id}-chosen`}>
          {chosenText}
        </span>
        <span aria-hidden="true" className="text-sm text-[var(--color-text-muted)]">
          ▾
        </span>
      </button>
      {panelStyle
        ? createPortal(
            <div
              ref={panelRef}
              aria-labelledby={`${id}-label`}
              className="fixed z-50 grid content-start gap-0.5 overflow-y-auto rounded-md border border-[var(--color-border)] bg-[var(--color-bg-elevated)] p-1 shadow-lg"
              // A filter is kept in the address, so a tick here does not keep the page from renewing itself.
              data-reload-safe=""
              id={`${id}-list`}
              role="group"
              style={panelStyle}
              onKeyDown={handlePanelKeyDown}
            >
              <label className={rowClassName}>
                <input checked={chosen.length === 0} type="checkbox" onChange={() => onChange([])} />
                {multiChoiceFilterCopy.all}
              </label>
              {options.map((option) => (
                <label key={option.id} className={rowClassName}>
                  <input checked={chosen.includes(option.id)} type="checkbox" onChange={() => toggle(option.id)} />
                  {option.label}
                </label>
              ))}
            </div>,
            document.body
          )
        : null}
    </div>
  );
}
