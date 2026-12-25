-- A part's lifecycle status, set by hand (#628). Additive: existing parts keep NULL, which means unknown.
-- CreateEnum
CREATE TYPE "PartLifecycleStatus" AS ENUM ('ACTIVE', 'NRND', 'LAST_TIME_BUY', 'OBSOLETE');

-- AlterTable
ALTER TABLE "Part" ADD COLUMN     "lifecycleStatus" "PartLifecycleStatus";

-- CreateIndex
CREATE INDEX "Part_workspaceId_lifecycleStatus_idx" ON "Part"("workspaceId", "lifecycleStatus");
