-- Minimum stock per part (#415, the owner's decision Q8): a part may have a minimum stock, and a
-- part is low when what is on hand plus what is on order is below it.
--
-- Additive: one nullable column and one generated column; no row changes meaning, none is deleted.
--
-- lowStockGapQty is how much is missing to the minimum, never below zero, and null for a part
-- without a minimum. It has no write path of its own, so like availableQty and balanceQty it is a
-- STORED generated column over the base columns.

-- AlterTable
ALTER TABLE "Part" ADD COLUMN     "minimumStock" DECIMAL;

ALTER TABLE "Part" ADD COLUMN     "lowStockGapQty" DECIMAL GENERATED ALWAYS AS (
  CASE
    WHEN "minimumStock" IS NULL THEN NULL
    ELSE GREATEST("minimumStock" - "currentStock" - "onOrderQty", 0)
  END
) STORED;

-- CreateIndex
CREATE INDEX "Part_workspaceId_lowStockGapQty_id_idx" ON "Part"("workspaceId", "lowStockGapQty", "id");
