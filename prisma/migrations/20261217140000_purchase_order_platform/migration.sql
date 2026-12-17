-- AlterTable
ALTER TABLE "PurchaseOrder" ADD COLUMN     "platform" TEXT;

-- CreateIndex
CREATE INDEX "PurchaseOrder_workspaceId_platform_idx" ON "PurchaseOrder"("workspaceId", "platform");
