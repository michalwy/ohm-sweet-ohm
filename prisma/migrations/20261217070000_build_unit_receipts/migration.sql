-- Finished units of a build received one by one (#419, the owner's decision Q13). One row per unit
-- received into stock. A build completed before this migration received all of its units at
-- completion; they are recorded as received then. No existing row is changed.

-- CreateTable
CREATE TABLE "BuildUnitReceipt" (
    "buildId" TEXT NOT NULL,
    "unitIndex" INTEGER NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "receivedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "BuildUnitReceipt_pkey" PRIMARY KEY ("buildId","unitIndex")
);

-- CreateIndex
CREATE INDEX "BuildUnitReceipt_workspaceId_idx" ON "BuildUnitReceipt"("workspaceId");

-- AddForeignKey
ALTER TABLE "BuildUnitReceipt" ADD CONSTRAINT "BuildUnitReceipt_buildId_fkey" FOREIGN KEY ("buildId") REFERENCES "Build"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BuildUnitReceipt" ADD CONSTRAINT "BuildUnitReceipt_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- Backfill: every unit of an already completed build was received when it completed.
INSERT INTO "BuildUnitReceipt" ("buildId", "unitIndex", "workspaceId", "receivedAt")
SELECT b."id", u.n, b."workspaceId", COALESCE(b."completedAt", b."updatedAt")
FROM "Build" b
CROSS JOIN LATERAL generate_series(1, b."targetQuantity") AS u(n)
WHERE b."state" = 'COMPLETED';
