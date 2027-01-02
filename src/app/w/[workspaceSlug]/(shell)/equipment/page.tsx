import { notFound, redirect } from "next/navigation";

import { EquipmentClient } from "@/app/equipment-client";
import { actorHasPermission } from "@/server/access-control/actor";
import { getCurrentSession, getCurrentWorkspaceContextBySlug } from "@/server/auth/currentContext";
import { listEquipment } from "@/server/equipment/equipment";
import { visibleTo } from "@/server/equipment/equipmentApi";
import { readFileStoreSetting } from "@/server/files/fileStoreSetting";
import { getStorageLocations } from "@/server/inventory/locationMutations";

export const dynamic = "force-dynamic";

type EquipmentPageProps = {
  params: Promise<{ workspaceSlug: string }>;
  searchParams?: Promise<{ selectedEquipmentId?: string }>;
};

export default async function EquipmentPage({ params, searchParams }: EquipmentPageProps) {
  const { workspaceSlug } = await params;
  const resolvedSearchParams = await searchParams;
  const session = await getCurrentSession();

  if (!session) {
    redirect("/sign-in");
  }

  const context = await getCurrentWorkspaceContextBySlug(workspaceSlug);

  // Nor is it in the menu then (`workspace-pages.ts`).
  if (!context || !actorHasPermission(context, "equipment:read")) {
    notFound();
  }

  const workspaceId = context.workspace.id;
  const { setting: fileStore } = readFileStoreSetting();
  const canReadLocations = actorHasPermission(context, "locations:read");
  const [initialPage, locations] = await Promise.all([
    // What the page shows until a filter says otherwise.
    listEquipment({ workspaceId })
      .then((page) => ({ ...page, items: page.items.map((item) => visibleTo(context, item)) }))
      .catch(() => undefined),
    canReadLocations ? getStorageLocations(workspaceId).catch(() => []) : []
  ]);

  return (
    <EquipmentClient
      canReadLocations={canReadLocations}
      canReadPurchases={actorHasPermission(context, "purchase-orders:read")}
      canWrite={actorHasPermission(context, "equipment:write")}
      files={fileStore && { maxBytes: fileStore.maxFileBytes }}
      initialPage={initialPage}
      initialSelectedId={resolvedSearchParams?.selectedEquipmentId}
      locations={locations}
      priceDefaults={{
        currency: context.workspace.primaryCurrency,
        priceMode: context.workspace.defaultPriceEntryMode === "gross" ? "gross" : "net",
        taxRate: context.workspace.defaultTaxRate?.toString() ?? null
      }}
      workspaceSlug={workspaceSlug}
    />
  );
}
