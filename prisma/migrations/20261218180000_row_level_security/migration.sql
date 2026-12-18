-- Workspace isolation enforced by the database (#554, ADR 0047).
--
-- Every table that holds a workspace's data gets row-level security: a row can be read or written
-- only by a session that acts for its workspace. A session says who it acts for with a setting that
-- lasts for one transaction:
--
--   oso.workspace_id    the workspace it acts for          (policy workspace_scope: read and write)
--   oso.user_id         the person it reads as             (policy user_scope: read only)
--   oso.instance_task   a named read across workspaces     (one read-only policy per task)
--
-- With none of them set, a session of a role that is bound by the policies reads no workspace row
-- and writes none.
--
-- Expand only. No row is changed or dropped, no column, table or index is touched, and no role is
-- created or named: which roles exist, and what they are called, is the installation's own
-- (several installations may share one server). The policies bind every role except the tables'
-- owner (row security is enabled, not forced), so the release before this one, which connects as
-- the owner, works against this schema exactly as it did.
--
-- A table added later needs its policy in the migration that creates it; the direct database test
-- fails for a table that has none and is not listed as the instance's own.

-- 1. The workspace itself.

ALTER TABLE "Workspace" ENABLE ROW LEVEL SECURITY;

CREATE POLICY workspace_scope ON "Workspace"
  USING ("id" = current_setting('oso.workspace_id', true))
  WITH CHECK ("id" = current_setting('oso.workspace_id', true));

-- 2. Tables that carry their workspace.

ALTER TABLE "AppliedRequest" ENABLE ROW LEVEL SECURITY;

CREATE POLICY workspace_scope ON "AppliedRequest"
  USING ("workspaceId" = current_setting('oso.workspace_id', true))
  WITH CHECK ("workspaceId" = current_setting('oso.workspace_id', true));

ALTER TABLE "Attribute" ENABLE ROW LEVEL SECURITY;

CREATE POLICY workspace_scope ON "Attribute"
  USING ("workspaceId" = current_setting('oso.workspace_id', true))
  WITH CHECK ("workspaceId" = current_setting('oso.workspace_id', true));

ALTER TABLE "BomLineItem" ENABLE ROW LEVEL SECURITY;

CREATE POLICY workspace_scope ON "BomLineItem"
  USING ("workspaceId" = current_setting('oso.workspace_id', true))
  WITH CHECK ("workspaceId" = current_setting('oso.workspace_id', true));

ALTER TABLE "BomMatcher" ENABLE ROW LEVEL SECURITY;

CREATE POLICY workspace_scope ON "BomMatcher"
  USING ("workspaceId" = current_setting('oso.workspace_id', true))
  WITH CHECK ("workspaceId" = current_setting('oso.workspace_id', true));

ALTER TABLE "Build" ENABLE ROW LEVEL SECURITY;

CREATE POLICY workspace_scope ON "Build"
  USING ("workspaceId" = current_setting('oso.workspace_id', true))
  WITH CHECK ("workspaceId" = current_setting('oso.workspace_id', true));

ALTER TABLE "BuildDesignatorAssignment" ENABLE ROW LEVEL SECURITY;

CREATE POLICY workspace_scope ON "BuildDesignatorAssignment"
  USING ("workspaceId" = current_setting('oso.workspace_id', true))
  WITH CHECK ("workspaceId" = current_setting('oso.workspace_id', true));

ALTER TABLE "BuildLineAllocation" ENABLE ROW LEVEL SECURITY;

CREATE POLICY workspace_scope ON "BuildLineAllocation"
  USING ("workspaceId" = current_setting('oso.workspace_id', true))
  WITH CHECK ("workspaceId" = current_setting('oso.workspace_id', true));

ALTER TABLE "BuildLineItem" ENABLE ROW LEVEL SECURITY;

CREATE POLICY workspace_scope ON "BuildLineItem"
  USING ("workspaceId" = current_setting('oso.workspace_id', true))
  WITH CHECK ("workspaceId" = current_setting('oso.workspace_id', true));

ALTER TABLE "BuildUnitReceipt" ENABLE ROW LEVEL SECURITY;

CREATE POLICY workspace_scope ON "BuildUnitReceipt"
  USING ("workspaceId" = current_setting('oso.workspace_id', true))
  WITH CHECK ("workspaceId" = current_setting('oso.workspace_id', true));

ALTER TABLE "CategoryAttribute" ENABLE ROW LEVEL SECURITY;

CREATE POLICY workspace_scope ON "CategoryAttribute"
  USING ("workspaceId" = current_setting('oso.workspace_id', true))
  WITH CHECK ("workspaceId" = current_setting('oso.workspace_id', true));

ALTER TABLE "Design" ENABLE ROW LEVEL SECURITY;

CREATE POLICY workspace_scope ON "Design"
  USING ("workspaceId" = current_setting('oso.workspace_id', true))
  WITH CHECK ("workspaceId" = current_setting('oso.workspace_id', true));

ALTER TABLE "DesignRevision" ENABLE ROW LEVEL SECURITY;

CREATE POLICY workspace_scope ON "DesignRevision"
  USING ("workspaceId" = current_setting('oso.workspace_id', true))
  WITH CHECK ("workspaceId" = current_setting('oso.workspace_id', true));

ALTER TABLE "InventoryEntry" ENABLE ROW LEVEL SECURITY;

CREATE POLICY workspace_scope ON "InventoryEntry"
  USING ("workspaceId" = current_setting('oso.workspace_id', true))
  WITH CHECK ("workspaceId" = current_setting('oso.workspace_id', true));

ALTER TABLE "Organization" ENABLE ROW LEVEL SECURITY;

CREATE POLICY workspace_scope ON "Organization"
  USING ("workspaceId" = current_setting('oso.workspace_id', true))
  WITH CHECK ("workspaceId" = current_setting('oso.workspace_id', true));

ALTER TABLE "Part" ENABLE ROW LEVEL SECURITY;

CREATE POLICY workspace_scope ON "Part"
  USING ("workspaceId" = current_setting('oso.workspace_id', true))
  WITH CHECK ("workspaceId" = current_setting('oso.workspace_id', true));

ALTER TABLE "PartAttributeValue" ENABLE ROW LEVEL SECURITY;

CREATE POLICY workspace_scope ON "PartAttributeValue"
  USING ("workspaceId" = current_setting('oso.workspace_id', true))
  WITH CHECK ("workspaceId" = current_setting('oso.workspace_id', true));

ALTER TABLE "PartCategory" ENABLE ROW LEVEL SECURITY;

CREATE POLICY workspace_scope ON "PartCategory"
  USING ("workspaceId" = current_setting('oso.workspace_id', true))
  WITH CHECK ("workspaceId" = current_setting('oso.workspace_id', true));

ALTER TABLE "PartCategoryClosure" ENABLE ROW LEVEL SECURITY;

CREATE POLICY workspace_scope ON "PartCategoryClosure"
  USING ("workspaceId" = current_setting('oso.workspace_id', true))
  WITH CHECK ("workspaceId" = current_setting('oso.workspace_id', true));

ALTER TABLE "PartLocationStock" ENABLE ROW LEVEL SECURITY;

CREATE POLICY workspace_scope ON "PartLocationStock"
  USING ("workspaceId" = current_setting('oso.workspace_id', true))
  WITH CHECK ("workspaceId" = current_setting('oso.workspace_id', true));

ALTER TABLE "PartSupplierPrice" ENABLE ROW LEVEL SECURITY;

CREATE POLICY workspace_scope ON "PartSupplierPrice"
  USING ("workspaceId" = current_setting('oso.workspace_id', true))
  WITH CHECK ("workspaceId" = current_setting('oso.workspace_id', true));

ALTER TABLE "PartSupplierPriceCheck" ENABLE ROW LEVEL SECURITY;

CREATE POLICY workspace_scope ON "PartSupplierPriceCheck"
  USING ("workspaceId" = current_setting('oso.workspace_id', true))
  WITH CHECK ("workspaceId" = current_setting('oso.workspace_id', true));

ALTER TABLE "PurchaseOrder" ENABLE ROW LEVEL SECURITY;

CREATE POLICY workspace_scope ON "PurchaseOrder"
  USING ("workspaceId" = current_setting('oso.workspace_id', true))
  WITH CHECK ("workspaceId" = current_setting('oso.workspace_id', true));

ALTER TABLE "Role" ENABLE ROW LEVEL SECURITY;

CREATE POLICY workspace_scope ON "Role"
  USING ("workspaceId" = current_setting('oso.workspace_id', true))
  WITH CHECK ("workspaceId" = current_setting('oso.workspace_id', true));

ALTER TABLE "ShoppingList" ENABLE ROW LEVEL SECURITY;

CREATE POLICY workspace_scope ON "ShoppingList"
  USING ("workspaceId" = current_setting('oso.workspace_id', true))
  WITH CHECK ("workspaceId" = current_setting('oso.workspace_id', true));

ALTER TABLE "StorageLocation" ENABLE ROW LEVEL SECURITY;

CREATE POLICY workspace_scope ON "StorageLocation"
  USING ("workspaceId" = current_setting('oso.workspace_id', true))
  WITH CHECK ("workspaceId" = current_setting('oso.workspace_id', true));

ALTER TABLE "SupplierAttributeIgnoreStat" ENABLE ROW LEVEL SECURITY;

CREATE POLICY workspace_scope ON "SupplierAttributeIgnoreStat"
  USING ("workspaceId" = current_setting('oso.workspace_id', true))
  WITH CHECK ("workspaceId" = current_setting('oso.workspace_id', true));

ALTER TABLE "SupplierAttributeMappingStat" ENABLE ROW LEVEL SECURITY;

CREATE POLICY workspace_scope ON "SupplierAttributeMappingStat"
  USING ("workspaceId" = current_setting('oso.workspace_id', true))
  WITH CHECK ("workspaceId" = current_setting('oso.workspace_id', true));

ALTER TABLE "SupplierCategoryMappingStat" ENABLE ROW LEVEL SECURITY;

CREATE POLICY workspace_scope ON "SupplierCategoryMappingStat"
  USING ("workspaceId" = current_setting('oso.workspace_id', true))
  WITH CHECK ("workspaceId" = current_setting('oso.workspace_id', true));

ALTER TABLE "SupplierManufacturerMappingStat" ENABLE ROW LEVEL SECURITY;

CREATE POLICY workspace_scope ON "SupplierManufacturerMappingStat"
  USING ("workspaceId" = current_setting('oso.workspace_id', true))
  WITH CHECK ("workspaceId" = current_setting('oso.workspace_id', true));

ALTER TABLE "Unit" ENABLE ROW LEVEL SECURITY;

CREATE POLICY workspace_scope ON "Unit"
  USING ("workspaceId" = current_setting('oso.workspace_id', true))
  WITH CHECK ("workspaceId" = current_setting('oso.workspace_id', true));

ALTER TABLE "WorkspaceAttribute" ENABLE ROW LEVEL SECURITY;

CREATE POLICY workspace_scope ON "WorkspaceAttribute"
  USING ("workspaceId" = current_setting('oso.workspace_id', true))
  WITH CHECK ("workspaceId" = current_setting('oso.workspace_id', true));

ALTER TABLE "WorkspaceDigiKeyIntegration" ENABLE ROW LEVEL SECURITY;

CREATE POLICY workspace_scope ON "WorkspaceDigiKeyIntegration"
  USING ("workspaceId" = current_setting('oso.workspace_id', true))
  WITH CHECK ("workspaceId" = current_setting('oso.workspace_id', true));

ALTER TABLE "WorkspaceExchangeRate" ENABLE ROW LEVEL SECURITY;

CREATE POLICY workspace_scope ON "WorkspaceExchangeRate"
  USING ("workspaceId" = current_setting('oso.workspace_id', true))
  WITH CHECK ("workspaceId" = current_setting('oso.workspace_id', true));

ALTER TABLE "WorkspaceMember" ENABLE ROW LEVEL SECURITY;

CREATE POLICY workspace_scope ON "WorkspaceMember"
  USING ("workspaceId" = current_setting('oso.workspace_id', true))
  WITH CHECK ("workspaceId" = current_setting('oso.workspace_id', true));

ALTER TABLE "WorkspaceTmeCategoryCache" ENABLE ROW LEVEL SECURITY;

CREATE POLICY workspace_scope ON "WorkspaceTmeCategoryCache"
  USING ("workspaceId" = current_setting('oso.workspace_id', true))
  WITH CHECK ("workspaceId" = current_setting('oso.workspace_id', true));

ALTER TABLE "WorkspaceTmeIntegration" ENABLE ROW LEVEL SECURITY;

CREATE POLICY workspace_scope ON "WorkspaceTmeIntegration"
  USING ("workspaceId" = current_setting('oso.workspace_id', true))
  WITH CHECK ("workspaceId" = current_setting('oso.workspace_id', true));

-- 3. Tables that belong to a workspace through their parent row. The parent's workspace is tested
--    here, in so many words, and not left to the parent's own policies: those also let a row be
--    read in other ways (below), and none of those ways may write.

ALTER TABLE "AttributeChoiceOption" ENABLE ROW LEVEL SECURITY;

CREATE POLICY workspace_scope ON "AttributeChoiceOption"
  USING (EXISTS (
    SELECT 1 FROM "Attribute" parent
    WHERE parent."id" = "AttributeChoiceOption"."attributeId" AND parent."workspaceId" = current_setting('oso.workspace_id', true)
  ))
  WITH CHECK (EXISTS (
    SELECT 1 FROM "Attribute" parent
    WHERE parent."id" = "AttributeChoiceOption"."attributeId" AND parent."workspaceId" = current_setting('oso.workspace_id', true)
  ));

ALTER TABLE "OrganizationRole" ENABLE ROW LEVEL SECURITY;

CREATE POLICY workspace_scope ON "OrganizationRole"
  USING (EXISTS (
    SELECT 1 FROM "Organization" parent
    WHERE parent."id" = "OrganizationRole"."organizationId" AND parent."workspaceId" = current_setting('oso.workspace_id', true)
  ))
  WITH CHECK (EXISTS (
    SELECT 1 FROM "Organization" parent
    WHERE parent."id" = "OrganizationRole"."organizationId" AND parent."workspaceId" = current_setting('oso.workspace_id', true)
  ));

ALTER TABLE "PartSupplierPriceBreak" ENABLE ROW LEVEL SECURITY;

CREATE POLICY workspace_scope ON "PartSupplierPriceBreak"
  USING (EXISTS (
    SELECT 1 FROM "PartSupplierPrice" parent
    WHERE parent."id" = "PartSupplierPriceBreak"."priceId" AND parent."workspaceId" = current_setting('oso.workspace_id', true)
  ))
  WITH CHECK (EXISTS (
    SELECT 1 FROM "PartSupplierPrice" parent
    WHERE parent."id" = "PartSupplierPriceBreak"."priceId" AND parent."workspaceId" = current_setting('oso.workspace_id', true)
  ));

ALTER TABLE "PurchaseOrderAdditionalCost" ENABLE ROW LEVEL SECURITY;

CREATE POLICY workspace_scope ON "PurchaseOrderAdditionalCost"
  USING (EXISTS (
    SELECT 1 FROM "PurchaseOrder" parent
    WHERE parent."id" = "PurchaseOrderAdditionalCost"."purchaseOrderId" AND parent."workspaceId" = current_setting('oso.workspace_id', true)
  ))
  WITH CHECK (EXISTS (
    SELECT 1 FROM "PurchaseOrder" parent
    WHERE parent."id" = "PurchaseOrderAdditionalCost"."purchaseOrderId" AND parent."workspaceId" = current_setting('oso.workspace_id', true)
  ));

ALTER TABLE "PurchaseOrderItem" ENABLE ROW LEVEL SECURITY;

CREATE POLICY workspace_scope ON "PurchaseOrderItem"
  USING (EXISTS (
    SELECT 1 FROM "PurchaseOrder" parent
    WHERE parent."id" = "PurchaseOrderItem"."purchaseOrderId" AND parent."workspaceId" = current_setting('oso.workspace_id', true)
  ))
  WITH CHECK (EXISTS (
    SELECT 1 FROM "PurchaseOrder" parent
    WHERE parent."id" = "PurchaseOrderItem"."purchaseOrderId" AND parent."workspaceId" = current_setting('oso.workspace_id', true)
  ));

ALTER TABLE "RolePermission" ENABLE ROW LEVEL SECURITY;

CREATE POLICY workspace_scope ON "RolePermission"
  USING (EXISTS (
    SELECT 1 FROM "Role" parent
    WHERE parent."id" = "RolePermission"."roleId" AND parent."workspaceId" = current_setting('oso.workspace_id', true)
  ))
  WITH CHECK (EXISTS (
    SELECT 1 FROM "Role" parent
    WHERE parent."id" = "RolePermission"."roleId" AND parent."workspaceId" = current_setting('oso.workspace_id', true)
  ));

ALTER TABLE "ShoppingListItem" ENABLE ROW LEVEL SECURITY;

CREATE POLICY workspace_scope ON "ShoppingListItem"
  USING (EXISTS (
    SELECT 1 FROM "ShoppingList" parent
    WHERE parent."id" = "ShoppingListItem"."shoppingListId" AND parent."workspaceId" = current_setting('oso.workspace_id', true)
  ))
  WITH CHECK (EXISTS (
    SELECT 1 FROM "ShoppingList" parent
    WHERE parent."id" = "ShoppingListItem"."shoppingListId" AND parent."workspaceId" = current_setting('oso.workspace_id', true)
  ));

ALTER TABLE "WorkspaceMemberRole" ENABLE ROW LEVEL SECURITY;

CREATE POLICY workspace_scope ON "WorkspaceMemberRole"
  USING (EXISTS (
    SELECT 1 FROM "WorkspaceMember" parent
    WHERE parent."id" = "WorkspaceMemberRole"."workspaceMemberId" AND parent."workspaceId" = current_setting('oso.workspace_id', true)
  ))
  WITH CHECK (EXISTS (
    SELECT 1 FROM "WorkspaceMember" parent
    WHERE parent."id" = "WorkspaceMemberRole"."workspaceMemberId" AND parent."workspaceId" = current_setting('oso.workspace_id', true)
  ));

-- 4. A person's own scope: their memberships and the workspaces they are a member of. Read only.
--    This is how a request finds out which workspace it may act for, before it acts for one. What
--    the person may do there (their roles and the roles' permissions) is the workspace's own data,
--    read acting for that workspace.

CREATE POLICY user_scope ON "WorkspaceMember" FOR SELECT
  USING ("userId" = current_setting('oso.user_id', true));

CREATE POLICY user_scope ON "Workspace" FOR SELECT
  USING (EXISTS (
    SELECT 1 FROM "WorkspaceMember" member
    WHERE member."workspaceId" = "Workspace"."id" AND member."userId" = current_setting('oso.user_id', true)
  ));

-- 5. The named reads across workspaces. Each is one task of the instance, read only.

-- The administration panel's directory: the workspaces, their members and the members' roles.
CREATE POLICY workspace_directory ON "Workspace" FOR SELECT
  USING (current_setting('oso.instance_task', true) = 'workspace-directory');

CREATE POLICY workspace_directory ON "WorkspaceMember" FOR SELECT
  USING (current_setting('oso.instance_task', true) = 'workspace-directory');

CREATE POLICY workspace_directory ON "WorkspaceMemberRole" FOR SELECT
  USING (current_setting('oso.instance_task', true) = 'workspace-directory');

CREATE POLICY workspace_directory ON "Role" FOR SELECT
  USING (current_setting('oso.instance_task', true) = 'workspace-directory');

-- Whether an address is taken, before a workspace is created at an address someone else chose.
CREATE POLICY workspace_address ON "Workspace" FOR SELECT
  USING (current_setting('oso.instance_task', true) = 'workspace-address');

-- The worker's search for archived workspaces whose retention has run out.
CREATE POLICY retention_sweep ON "Workspace" FOR SELECT
  USING (current_setting('oso.instance_task', true) = 'retention-sweep' AND "archivedAt" IS NOT NULL);
