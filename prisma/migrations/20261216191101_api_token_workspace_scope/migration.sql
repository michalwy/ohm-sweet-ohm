-- AlterTable
ALTER TABLE "ApiToken" ADD COLUMN     "allWorkspaces" BOOLEAN NOT NULL DEFAULT false;

-- CreateTable
CREATE TABLE "ApiTokenWorkspace" (
    "tokenId" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ApiTokenWorkspace_pkey" PRIMARY KEY ("tokenId","workspaceId")
);

-- CreateIndex
CREATE INDEX "ApiTokenWorkspace_workspaceId_idx" ON "ApiTokenWorkspace"("workspaceId");

-- AddForeignKey
ALTER TABLE "ApiTokenWorkspace" ADD CONSTRAINT "ApiTokenWorkspace_tokenId_fkey" FOREIGN KEY ("tokenId") REFERENCES "ApiToken"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ApiTokenWorkspace" ADD CONSTRAINT "ApiTokenWorkspace_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Fill the new scope from the existing tokens (#349): every token made before this migration
-- reaches exactly the one workspace it was created for. Nothing is dropped and no existing row is
-- changed; "ApiToken"."workspaceId" stays in place, and no token value or hash is touched.
INSERT INTO "ApiTokenWorkspace" ("tokenId", "workspaceId", "createdAt")
SELECT "id", "workspaceId", "createdAt" FROM "ApiToken";
