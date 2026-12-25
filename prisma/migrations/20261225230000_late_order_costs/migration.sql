-- Additional costs entered in another currency, and after a receipt (#714, ADR 0015, the owner,
-- 2026-12-25). Only adds: nullable columns and two tables. No existing row is changed: every cost
-- there is was entered in its order's currency before anything was received, which is what null says.
-- The release before this one works on: it reads `amount`, which stays in the order's currency.

-- AlterTable
ALTER TABLE "PurchaseOrderAdditionalCost" ADD COLUMN     "addedAfterReceiptAt" TIMESTAMP(3),
ADD COLUMN     "enteredAmount" DECIMAL(65,2),
ADD COLUMN     "enteredCurrency" TEXT,
ADD COLUMN     "enteredGrossAmount" DECIMAL(65,2),
ADD COLUMN     "exchangeRate" DECIMAL(65,30),
ADD COLUMN     "exchangeRateDate" DATE,
ADD COLUMN     "exchangeRateSource" "ExchangeRateSource";

-- CreateTable
CREATE TABLE "PurchaseOrderCostShare" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "additionalCostId" TEXT NOT NULL,
    "purchaseOrderItemId" TEXT NOT NULL,
    "partId" TEXT NOT NULL,
    "condition" "StockCondition" NOT NULL,
    "quantity" DECIMAL(65,30) NOT NULL,
    "unitCost" DECIMAL(65,30) NOT NULL,
    "unitCostPrimary" DECIMAL(65,30) NOT NULL,
    "unitGrossCostPrimary" DECIMAL(65,30) NOT NULL,

    CONSTRAINT "PurchaseOrderCostShare_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PurchaseOrderCostPart" (
    "workspaceId" TEXT NOT NULL,
    "additionalCostId" TEXT NOT NULL,
    "partId" TEXT NOT NULL,
    "stockBefore" JSONB NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PurchaseOrderCostPart_pkey" PRIMARY KEY ("additionalCostId","partId")
);

-- CreateIndex
CREATE INDEX "PurchaseOrderCostShare_workspaceId_idx" ON "PurchaseOrderCostShare"("workspaceId");

-- CreateIndex
CREATE INDEX "PurchaseOrderCostShare_purchaseOrderItemId_idx" ON "PurchaseOrderCostShare"("purchaseOrderItemId");

-- CreateIndex
CREATE INDEX "PurchaseOrderCostShare_partId_idx" ON "PurchaseOrderCostShare"("partId");

-- CreateIndex
CREATE UNIQUE INDEX "PurchaseOrderCostShare_additionalCostId_purchaseOrderItemId_key" ON "PurchaseOrderCostShare"("additionalCostId", "purchaseOrderItemId", "condition");

-- CreateIndex
CREATE INDEX "PurchaseOrderCostPart_workspaceId_idx" ON "PurchaseOrderCostPart"("workspaceId");

-- CreateIndex
CREATE INDEX "PurchaseOrderCostPart_partId_idx" ON "PurchaseOrderCostPart"("partId");

-- AddForeignKey
ALTER TABLE "PurchaseOrderCostShare" ADD CONSTRAINT "PurchaseOrderCostShare_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PurchaseOrderCostShare" ADD CONSTRAINT "PurchaseOrderCostShare_additionalCostId_fkey" FOREIGN KEY ("additionalCostId") REFERENCES "PurchaseOrderAdditionalCost"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PurchaseOrderCostShare" ADD CONSTRAINT "PurchaseOrderCostShare_purchaseOrderItemId_fkey" FOREIGN KEY ("purchaseOrderItemId") REFERENCES "PurchaseOrderItem"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PurchaseOrderCostShare" ADD CONSTRAINT "PurchaseOrderCostShare_partId_fkey" FOREIGN KEY ("partId") REFERENCES "Part"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PurchaseOrderCostPart" ADD CONSTRAINT "PurchaseOrderCostPart_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PurchaseOrderCostPart" ADD CONSTRAINT "PurchaseOrderCostPart_additionalCostId_fkey" FOREIGN KEY ("additionalCostId") REFERENCES "PurchaseOrderAdditionalCost"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PurchaseOrderCostPart" ADD CONSTRAINT "PurchaseOrderCostPart_partId_fkey" FOREIGN KEY ("partId") REFERENCES "Part"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- The number rules (ADR 0037) for the new columns (src/server/db/stockRules.ts).
ALTER TABLE "PurchaseOrderAdditionalCost"
  ADD CONSTRAINT "PurchaseOrderAdditionalCost_entered_not_nan" CHECK (
      "enteredAmount" <> 'NaN'
      AND "enteredGrossAmount" <> 'NaN'
      AND "exchangeRate" <> 'NaN'
  ),
  ADD CONSTRAINT "PurchaseOrderAdditionalCost_entered_not_negative" CHECK (
      "enteredAmount" >= 0
      AND "enteredGrossAmount" >= 0
      AND "exchangeRate" >= 0
  );

ALTER TABLE "PurchaseOrderCostShare"
  ADD CONSTRAINT "PurchaseOrderCostShare_numbers_not_nan" CHECK (
      "quantity" <> 'NaN'
      AND "unitCost" <> 'NaN'
      AND "unitCostPrimary" <> 'NaN'
      AND "unitGrossCostPrimary" <> 'NaN'
  ),
  ADD CONSTRAINT "PurchaseOrderCostShare_quantity_positive" CHECK (
      "quantity" > 0
  ),
  ADD CONSTRAINT "PurchaseOrderCostShare_costs_not_negative" CHECK (
      "unitCost" >= 0
      AND "unitCostPrimary" >= 0
      AND "unitGrossCostPrimary" >= 0
  );

-- The database's own workspace scope (ADR 0047).
ALTER TABLE "PurchaseOrderCostShare" ENABLE ROW LEVEL SECURITY;

CREATE POLICY workspace_scope ON "PurchaseOrderCostShare"
  USING ("workspaceId" = current_setting('oso.workspace_id', true))
  WITH CHECK ("workspaceId" = current_setting('oso.workspace_id', true));

ALTER TABLE "PurchaseOrderCostPart" ENABLE ROW LEVEL SECURITY;

CREATE POLICY workspace_scope ON "PurchaseOrderCostPart"
  USING ("workspaceId" = current_setting('oso.workspace_id', true))
  WITH CHECK ("workspaceId" = current_setting('oso.workspace_id', true));
