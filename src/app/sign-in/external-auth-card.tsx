import type { ReactNode } from "react";

const copy = {
  appShortName: "OSO",
  appName: "OhmSweetOhm",
  appSubtitle: "Home electronics workshop"
};

export const externalAuthLinkClass =
  "inline-flex min-h-10 items-center rounded-md border border-[var(--color-border-strong)] bg-[var(--color-bg-elevated)] px-4 py-2 text-sm font-medium text-[var(--color-text-secondary)] transition hover:border-[var(--color-border-hover)] hover:bg-[var(--color-bg-subtle)] focus:outline-none focus:ring-2 focus:ring-[var(--color-ring-strong)] focus:ring-offset-2";

export const externalAuthPrimaryLinkClass =
  "inline-flex min-h-10 items-center rounded-md border border-[var(--color-action-primary)] bg-[var(--color-action-primary)] px-4 py-2 text-sm font-semibold text-white transition hover:border-[var(--color-action-primary-hover)] hover:bg-[var(--color-action-primary-hover)] focus:outline-none focus:ring-2 focus:ring-[var(--color-action-focus)] focus:ring-offset-2";

/**
 * The frame of the pages external identity mode shows around signing in and out (ADR 0045 § 4,
 * § 5): a heading, plain words and links. None of them has a form, and none sends the browser
 * anywhere by itself.
 */
export function ExternalAuthCard({ title, children }: { title: string; children: ReactNode }) {
  return (
    <main className="grid min-h-screen place-items-center bg-[var(--color-bg-page)] px-4 py-8 text-[var(--color-text-primary)]">
      <section
        aria-labelledby="external-auth-heading"
        className="w-full max-w-md rounded-lg border border-[var(--color-border)] bg-[var(--color-bg-elevated)] p-6 shadow-sm"
      >
        <div className="mb-6 flex items-center gap-3">
          <div className="grid h-9 w-9 place-items-center rounded-md bg-[var(--color-accent)] text-sm font-semibold text-white">
            {copy.appShortName}
          </div>
          <div>
            <p className="text-sm font-semibold leading-5 text-[var(--color-text-primary)]">{copy.appName}</p>
            <p className="text-xs leading-4 text-[var(--color-text-muted)]">{copy.appSubtitle}</p>
          </div>
        </div>

        <h1 id="external-auth-heading" className="text-2xl font-semibold tracking-normal text-[var(--color-text-primary)]">
          {title}
        </h1>
        {children}
      </section>
    </main>
  );
}
