-- A parameter that chooses the part (#829, ADR 0055): a parameter's values can be those of an attribute, and
-- a BOM line's matcher can compare with a parameter.
--
-- Additive: four nullable links, empty in every existing row. No row changes. A matcher that names a parameter
-- also holds the value of its default, which is all that the release before this one reads.

-- AlterTable
ALTER TABLE "BomMatcher" ADD COLUMN     "parameterId" TEXT;

-- AlterTable
ALTER TABLE "DesignParameter" ADD COLUMN     "attributeId" TEXT,
ADD COLUMN     "defaultChoiceOptionId" TEXT;

-- AlterTable
ALTER TABLE "DesignVariantValue" ADD COLUMN     "choiceOptionId" TEXT;

-- CreateIndex
CREATE INDEX "BomMatcher_parameterId_idx" ON "BomMatcher"("parameterId");

-- CreateIndex
CREATE INDEX "DesignParameter_attributeId_idx" ON "DesignParameter"("attributeId");

-- CreateIndex
CREATE INDEX "DesignParameter_defaultChoiceOptionId_idx" ON "DesignParameter"("defaultChoiceOptionId");

-- CreateIndex
CREATE INDEX "DesignVariantValue_choiceOptionId_idx" ON "DesignVariantValue"("choiceOptionId");

-- AddForeignKey
ALTER TABLE "DesignParameter" ADD CONSTRAINT "DesignParameter_attributeId_fkey" FOREIGN KEY ("attributeId") REFERENCES "Attribute"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DesignParameter" ADD CONSTRAINT "DesignParameter_defaultChoiceOptionId_fkey" FOREIGN KEY ("defaultChoiceOptionId") REFERENCES "AttributeChoiceOption"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DesignVariantValue" ADD CONSTRAINT "DesignVariantValue_choiceOptionId_fkey" FOREIGN KEY ("choiceOptionId") REFERENCES "AttributeChoiceOption"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BomMatcher" ADD CONSTRAINT "BomMatcher_parameterId_fkey" FOREIGN KEY ("parameterId") REFERENCES "DesignParameter"("id") ON DELETE SET NULL ON UPDATE CASCADE;
