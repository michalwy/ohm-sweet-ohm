-- Supplier price list per part (#421, the owner's decision Q18): each part can hold one price entry
-- per supplier, with quantity breaks, a currency and the date it was recorded; and the time a part
-- was last asked of a supplier integration, so it is not asked again for 24 hours (the owner,
-- 2026-12-16, recorded on #421).
--
-- Additive: three new tables and an enum. No existing row changes or is deleted.

-- CreateEnum
CREATE TYPE "PartPriceSource" AS ENUM ('MANUAL', 'DIGIKEY', 'TME');

-- CreateTable
CREATE TABLE "PartSupplierPrice" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "partId" TEXT NOT NULL,
    "supplierId" TEXT NOT NULL,
    "source" "PartPriceSource" NOT NULL,
    "currency" TEXT NOT NULL,
    "supplierSku" TEXT,
    "recordedAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PartSupplierPrice_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PartSupplierPriceBreak" (
    "id" TEXT NOT NULL,
    "priceId" TEXT NOT NULL,
    "minQuantity" DECIMAL NOT NULL,
    "unitPrice" DECIMAL(65,4) NOT NULL,

    CONSTRAINT "PartSupplierPriceBreak_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PartSupplierPriceCheck" (
    "workspaceId" TEXT NOT NULL,
    "partId" TEXT NOT NULL,
    "provider" "PartPriceSource" NOT NULL,
    "checkedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PartSupplierPriceCheck_pkey" PRIMARY KEY ("partId","provider")
);

-- CreateIndex
CREATE INDEX "PartSupplierPrice_workspaceId_partId_idx" ON "PartSupplierPrice"("workspaceId", "partId");

-- CreateIndex
CREATE INDEX "PartSupplierPrice_supplierId_idx" ON "PartSupplierPrice"("supplierId");

-- CreateIndex
CREATE UNIQUE INDEX "PartSupplierPrice_partId_supplierId_key" ON "PartSupplierPrice"("partId", "supplierId");

-- CreateIndex
CREATE UNIQUE INDEX "PartSupplierPriceBreak_priceId_minQuantity_key" ON "PartSupplierPriceBreak"("priceId", "minQuantity");

-- CreateIndex
CREATE INDEX "PartSupplierPriceCheck_workspaceId_idx" ON "PartSupplierPriceCheck"("workspaceId");

-- AddForeignKey
ALTER TABLE "PartSupplierPrice" ADD CONSTRAINT "PartSupplierPrice_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PartSupplierPrice" ADD CONSTRAINT "PartSupplierPrice_partId_fkey" FOREIGN KEY ("partId") REFERENCES "Part"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PartSupplierPrice" ADD CONSTRAINT "PartSupplierPrice_supplierId_fkey" FOREIGN KEY ("supplierId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PartSupplierPriceBreak" ADD CONSTRAINT "PartSupplierPriceBreak_priceId_fkey" FOREIGN KEY ("priceId") REFERENCES "PartSupplierPrice"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PartSupplierPriceCheck" ADD CONSTRAINT "PartSupplierPriceCheck_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PartSupplierPriceCheck" ADD CONSTRAINT "PartSupplierPriceCheck_partId_fkey" FOREIGN KEY ("partId") REFERENCES "Part"("id") ON DELETE CASCADE ON UPDATE CASCADE;

