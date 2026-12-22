-- Text people write is searched and sorted by one Unicode rule in every installation (#584).
--
-- A column without a collation of its own follows the locale its database was created with. With the
-- locale "C" a search that ignores case only does so for a-z ("łódź" does not find "Łódź"), and both
-- "C" and the default of the PostgreSQL image our compose files use list Ł, Ś and Ż after Z and lower
-- case after upper case. Each column below is one the app sorts by, pages through or searches without
-- regard to case; it now names the ICU root collation, which orders every language sensibly and is
-- part of PostgreSQL. A column added later that is used this way needs the same line in its
-- migration (docs/agents/architecture.md, "Lists at scale").
--
-- Only the rule changes. No value is rewritten (PostgreSQL keeps the table's file as it is) and the
-- collation is deterministic: two values are equal exactly when they were equal before, so every
-- unique constraint means what it meant. The indexes that hold one of these columns are built again.
--
-- The release before this one works against this schema: no name, type or constraint changes.
--
-- Each table is changed in a transaction of its own. The app keeps serving while this runs, so a
-- table is locked only for as long as its own indexes take, and never while another one is waited
-- for, which could deadlock with a request. Changing a column drops its planner statistics; ANALYZE
-- puts them back.

BEGIN;
ALTER TABLE "Workspace"
  ALTER COLUMN "name" SET DATA TYPE TEXT COLLATE "und-x-icu";
COMMIT;
ANALYZE "Workspace" ("name");

BEGIN;
ALTER TABLE "Role"
  ALTER COLUMN "name" SET DATA TYPE TEXT COLLATE "und-x-icu";
COMMIT;
ANALYZE "Role" ("name");

BEGIN;
ALTER TABLE "Organization"
  ALTER COLUMN "name" SET DATA TYPE TEXT COLLATE "und-x-icu";
COMMIT;
ANALYZE "Organization" ("name");

BEGIN;
ALTER TABLE "Unit"
  ALTER COLUMN "name" SET DATA TYPE TEXT COLLATE "und-x-icu";
COMMIT;
ANALYZE "Unit" ("name");

BEGIN;
ALTER TABLE "StorageLocation"
  ALTER COLUMN "name" SET DATA TYPE TEXT COLLATE "und-x-icu";
COMMIT;
ANALYZE "StorageLocation" ("name");

BEGIN;
ALTER TABLE "PartCategory"
  ALTER COLUMN "name" SET DATA TYPE TEXT COLLATE "und-x-icu",
  ALTER COLUMN "sortPath" SET DATA TYPE TEXT COLLATE "und-x-icu";
COMMIT;
ANALYZE "PartCategory" ("name", "sortPath");

BEGIN;
ALTER TABLE "Attribute"
  ALTER COLUMN "name" SET DATA TYPE TEXT COLLATE "und-x-icu",
  ALTER COLUMN "description" SET DATA TYPE TEXT COLLATE "und-x-icu",
  ALTER COLUMN "baseUnitSymbol" SET DATA TYPE TEXT COLLATE "und-x-icu";
COMMIT;
ANALYZE "Attribute" ("name", "description", "baseUnitSymbol");

BEGIN;
ALTER TABLE "AttributeChoiceOption"
  ALTER COLUMN "label" SET DATA TYPE TEXT COLLATE "und-x-icu";
COMMIT;
ANALYZE "AttributeChoiceOption" ("label");

BEGIN;
ALTER TABLE "Part"
  ALTER COLUMN "catalogNumber" SET DATA TYPE TEXT COLLATE "und-x-icu",
  ALTER COLUMN "description" SET DATA TYPE TEXT COLLATE "und-x-icu";
COMMIT;
ANALYZE "Part" ("catalogNumber", "description");

BEGIN;
ALTER TABLE "PartAttributeValue"
  ALTER COLUMN "displayValue" SET DATA TYPE TEXT COLLATE "und-x-icu";
COMMIT;
ANALYZE "PartAttributeValue" ("displayValue");

BEGIN;
ALTER TABLE "Design"
  ALTER COLUMN "name" SET DATA TYPE TEXT COLLATE "und-x-icu",
  ALTER COLUMN "description" SET DATA TYPE TEXT COLLATE "und-x-icu";
COMMIT;
ANALYZE "Design" ("name", "description");

BEGIN;
ALTER TABLE "BuildDesignatorAssignment"
  ALTER COLUMN "designator" SET DATA TYPE TEXT COLLATE "und-x-icu";
COMMIT;
ANALYZE "BuildDesignatorAssignment" ("designator");

BEGIN;
ALTER TABLE "ShoppingList"
  ALTER COLUMN "name" SET DATA TYPE TEXT COLLATE "und-x-icu";
COMMIT;
ANALYZE "ShoppingList" ("name");

BEGIN;
ALTER TABLE "PurchaseOrder"
  ALTER COLUMN "orderNumber" SET DATA TYPE TEXT COLLATE "und-x-icu",
  ALTER COLUMN "platform" SET DATA TYPE TEXT COLLATE "und-x-icu",
  ALTER COLUMN "notes" SET DATA TYPE TEXT COLLATE "und-x-icu";
COMMIT;
ANALYZE "PurchaseOrder" ("orderNumber", "platform", "notes");
