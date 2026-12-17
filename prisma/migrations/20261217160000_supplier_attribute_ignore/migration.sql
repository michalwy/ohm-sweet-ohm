-- CreateTable
CREATE TABLE "SupplierAttributeIgnoreStat" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "provider" TEXT NOT NULL,
    "sourceCategoryKey" TEXT NOT NULL,
    "targetCategoryScopeKey" TEXT NOT NULL,
    "sourceAttributeKey" TEXT NOT NULL,
    "score" INTEGER NOT NULL DEFAULT 0,
    "lastUsedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "SupplierAttributeIgnoreStat_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "SupplierAttributeIgnoreStat_workspaceId_provider_sourceCate_key" ON "SupplierAttributeIgnoreStat"("workspaceId", "provider", "sourceCategoryKey", "targetCategoryScopeKey", "sourceAttributeKey");

-- AddForeignKey
ALTER TABLE "SupplierAttributeIgnoreStat" ADD CONSTRAINT "SupplierAttributeIgnoreStat_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;
