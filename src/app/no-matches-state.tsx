"use client";

const copy = {
  title: "Nothing matches the filters",
  body: "The filters in use hide everything in this list.",
  clearFilters: "Clear filters"
};

/** An empty list that is empty because of its filters, which may come from an earlier visit (#882). */
export function NoMatchesState({ onClearFilters }: { onClearFilters: () => void }) {
  return (
    <div className="grid justify-items-start gap-2 px-4 py-10">
      <p className="text-base font-medium text-[var(--color-text-primary)]">{copy.title}</p>
      <p className="text-sm text-[var(--color-text-muted)]">{copy.body}</p>
      <button
        className="rounded text-sm font-medium text-[var(--color-accent)] hover:underline focus:outline-none focus:ring-2 focus:ring-[var(--color-ring-strong)] focus:ring-offset-2"
        type="button"
        onClick={onClearFilters}
      >
        {copy.clearFilters}
      </button>
    </div>
  );
}
