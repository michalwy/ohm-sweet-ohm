-- Variants of a design: a set of values and the part that comes out (#827, ADR 0055).
--
-- Additive: two new tables, and a nullable link from "Build" that is empty for every existing build. Such a
-- build makes the design's own part, as it always did, and so does every build that the release before this
-- one writes. No row changes.

-- AlterTable
ALTER TABLE "Build" ADD COLUMN     "variantId" TEXT;

-- CreateTable
CREATE TABLE "DesignVariant" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "designId" TEXT NOT NULL,
    "outputPartId" TEXT NOT NULL,
    "valuesKey" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "DesignVariant_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "DesignVariantValue" (
    "variantId" TEXT NOT NULL,
    "parameterId" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "value" DECIMAL(65,30) NOT NULL,

    CONSTRAINT "DesignVariantValue_pkey" PRIMARY KEY ("variantId","parameterId")
);

-- CreateIndex
CREATE UNIQUE INDEX "DesignVariant_outputPartId_key" ON "DesignVariant"("outputPartId");

-- CreateIndex
CREATE INDEX "DesignVariant_workspaceId_idx" ON "DesignVariant"("workspaceId");

-- CreateIndex
CREATE UNIQUE INDEX "DesignVariant_designId_valuesKey_key" ON "DesignVariant"("designId", "valuesKey");

-- CreateIndex
CREATE INDEX "DesignVariantValue_parameterId_idx" ON "DesignVariantValue"("parameterId");

-- CreateIndex
CREATE INDEX "DesignVariantValue_workspaceId_idx" ON "DesignVariantValue"("workspaceId");

-- CreateIndex
CREATE INDEX "Build_variantId_idx" ON "Build"("variantId");

-- AddForeignKey
ALTER TABLE "DesignVariant" ADD CONSTRAINT "DesignVariant_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DesignVariant" ADD CONSTRAINT "DesignVariant_designId_fkey" FOREIGN KEY ("designId") REFERENCES "Design"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DesignVariant" ADD CONSTRAINT "DesignVariant_outputPartId_fkey" FOREIGN KEY ("outputPartId") REFERENCES "Part"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DesignVariantValue" ADD CONSTRAINT "DesignVariantValue_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DesignVariantValue" ADD CONSTRAINT "DesignVariantValue_variantId_fkey" FOREIGN KEY ("variantId") REFERENCES "DesignVariant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DesignVariantValue" ADD CONSTRAINT "DesignVariantValue_parameterId_fkey" FOREIGN KEY ("parameterId") REFERENCES "DesignParameter"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Build" ADD CONSTRAINT "Build_variantId_fkey" FOREIGN KEY ("variantId") REFERENCES "DesignVariant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Only a number is stored as one (#456).
ALTER TABLE "DesignVariantValue" ADD CONSTRAINT "DesignVariantValue_numbers_not_nan" CHECK ("value" <> 'NaN');

-- A workspace's rows (ADR 0047).
ALTER TABLE "DesignVariant" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "DesignVariantValue" ENABLE ROW LEVEL SECURITY;

CREATE POLICY workspace_scope ON "DesignVariant"
  USING ("workspaceId" = current_setting('oso.workspace_id', true))
  WITH CHECK ("workspaceId" = current_setting('oso.workspace_id', true));

CREATE POLICY workspace_scope ON "DesignVariantValue"
  USING ("workspaceId" = current_setting('oso.workspace_id', true))
  WITH CHECK ("workspaceId" = current_setting('oso.workspace_id', true));
