-- Unit prices, unit costs and average costs keep 4 decimal places; line values, order totals and
-- additional costs keep 2 (the owner, 2026-12-16, audit question Q17, #414). Existing values are
-- rounded to that precision: the owner confirmed there is no production data (2026-12-16, #414).

-- AlterTable
ALTER TABLE "InventoryEntry" ALTER COLUMN "unitCost" SET DATA TYPE DECIMAL(65,4),
ALTER COLUMN "unitCostPrimary" SET DATA TYPE DECIMAL(65,4),
ALTER COLUMN "unitGrossCostPrimary" SET DATA TYPE DECIMAL(65,4);

-- AlterTable
ALTER TABLE "Part" ALTER COLUMN "avgNetCostPrimary" SET DATA TYPE DECIMAL(65,4),
ALTER COLUMN "avgGrossCostPrimary" SET DATA TYPE DECIMAL(65,4);

-- AlterTable
ALTER TABLE "PurchaseOrder" ALTER COLUMN "totalNetValue" SET DATA TYPE DECIMAL(65,2),
ALTER COLUMN "totalGrossValue" SET DATA TYPE DECIMAL(65,2),
ALTER COLUMN "totalNetValuePrimary" SET DATA TYPE DECIMAL(65,2),
ALTER COLUMN "totalGrossValuePrimary" SET DATA TYPE DECIMAL(65,2);

-- AlterTable
ALTER TABLE "PurchaseOrderAdditionalCost" ALTER COLUMN "amount" SET DATA TYPE DECIMAL(65,2),
ALTER COLUMN "grossAmount" SET DATA TYPE DECIMAL(65,2),
ALTER COLUMN "amountPrimary" SET DATA TYPE DECIMAL(65,2),
ALTER COLUMN "grossAmountPrimary" SET DATA TYPE DECIMAL(65,2);

-- AlterTable
ALTER TABLE "PurchaseOrderItem" ALTER COLUMN "unitPrice" SET DATA TYPE DECIMAL(65,4),
ALTER COLUMN "lineNetValue" SET DATA TYPE DECIMAL(65,2),
ALTER COLUMN "lineGrossValue" SET DATA TYPE DECIMAL(65,2),
ALTER COLUMN "lineNetValuePrimary" SET DATA TYPE DECIMAL(65,2),
ALTER COLUMN "lineGrossValuePrimary" SET DATA TYPE DECIMAL(65,2);

