-- An order item whose price was carried over from a shopping list's estimate and is still to be
-- checked (#712). Adds a column with a default only: existing items are not estimates.
ALTER TABLE "PurchaseOrderItem" ADD COLUMN "priceEstimated" BOOLEAN NOT NULL DEFAULT false;
