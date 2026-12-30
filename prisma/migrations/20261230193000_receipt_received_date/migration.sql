-- AlterTable
ALTER TABLE "InventoryEntry" ADD COLUMN     "occurredAt" TIMESTAMP(3);

-- AlterTable
ALTER TABLE "PurchaseOrderReceipt" ADD COLUMN     "receivedAt" TIMESTAMP(3);
