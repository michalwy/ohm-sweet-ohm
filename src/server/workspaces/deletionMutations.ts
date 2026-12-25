import "server-only";

import type { Prisma } from "@/generated/prisma/client";
import { workspaceDb } from "@/server/db/prisma";
import { moveApiTokensOffWorkspace } from "@/server/api-tokens/apiTokens";
import { moveOAuthGrantsOffWorkspace } from "@/server/oauth/oauthServer";

export async function executeWorkspaceDeletion(
  workspaceId: string,
  triggeredBy: string
): Promise<void> {
  const workspace = await workspaceDb(workspaceId).workspace.findUnique({
    where: { id: workspaceId },
    select: { deletionScheduledAt: true }
  });

  if (!workspace) {
    console.log(
      JSON.stringify({ event: "workspace-deletion-skipped", reason: "already-deleted", workspaceId })
    );
    return;
  }

  if (!workspace.deletionScheduledAt) {
    console.log(
      JSON.stringify({ event: "workspace-deletion-skipped", reason: "not-scheduled", workspaceId })
    );
    return;
  }

  const start = performance.now();

  await workspaceDb(workspaceId).$transaction((tx) => deleteWorkspaceRows(tx, workspaceId));

  const durationMs = Math.round(performance.now() - start);
  console.log(
    JSON.stringify({ event: "workspace-deleted", workspaceId, triggeredBy, durationMs })
  );
}

/**
 * Deletes a workspace and everything in it, inside the caller's transaction. Shared by the
 * scheduled deletion above and the admin panel's immediate deletion (#324), so both remove exactly
 * the same rows.
 */
export async function deleteWorkspaceRows(
  tx: Prisma.TransactionClient,
  workspaceId: string
): Promise<void> {
  // Delete in dependency order to satisfy RESTRICT constraints.
  // workspace.delete() at the end cascades only what remains.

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

  // Attribute/AttributeChoiceOption are RESTRICT-referenced by these tables
  await tx.partAttributeValue.deleteMany({ where: { workspaceId } });
  await tx.workspaceAttribute.deleteMany({ where: { workspaceId } });
  await tx.categoryAttribute.deleteMany({ where: { workspaceId } });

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

  // A connected app that reaches other workspaces too must survive (#348): its pre-#348 column
  // cascades with the workspace it names, so it is moved to another workspace of its scope first.
  await moveOAuthGrantsOffWorkspace(tx, workspaceId);
  // The same for a personal API token that reaches other workspaces too (#349).
  await moveApiTokensOffWorkspace(tx, workspaceId);

  // Delete the workspace; remaining workspace-scoped tables (WorkspaceMember, Role,
  // ExchangeRate, integrations, etc.) are cleaned up by their CASCADE relations.
  await tx.workspace.delete({ where: { id: workspaceId } });
}
