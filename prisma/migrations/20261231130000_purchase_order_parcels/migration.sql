-- The parcels a purchase order comes in, with their tracking numbers (#851, the owner, 2026-12-31). Only
-- adds: one table. No existing row is read or changed, and the release before this one works on: it
-- neither reads nor writes the table, and deleting an order deletes its parcels here.

-- CreateTable
CREATE TABLE "PurchaseOrderParcel" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "purchaseOrderId" TEXT NOT NULL,
    "carrier" TEXT NOT NULL,
    -- Searched without regard to case (#584).
    "trackingNumber" TEXT COLLATE "und-x-icu",
    "trackingUrl" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PurchaseOrderParcel_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "PurchaseOrderParcel_workspaceId_idx" ON "PurchaseOrderParcel"("workspaceId");

-- CreateIndex
CREATE INDEX "PurchaseOrderParcel_purchaseOrderId_idx" ON "PurchaseOrderParcel"("purchaseOrderId");

-- AddForeignKey
ALTER TABLE "PurchaseOrderParcel" ADD CONSTRAINT "PurchaseOrderParcel_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PurchaseOrderParcel" ADD CONSTRAINT "PurchaseOrderParcel_purchaseOrderId_fkey" FOREIGN KEY ("purchaseOrderId") REFERENCES "PurchaseOrder"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- The database's own workspace scope (ADR 0047).
ALTER TABLE "PurchaseOrderParcel" ENABLE ROW LEVEL SECURITY;

CREATE POLICY workspace_scope ON "PurchaseOrderParcel"
  USING ("workspaceId" = current_setting('oso.workspace_id', true))
  WITH CHECK ("workspaceId" = current_setting('oso.workspace_id', true));
