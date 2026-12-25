-- Undoing a delivery booked by mistake (#713, ADR 0052, the owner, 2026-12-25). Only adds: three
-- tables and one nullable column. No existing row is read or changed: a delivery received before this
-- has no receipt and cannot be undone. The release before this one works on: it writes no receipt,
-- and it shows the movement that undoes one as an ordinary issue.

-- AlterTable
ALTER TABLE "InventoryEntry" ADD COLUMN     "undoesEntryId" TEXT;

-- CreateTable
CREATE TABLE "PurchaseOrderReceipt" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "purchaseOrderId" TEXT NOT NULL,
    "createdByUserId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "undoneByUserId" TEXT,
    "undoneAt" TIMESTAMP(3),

    CONSTRAINT "PurchaseOrderReceipt_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PurchaseOrderReceiptLine" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "receiptId" TEXT NOT NULL,
    "purchaseOrderItemId" TEXT NOT NULL,
    "purchaseOrderReturnId" TEXT,
    "quantity" DECIMAL(65,30) NOT NULL,
    "coveredQuantity" DECIMAL(65,30) NOT NULL,
    "inventoryEntryId" TEXT,

    CONSTRAINT "PurchaseOrderReceiptLine_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PurchaseOrderReceiptPart" (
    "workspaceId" TEXT NOT NULL,
    "receiptId" TEXT NOT NULL,
    "partId" TEXT NOT NULL,
    "stockBefore" JSONB NOT NULL,

    CONSTRAINT "PurchaseOrderReceiptPart_pkey" PRIMARY KEY ("receiptId","partId")
);

-- CreateIndex
CREATE INDEX "PurchaseOrderReceipt_workspaceId_idx" ON "PurchaseOrderReceipt"("workspaceId");

-- CreateIndex
CREATE INDEX "PurchaseOrderReceipt_purchaseOrderId_idx" ON "PurchaseOrderReceipt"("purchaseOrderId");

-- CreateIndex
CREATE UNIQUE INDEX "PurchaseOrderReceiptLine_inventoryEntryId_key" ON "PurchaseOrderReceiptLine"("inventoryEntryId");

-- CreateIndex
CREATE INDEX "PurchaseOrderReceiptLine_workspaceId_idx" ON "PurchaseOrderReceiptLine"("workspaceId");

-- CreateIndex
CREATE INDEX "PurchaseOrderReceiptLine_receiptId_idx" ON "PurchaseOrderReceiptLine"("receiptId");

-- CreateIndex
CREATE INDEX "PurchaseOrderReceiptLine_purchaseOrderItemId_idx" ON "PurchaseOrderReceiptLine"("purchaseOrderItemId");

-- CreateIndex
CREATE INDEX "PurchaseOrderReceiptLine_purchaseOrderReturnId_idx" ON "PurchaseOrderReceiptLine"("purchaseOrderReturnId");

-- CreateIndex
CREATE INDEX "PurchaseOrderReceiptPart_workspaceId_idx" ON "PurchaseOrderReceiptPart"("workspaceId");

-- CreateIndex
CREATE INDEX "PurchaseOrderReceiptPart_partId_idx" ON "PurchaseOrderReceiptPart"("partId");

-- CreateIndex
CREATE UNIQUE INDEX "InventoryEntry_undoesEntryId_key" ON "InventoryEntry"("undoesEntryId");

-- AddForeignKey
ALTER TABLE "InventoryEntry" ADD CONSTRAINT "InventoryEntry_undoesEntryId_fkey" FOREIGN KEY ("undoesEntryId") REFERENCES "InventoryEntry"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PurchaseOrderReceipt" ADD CONSTRAINT "PurchaseOrderReceipt_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PurchaseOrderReceipt" ADD CONSTRAINT "PurchaseOrderReceipt_purchaseOrderId_fkey" FOREIGN KEY ("purchaseOrderId") REFERENCES "PurchaseOrder"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PurchaseOrderReceipt" ADD CONSTRAINT "PurchaseOrderReceipt_createdByUserId_fkey" FOREIGN KEY ("createdByUserId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PurchaseOrderReceipt" ADD CONSTRAINT "PurchaseOrderReceipt_undoneByUserId_fkey" FOREIGN KEY ("undoneByUserId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PurchaseOrderReceiptLine" ADD CONSTRAINT "PurchaseOrderReceiptLine_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PurchaseOrderReceiptLine" ADD CONSTRAINT "PurchaseOrderReceiptLine_receiptId_fkey" FOREIGN KEY ("receiptId") REFERENCES "PurchaseOrderReceipt"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PurchaseOrderReceiptLine" ADD CONSTRAINT "PurchaseOrderReceiptLine_purchaseOrderItemId_fkey" FOREIGN KEY ("purchaseOrderItemId") REFERENCES "PurchaseOrderItem"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PurchaseOrderReceiptLine" ADD CONSTRAINT "PurchaseOrderReceiptLine_purchaseOrderReturnId_fkey" FOREIGN KEY ("purchaseOrderReturnId") REFERENCES "PurchaseOrderReturn"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PurchaseOrderReceiptLine" ADD CONSTRAINT "PurchaseOrderReceiptLine_inventoryEntryId_fkey" FOREIGN KEY ("inventoryEntryId") REFERENCES "InventoryEntry"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PurchaseOrderReceiptPart" ADD CONSTRAINT "PurchaseOrderReceiptPart_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PurchaseOrderReceiptPart" ADD CONSTRAINT "PurchaseOrderReceiptPart_receiptId_fkey" FOREIGN KEY ("receiptId") REFERENCES "PurchaseOrderReceipt"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PurchaseOrderReceiptPart" ADD CONSTRAINT "PurchaseOrderReceiptPart_partId_fkey" FOREIGN KEY ("partId") REFERENCES "Part"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- The number rules (ADR 0037) for the new columns (src/server/db/stockRules.ts).
ALTER TABLE "PurchaseOrderReceiptLine"
  ADD CONSTRAINT "PurchaseOrderReceiptLine_numbers_not_nan" CHECK (
      "quantity" <> 'NaN'
      AND "coveredQuantity" <> 'NaN'
  ),
  ADD CONSTRAINT "PurchaseOrderReceiptLine_quantity_positive" CHECK (
      "quantity" > 0
  ),
  ADD CONSTRAINT "PurchaseOrderReceiptLine_covered_within_quantity" CHECK (
      "coveredQuantity" >= 0
      AND "coveredQuantity" <= "quantity"
  );

-- The database's own workspace scope (ADR 0047).
ALTER TABLE "PurchaseOrderReceipt" ENABLE ROW LEVEL SECURITY;

CREATE POLICY workspace_scope ON "PurchaseOrderReceipt"
  USING ("workspaceId" = current_setting('oso.workspace_id', true))
  WITH CHECK ("workspaceId" = current_setting('oso.workspace_id', true));

ALTER TABLE "PurchaseOrderReceiptLine" ENABLE ROW LEVEL SECURITY;

CREATE POLICY workspace_scope ON "PurchaseOrderReceiptLine"
  USING ("workspaceId" = current_setting('oso.workspace_id', true))
  WITH CHECK ("workspaceId" = current_setting('oso.workspace_id', true));

ALTER TABLE "PurchaseOrderReceiptPart" ENABLE ROW LEVEL SECURITY;

CREATE POLICY workspace_scope ON "PurchaseOrderReceiptPart"
  USING ("workspaceId" = current_setting('oso.workspace_id', true))
  WITH CHECK ("workspaceId" = current_setting('oso.workspace_id', true));
