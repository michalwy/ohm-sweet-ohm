-- Undoing a return to a supplier recorded by mistake (#748, ADR 0050, the owner, 2026-12-30). Only adds:
-- four nullable columns. No existing row is read or changed: a return without them was recorded before
-- this and cannot be undone. The release before this one works on: it neither reads nor writes them, and
-- it still counts an undone return as returned, which only keeps those pieces from being returned again.

-- AlterTable
ALTER TABLE "PurchaseOrderReturn" ADD COLUMN     "orderBefore" JSONB,
ADD COLUMN     "stockBefore" JSONB,
ADD COLUMN     "undoneAt" TIMESTAMP(3),
ADD COLUMN     "undoneByUserId" TEXT;

-- AddForeignKey
ALTER TABLE "PurchaseOrderReturn" ADD CONSTRAINT "PurchaseOrderReturn_undoneByUserId_fkey" FOREIGN KEY ("undoneByUserId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
