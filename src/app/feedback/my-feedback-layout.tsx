import Link from "next/link";
import type { ReactNode } from "react";

import { feedbackCopy as copy } from "@/app/feedback/feedback-copy";

/** The frame of the reporter's own feedback pages (#514): a back link and the content. */
export function MyFeedbackLayout({
  backHref,
  backLabel,
  children
}: {
  backHref: string;
  backLabel: string;
  children: ReactNode;
}) {
  return (
    <main className="min-h-screen bg-[var(--color-bg-page)] text-[var(--color-text-primary)]">
      <div className="mx-auto flex min-h-screen w-full max-w-5xl flex-col px-4 py-6 sm:px-6">
        <header className="flex min-h-14 items-center justify-between gap-4 border-b border-[var(--color-border)] pb-4">
          <Link
            className="text-sm font-medium text-[var(--color-text-secondary)] underline-offset-2 hover:underline"
            href={backHref}
          >
            ← {backLabel}
          </Link>
          <p className="text-sm font-semibold">{copy.myFeedback}</p>
        </header>
        {children}
      </div>
    </main>
  );
}

export const myFeedbackCardClass =
  "rounded-lg border border-[var(--color-border)] bg-[var(--color-bg-elevated)] p-4 shadow-sm sm:p-5";
