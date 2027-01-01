"use client";

import { createContext, Fragment, useContext, type KeyboardEvent, type ReactNode } from "react";

import { Tooltip } from "@/app/floating";
import {
  InnerListHead,
  useInnerListColumns,
  useInnerListRows,
  useInnerListSettings,
  type InnerListColumnBase
} from "@/app/inner-list";
import { getInnerListLayout, type SortValue } from "@/app/inner-list-layout";
import { EmptyCell } from "@/app/list-table-cell";
import { recordEditCopy } from "@/app/record-edit-copy";
import type { LinePart } from "@/lib/recordEdit";

// A record's lines with their fields in the cells, for `record-edit-dialog.tsx` (#805): a bar with the
// number of lines and what adds one, a heading that stays in sight, and rows that say themselves why they
// were refused. Enter goes to the same field of the row below, Tab to the next field.

export type LineColumn<Line> = InnerListColumnBase & {
  /** What the lines are sorted by; left out, the column does not sort. */
  sortBy?: (line: Line) => SortValue;
};

/** Room for the button that takes a line out, or keeps it. */
const END_WIDTH = 84;

/** The columns shown, in their order, for the rows; null where there is no section around them, which shows all. */
const LineColumnsContext = createContext<{ ids: string[]; hasFiller: boolean } | null>(null);

export function LineEditSection<Line extends { key: string }>({
  title,
  listKey,
  controls,
  columns,
  emptyText,
  lines,
  renderLine
}: {
  title: string;
  /** Names the list in what this browser remembers of its columns and its order (#30). */
  listKey: string;
  /** What adds a line. The place Enter goes to from the last row carries `data-line-add`. */
  controls?: ReactNode;
  columns: LineColumn<Line>[];
  /** Shown while there is no line. */
  emptyText: string;
  /** In the order they are saved in, which sorting them here does not change. */
  lines: Line[];
  /** A `LineEditRow`. */
  renderLine: (line: Line) => ReactNode;
}) {
  const settings = useInnerListSettings(listKey, columns);
  const { table, visibleColumns } = useInnerListColumns(settings, columns);
  const layout = getInnerListLayout(visibleColumns, settings.columnSizing, END_WIDTH);
  const sortedLines = useInnerListRows({
    columns,
    getRowKey: ({ key }) => key,
    isTypedIn: true,
    rows: lines,
    sorting: settings.sorting
  });

  return (
    <section aria-label={title} className="border-t border-[var(--color-border)] first:border-t-0" onKeyDown={goToRowBelow}>
      <div className="sticky left-0 top-0 z-20 flex h-14 items-center gap-4 border-b border-[var(--color-border)] bg-[var(--color-bg-elevated)] px-5">
        <h3 className="shrink-0 text-sm font-semibold text-[var(--color-text-primary)]">
          {title} <span className="ml-1 font-normal text-[var(--color-text-muted)]">{lines.length}</span>
        </h3>
        {controls}
      </div>
      {lines.length > 0 ? (
        <table
          data-inner-list
          aria-label={title}
          className="w-full table-fixed text-left text-sm [&>tbody>tr>td:first-child]:pl-5"
          style={{ minWidth: layout.minWidth }}
        >
          <InnerListHead
            columns={columns}
            edgeClassName="first:pl-5"
            endWidth={END_WIDTH}
            isSortable={(column) => column.sortBy !== undefined}
            label={title}
            layout={layout}
            settings={settings}
            stickyClassName="top-14"
            table={table}
          />
          <tbody>
            <LineColumnsContext.Provider value={{ ids: visibleColumns.map(({ id }) => id), hasFiller: layout.hasFiller }}>
              {sortedLines.map((line) => (
                <Fragment key={line.key}>{renderLine(line)}</Fragment>
              ))}
            </LineColumnsContext.Provider>
          </tbody>
        </table>
      ) : (
        <p className="px-5 py-4 text-sm text-[var(--color-text-muted)]">{emptyText}</p>
      )}
    </section>
  );
}

