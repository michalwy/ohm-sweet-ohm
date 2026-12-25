-- Returning received items to their supplier (#423, ADR 0050, the owner, 2026-12-25). Only adds: a
-- table, two columns that are nullable or have a default, and rules over them. No existing row is
-- read or changed, and the release before this one works on: it writes neither column, and it shows
-- a returned piece's movement as an ordinary issue.

-- AlterTable
ALTER TABLE "InventoryEntry" ADD COLUMN     "purchaseOrderReturnId" TEXT;

-- AlterTable
ALTER TABLE "PurchaseOrderItem" ADD COLUMN     "undeliveredQuantity" DECIMAL(65,30) NOT NULL DEFAULT 0;

-- CreateTable
CREATE TABLE "PurchaseOrderReturn" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "purchaseOrderItemId" TEXT NOT NULL,
    "quantity" DECIMAL(65,30) NOT NULL,
    "replacement" BOOLEAN NOT NULL DEFAULT false,
    "awaitedQuantity" DECIMAL(65,30) NOT NULL DEFAULT 0,
    "replacedQuantity" DECIMAL(65,30) NOT NULL DEFAULT 0,
    "reason" TEXT,
    "createdByUserId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PurchaseOrderReturn_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "PurchaseOrderReturn_workspaceId_idx" ON "PurchaseOrderReturn"("workspaceId");

-- CreateIndex
CREATE INDEX "PurchaseOrderReturn_purchaseOrderItemId_idx" ON "PurchaseOrderReturn"("purchaseOrderItemId");

-- CreateIndex
CREATE INDEX "InventoryEntry_purchaseOrderReturnId_idx" ON "InventoryEntry"("purchaseOrderReturnId");

-- AddForeignKey
ALTER TABLE "InventoryEntry" ADD CONSTRAINT "InventoryEntry_purchaseOrderReturnId_fkey" FOREIGN KEY ("purchaseOrderReturnId") REFERENCES "PurchaseOrderReturn"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PurchaseOrderReturn" ADD CONSTRAINT "PurchaseOrderReturn_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PurchaseOrderReturn" ADD CONSTRAINT "PurchaseOrderReturn_purchaseOrderItemId_fkey" FOREIGN KEY ("purchaseOrderItemId") REFERENCES "PurchaseOrderItem"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PurchaseOrderReturn" ADD CONSTRAINT "PurchaseOrderReturn_createdByUserId_fkey" FOREIGN KEY ("createdByUserId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;


-- The number rules (ADR 0037) for the new columns (src/server/db/stockRules.ts).
ALTER TABLE "PurchaseOrderItem"
  ADD CONSTRAINT "PurchaseOrderItem_undeliveredQuantity_not_nan" CHECK (
      "undeliveredQuantity" <> 'NaN'
  ) NOT VALID,
  ADD CONSTRAINT "PurchaseOrderItem_undeliveredQuantity_not_negative" CHECK (
      "undeliveredQuantity" >= 0
  ) NOT VALID;

ALTER TABLE "PurchaseOrderReturn"
  ADD CONSTRAINT "PurchaseOrderReturn_numbers_not_nan" CHECK (
      "quantity" <> 'NaN'
      AND "awaitedQuantity" <> 'NaN'
      AND "replacedQuantity" <> 'NaN'
  ),
  ADD CONSTRAINT "PurchaseOrderReturn_quantity_positive" CHECK (
      "quantity" > 0
  ),
  ADD CONSTRAINT "PurchaseOrderReturn_replacements_within_quantity" CHECK (
      "awaitedQuantity" >= 0
      AND "replacedQuantity" >= 0
      AND "awaitedQuantity" + "replacedQuantity" <= "quantity"
  );

-- The database's own workspace scope (ADR 0047).
ALTER TABLE "PurchaseOrderReturn" ENABLE ROW LEVEL SECURITY;

CREATE POLICY workspace_scope ON "PurchaseOrderReturn"
  USING ("workspaceId" = current_setting('oso.workspace_id', true))
  WITH CHECK ("workspaceId" = current_setting('oso.workspace_id', true));
