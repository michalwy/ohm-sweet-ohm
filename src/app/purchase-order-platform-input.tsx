"use client";

import { useQuery } from "@tanstack/react-query";

import { getPurchaseOrderPlatformsForWorkspace } from "@/server/purchase-orders/purchaseOrderActions";

/**
 * The purchase order's platform (#435): the marketplace a purchase went through, next to the
 * seller. Free text, suggesting the platforms earlier orders used so one platform keeps one name.
 */
export function PurchaseOrderPlatformInput({
  workspaceSlug,
  id,
  label,
  placeholder,
  defaultValue
}: {
  workspaceSlug: string;
  id: string;
  label: string;
  placeholder: string;
  defaultValue?: string | null;
}) {
  const { data: platforms } = usePurchaseOrderPlatforms(workspaceSlug);
  const listId = `${id}-suggestions`;

  return (
    <div className="grid gap-2">
      <label className="text-sm font-medium text-[var(--color-text-secondary)]" htmlFor={id}>
        {label}
      </label>
      <input
        id={id}
        name="platform"
        list={listId}
        autoComplete="off"
        maxLength={100}
        placeholder={placeholder}
        defaultValue={defaultValue ?? ""}
        className="min-h-10 rounded-md border border-[var(--color-border-strong)] bg-[var(--color-bg-elevated)] px-3 py-1.5 text-sm text-[var(--color-text-primary)] outline-none transition hover:border-[var(--color-border-hover)] focus:border-[var(--color-border-hover)] focus:ring-2 focus:ring-[var(--color-ring)]"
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
