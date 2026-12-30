-- A choice attribute may let a part have several of its options (#762). Only adds: every stored choice
-- stays in "PartAttributeValue"."choiceOptionId" and is read as one option; the new table holds the
-- options beside it.

-- AlterTable
ALTER TABLE "Attribute" ADD COLUMN     "allowsSeveralOptions" BOOLEAN NOT NULL DEFAULT false;

-- CreateTable
CREATE TABLE "PartAttributeFurtherOption" (
    "workspaceId" TEXT NOT NULL,
    "partAttributeValueId" TEXT NOT NULL,
    "choiceOptionId" TEXT NOT NULL,

    CONSTRAINT "PartAttributeFurtherOption_pkey" PRIMARY KEY ("partAttributeValueId","choiceOptionId")
);

-- CreateIndex
CREATE INDEX "PartAttributeFurtherOption_workspaceId_idx" ON "PartAttributeFurtherOption"("workspaceId");

-- CreateIndex
CREATE INDEX "PartAttributeFurtherOption_choiceOptionId_idx" ON "PartAttributeFurtherOption"("choiceOptionId");

-- AddForeignKey
ALTER TABLE "PartAttributeFurtherOption" ADD CONSTRAINT "PartAttributeFurtherOption_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PartAttributeFurtherOption" ADD CONSTRAINT "PartAttributeFurtherOption_partAttributeValueId_fkey" FOREIGN KEY ("partAttributeValueId") REFERENCES "PartAttributeValue"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PartAttributeFurtherOption" ADD CONSTRAINT "PartAttributeFurtherOption_choiceOptionId_fkey" FOREIGN KEY ("choiceOptionId") REFERENCES "AttributeChoiceOption"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Row-level security (ADR 0047): a session sees and writes its own workspace's rows only.
ALTER TABLE "PartAttributeFurtherOption" ENABLE ROW LEVEL SECURITY;

CREATE POLICY workspace_scope ON "PartAttributeFurtherOption"
  USING ("workspaceId" = current_setting('oso.workspace_id', true))
  WITH CHECK ("workspaceId" = current_setting('oso.workspace_id', true));
