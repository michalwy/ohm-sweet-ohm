-- Divisible parts (#418, the owner's decision Q12): a part says whether it is used in fractions,
-- and BOMs, builds and stock movements take fractional quantities of a divisible part.
--
-- Additive: new columns with defaults that keep every existing row meaning what it meant (one
-- part per designator), and the allocation quantity widened from a whole number to a decimal
-- (every existing value is kept as it is). No row is deleted. Existing parts take the default
-- from their unit, as #418 records (there is no production data, the owner, 2026-12-16).

-- AlterTable
ALTER TABLE "BomLineItem" ADD COLUMN     "quantityPerDesignator" DECIMAL(65,30) NOT NULL DEFAULT 1;

-- AlterTable
ALTER TABLE "BuildDesignatorAssignment" ADD COLUMN     "quantity" DECIMAL(65,30) NOT NULL DEFAULT 1;

-- AlterTable
ALTER TABLE "BuildLineAllocation" ALTER COLUMN "quantity" SET DATA TYPE DECIMAL(65,30);

-- AlterTable
ALTER TABLE "BuildLineItem" ADD COLUMN     "quantityPerDesignator" DECIMAL(65,30) NOT NULL DEFAULT 1;

-- AlterTable
ALTER TABLE "Part" ADD COLUMN     "divisible" BOOLEAN NOT NULL DEFAULT false;

-- Existing parts take the default from their unit: divisible when the unit allows fractions.
UPDATE "Part" AS p SET "divisible" = u."allowsFraction" FROM "Unit" AS u WHERE u."id" = p."unitId";