/** Enter in a line's field: the same field one row down, and from the last row to what adds a line. */
function goToRowBelow(event: KeyboardEvent<HTMLElement>) {
  const { target, currentTarget } = event;
  if (event.key !== "Enter" || event.defaultPrevented || event.nativeEvent.isComposing) return;
  if (!(target instanceof HTMLInputElement) || !target.dataset.lineField) return;
  event.preventDefault();
  const column = [...currentTarget.querySelectorAll<HTMLInputElement>(`input[data-line-field="${target.dataset.lineField}"]`)];
  const below = column[column.indexOf(target) + 1];
  const next = below ?? currentTarget.querySelector<HTMLElement>("[data-line-add] input, button[data-line-add]");
  next?.focus();
  below?.select();
}

/** Puts the cursor into a field of a line that was just added. */
export function focusLineField(line: string, field: string) {
  window.requestAnimationFrame(() => {
    const row = document.querySelector(`dialog[open] tr[data-line="${CSS.escape(line)}"]`);
    const input = row?.querySelector<HTMLInputElement>(`[data-line-field="${CSS.escape(field)}"]`);
    input?.focus();
    input?.select?.();
  });
}

type LineContext = { name: string; isReadOnly: boolean; isRemoved: boolean; invalidFields: ReadonlySet<string> };
const LineContext = createContext<LineContext>({ name: "", isReadOnly: true, isRemoved: false, invalidFields: new Set() });

export type LineReason = { fields: string[]; text: string };

export function LineEditRow({
  line,
  name,
  isReadOnly = false,
  isRemoved,
  reasons,
  removeLabel,
  onKeep,
  onRemove,
  details,
  cells
}: {
  /** The line's key. */
  line: string;
  /** What a screen reader calls the line in the name of each of its fields. */
  name: string;
  isReadOnly?: boolean;
  /** Taken out: struck through until the save, and it can be kept after all. */
  isRemoved: boolean;
  /** Why the line was refused; the fields it is about are marked. */
  reasons: LineReason[];
  removeLabel: string;
  onKeep: () => void;
  onRemove: () => void;
  /** What a line has too much of for a cell, under it while a `LineOpenCell` has it open. */
  details?: ReactNode;
  /** The cells by the id of their column; the section has them in the order, and of the columns, that are shown. */
  cells: Record<string, ReactNode>;
}) {
  const columns = useContext(LineColumnsContext);
  const columnIds = columns?.ids ?? Object.keys(cells);
  const cellCount = columnIds.length + (columns?.hasFiller ? 1 : 0) + 1;
  const invalidFields = new Set(reasons.flatMap(({ fields }) => fields));

  return (
    <LineContext.Provider value={{ name, isReadOnly: isReadOnly || isRemoved, isRemoved, invalidFields }}>
      <tr
        className={`border-t border-[var(--color-border)] first:border-t-0 ${
          isRemoved ? "bg-[var(--color-bg-subtle)] [&>td:not(:last-child)]:line-through [&>td:not(:last-child)]:opacity-60" : ""
        }`}
        data-line={line}
      >
        {columnIds.map((id) => (
          <Fragment key={id}>{cells[id] ?? <td />}</Fragment>
        ))}
        {columns?.hasFiller ? <td className="p-0" /> : null}
        <td className="sticky right-0 z-[1] whitespace-nowrap bg-inherit py-1.5 pl-2 pr-5 text-right align-top">
          {isReadOnly ? null : isRemoved ? (
            <button
              aria-label={`${recordEditCopy.keepLine}: ${name}`}
              className="min-h-8 rounded border border-[var(--color-border-strong)] bg-[var(--color-bg-elevated)] px-2 py-0.5 text-xs font-medium text-[var(--color-text-secondary)] transition hover:border-[var(--color-border-hover)] hover:bg-[var(--color-bg-hover)]"
              type="button"
              onClick={onKeep}
            >
              {recordEditCopy.keepLine}
            </button>
          ) : (
            <Tooltip label={removeLabel}>
              <button
                aria-label={`${removeLabel}: ${name}`}
                className="-mr-2 inline-flex h-8 w-8 items-center justify-center rounded border border-transparent align-top text-[var(--color-text-muted)] transition hover:border-[var(--color-error-border)] hover:bg-[var(--color-error-soft)] hover:text-[var(--color-error)]"
                type="button"
                onClick={onRemove}
              >
                <svg aria-hidden="true" className="h-4 w-4" fill="none" viewBox="0 0 20 20">
                  <path
                    d="M5.5 6h9m-7.5 0V4.75A1.75 1.75 0 0 1 8.75 3h2.5A1.75 1.75 0 0 1 13 4.75V6m-6.5 0 .6 9.1A1.75 1.75 0 0 0 8.84 16.75h2.32a1.75 1.75 0 0 0 1.74-1.65L13.5 6M8.75 8.5v5m2.5-5v5"
                    stroke="currentColor"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    strokeWidth="1.5"
                  />
                </svg>
              </button>
            </Tooltip>
          )}
        </td>
      </tr>
      {isRemoved || reasons.length > 0 ? (
        <tr className={isRemoved ? "bg-[var(--color-bg-subtle)]" : ""} data-line-more="">
          <td className="px-2 pb-1.5 text-xs" colSpan={cellCount}>
            {isRemoved ? <span className="text-[var(--color-text-muted)]">{recordEditCopy.lineRemoved}</span> : null}
            {reasons.map(({ text }) => (
              <p key={text} className="font-medium text-[var(--color-error)]" data-line-reason="" tabIndex={-1}>
                {text}
              </p>
            ))}
          </td>
        </tr>
      ) : null}
      {details && !isRemoved ? (
        <tr>
          <td className="p-0" colSpan={cellCount}>
            <div className="border-y border-[var(--color-border)] bg-[var(--color-bg-subtle)] px-5 py-3">{details}</div>
          </td>
        </tr>
      ) : null}
    </LineContext.Provider>
  );
}

