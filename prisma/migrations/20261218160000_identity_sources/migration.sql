-- Identity sources (#552, ADR 0045). Expand only: one new table and one unique index.
-- Every existing Account row already has its own (providerId, accountId) pair: a password account
-- carries its user id, an OAuth account its provider subject; no row is rewritten.

-- CreateTable
CREATE TABLE "SpentWorkspaceGrant" (
    "jti" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "spentAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "SpentWorkspaceGrant_pkey" PRIMARY KEY ("jti")
);

-- CreateIndex
CREATE INDEX "SpentWorkspaceGrant_expiresAt_idx" ON "SpentWorkspaceGrant"("expiresAt");

-- CreateIndex
CREATE UNIQUE INDEX "Account_providerId_accountId_key" ON "Account"("providerId", "accountId");

