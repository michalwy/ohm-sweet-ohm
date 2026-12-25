import "server-only";

import type { PartLifecycleStatus } from "@/lib/partLifecycle";
import { actorHasPermission, type WorkspaceActor } from "@/server/access-control/actor";
import { workspaceDb } from "@/server/db/prisma";
import { normalizeSourceManufacturerKey } from "@/server/integrations/matchingKeys";
import type { SupplierPartSearchItem } from "@/server/integrations/types";
import { normalizeOrganizationName } from "@/server/organizations/organizations";

/**
 * Fills in the lifecycle status of the workspace's parts among a DigiKey answer's products (#630),
 * only where it is empty: a status that is set, by the user or by an earlier answer, is never
 * changed (the owner, 2026-12-25). It reads an answer OSO already has and asks DigiKey nothing.
 *
 * A product is a part when it has the part's catalog number (ignoring case) and its manufacturer:
 * the same name, or a DigiKey manufacturer the workspace's stored matching maps to it. The number
 * alone is not enough, as several manufacturers make parts with the same number and a wrong status
 * would stay. `onlyPartId` limits it to one part.
 *
 * It writes a part, so it does nothing for an actor without `parts:write` (looking up a supplier
 * SKU needs only `purchase-orders:read`). Never throws: a lookup's answer stands whether or not a
 * status could be saved. Returns the ids of the parts filled in.
 */
export async function fillLifecycleStatusFromDigiKey(
  actor: WorkspaceActor,
  input: {
    items: ReadonlyArray<Pick<SupplierPartSearchItem, "manufacturerName" | "catalogNumber" | "lifecycleStatus">>;
    onlyPartId?: string;
  }
): Promise<string[]> {
  if (!actorHasPermission(actor, "parts:write") || !input.items.some((item) => item.lifecycleStatus)) {
    return [];
  }

  const workspaceId = actor.workspace.id;
  const db = workspaceDb(workspaceId);

  try {
    const parts = await db.part.findMany({
      where: {
        workspaceId,
        lifecycleStatus: null,
        ...(input.onlyPartId ? { id: input.onlyPartId } : {}),
        OR: input.items.map((item) => ({
          catalogNumber: { equals: item.catalogNumber, mode: "insensitive" as const }
        }))
      },
      select: { id: true, catalogNumber: true, manufacturerId: true, manufacturer: { select: { name: true } } }
    });

    if (parts.length === 0) {
      return [];
    }

    const mappings = await db.supplierManufacturerMappingStat.findMany({
      where: {
        workspaceId,
        provider: "digikey",
        targetManufacturerId: { in: [...new Set(parts.map((part) => part.manufacturerId))] }
      },
      select: { sourceManufacturerKey: true, targetManufacturerId: true }
    });
    const partIdsByStatus = new Map<PartLifecycleStatus, string[]>();

    for (const part of parts) {
      const sameNumber = input.items.filter(
        (item) => item.catalogNumber.toLowerCase() === part.catalogNumber.toLowerCase()
      );
      const product =
        sameNumber.find(
          (item) =>
            normalizeOrganizationName(item.manufacturerName) === normalizeOrganizationName(part.manufacturer.name)
        ) ??
        sameNumber.find((item) =>
          mappings.some(
            (mapping) =>
              mapping.targetManufacturerId === part.manufacturerId &&
              mapping.sourceManufacturerKey === normalizeSourceManufacturerKey(item.manufacturerName)
          )
        );

      if (product?.lifecycleStatus) {
        const ids = partIdsByStatus.get(product.lifecycleStatus) ?? [];
        partIdsByStatus.set(product.lifecycleStatus, [...ids, part.id]);
      }
    }

    const filled: string[] = [];

    for (const [lifecycleStatus, ids] of partIdsByStatus) {
      // "Still empty" is part of the write, so a status set in the meantime is kept.
      const written = await db.part.updateManyAndReturn({
        where: { workspaceId, id: { in: ids }, lifecycleStatus: null },
        data: { lifecycleStatus },
        select: { id: true }
      });
      filled.push(...written.map((part) => part.id));
    }

    return filled;
  } catch (error) {
    console.error("[digikeyLifecycleFill] Saving a DigiKey answer's lifecycle statuses failed:", error);
    return [];
  }
}
