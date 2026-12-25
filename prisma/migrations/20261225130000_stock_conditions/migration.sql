-- The condition of pieces in stock: new, NOS, used, salvaged or not stated, each with its own
-- average cost (#627, ADR 0049, the owner, 2026-12-25). Only adds: no existing row is read or
-- changed. Every movement booked so far reads "not stated" through the column's default, every
-- location's stock is "not stated" because the four stated quantities are 0, and a part without a
-- "PartConditionCost" row keeps its average in "Part" as it is.

-- CreateEnum
CREATE TYPE "StockCondition" AS ENUM ('NEW', 'NOS', 'USED', 'SALVAGED', 'NOT_STATED');

-- AlterTable
ALTER TABLE "InventoryEntry" ADD COLUMN     "condition" "StockCondition" NOT NULL DEFAULT 'NOT_STATED',
ADD COLUMN     "toCondition" "StockCondition";

-- AlterTable
ALTER TABLE "PartLocationStock" ADD COLUMN     "newQuantity" DECIMAL(65,30) NOT NULL DEFAULT 0,
ADD COLUMN     "nosQuantity" DECIMAL(65,30) NOT NULL DEFAULT 0,
ADD COLUMN     "salvagedQuantity" DECIMAL(65,30) NOT NULL DEFAULT 0,
ADD COLUMN     "usedQuantity" DECIMAL(65,30) NOT NULL DEFAULT 0;

-- CreateTable
CREATE TABLE "PartConditionCost" (
    "workspaceId" TEXT NOT NULL,
    "partId" TEXT NOT NULL,
    "condition" "StockCondition" NOT NULL,
    "avgNetCostPrimary" DECIMAL(65,4),
    "avgGrossCostPrimary" DECIMAL(65,4),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PartConditionCost_pkey" PRIMARY KEY ("partId","condition")
);

-- CreateIndex
CREATE INDEX "PartConditionCost_workspaceId_idx" ON "PartConditionCost"("workspaceId");

-- AddForeignKey
ALTER TABLE "PartConditionCost" ADD CONSTRAINT "PartConditionCost_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PartConditionCost" ADD CONSTRAINT "PartConditionCost_partId_fkey" FOREIGN KEY ("partId") REFERENCES "Part"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- The stock and number rules (ADR 0037) for the new columns (src/server/db/stockRules.ts). There is
-- no rule that the four add up to at most "quantity": the release before this one lowers "quantity"
-- without knowing them, and must keep working. The stock integrity report lists such a location.
ALTER TABLE "PartLocationStock"
  ADD CONSTRAINT "PartLocationStock_conditions_not_nan" CHECK (
      "newQuantity" <> 'NaN'
      AND "nosQuantity" <> 'NaN'
      AND "usedQuantity" <> 'NaN'
      AND "salvagedQuantity" <> 'NaN'
  ) NOT VALID,
  ADD CONSTRAINT "PartLocationStock_conditions_not_negative" CHECK (
      "newQuantity" >= 0
      AND "nosQuantity" >= 0
      AND "usedQuantity" >= 0
      AND "salvagedQuantity" >= 0
  ) NOT VALID;

ALTER TABLE "PartConditionCost"
  ADD CONSTRAINT "PartConditionCost_numbers_not_nan" CHECK (
      "avgNetCostPrimary" <> 'NaN'
      AND "avgGrossCostPrimary" <> 'NaN'
  ),
  ADD CONSTRAINT "PartConditionCost_average_costs_not_negative" CHECK (
      "avgNetCostPrimary" >= 0
      AND "avgGrossCostPrimary" >= 0
  );

-- The database's own workspace scope (ADR 0047).
ALTER TABLE "PartConditionCost" ENABLE ROW LEVEL SECURITY;

CREATE POLICY workspace_scope ON "PartConditionCost"
  USING ("workspaceId" = current_setting('oso.workspace_id', true))
  WITH CHECK ("workspaceId" = current_setting('oso.workspace_id', true));
