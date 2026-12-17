-- Database rules for stored numbers (#467), after the stock rules of #381 (ADR 0037).
--
-- 1. No stored quantity, price, amount, rate or average cost is "not a number" (NaN). PostgreSQL's
--    NaN is greater than every number and equal to itself, so it passed every earlier rule
--    (a NaN stock is "not below zero") and switched the stock checks off for its part.
-- 2. The sign rules the application already keeps: a movement's quantity is never zero; an order
--    item's and a shopping list item's quantity is above zero; a received quantity, a unit price,
--    a line value, an additional cost and an average cost are never negative.
--
-- A NULL passes every rule (an unpriced item, a part without an average cost).
--
-- Every constraint is added NOT VALID: PostgreSQL checks every row written from now on, but not
-- the rows already stored, so existing data is neither rewritten nor in the way of this migration
-- (the owner's decision on #467, delegated). A row that already breaks a rule stays as it is, the
-- admin stock integrity report lists it (#462), and a later change to that row is refused until
-- its value is repaired. The application maps a violation to a fixed error code
-- (`src/server/db/stockRules.ts`).

-- 1. Not a number.

ALTER TABLE "Part"
  ADD CONSTRAINT "Part_numbers_not_nan" CHECK (
      "currentStock" <> 'NaN'
      AND "onOrderQty" <> 'NaN'
      AND "plannedQty" <> 'NaN'
      AND "allocatedQty" <> 'NaN'
      AND "reservedQty" <> 'NaN'
      AND "inProductionQty" <> 'NaN'
      AND "minimumStock" <> 'NaN'
      AND "avgNetCostPrimary" <> 'NaN'
      AND "avgGrossCostPrimary" <> 'NaN'
  ) NOT VALID;

ALTER TABLE "PartLocationStock"
  ADD CONSTRAINT "PartLocationStock_numbers_not_nan" CHECK (
      "quantity" <> 'NaN'
  ) NOT VALID;

ALTER TABLE "InventoryEntry"
  ADD CONSTRAINT "InventoryEntry_numbers_not_nan" CHECK (
      "quantity" <> 'NaN'
      AND "unitCost" <> 'NaN'
      AND "unitCostPrimary" <> 'NaN'
      AND "unitGrossCostPrimary" <> 'NaN'
      AND "exchangeRate" <> 'NaN'
  ) NOT VALID;

ALTER TABLE "PurchaseOrder"
  ADD CONSTRAINT "PurchaseOrder_numbers_not_nan" CHECK (
      "taxRate" <> 'NaN'
      AND "totalNetValue" <> 'NaN'
      AND "totalGrossValue" <> 'NaN'
      AND "totalNetValuePrimary" <> 'NaN'
      AND "totalGrossValuePrimary" <> 'NaN'
  ) NOT VALID;

ALTER TABLE "PurchaseOrderItem"
  ADD CONSTRAINT "PurchaseOrderItem_numbers_not_nan" CHECK (
      "quantity" <> 'NaN'
      AND "receivedQuantity" <> 'NaN'
      AND "unitPrice" <> 'NaN'
      AND "lineNetValue" <> 'NaN'
      AND "lineGrossValue" <> 'NaN'
      AND "lineNetValuePrimary" <> 'NaN'
      AND "lineGrossValuePrimary" <> 'NaN'
      AND "taxRate" <> 'NaN'
  ) NOT VALID;

ALTER TABLE "PurchaseOrderAdditionalCost"
  ADD CONSTRAINT "PurchaseOrderAdditionalCost_numbers_not_nan" CHECK (
      "amount" <> 'NaN'
      AND "grossAmount" <> 'NaN'
      AND "amountPrimary" <> 'NaN'
      AND "grossAmountPrimary" <> 'NaN'
      AND "taxRate" <> 'NaN'
  ) NOT VALID;

ALTER TABLE "ShoppingListItem"
  ADD CONSTRAINT "ShoppingListItem_numbers_not_nan" CHECK (
      "quantity" <> 'NaN'
  ) NOT VALID;

ALTER TABLE "BuildLineAllocation"
  ADD CONSTRAINT "BuildLineAllocation_numbers_not_nan" CHECK (
      "quantity" <> 'NaN'
  ) NOT VALID;

ALTER TABLE "BuildDesignatorAssignment"
  ADD CONSTRAINT "BuildDesignatorAssignment_numbers_not_nan" CHECK (
      "quantity" <> 'NaN'
  ) NOT VALID;

ALTER TABLE "BuildLineItem"
  ADD CONSTRAINT "BuildLineItem_numbers_not_nan" CHECK (
      "quantityPerDesignator" <> 'NaN'
  ) NOT VALID;

ALTER TABLE "BomLineItem"
  ADD CONSTRAINT "BomLineItem_numbers_not_nan" CHECK (
      "quantityPerDesignator" <> 'NaN'
  ) NOT VALID;

ALTER TABLE "PartSupplierPriceBreak"
  ADD CONSTRAINT "PartSupplierPriceBreak_numbers_not_nan" CHECK (
      "minQuantity" <> 'NaN'
      AND "unitPrice" <> 'NaN'
  ) NOT VALID;

ALTER TABLE "ExchangeRate"
  ADD CONSTRAINT "ExchangeRate_numbers_not_nan" CHECK (
      "rate" <> 'NaN'
  ) NOT VALID;

ALTER TABLE "WorkspaceExchangeRate"
  ADD CONSTRAINT "WorkspaceExchangeRate_numbers_not_nan" CHECK (
      "rate" <> 'NaN'
  ) NOT VALID;

-- 2. Signs.

ALTER TABLE "InventoryEntry"
  ADD CONSTRAINT "InventoryEntry_quantity_not_zero" CHECK (
      "quantity" <> 0
  ) NOT VALID;

ALTER TABLE "PurchaseOrderItem"
  ADD CONSTRAINT "PurchaseOrderItem_quantity_positive" CHECK (
      "quantity" > 0
  ) NOT VALID;

ALTER TABLE "ShoppingListItem"
  ADD CONSTRAINT "ShoppingListItem_quantity_positive" CHECK (
      "quantity" > 0
  ) NOT VALID;

ALTER TABLE "PurchaseOrderItem"
  ADD CONSTRAINT "PurchaseOrderItem_amounts_not_negative" CHECK (
      "receivedQuantity" >= 0
      AND "unitPrice" >= 0
      AND "lineNetValue" >= 0
      AND "lineGrossValue" >= 0
      AND "lineNetValuePrimary" >= 0
      AND "lineGrossValuePrimary" >= 0
  ) NOT VALID;

ALTER TABLE "PurchaseOrderAdditionalCost"
  ADD CONSTRAINT "PurchaseOrderAdditionalCost_amounts_not_negative" CHECK (
      "amount" >= 0
      AND "grossAmount" >= 0
      AND "amountPrimary" >= 0
      AND "grossAmountPrimary" >= 0
  ) NOT VALID;

ALTER TABLE "Part"
  ADD CONSTRAINT "Part_average_costs_not_negative" CHECK (
      "avgNetCostPrimary" >= 0
      AND "avgGrossCostPrimary" >= 0
  ) NOT VALID;
