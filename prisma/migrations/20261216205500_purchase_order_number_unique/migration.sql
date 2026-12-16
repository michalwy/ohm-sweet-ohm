-- An order number is unique within a workspace (#375). Orders without a number are not limited:
-- PostgreSQL treats NULLs as distinct in a unique index.
--
-- There is no production data (the owner, 2026-12-16, recorded in #375). A development or demo
-- database may still hold orders of one workspace that share a number; every one of them except
-- the oldest gets its id appended, so the index can be created. No order is deleted.
UPDATE "PurchaseOrder" AS po
SET "orderNumber" = po."orderNumber" || '-' || po."id"
FROM (
  SELECT "id",
         ROW_NUMBER() OVER (PARTITION BY "workspaceId", "orderNumber" ORDER BY "createdAt", "id") AS rn
  FROM "PurchaseOrder"
  WHERE "orderNumber" IS NOT NULL
) AS ranked
WHERE po."id" = ranked."id" AND ranked.rn > 1;

-- CreateIndex
CREATE UNIQUE INDEX "PurchaseOrder_workspaceId_orderNumber_key" ON "PurchaseOrder"("workspaceId", "orderNumber");
