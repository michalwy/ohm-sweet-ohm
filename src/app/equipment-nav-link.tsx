"use client";

import { useQuery } from "@tanstack/react-query";

import { warrantiesEndingSoonText } from "@/app/equipment-copy";
import { SidebarPageLink, type SidebarPageLinkProps } from "@/app/sidebar-page-link";
import { localToday } from "@/lib/orderDateField";
import { countWarrantiesEndingSoonAction } from "@/server/equipment/equipmentActions";

const COUNT_STALE_TIME_MS = 5 * 60_000;

/**
 * The link to the equipment, with the number of warranties that end soon (#894); nothing beside it for none. The
 * browser asks, not the server that draws the menu: the day is the person's own, no page waits for the number, and
 * a save on the Equipment page has it read again.
 */
export function EquipmentNavLink(props: SidebarPageLinkProps) {
  const { workspaceSlug } = props;
  const today = localToday();
  const { data: count } = useQuery({
    queryKey: ["equipment", workspaceSlug, "warranties-ending", today],
    queryFn: async () => {
      const result = await countWarrantiesEndingSoonAction({ workspaceSlug, today });
      if (!result.ok) throw new Error(result.error);
      return result.data;
    },
    staleTime: COUNT_STALE_TIME_MS
  });

  return <SidebarPageLink {...props} notice={count ? { count, text: warrantiesEndingSoonText(count) } : undefined} />;
}
