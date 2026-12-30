"use client";

import { useState } from "react";
import { useMutation } from "@tanstack/react-query";

import { usageCountingCopy as copy, usageEventCopy } from "@/app/usage-counting-copy";
import { setWorkspaceUsageCounting } from "@/server/workspaces/actions";

/** The workspace's switch for counting use (#659). Drawn only where the installation counts. */
export function UsageCountingClient({ initialIsOn, workspaceSlug }: { initialIsOn: boolean; workspaceSlug: string }) {
  const [isOn, setIsOn] = useState(initialIsOn);
  const [message, setMessage] = useState<{ text: string; isError: boolean } | null>(null);
  const mutation = useMutation({
    mutationFn: (next: boolean) => setWorkspaceUsageCounting(workspaceSlug, next),
    onSuccess: (result, next) => {
      if (!result.ok) {
        const text = result.error === "workspace-permission-denied" ? copy.permissionDenied : copy.unavailable;
        setMessage({ text, isError: true });
        return;
      }

      setIsOn(next);
      setMessage({ text: next ? copy.savedOn : copy.savedOff, isError: false });
    },
    onError: () => setMessage({ text: copy.unavailable, isError: true })
  });

  return (
    <section
      aria-labelledby="usage-counting-title"
      className="grid gap-2 rounded-lg border border-[var(--color-border)] p-4 text-sm leading-6 text-[var(--color-text-secondary)]"
    >
      <h2 className="font-medium" id="usage-counting-title">
        {copy.title}
      </h2>
      <p>{copy.intro}</p>
      <details>
        <summary className="cursor-pointer">{copy.counted}</summary>
        <ul className="mt-1 list-disc pl-5">
          {Object.entries(usageEventCopy).map(([event, text]) => (
            <li key={event}>{text}</li>
          ))}
        </ul>
      </details>
      <p>{copy.who}</p>
      <p>{copy.notCovered}</p>
      <label className="mt-1 flex cursor-pointer items-center gap-2 font-medium text-[var(--color-text-primary)]">
        <input
          type="checkbox"
          checked={isOn}
          disabled={mutation.isPending}
          onChange={(event) => {
            setMessage(null);
            mutation.mutate(event.target.checked);
          }}
        />
        {copy.switchLabel}
      </label>
      <p>{copy.effect}</p>
      {message ? (
        <p
          className={
            message.isError
              ? "rounded-md border border-[var(--color-error-border)] bg-[var(--color-error-soft)] px-3 py-2 text-[var(--color-error)]"
              : "rounded-md border border-[var(--color-success-border)] bg-[var(--color-success-soft)] px-3 py-2 text-[var(--color-success)]"
          }
          role={message.isError ? "alert" : "status"}
        >
          {message.text}
        </p>
      ) : null}
    </section>
  );
}
