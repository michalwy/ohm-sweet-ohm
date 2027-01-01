"use client";

import { useEffect, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { ComboboxBase } from "@/app/combobox-base";
import { supplierPickerCopy } from "@/app/supplier-picker-copy";
import {
  addSupplierByNameForWorkspace,
  findSupplierToAddForWorkspace
} from "@/server/organizations/organizationActions";
import { searchSupplierOrganizationsForWorkspace } from "@/server/purchase-orders/purchaseOrderActions";

type SupplierOption = {
  id: string;
  name: string;
  currency: string | null;
  defaultPriceEntryMode: string | null;
  defaultTaxRate: string | null;
  defaultPlatform: string | null;
};

/** The last entry of the list, for a typed name no supplier has. */
type NewSupplierOption = { id: "new-supplier"; name: string; organizationExists: boolean };

type SupplierPickerComboboxProps = {
  workspaceSlug: string;
  inputId: string;
  placeholder: string;
  noItemsLabel: string;
  loadingLabel: string;
  initialValue?: { id: string; name: string } | null;
  disabled?: boolean;
  /** Offers to add a typed name that is no supplier yet, to a person who may change organizations. */
  offersNew?: boolean;
  /** `added`: the supplier was added from this field just now, so its empty defaults say nothing. */
  onSupplierSelect?: (supplier: SupplierOption, added: boolean) => void;
  /** Typing over a chosen supplier leaves none. */
  onSupplierClear?: () => void;
  isInvalid?: boolean;
  /** As high as the other fields of a filter bar. */
  isCompact?: boolean;
};

export function SupplierPickerCombobox({
  workspaceSlug,
  inputId,
  placeholder,
  noItemsLabel,
  loadingLabel,
  initialValue,
  disabled,
  offersNew = false,
  onSupplierSelect,
  onSupplierClear,
  isInvalid,
  isCompact = false,
}: SupplierPickerComboboxProps) {
  const [inputValue, setInputValue] = useState(initialValue?.name ?? "");
  const [selectedId, setSelectedId] = useState(initialValue?.id ?? "");
  const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [debouncedQuery, setDebouncedQuery] = useState("");
  const [isDebouncing, setIsDebouncing] = useState(false);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setInputValue(initialValue?.name ?? "");
    setSelectedId(initialValue?.id ?? "");
  }, [initialValue?.id, initialValue?.name]);

  function scheduleDebounce(value: string) {
    setIsDebouncing(true);
    if (debounceRef.current) clearTimeout(debounceRef.current);
    debounceRef.current = setTimeout(() => {
      // As names are stored, so repeated spaces do not hide a supplier.
      setDebouncedQuery(value.trim().replace(/\s+/g, " "));
      setIsDebouncing(false);
    }, 300);
  }

  const queryClient = useQueryClient();
  const addSupplier = useMutation({
    mutationFn: async (name: string) => {
      const result = await addSupplierByNameForWorkspace({ workspaceSlug, name });
      if (result.ok) {
        void queryClient.invalidateQueries({ queryKey: ["supplier-search", workspaceSlug] });
        void queryClient.invalidateQueries({ queryKey: ["organizations", workspaceSlug] });
      }
      return result;
    }
  });

  function selectSupplier(supplier: SupplierOption, added: boolean) {
    setInputValue(supplier.name);
    setSelectedId(supplier.id);
    onSupplierSelect?.(supplier, added);
  }

  const { data, isFetching } = useQuery({
    queryKey: ["supplier-search", workspaceSlug, debouncedQuery],
    queryFn: async () => {
      const result = await searchSupplierOrganizationsForWorkspace({
        workspaceSlug,
        searchQuery: debouncedQuery || undefined
      });
      return result.ok ? result.data : [];
    },
    staleTime: 30_000,
  });

  // Asked beside the search, and shown with its answer: "no matching suppliers" must not come first.
  const newSupplierQuery = useQuery({
    queryKey: ["supplier-search", workspaceSlug, "to-add", debouncedQuery],
    queryFn: async () => {
      const result = await findSupplierToAddForWorkspace({ workspaceSlug, name: debouncedQuery });
      return result.ok ? result.data : null;
    },
    enabled: offersNew && !disabled && debouncedQuery !== "",
    staleTime: 30_000,
  });

  const isLoading = isDebouncing || isFetching || newSupplierQuery.isFetching;
  const newSupplier = newSupplierQuery.data;
  const items: Array<SupplierOption | NewSupplierOption> = isDebouncing
    ? []
    : [
        ...(data ?? []),
        ...(newSupplier && !isFetching ? [{ id: "new-supplier" as const, ...newSupplier }] : [])
      ];

  return (
    <div className="relative">
      <input type="hidden" name="supplierId" value={selectedId} />
      <ComboboxBase
        inputId={inputId}
        inputValue={inputValue}
        inputAriaInvalid={isInvalid}
        isCompact={isCompact}
        placeholder={placeholder}
        disabled={disabled || addSupplier.isPending}
        openGate={!selectedId}
        isLoading={isLoading}
        noItemsLabel={noItemsLabel}
        loadingLabel={loadingLabel}
        items={items}
        renderItem={(item, isActive) => (
          <div
            className={`min-h-9 w-full rounded-md px-3 py-1.5 text-left text-sm transition ${
              isActive
                ? "bg-[var(--color-accent-soft)] font-semibold text-[var(--color-text-primary)]"
                : "text-[var(--color-text-secondary)] hover:bg-[var(--color-bg-hover)]"
            }`}
          >
            {"organizationExists" in item ? (
              <>
                {(item.organizationExists
                  ? supplierPickerCopy.useAsSupplier
                  : supplierPickerCopy.createSupplier
                ).replace("{name}", () => item.name)}
                {item.organizationExists ? (
                  <span className="block text-xs font-normal text-[var(--color-text-muted)]">
                    {supplierPickerCopy.useAsSupplierHint}
                  </span>
                ) : null}
              </>
            ) : (
              item.name
            )}
          </div>
        )}
        onInputChange={(next) => {
          setInputValue(next);
          setSelectedId("");
          onSupplierClear?.();
          addSupplier.reset();
          scheduleDebounce(next);
        }}
        onItemSelect={(item) => {
          if (!("organizationExists" in item)) {
            selectSupplier(item, false);
            return;
          }
          // The callback runs only while this field is still on the page.
          addSupplier.mutate(item.name, {
            onSuccess: (result) => {
              if (result.ok) selectSupplier(result.data, true);
            }
          });
        }}
      />
      {addSupplier.data?.ok === false ? (
        <p className="mt-1 text-xs text-[var(--color-error)]" role="alert">
          {supplierPickerCopy.addFailed}
        </p>
      ) : null}
    </div>
  );
}
