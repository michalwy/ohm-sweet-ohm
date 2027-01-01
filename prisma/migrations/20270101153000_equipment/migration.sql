-- Tools and equipment of the workshop, with their history (#893, ADR 0056). Only adds: a type, two tables,
-- two permissions and their rows in the roles every workspace starts with. No existing row is read for its
-- content, changed or removed.
--
-- The release before this one works on: it neither reads nor writes the tables, and it leaves out permission
-- keys it does not know. Its own deletes stay possible because organizations and locations are SET NULL here
-- and not RESTRICT: it clears a workspace's organizations and locations without knowing of equipment.

-- CreateEnum
CREATE TYPE "EquipmentState" AS ENUM ('WORKING', 'BROKEN', 'IN_REPAIR', 'LENT', 'SOLD', 'RETIRED', 'RETURNED');

-- CreateTable
CREATE TABLE "Equipment" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    -- The name sorts the list; it and the texts below are searched without regard to case (#584).
    "name" TEXT COLLATE "und-x-icu" NOT NULL,
    "manufacturerId" TEXT,
    "model" TEXT COLLATE "und-x-icu",
    "category" TEXT COLLATE "und-x-icu",
    "serialNumber" TEXT COLLATE "und-x-icu",
    "quantity" INTEGER NOT NULL DEFAULT 1,
    "state" "EquipmentState" NOT NULL DEFAULT 'WORKING',
    "locationId" TEXT,
    "lentTo" TEXT,
    "lentUntil" DATE,
    "warrantyEndsOn" DATE,
    "manualUrl" TEXT,
    "notes" TEXT COLLATE "und-x-icu",
    "supplierId" TEXT,
    "purchasedOn" DATE,
    "purchasePrice" DECIMAL(65,4),
    "purchaseCurrency" TEXT,
    "purchaseOrderNumber" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Equipment_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "EquipmentHistoryEntry" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "equipmentId" TEXT NOT NULL,
    "fromState" "EquipmentState",
    "toState" "EquipmentState",
    "fromLocationId" TEXT,
    "toLocationId" TEXT,
    "fromQuantity" INTEGER,
    "toQuantity" INTEGER,
    "lentTo" TEXT,
    "lentUntil" DATE,
    "note" TEXT,
    "occurredOn" DATE,
    "createdByUserId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "EquipmentHistoryEntry_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "Equipment_workspaceId_name_idx" ON "Equipment"("workspaceId", "name");

-- CreateIndex
CREATE INDEX "Equipment_workspaceId_state_idx" ON "Equipment"("workspaceId", "state");

-- CreateIndex
CREATE INDEX "Equipment_workspaceId_warrantyEndsOn_idx" ON "Equipment"("workspaceId", "warrantyEndsOn");

-- CreateIndex
CREATE INDEX "Equipment_manufacturerId_idx" ON "Equipment"("manufacturerId");

-- CreateIndex
CREATE INDEX "Equipment_supplierId_idx" ON "Equipment"("supplierId");

-- CreateIndex
CREATE INDEX "Equipment_locationId_idx" ON "Equipment"("locationId");

-- CreateIndex
CREATE INDEX "EquipmentHistoryEntry_workspaceId_idx" ON "EquipmentHistoryEntry"("workspaceId");

-- CreateIndex
CREATE INDEX "EquipmentHistoryEntry_equipmentId_createdAt_idx" ON "EquipmentHistoryEntry"("equipmentId", "createdAt");

-- CreateIndex
CREATE INDEX "EquipmentHistoryEntry_fromLocationId_idx" ON "EquipmentHistoryEntry"("fromLocationId");

-- CreateIndex
CREATE INDEX "EquipmentHistoryEntry_toLocationId_idx" ON "EquipmentHistoryEntry"("toLocationId");

-- AddForeignKey
ALTER TABLE "Equipment" ADD CONSTRAINT "Equipment_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Equipment" ADD CONSTRAINT "Equipment_manufacturerId_fkey" FOREIGN KEY ("manufacturerId") REFERENCES "Organization"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Equipment" ADD CONSTRAINT "Equipment_supplierId_fkey" FOREIGN KEY ("supplierId") REFERENCES "Organization"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Equipment" ADD CONSTRAINT "Equipment_locationId_fkey" FOREIGN KEY ("locationId") REFERENCES "StorageLocation"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EquipmentHistoryEntry" ADD CONSTRAINT "EquipmentHistoryEntry_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EquipmentHistoryEntry" ADD CONSTRAINT "EquipmentHistoryEntry_equipmentId_fkey" FOREIGN KEY ("equipmentId") REFERENCES "Equipment"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EquipmentHistoryEntry" ADD CONSTRAINT "EquipmentHistoryEntry_fromLocationId_fkey" FOREIGN KEY ("fromLocationId") REFERENCES "StorageLocation"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EquipmentHistoryEntry" ADD CONSTRAINT "EquipmentHistoryEntry_toLocationId_fkey" FOREIGN KEY ("toLocationId") REFERENCES "StorageLocation"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EquipmentHistoryEntry" ADD CONSTRAINT "EquipmentHistoryEntry_createdByUserId_fkey" FOREIGN KEY ("createdByUserId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- What the app holds to, held by the database too.
ALTER TABLE "Equipment"
  ADD CONSTRAINT "Equipment_quantity_positive" CHECK ("quantity" >= 1),
  ADD CONSTRAINT "Equipment_numbers_not_nan" CHECK ("purchasePrice" <> 'NaN'),
  ADD CONSTRAINT "Equipment_price_not_negative" CHECK ("purchasePrice" >= 0),
  ADD CONSTRAINT "Equipment_price_with_currency" CHECK (("purchasePrice" IS NULL) = ("purchaseCurrency" IS NULL)),
  ADD CONSTRAINT "Equipment_lent_to_somebody" CHECK (("state" = 'LENT') = ("lentTo" IS NOT NULL)),
  ADD CONSTRAINT "Equipment_gone_holds_no_location" CHECK (
    "state" NOT IN ('SOLD', 'RETIRED', 'RETURNED') OR "locationId" IS NULL
  );

-- A workspace's rows (ADR 0047).
ALTER TABLE "Equipment" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "EquipmentHistoryEntry" ENABLE ROW LEVEL SECURITY;

CREATE POLICY workspace_scope ON "Equipment"
  USING ("workspaceId" = current_setting('oso.workspace_id', true))
  WITH CHECK ("workspaceId" = current_setting('oso.workspace_id', true));

CREATE POLICY workspace_scope ON "EquipmentHistoryEntry"
  USING ("workspaceId" = current_setting('oso.workspace_id', true))
  WITH CHECK ("workspaceId" = current_setting('oso.workspace_id', true));

-- The permissions, and the existing roles that get them: reading to reader and editor, writing to editor.
-- The owner role holds `admin`, which covers both.
INSERT INTO "Permission" ("key", "description", "createdAt") VALUES
  ('equipment:read',  'Read workshop equipment and its history in a workspace.', NOW()),
  ('equipment:write', 'Create, update, and delete workshop equipment in a workspace.', NOW())
ON CONFLICT ("key") DO UPDATE SET "description" = EXCLUDED."description";

INSERT INTO "RolePermission" ("roleId", "permissionKey", "createdAt")
SELECT r."id", p."key", NOW()
FROM "Role" r
CROSS JOIN "Permission" p
WHERE r."isSystem" = TRUE
  AND (
    (r."name" IN ('reader', 'editor') AND p."key" = 'equipment:read')
    OR (r."name" = 'editor' AND p."key" = 'equipment:write')
  )
ON CONFLICT DO NOTHING;
