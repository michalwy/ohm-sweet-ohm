"use client";

import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";

import { orderEquipmentCopy as copy } from "@/app/order-equipment-copy";
import { SearchSelect } from "@/app/search-select";
import { getEquipmentToAddToAction } from "@/server/equipment/equipmentActions";

/**
 * The equipment record that more is bought of or that a delivery is added to (#895). Offered are those that
 * work and have no serial number: one with a number is a single device.
 */
export function EquipmentRecordSelect({
  known,
  name,
  none,
  selectedId,
  workspaceSlug,
  onSelect
}: {
  /** A record that is named already, whether or not it would be offered. */
  known?: { id: string; name: string } | null;
  /** Starts the ids; a label is for `${name}-button`. */
  name: string;
  /** What choosing none is called, where it is a choice. */
  none?: string;
  selectedId: string;
  workspaceSlug: string;
  onSelect: (record: { id: string; name: string } | null) => void;
}) {
  const { data } = useQuery({
    queryKey: ["equipment", workspaceSlug, "to-add-to"],
    queryFn: async () => {
      const result = await getEquipmentToAddToAction({ workspaceSlug });
      return result.ok ? result.data : [];
    }
  });
  const options = useMemo(() => {
    const records = (data ?? []).map(({ id, name: recordName, quantity, locationPath }) => ({
      id,
      name: recordName,
      detail: (locationPath ? copy.recordOptionAt : copy.recordOption)
        .replace("{quantity}", String(quantity))
        .replace("{location}", () => locationPath ?? "")
    }));
    return [
      ...(none ? [{ id: "", name: none }] : []),
      ...(known && !records.some(({ id }) => id === known.id) ? [known] : []),
      ...records
    ];
  }, [data, known, none]);

  return (
    <SearchSelect
      buttonClassName="grid min-h-8 w-full flex-1 grid-cols-[1fr_auto] items-center gap-2 rounded-md border border-[var(--color-border-strong)] bg-[var(--color-bg-elevated)] px-2 py-1 text-left text-sm text-[var(--color-text-primary)] outline-none transition hover:border-[var(--color-border-hover)] focus:ring-2 focus:ring-[var(--color-ring)]"
      copy={{ placeholder: copy.chooseRecord, search: copy.search, noMatches: copy.noMatches }}
      name={name}
      options={options}
      selectedId={selectedId}
      onSelectedIdChange={(id) => {
        const record = id ? options.find((option) => option.id === id) : undefined;
        onSelect(record ? { id: record.id, name: record.name } : null);
      }}
    />
  );
}
