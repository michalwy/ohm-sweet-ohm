-- CreateEnum
CREATE TYPE "ExchangeRateSource" AS ENUM ('PROVIDER', 'MANUAL');

-- AlterTable
ALTER TABLE "ExchangeRate" ADD COLUMN     "providerDate" DATE;

-- AlterTable
ALTER TABLE "InventoryEntry" ADD COLUMN     "exchangeRate" DECIMAL(65,30),
ADD COLUMN     "exchangeRateDate" DATE,
ADD COLUMN     "exchangeRateSource" "ExchangeRateSource";

-- CreateTable
CREATE TABLE "WorkspaceExchangeRate" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "baseCurrency" TEXT NOT NULL,
    "quoteCurrency" TEXT NOT NULL,
    "date" DATE NOT NULL,
    "rate" DECIMAL(65,30) NOT NULL,
    "setByUserId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "WorkspaceExchangeRate_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "WorkspaceExchangeRate_workspaceId_baseCurrency_quoteCurrenc_key" ON "WorkspaceExchangeRate"("workspaceId", "baseCurrency", "quoteCurrency", "date");

-- AddForeignKey
ALTER TABLE "WorkspaceExchangeRate" ADD CONSTRAINT "WorkspaceExchangeRate_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "WorkspaceExchangeRate" ADD CONSTRAINT "WorkspaceExchangeRate_setByUserId_fkey" FOREIGN KEY ("setByUserId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
