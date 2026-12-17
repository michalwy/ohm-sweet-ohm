-- Where a movement came from (#468): the purchase order item a receipt received, or the build that
-- issued stock for its assembly or received its output. Both are optional: movements recorded by
-- hand or by a stock-take name neither. Existing movements are not back-filled and no existing row
-- is changed: the columns are added without a default, so no table rewrite happens.
-- ON DELETE SET NULL: deleting an order item or a build never deletes or blocks a movement; the
-- movement only loses its link.

-- AlterTable
ALTER TABLE "InventoryEntry" ADD COLUMN     "buildId" TEXT,
ADD COLUMN     "purchaseOrderItemId" TEXT;

-- CreateIndex
CREATE INDEX "InventoryEntry_purchaseOrderItemId_idx" ON "InventoryEntry"("purchaseOrderItemId");

-- CreateIndex
CREATE INDEX "InventoryEntry_buildId_idx" ON "InventoryEntry"("buildId");

-- AddForeignKey
ALTER TABLE "InventoryEntry" ADD CONSTRAINT "InventoryEntry_purchaseOrderItemId_fkey" FOREIGN KEY ("purchaseOrderItemId") REFERENCES "PurchaseOrderItem"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "InventoryEntry" ADD CONSTRAINT "InventoryEntry_buildId_fkey" FOREIGN KEY ("buildId") REFERENCES "Build"("id") ON DELETE SET NULL ON UPDATE CASCADE;

