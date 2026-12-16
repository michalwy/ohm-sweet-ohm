-- CreateTable
CREATE TABLE "SignUpInvitation" (
    "id" TEXT NOT NULL,
    "tokenHash" TEXT NOT NULL,
    "note" TEXT,
    "createdByUserId" TEXT,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "usedAt" TIMESTAMP(3),
    "usedByUserId" TEXT,
    "revokedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "SignUpInvitation_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "SignUpInvitation_tokenHash_key" ON "SignUpInvitation"("tokenHash");

-- CreateIndex
CREATE INDEX "SignUpInvitation_createdByUserId_idx" ON "SignUpInvitation"("createdByUserId");

-- CreateIndex
CREATE INDEX "SignUpInvitation_usedByUserId_idx" ON "SignUpInvitation"("usedByUserId");

-- AddForeignKey
ALTER TABLE "SignUpInvitation" ADD CONSTRAINT "SignUpInvitation_createdByUserId_fkey" FOREIGN KEY ("createdByUserId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SignUpInvitation" ADD CONSTRAINT "SignUpInvitation_usedByUserId_fkey" FOREIGN KEY ("usedByUserId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
