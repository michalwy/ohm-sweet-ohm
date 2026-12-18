/**
 * What a settings page shows in external identity mode for something the person manages at the
 * provider (ADR 0045 § 8): one sentence and the link to their account there.
 */
export function ProviderManagedNotice({ text, linkLabel, accountUrl }: { text: string; linkLabel: string; accountUrl: string }) {
  return (
    <section className="space-y-3 rounded-md border border-[var(--color-border)] bg-[var(--color-bg-elevated)] px-4 py-4">
      <p className="text-sm text-[var(--color-text-secondary)]">{text}</p>
      <a
        href={accountUrl}
        rel="noreferrer"
        className="inline-flex rounded-md border border-[var(--color-border)] px-3 py-1.5 text-sm font-medium text-[var(--color-text-primary)] hover:bg-[var(--color-bg-subtle)]"
      >
        {linkLabel}
      </a>
    </section>
  );
}
