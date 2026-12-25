-- CreateTable
CREATE TABLE "SupplierValueMappingStat" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "provider" TEXT NOT NULL,
    "sourceAttributeKey" TEXT NOT NULL,
    "sourceValueKey" TEXT NOT NULL,
    "targetOptionId" TEXT NOT NULL,
    "score" INTEGER NOT NULL DEFAULT 0,
    "lastUsedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "SupplierValueMappingStat_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "SupplierValueMappingStat_targetOptionId_idx" ON "SupplierValueMappingStat"("targetOptionId");

-- CreateIndex
CREATE UNIQUE INDEX "SupplierValueMappingStat_workspaceId_provider_sourceAttribu_key" ON "SupplierValueMappingStat"("workspaceId", "provider", "sourceAttributeKey", "sourceValueKey", "targetOptionId");

-- AddForeignKey
ALTER TABLE "SupplierValueMappingStat" ADD CONSTRAINT "SupplierValueMappingStat_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SupplierValueMappingStat" ADD CONSTRAINT "SupplierValueMappingStat_targetOptionId_fkey" FOREIGN KEY ("targetOptionId") REFERENCES "AttributeChoiceOption"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Row-level security (ADR 0047): a session sees and writes its own workspace's rows only.
ALTER TABLE "SupplierValueMappingStat" ENABLE ROW LEVEL SECURITY;

CREATE POLICY workspace_scope ON "SupplierValueMappingStat"
  USING ("workspaceId" = current_setting('oso.workspace_id', true))
  WITH CHECK ("workspaceId" = current_setting('oso.workspace_id', true));
