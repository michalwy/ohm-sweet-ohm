import "server-only";

import { workspaceDb } from "@/server/db/prisma";
import { normalizeSourceManufacturerKey } from "@/server/integrations/matchingKeys";
import type { SupplierProviderKey } from "@/server/integrations/types";
import { normalizeOrganizationName } from "@/server/organizations/organizations";

type PartIdentity = { catalogNumber: string; manufacturerId: string; manufacturer: { name: string } };
type ProductIdentity = { catalogNumber: string; manufacturerName: string };

/**
 * Which product of a supplier's answer is a part of the workspace: one with the part's catalog
 * number (ignoring case) and its manufacturer, by the same name or, failing that, by a supplier's
 * manufacturer that the workspace's stored matching maps to it. The number alone is not enough:
 * several manufacturers make parts with the same number, and what is saved from the answer (#630,
 * #708) would be another product's.
 */
export async function getSupplierProductFinder(
  workspaceId: string,
  provider: SupplierProviderKey,
  parts: readonly PartIdentity[]
): Promise<<T extends ProductIdentity>(part: PartIdentity, products: readonly T[]) => T | undefined> {
  const mappings = await workspaceDb(workspaceId).supplierManufacturerMappingStat.findMany({
    where: {
      workspaceId,
      provider,
      targetManufacturerId: { in: [...new Set(parts.map((part) => part.manufacturerId))] }
    },
    select: { sourceManufacturerKey: true, targetManufacturerId: true }
  });

  return (part, products) => {
    const sameNumber = products.filter(
      (product) => product.catalogNumber.toLowerCase() === part.catalogNumber.toLowerCase()
    );

    return (
      sameNumber.find(
        (product) =>
          normalizeOrganizationName(product.manufacturerName) === normalizeOrganizationName(part.manufacturer.name)
      ) ??
      sameNumber.find((product) =>
        mappings.some(
          (mapping) =>
            mapping.targetManufacturerId === part.manufacturerId &&
            mapping.sourceManufacturerKey === normalizeSourceManufacturerKey(product.manufacturerName)
        )
      )
    );
  };
}
