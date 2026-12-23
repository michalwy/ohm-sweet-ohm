-- A gross unit price is stored as it was typed (#607). Additive: items already priced keep NULL, and
-- their gross unit price is worked out from the net one, as before.
-- AlterTable
ALTER TABLE "PurchaseOrderItem" ADD COLUMN     "unitGrossPrice" DECIMAL(65,4);

-- The number rules of #467 for the new column (src/server/db/stockRules.ts).
ALTER TABLE "PurchaseOrderItem"
  ADD CONSTRAINT "PurchaseOrderItem_unitGrossPrice_not_nan" CHECK (
      "unitGrossPrice" <> 'NaN'
  ) NOT VALID,
  ADD CONSTRAINT "PurchaseOrderItem_unitGrossPrice_not_negative" CHECK (
      "unitGrossPrice" >= 0
  ) NOT VALID;