const cellFieldClassName =
  "min-h-8 w-full rounded border bg-[var(--color-bg-elevated)] px-2 py-1 text-sm text-[var(--color-text-primary)] outline-none transition placeholder:text-[var(--color-text-placeholder)] focus:border-[var(--color-border-hover)] focus:ring-2 focus:ring-[var(--color-ring)]";

function useLineField(field: string, label: string) {
  const { name, isReadOnly, invalidFields } = useContext(LineContext);
  const isInvalid = invalidFields.has(field);
  return {
    isReadOnly,
    attributes: {
      "aria-invalid": isInvalid || undefined,
      "aria-label": `${label}: ${name}`,
      "data-line-field": field,
      className: `${cellFieldClassName} ${
        isInvalid ? "border-[var(--color-error)]" : "border-[var(--color-border-strong)] hover:border-[var(--color-border-hover)]"
      }`
    }
  };
}

/** A cell with a field in it, or its text where the line cannot change. */
export function LineTextCell({
  field,
  label,
  value,
  onValueChange,
  align,
  children,
  inputMode,
  isFixed = false,
  placeholder,
  type = "text"
}: {
  field: string;
  label: string;
  value: string;
  onValueChange: (value: string) => void;
  align?: "right";
  /** Under the field. */
  children?: ReactNode;
  inputMode?: "decimal";
  /** Only its text: another field of the line settles it. */
  isFixed?: boolean;
  /** What counts while the field is empty; also shown where the line cannot change. */
  placeholder?: string;
  type?: "text" | "date";
}) {
  const { isReadOnly, attributes } = useLineField(field, label);
  return (
    <td className={`px-2 py-1.5 align-top ${align === "right" ? "text-right" : ""}`}>
      {isReadOnly || isFixed ? (
        <span className="block min-h-8 py-1.5 text-[var(--color-text-secondary)]">{value || placeholder || <EmptyCell />}</span>
      ) : (
        <input
          {...attributes}
          autoComplete="off"
          className={`${attributes.className} ${align === "right" ? "text-right font-mono" : ""}`}
          inputMode={inputMode}
          placeholder={placeholder}
          type={type}
          value={value}
          onChange={(event) => onValueChange(event.target.value)}
        />
      )}
      <div className="pt-1 text-xs empty:hidden">{children}</div>
    </td>
  );
}

