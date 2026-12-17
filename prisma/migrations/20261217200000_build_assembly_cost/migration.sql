-- A finished build unit is valued at what its parts left stock at when assembled (#525).
-- Additive: rows already assembled keep assembledCostRecorded = false and are valued as before.
-- AlterTable
ALTER TABLE "BuildDesignatorAssignment" ADD COLUMN     "assembledCostRecorded" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "assembledUnitCostPrimary" DECIMAL(65,4),
ADD COLUMN     "assembledUnitGrossCostPrimary" DECIMAL(65,4);
