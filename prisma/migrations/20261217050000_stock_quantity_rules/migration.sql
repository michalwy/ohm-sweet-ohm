-- Database rules for stock quantities (#381). A part's stock, planned, on-order, reserved,
-- allocated and in-production quantities, and the stock at each location, never go below zero
-- (the owner, 2026-12-16, audit Q11); a part's reserved quantity never exceeds its stock (Q4).
-- The application maps a violation to a fixed error code (`src/server/db/stockRules.ts`).
--
-- There is no production data (the owner, 2026-12-16, recorded on #381), so the rules are added
-- outright. A development or demo database whose rows break a rule is corrected first, so the
-- rules can be added: a negative quantity becomes 0 and reserved is capped at stock. The admin
-- stock integrity report shows any part whose figures then disagree with its history.

UPDATE "PartLocationStock" SET "quantity" = 0 WHERE "quantity" < 0;

UPDATE "Part"
SET
  "currentStock" = GREATEST("currentStock", 0),
  "plannedQty" = GREATEST("plannedQty", 0),
  "onOrderQty" = GREATEST("onOrderQty", 0),
  "allocatedQty" = GREATEST("allocatedQty", 0),
  "inProductionQty" = GREATEST("inProductionQty", 0),
  "reservedQty" = LEAST(GREATEST("reservedQty", 0), GREATEST("currentStock", 0))
WHERE "currentStock" < 0
   OR "plannedQty" < 0
   OR "onOrderQty" < 0
   OR "reservedQty" < 0
   OR "allocatedQty" < 0
   OR "inProductionQty" < 0
   OR "reservedQty" > "currentStock";

ALTER TABLE "Part"
  ADD CONSTRAINT "Part_currentStock_not_negative" CHECK ("currentStock" >= 0),
  ADD CONSTRAINT "Part_plannedQty_not_negative" CHECK ("plannedQty" >= 0),
  ADD CONSTRAINT "Part_onOrderQty_not_negative" CHECK ("onOrderQty" >= 0),
  ADD CONSTRAINT "Part_reservedQty_not_negative" CHECK ("reservedQty" >= 0),
  ADD CONSTRAINT "Part_allocatedQty_not_negative" CHECK ("allocatedQty" >= 0),
  ADD CONSTRAINT "Part_inProductionQty_not_negative" CHECK ("inProductionQty" >= 0),
  ADD CONSTRAINT "Part_reservedQty_within_stock" CHECK ("reservedQty" <= "currentStock");

ALTER TABLE "PartLocationStock"
  ADD CONSTRAINT "PartLocationStock_quantity_not_negative" CHECK ("quantity" >= 0);