export function LineSelectCell({
  field,
  label,
  options,
  value,
  onValueChange
}: {
  field: string;
  label: string;
  /** Texts, or values that are shown by another name. */
  options: Array<string | { value: string; label: string }>;
  value: string;
  onValueChange: (value: string) => void;
}) {
  const { isReadOnly, attributes } = useLineField(field, label);
  const choices = options.map((option) => (typeof option === "string" ? { value: option, label: option } : option));
  return (
    <td className="px-2 py-1.5 align-top">
      {isReadOnly ? (
        <span className="block min-h-8 py-1.5 text-[var(--color-text-secondary)]">
          {choices.find((choice) => choice.value === value)?.label ?? value}
        </span>
      ) : (
        <select {...attributes} value={value} onChange={(event) => onValueChange(event.target.value)}>
          {choices.map((choice) => (
            <option key={choice.value} value={choice.value}>
              {choice.label}
            </option>
          ))}
        </select>
      )}
    </td>
  );
}

/** A cell that opens the line's `details` and says in short what is in them. */
export function LineOpenCell({
  field,
  label,
  isOpen,
  onToggle,
  children
}: {
  field: string;
  label: string;
  isOpen: boolean;
  onToggle: () => void;
  children: ReactNode;
}) {
  const { isReadOnly, attributes } = useLineField(field, label);
  return (
    <td className="px-2 py-1.5 align-top">
      {isReadOnly ? (
        <div className="min-h-8 py-1.5 text-[var(--color-text-secondary)]">{children}</div>
      ) : (
        <button
          {...attributes}
          aria-expanded={isOpen}
          className={`${attributes.className} flex items-start justify-between gap-2 text-left`}
          type="button"
          onClick={onToggle}
        >
          <span className="min-w-0">{children}</span>
          <svg
            aria-hidden="true"
            className={`mt-0.5 h-4 w-4 shrink-0 text-[var(--color-text-muted)] transition ${isOpen ? "rotate-180" : ""}`}
            fill="none"
            viewBox="0 0 20 20"
          >
            <path d="m5.5 7.5 4.5 4.5 4.5-4.5" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" strokeWidth="1.5" />
          </svg>
        </button>
      )}
    </td>
  );
}

/** A cell that only says something: which part the line is. */
export function LineNameCell({ children }: { children: ReactNode }) {
  return <td className="px-2 py-1.5 align-top">{children}</td>;
}

/** A cell with what the application works out of the line, in line with its fields. */
export function LineInfoCell({ align, children }: { align?: "right"; children: ReactNode }) {
  return (
    <td className={`px-2 py-3 align-top text-[var(--color-text-secondary)] ${align === "right" ? "text-right" : ""}`}>
      {children}
    </td>
  );
}

/** Which part the line is, on one line, and beside it what else there is to say; that goes under it when there is no room. */
export function LinePartCell({ part, children }: { part: LinePart; children?: ReactNode }) {
  return (
    <LineNameCell>
      <div className="flex flex-wrap items-center gap-x-3">
        <p
          className="min-w-0 max-w-full truncate py-1.5"
          title={[part.catalogNumber, part.manufacturerName, part.description].filter(Boolean).join(" · ")}
        >
          <span className="font-medium text-[var(--color-text-primary)]">{part.catalogNumber}</span>
          <span className="text-[var(--color-text-muted)]">
            {[" ", part.manufacturerName, part.description && ` · ${part.description}`].filter(Boolean).join("")}
          </span>
        </p>
        {children}
      </div>
    </LineNameCell>
  );
}
