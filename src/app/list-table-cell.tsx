// A free text in a list, such as a description: one line, cut off at the column's edge, so that a long one
// does not make its row higher (#864). The whole text is in the tooltip and in the record's details.
export function OneLineCell({ value }: { value: string | null }) {
  if (!value) return <EmptyCell />;
  return (
    <span className="block truncate text-[var(--color-text-secondary)]" title={value}>
      {value}
    </span>
  );
}

// Renders a placeholder for table cells with no value.
// Use in place of any inline hyphen or em-dash fallback in column definitions.
export function EmptyCell() {
  return (
    <span className="text-[var(--color-text-placeholder)]">
      <span aria-hidden="true">—</span>
      <span className="sr-only">no value</span>
    </span>
  );
}
