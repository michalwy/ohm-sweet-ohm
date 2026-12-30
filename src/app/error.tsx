"use client";

import { useEffect, useState } from "react";

import { browserErrors } from "@/app/browser-errors";
import { noticeButtonClassName, usePageRenewal } from "@/app/page-renewal-provider";
import { pageRenewalCopy as copy } from "@/app/page-renewal-copy";

/**
 * A page that broke. When OSO was updated since it was opened, that is the likely reason and a fresh
 * page is the cure, so it reloads by itself (#676); otherwise it says so.
 */
export default function BrokenPage({ error }: { error: Error & { digest?: string } }) {
  const renewal = usePageRenewal();
  const [isChecked, setIsChecked] = useState(false);

  useEffect(() => browserErrors.pageBroke(error), [error]);

  useEffect(() => {
    void renewal.broke().then((isRenewing) => {
      if (!isRenewing) setIsChecked(true);
    });
  }, [renewal]);

  if (!isChecked) {
    return null;
  }

  return (
    <main className="grid min-h-[50vh] place-items-center p-6">
      <div className="grid max-w-md justify-items-start gap-3" role="alert">
        <h1 className="text-lg font-semibold text-[var(--color-text-primary)]">{copy.brokenTitle}</h1>
        <p className="text-sm leading-6 text-[var(--color-text-secondary)]">{copy.brokenBody}</p>
        <button className={noticeButtonClassName} type="button" onClick={() => window.location.reload()}>
          {copy.reload}
        </button>
      </div>
    </main>
  );
}
