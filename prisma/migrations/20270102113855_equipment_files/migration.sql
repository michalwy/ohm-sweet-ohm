-- Files on an equipment record (#911, ADR 0056). Only adds: a nullable column to each of two tables, their
-- indexes and references. No existing row is changed.
--
-- The release before this one works on: it neither reads nor writes the columns. A record that it deletes takes
-- its files along by CASCADE, which leaves what the file store has of them marked for removal (ADR 0057 § 2).

-- AlterTable
ALTER TABLE "Equipment" ADD COLUMN     "mainPictureId" TEXT;

-- AlterTable
ALTER TABLE "StoredFile" ADD COLUMN     "equipmentId" TEXT;

-- CreateIndex
CREATE INDEX "Equipment_mainPictureId_idx" ON "Equipment"("mainPictureId");

-- CreateIndex
CREATE INDEX "StoredFile_equipmentId_createdAt_idx" ON "StoredFile"("equipmentId", "createdAt");

-- AddForeignKey
ALTER TABLE "Equipment" ADD CONSTRAINT "Equipment_mainPictureId_fkey" FOREIGN KEY ("mainPictureId") REFERENCES "StoredFile"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "StoredFile" ADD CONSTRAINT "StoredFile_equipmentId_fkey" FOREIGN KEY ("equipmentId") REFERENCES "Equipment"("id") ON DELETE CASCADE ON UPDATE CASCADE;
