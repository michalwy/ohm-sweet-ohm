-- The part that replaces a part, as the user recorded it (#629). Additive: existing parts keep NULL,
-- none. Deleting the replacement clears it.
-- AlterTable
ALTER TABLE "Part" ADD COLUMN     "replacedById" TEXT;

-- CreateIndex
CREATE INDEX "Part_replacedById_idx" ON "Part"("replacedById");

-- AddForeignKey
ALTER TABLE "Part" ADD CONSTRAINT "Part_replacedById_fkey" FOREIGN KEY ("replacedById") REFERENCES "Part"("id") ON DELETE SET NULL ON UPDATE CASCADE;
