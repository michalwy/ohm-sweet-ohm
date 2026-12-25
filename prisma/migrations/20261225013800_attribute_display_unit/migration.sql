-- The unit a quantity attribute's values are always shown in (#625). Additive: existing attributes keep NULL,
-- the automatic prefix.
-- AlterTable
ALTER TABLE "Attribute" ADD COLUMN     "displayUnitSymbol" TEXT;
