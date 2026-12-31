-- Parameters of a design and BOM quantities as formulas (#826, ADR 0055).
--
-- Additive: a new table, and a nullable column that is empty for every existing line. No row changes.
-- The release before this one reads "quantityPerDesignator" alone, which holds the formula's result for
-- the default values.

-- AlterTable
ALTER TABLE "BomLineItem" ADD COLUMN     "quantityFormula" TEXT;

-- CreateTable
CREATE TABLE "DesignParameter" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "designId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "symbol" TEXT NOT NULL,
    "unit" TEXT,
    "defaultValue" DECIMAL(65,30) NOT NULL,
    "minValue" DECIMAL(65,30),
    "maxValue" DECIMAL(65,30),
    "allowedValues" DECIMAL(65,30)[],
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "DesignParameter_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "DesignParameter_workspaceId_idx" ON "DesignParameter"("workspaceId");

-- CreateIndex
CREATE UNIQUE INDEX "DesignParameter_designId_symbol_key" ON "DesignParameter"("designId", "symbol");

-- AddForeignKey
ALTER TABLE "DesignParameter" ADD CONSTRAINT "DesignParameter_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DesignParameter" ADD CONSTRAINT "DesignParameter_designId_fkey" FOREIGN KEY ("designId") REFERENCES "Design"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Only a number is stored as one (#456).
ALTER TABLE "DesignParameter"
  ADD CONSTRAINT "DesignParameter_numbers_not_nan" CHECK (
      "defaultValue" <> 'NaN'
      AND "minValue" <> 'NaN'
      AND "maxValue" <> 'NaN'
      AND 'NaN' <> ALL ("allowedValues")
  );

-- A workspace's rows (ADR 0047).
ALTER TABLE "DesignParameter" ENABLE ROW LEVEL SECURITY;

CREATE POLICY workspace_scope ON "DesignParameter"
  USING ("workspaceId" = current_setting('oso.workspace_id', true))
  WITH CHECK ("workspaceId" = current_setting('oso.workspace_id', true));
