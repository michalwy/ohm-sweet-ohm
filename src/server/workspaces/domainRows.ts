import "server-only";

import type { Prisma } from "@/generated/prisma/client";

/**
 * Deletes a workspace's domain data, inside the caller's transaction, in an order that satisfies
 * the RESTRICT constraints. Shared by the reset and by both ways of deleting a workspace, so a new
 * table gets its place in all of them at once.
 */
export async function deleteDomainRows(
  tx: Prisma.TransactionClient,
  workspaceId: string
): Promise<void> {
  // Items that RESTRICT deletion of Part and Organization
  await tx.purchaseOrderItem.deleteMany({ where: { purchaseOrder: { workspaceId } } });
  await tx.shoppingListItem.deleteMany({ where: { shoppingList: { workspaceId } } });
  // PurchaseOrder RESTRICT-references Organization (supplier)
  await tx.purchaseOrder.deleteMany({ where: { workspaceId } });
  await tx.shoppingList.deleteMany({ where: { workspaceId } });

  // InventoryEntry and PartLocationStock RESTRICT-reference StorageLocation
  await tx.inventoryEntry.deleteMany({ where: { workspaceId } });
  await tx.partLocationStock.deleteMany({ where: { workspaceId } });
  await tx.partConditionCost.deleteMany({ where: { workspaceId } });

  // Build.designRevision RESTRICT-references DesignRevision, and BuildLineAllocation/
  // BuildDesignatorAssignment RESTRICT-reference Part and StorageLocation, so builds must
  // go before designs, parts, and locations. Deleting a Build cascades its BuildLineItem,
  // BuildLineAllocation, and BuildDesignatorAssignment rows.
  await tx.build.deleteMany({ where: { workspaceId } });

  // Design.outputPart RESTRICT-references Part, so designs must go before parts.
  // Deleting a Design cascades its DesignRevision (and further BomLineItem/BomMatcher) rows.
  await tx.design.deleteMany({ where: { workspaceId } });

  // Attribute/AttributeChoiceOption are RESTRICT-referenced by these tables
  await tx.partAttributeValue.deleteMany({ where: { workspaceId } });
  await tx.workspaceAttribute.deleteMany({ where: { workspaceId } });
  await tx.categoryAttribute.deleteMany({ where: { workspaceId } });

  // Equipment cascades to its history and to the pieces of orders in it. It names organizations and locations, which would only be cleared
  // from it, so it goes before both.
  await tx.equipment.deleteMany({ where: { workspaceId } });

  // Files go with the records they belong to. Their contents stay marked as unused (StoredObject), and the
  // worker takes them out of the file store.
  await tx.storedFile.deleteMany({ where: { workspaceId } });

  // Part RESTRICT-references Unit and Organization
  await tx.part.deleteMany({ where: { workspaceId } });

  // PartCategoryClosure must go before PartCategory (cascade ancestor/descendant)
  await tx.partCategoryClosure.deleteMany({ where: { workspaceId } });

  // Null out self-referential parentId to avoid RESTRICT on hierarchical delete,
  // then delete all categories and locations in one shot.
  await tx.partCategory.updateMany({ where: { workspaceId }, data: { parentId: null, valueAttributeId: null } });
  await tx.partCategory.deleteMany({ where: { workspaceId } });

  await tx.storageLocation.updateMany({ where: { workspaceId }, data: { parentId: null } });
  await tx.storageLocation.deleteMany({ where: { workspaceId } });

  // Attribute cascades to AttributeChoiceOption
  await tx.attribute.deleteMany({ where: { workspaceId } });

  // Unit and Organization are now free of RESTRICT references
  await tx.unit.deleteMany({ where: { workspaceId } });
  // Organization cascades to OrganizationRole and SupplierManufacturerMappingStat
  await tx.organization.deleteMany({ where: { workspaceId } });
}
