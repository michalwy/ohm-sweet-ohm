-- Reason codes on adjustments (#416, the owner's decision Q15): every adjustment says why it
-- changed the stock (lost, damaged, found, stock-take or other); no other movement carries one.
--
-- Additive: a new nullable column, filled only for the adjustments that already exist, which get
-- OTHER as the issue records. No existing value is changed or deleted.

-- CreateEnum
CREATE TYPE "InventoryAdjustmentReason" AS ENUM ('LOST', 'DAMAGED', 'FOUND', 'STOCK_TAKE', 'OTHER');

-- AlterTable
ALTER TABLE "InventoryEntry" ADD COLUMN     "adjustmentReason" "InventoryAdjustmentReason";

-- Existing adjustments get OTHER.
UPDATE "InventoryEntry" SET "adjustmentReason" = 'OTHER' WHERE "entryType" = 'ADJUSTMENT';
