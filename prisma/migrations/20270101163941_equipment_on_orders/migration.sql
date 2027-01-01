-- Equipment bought on purchase orders (#895, ADR 0056). Only adds: columns that are null or have a default, and
-- one table. No existing row is changed or removed.
--
-- The release before this one works on: an equipment line has no part and its name is in `description`, so that
-- release reads, prices, receives and returns it as an Other item, and leaves the columns it does not know as
-- they are. What it receives makes no record; #896 adds one afterwards. Its deletes stay possible: everything here
-- goes with the workspace, the order or the record it belongs to, or is SET NULL.
--
-- A price of equipment typed before this migration stays in `purchasePrice` alone. Whether it is net or gross was
-- never asked, so nothing is filled in for it: the app says that it is not known, until somebody types the price again.

-- AlterTable
ALTER TABLE "Equipment" ADD COLUMN     "changeCount" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "purchaseGrossPrice" DECIMAL(65,4),
ADD COLUMN     "purchaseNetPrice" DECIMAL(65,4),
ADD COLUMN     "purchaseTaxRate" DECIMAL(65,30),
ADD COLUMN     "replacesId" TEXT;

-- AlterTable
ALTER TABLE "PurchaseOrderItem" ADD COLUMN     "becameEquipmentAt" TIMESTAMP(3),
ADD COLUMN     "equipmentId" TEXT,
ADD COLUMN     "isEquipment" BOOLEAN NOT NULL DEFAULT false;

-- AlterTable
ALTER TABLE "PurchaseOrderReturn" ADD COLUMN     "equipmentBefore" JSONB,
ADD COLUMN     "equipmentId" TEXT;

-- CreateTable
CREATE TABLE "PurchaseOrderEquipment" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "purchaseOrderItemId" TEXT NOT NULL,
    "receiptLineId" TEXT,
    "equipmentId" TEXT NOT NULL,
    "quantity" INTEGER NOT NULL,
    "equipmentBefore" JSONB,
    "exchangeRate" DECIMAL(65,30),
    "priceShare" DECIMAL(65,30) NOT NULL DEFAULT 1,
    "addedLater" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PurchaseOrderEquipment_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "PurchaseOrderEquipment_workspaceId_idx" ON "PurchaseOrderEquipment"("workspaceId");

-- CreateIndex
CREATE INDEX "PurchaseOrderEquipment_purchaseOrderItemId_idx" ON "PurchaseOrderEquipment"("purchaseOrderItemId");

-- CreateIndex
CREATE INDEX "PurchaseOrderEquipment_receiptLineId_idx" ON "PurchaseOrderEquipment"("receiptLineId");

-- CreateIndex
CREATE INDEX "PurchaseOrderEquipment_equipmentId_idx" ON "PurchaseOrderEquipment"("equipmentId");

-- CreateIndex
CREATE INDEX "Equipment_replacesId_idx" ON "Equipment"("replacesId");

-- CreateIndex
CREATE INDEX "PurchaseOrderItem_equipmentId_idx" ON "PurchaseOrderItem"("equipmentId");

-- CreateIndex
CREATE INDEX "PurchaseOrderReturn_equipmentId_idx" ON "PurchaseOrderReturn"("equipmentId");

-- AddForeignKey
ALTER TABLE "Equipment" ADD CONSTRAINT "Equipment_replacesId_fkey" FOREIGN KEY ("replacesId") REFERENCES "Equipment"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PurchaseOrderItem" ADD CONSTRAINT "PurchaseOrderItem_equipmentId_fkey" FOREIGN KEY ("equipmentId") REFERENCES "Equipment"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PurchaseOrderEquipment" ADD CONSTRAINT "PurchaseOrderEquipment_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PurchaseOrderEquipment" ADD CONSTRAINT "PurchaseOrderEquipment_purchaseOrderItemId_fkey" FOREIGN KEY ("purchaseOrderItemId") REFERENCES "PurchaseOrderItem"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PurchaseOrderEquipment" ADD CONSTRAINT "PurchaseOrderEquipment_receiptLineId_fkey" FOREIGN KEY ("receiptLineId") REFERENCES "PurchaseOrderReceiptLine"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PurchaseOrderEquipment" ADD CONSTRAINT "PurchaseOrderEquipment_equipmentId_fkey" FOREIGN KEY ("equipmentId") REFERENCES "Equipment"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PurchaseOrderReturn" ADD CONSTRAINT "PurchaseOrderReturn_equipmentId_fkey" FOREIGN KEY ("equipmentId") REFERENCES "Equipment"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- What the app holds to, held by the database too.
ALTER TABLE "Equipment"
  ADD CONSTRAINT "Equipment_net_and_gross_numbers_not_nan" CHECK (
    "purchaseNetPrice" <> 'NaN' AND "purchaseGrossPrice" <> 'NaN' AND "purchaseTaxRate" <> 'NaN'
  ),
  ADD CONSTRAINT "Equipment_net_and_gross_not_negative" CHECK (
    "purchaseNetPrice" >= 0 AND "purchaseGrossPrice" >= 0 AND "purchaseTaxRate" >= 0
  ),
  ADD CONSTRAINT "Equipment_net_with_gross" CHECK (("purchaseNetPrice" IS NULL) = ("purchaseGrossPrice" IS NULL)),
  ADD CONSTRAINT "Equipment_net_with_price" CHECK ("purchaseNetPrice" IS NULL OR "purchasePrice" IS NOT NULL);

ALTER TABLE "PurchaseOrderItem"
  ADD CONSTRAINT "PurchaseOrderItem_equipment_is_no_part" CHECK (NOT "isEquipment" OR "partId" IS NULL),
  ADD CONSTRAINT "PurchaseOrderItem_record_of_equipment" CHECK ("isEquipment" OR "equipmentId" IS NULL);

ALTER TABLE "PurchaseOrderEquipment"
  ADD CONSTRAINT "PurchaseOrderEquipment_quantity_positive" CHECK ("quantity" >= 1),
  ADD CONSTRAINT "PurchaseOrderEquipment_numbers_not_nan" CHECK ("exchangeRate" <> 'NaN' AND "priceShare" <> 'NaN');

-- A workspace's rows (ADR 0047).
ALTER TABLE "PurchaseOrderEquipment" ENABLE ROW LEVEL SECURITY;

CREATE POLICY workspace_scope ON "PurchaseOrderEquipment"
  USING ("workspaceId" = current_setting('oso.workspace_id', true))
  WITH CHECK ("workspaceId" = current_setting('oso.workspace_id', true));
