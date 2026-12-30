-- What closing an order gave up of each return's awaited replacements (#737, ADR 0050), so that undoing
-- a receipt on the closed order brings back exactly that. Only adds: one nullable column and rules over
-- it. No existing row is changed: null says that nothing was recorded. The release before this one works
-- on: it neither reads nor writes the column, and the rules compare it with `quantity` alone, which
-- never changes.

-- AlterTable
ALTER TABLE "PurchaseOrderReturn" ADD COLUMN     "givenUpQuantity" DECIMAL(65,30);

-- The number rules (ADR 0037) for the new column (src/server/db/stockRules.ts).
ALTER TABLE "PurchaseOrderReturn"
  ADD CONSTRAINT "PurchaseOrderReturn_givenUpQuantity_not_nan" CHECK (
      "givenUpQuantity" <> 'NaN'
  ),
  ADD CONSTRAINT "PurchaseOrderReturn_givenUpQuantity_within_quantity" CHECK (
      "givenUpQuantity" >= 0
      AND "givenUpQuantity" <= "quantity"
  );
