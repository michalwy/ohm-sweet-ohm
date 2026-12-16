-- CreateTable
CREATE TABLE "PartLocationStock" (
    "workspaceId" TEXT NOT NULL,
    "partId" TEXT NOT NULL,
    "locationId" TEXT NOT NULL,
    "quantity" DECIMAL(65,30) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PartLocationStock_pkey" PRIMARY KEY ("partId","locationId")
);

-- CreateIndex
CREATE INDEX "PartLocationStock_workspaceId_locationId_idx" ON "PartLocationStock"("workspaceId", "locationId");

-- AddForeignKey
ALTER TABLE "PartLocationStock" ADD CONSTRAINT "PartLocationStock_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PartLocationStock" ADD CONSTRAINT "PartLocationStock_partId_fkey" FOREIGN KEY ("partId") REFERENCES "Part"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PartLocationStock" ADD CONSTRAINT "PartLocationStock_locationId_fkey" FOREIGN KEY ("locationId") REFERENCES "StorageLocation"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Fill the stored balances from the movement history, with the movement semantics of the
-- application: receipts, adjustments and incoming transfers add at the destination; issues and
-- outgoing transfers subtract at the source. Every location a movement touched gets a row, even
-- when its balance is zero. The history is not changed.
INSERT INTO "PartLocationStock" ("workspaceId", "partId", "locationId", "quantity", "createdAt", "updatedAt")
SELECT "workspaceId", "partId", "locationId", SUM("delta"), MIN("createdAt"), CURRENT_TIMESTAMP
FROM (
  SELECT "workspaceId", "partId", "toLocationId" AS "locationId", "quantity" AS "delta", "createdAt"
  FROM "InventoryEntry"
  WHERE "entryType" IN ('RECEIPT', 'ADJUSTMENT', 'TRANSFER') AND "toLocationId" IS NOT NULL
  UNION ALL
  SELECT "workspaceId", "partId", "fromLocationId" AS "locationId", -"quantity" AS "delta", "createdAt"
  FROM "InventoryEntry"
  WHERE "entryType" IN ('ISSUE', 'TRANSFER') AND "fromLocationId" IS NOT NULL
) AS "movements"
GROUP BY "workspaceId", "partId", "locationId";
