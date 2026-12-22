import type { ReactNode } from "react";

/**
 * The shared look of a page that is still being read (#578): quiet blocks in the shape of what is
 * coming. They fade in after a moment, so a page that is ready at once does not flash them, and
 * pulse slowly unless the person asked for less motion (`.loading-state` in `globals.css`).
 */

const copy = {
  loading: "Loading…"
};

export function LoadingState({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <div className={className} data-testid="page-loading">
      <p className="sr-only" role="status">
        {copy.loading}
      </p>
      <div aria-hidden="true" className="loading-state flex min-h-0 flex-1 flex-col">
        {children}
      </div>
    </div>
  );
}

function Block({ className }: { className: string }) {
  return <div className={`rounded bg-[var(--color-bg-muted)] ${className}`} />;
}

const LIST_ROW_WIDTHS = ["w-4/5", "w-3/5", "w-2/3", "w-3/4", "w-1/2", "w-2/3", "w-3/5", "w-4/5"];

/** A list page: the card with its toolbar and rows, at the size the real one takes. */
export function ListSkeleton() {
  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-lg border border-[var(--color-border)] bg-[var(--color-bg-elevated)] shadow-sm">
      <div className="flex items-center gap-3 border-b border-[var(--color-border)] px-4 py-3">
        <Block className="h-9 w-72" />
        <Block className="ml-auto h-9 w-28" />
        <Block className="h-9 w-28" />
      </div>
      <TableSkeleton />
    </div>
  );
}

/** Rows of a table: a list's, or a printed build list's. */
export function TableSkeleton() {
  return (
    <div className="min-h-0 flex-1 overflow-hidden">
      {LIST_ROW_WIDTHS.map((width, index) => (
        <div
          className="grid grid-cols-[2fr_3fr_1fr_1fr] items-center gap-6 border-b border-[var(--color-border)] px-4 py-3"
          key={index}
        >
          <Block className={`h-4 ${width}`} />
          <Block className={`h-4 ${width}`} />
          <Block className="h-4 w-1/2" />
          <Block className="h-4 w-1/2" />
        </div>
      ))}
    </div>
  );
}

/** A page of text, forms or a report, straight on the page's background. */
export function ContentSkeleton() {
  return (
    <div className="max-w-3xl space-y-8">
      {["w-40", "w-56", "w-32"].map((width) => (
        <div className="space-y-3" key={width}>
          <Block className={`h-4 ${width}`} />
          <Block className="h-9 w-full" />
        </div>
      ))}
    </div>
  );
}
