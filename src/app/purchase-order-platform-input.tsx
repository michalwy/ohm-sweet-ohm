"use client";

import type { ChangeEvent } from "react";
import { useQuery } from "@tanstack/react-query";

import { LabelWithError } from "@/app/dialog-shell";
import { getPurchaseOrderPlatformsForWorkspace } from "@/server/purchase-orders/purchaseOrderActions";

/**
 * The purchase order's platform (#435), or the one a supplier's orders start with (#782): the marketplace a purchase went through, next to the
 * seller. Free text, suggesting the platforms earlier orders used so one platform keeps one name.
 */
export function PurchaseOrderPlatformInput({
  workspaceSlug,
  id,
  label,
  error,
  name = "platform",
  placeholder,
  defaultValue,
  value,
  onValueChange
}: {
  workspaceSlug: string;
  id: string;
  label: string;
  error?: string;
  name?: string;
  placeholder: string;
  defaultValue?: string | null;
  /** With `onValueChange`, for a form that holds the value itself. */
  value?: string;
  onValueChange?: (value: string) => void;
}) {
  const { data: platforms } = usePurchaseOrderPlatforms(workspaceSlug);
  const listId = `${id}-suggestions`;

  return (
    <div className="grid grid-cols-1 content-start gap-2">
      <LabelWithError error={error} htmlFor={id}>
        {label}
      </LabelWithError>
      <input
        aria-invalid={error ? true : undefined}
        id={id}
        name={name}
        list={listId}
        autoComplete="off"
        maxLength={100}
        placeholder={placeholder}
        {...(onValueChange
          ? { value, onChange: (event: ChangeEvent<HTMLInputElement>) => onValueChange(event.target.value) }
          : { defaultValue: defaultValue ?? "" })}
        className="min-h-10 w-full rounded-md border border-[var(--color-border-strong)] bg-[var(--color-bg-elevated)] px-3 py-1.5 text-sm text-[var(--color-text-primary)] outline-none transition hover:border-[var(--color-border-hover)] focus:border-[var(--color-border-hover)] focus:ring-2 focus:ring-[var(--color-ring)]"
      />
      <datalist id={listId}>
        {(platforms ?? []).map((platform) => (
          <option key={platform} value={platform} />
        ))}
      </datalist>
    </div>
  );
}

/** The platforms earlier orders went through, by name. */
export function usePurchaseOrderPlatforms(workspaceSlug: string) {
  return useQuery({
    queryKey: ["purchase-order-platforms", workspaceSlug],
    queryFn: async () => {
      const result = await getPurchaseOrderPlatformsForWorkspace({ workspaceSlug });
      return result.ok ? result.data : [];
    },
    staleTime: 30_000
  });
}
