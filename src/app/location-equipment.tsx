"use client";

import { useQuery } from "@tanstack/react-query";

import type { Loaded } from "@/app/detail-tab-content";
import { DetailMessage } from "@/app/detail-panel";
import { EquipmentLink } from "@/app/entity-links";
import { equipmentCopy, equipmentStateNames } from "@/app/equipment-copy";
import { EquipmentStateBadge } from "@/app/equipment-state-badge";
import { InnerList, type InnerListColumn } from "@/app/inner-list";
import { OneLineCell } from "@/app/list-table-cell";
import { getEquipmentAtLocationAction } from "@/server/equipment/equipmentActions";
import type { EquipmentRecord } from "@/server/equipment/equipment";

const copy = equipmentCopy.atLocation;

/** What is kept in a location, null while none is open or for somebody who may not see equipment. */
export function useEquipmentAtLocation(workspaceSlug: string, locationId: string | null, includeSublocations: boolean) {
  return useQuery({
    queryKey: ["equipment", workspaceSlug, "at-location", locationId, includeSublocations],
    queryFn: async () => {
      const result = await getEquipmentAtLocationAction({
        workspaceSlug,
        locationId: locationId!,
        includeSublocations
      });
      if (!result.ok) throw new Error(result.error);
      return result.data;
    },
    enabled: locationId !== null
  });
}

/** The equipment kept in a location, beside its parts in the location's preview (#894). */
export function LocationEquipment({
  equipment,
  includeSublocations
}: {
  equipment: Loaded<EquipmentRecord[]>;
  includeSublocations: boolean;
}) {
  if (equipment.isError) return <DetailMessage>{copy.loadError}</DetailMessage>;
  if (!equipment.data) return <DetailMessage>{copy.loading}</DetailMessage>;
  if (equipment.data.length === 0) {
    return <DetailMessage>{includeSublocations ? copy.emptyWithSublocations : copy.empty}</DetailMessage>;
  }

  const columns: InnerListColumn<EquipmentRecord>[] = [
    {
      id: "name",
      label: equipmentCopy.name,
      grows: true,
      defaultWidth: 180,
      sortBy: (row) => row.name,
      cell: (row) => (
        <>
          <div className="font-medium text-[var(--color-text-primary)]">
            <EquipmentLink equipmentId={row.id} name={row.name} />
          </div>
          <div className="text-xs text-[var(--color-text-muted)]">
            {[row.manufacturerName, row.model].filter(Boolean).join(" ")}
          </div>
        </>
      )
    },
    {
      id: "location",
      label: equipmentCopy.location,
      defaultWidth: 160,
      // Without the sublocations every row is of the location itself.
      isAbsent: !includeSublocations,
      sortBy: (row) => row.locationPath,
      cell: (row) => row.locationPath
    },
    {
      id: "category",
      label: equipmentCopy.category,
      defaultWidth: 160,
      sortBy: (row) => row.category,
      cell: (row) => <OneLineCell value={row.category} />
    },
    {
      id: "state",
      label: equipmentCopy.state,
      defaultWidth: 110,
      sortBy: (row) => equipmentStateNames[row.state],
      cell: (row) => <EquipmentStateBadge state={row.state} />
    },
    {
      id: "quantity",
      label: equipmentCopy.quantity,
      align: "right",
      defaultWidth: 90,
      sortBy: (row) => row.quantity,
      cell: (row) => row.quantity
    }
  ];

  return (
    <InnerList
      alignTop
      columns={columns}
      getRowKey={(row) => row.id}
      label={copy.tab}
      listKey="location-equipment"
      rows={equipment.data}
    />
  );
}
