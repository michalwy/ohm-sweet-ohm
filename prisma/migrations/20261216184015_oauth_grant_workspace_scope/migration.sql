-- AlterTable
ALTER TABLE "OAuthGrant" ADD COLUMN     "allWorkspaces" BOOLEAN NOT NULL DEFAULT false;

-- CreateTable
CREATE TABLE "OAuthGrantWorkspace" (
    "grantId" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "OAuthGrantWorkspace_pkey" PRIMARY KEY ("grantId","workspaceId")
);

-- CreateIndex
CREATE INDEX "OAuthGrantWorkspace_workspaceId_idx" ON "OAuthGrantWorkspace"("workspaceId");

-- AddForeignKey
ALTER TABLE "OAuthGrantWorkspace" ADD CONSTRAINT "OAuthGrantWorkspace_grantId_fkey" FOREIGN KEY ("grantId") REFERENCES "OAuthGrant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "OAuthGrantWorkspace" ADD CONSTRAINT "OAuthGrantWorkspace_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Fill the new scope from the existing grants (#348): every grant made before this migration
-- reaches exactly the one workspace it was approved for. Nothing is dropped and no existing row is
-- changed; "OAuthGrant"."workspaceId" stays in place, and no token is touched.
INSERT INTO "OAuthGrantWorkspace" ("grantId", "workspaceId", "createdAt")
SELECT "id", "workspaceId", "createdAt" FROM "OAuthGrant";
