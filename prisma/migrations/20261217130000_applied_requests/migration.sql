-- Request ids applied by create_inventory_entry and receive_purchase_order_items (#469): a call
-- repeated with the same id books nothing. A new table only; no existing row is read or changed.

-- CreateTable
CREATE TABLE "AppliedRequest" (
    "workspaceId" TEXT NOT NULL,
    "requestId" TEXT NOT NULL,
    "operation" TEXT NOT NULL,
    "requestHash" TEXT NOT NULL,
    "result" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AppliedRequest_pkey" PRIMARY KEY ("workspaceId","requestId")
);

-- CreateIndex
CREATE INDEX "AppliedRequest_workspaceId_createdAt_idx" ON "AppliedRequest"("workspaceId", "createdAt");

-- AddForeignKey
ALTER TABLE "AppliedRequest" ADD CONSTRAINT "AppliedRequest_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

