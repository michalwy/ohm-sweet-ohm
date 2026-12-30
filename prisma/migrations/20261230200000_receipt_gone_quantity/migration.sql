-- AlterTable
ALTER TABLE "PurchaseOrderReceiptLine" ADD COLUMN     "goneQuantity" DECIMAL(65,30) NOT NULL DEFAULT 0;

-- The number rule (ADR 0037) for the new column (src/server/db/stockRules.ts). NaN is above every number
-- for PostgreSQL, so the upper bound refuses it too.
ALTER TABLE "PurchaseOrderReceiptLine"
  ADD CONSTRAINT "PurchaseOrderReceiptLine_gone_within_quantity" CHECK (
      "goneQuantity" >= 0
      AND "goneQuantity" <= "quantity"
  );
