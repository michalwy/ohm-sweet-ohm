-- An ordered order's rate day (#501): the calendar day whose exchange rate prices it, as the user
-- who marked it as ordered saw it. Nullable: drafts have none, and orders ordered before this
-- migration keep their UTC order day. Adds one column; nothing is dropped or rewritten.

-- AlterTable
ALTER TABLE "PurchaseOrder" ADD COLUMN     "rateDay" DATE;
