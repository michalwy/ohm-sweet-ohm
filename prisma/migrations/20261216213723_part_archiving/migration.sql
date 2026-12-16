-- Part archiving (#410). A part with stock or movement history can no longer be deleted, only
-- archived: its movements (InventoryEntry) and per-location stock (PartLocationStock) stop
-- cascading with the part and RESTRICT its deletion instead, so the database refuses it too.
-- Archived parts are hidden from the parts list, search and pickers.
--
-- Additive: no row is changed or deleted. There is no production data (the owner, 2026-12-16,
-- recorded in #410), so no data repair is needed first.

-- DropForeignKey
ALTER TABLE "InventoryEntry" DROP CONSTRAINT "InventoryEntry_partId_fkey";

-- DropForeignKey
ALTER TABLE "PartLocationStock" DROP CONSTRAINT "PartLocationStock_partId_fkey";

-- AlterTable
ALTER TABLE "Part" ADD COLUMN     "isArchived" BOOLEAN NOT NULL DEFAULT false;

-- CreateIndex
CREATE INDEX "Part_workspaceId_isArchived_idx" ON "Part"("workspaceId", "isArchived");

-- AddForeignKey
ALTER TABLE "InventoryEntry" ADD CONSTRAINT "InventoryEntry_partId_fkey" FOREIGN KEY ("partId") REFERENCES "Part"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PartLocationStock" ADD CONSTRAINT "PartLocationStock_partId_fkey" FOREIGN KEY ("partId") REFERENCES "Part"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
