-- CreateEnum
CREATE TYPE "FeedbackCommentAuthor" AS ENUM ('reporter', 'admin');

-- CreateEnum
CREATE TYPE "FeedbackCommentKind" AS ENUM ('comment', 'reopened');

-- AlterEnum
-- This migration adds more than one value to an enum.
-- With PostgreSQL versions 11 and earlier, this is not possible
-- in a single migration. This can be worked around by creating
-- multiple migrations, each migration adding only one value to
-- the enum.


ALTER TYPE "FeedbackStatus" ADD VALUE 'in_progress';
ALTER TYPE "FeedbackStatus" ADD VALUE 'waiting';
ALTER TYPE "FeedbackStatus" ADD VALUE 'resolved';
ALTER TYPE "FeedbackStatus" ADD VALUE 'dismissed';

-- AlterTable
ALTER TABLE "FeedbackReport" ADD COLUMN     "adminNote" TEXT,
ADD COLUMN     "closedAt" TIMESTAMP(3),
ADD COLUMN     "deliveredAt" TIMESTAMP(3),
ADD COLUMN     "fixCommitSha" TEXT,
ADD COLUMN     "fixCommittedAt" TIMESTAMP(3),
ADD COLUMN     "lastCommentAt" TIMESTAMP(3),
ADD COLUMN     "lastCommentBy" "FeedbackCommentAuthor",
ADD COLUMN     "resumeStatus" "FeedbackStatus";

-- CreateTable
CREATE TABLE "FeedbackComment" (
    "id" TEXT NOT NULL,
    "reportId" TEXT NOT NULL,
    "author" "FeedbackCommentAuthor" NOT NULL,
    "authorUserId" TEXT,
    "kind" "FeedbackCommentKind" NOT NULL DEFAULT 'comment',
    "body" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "FeedbackComment_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "FeedbackComment_reportId_createdAt_idx" ON "FeedbackComment"("reportId", "createdAt");

-- CreateIndex
CREATE INDEX "FeedbackComment_authorUserId_idx" ON "FeedbackComment"("authorUserId");

-- AddForeignKey
ALTER TABLE "FeedbackComment" ADD CONSTRAINT "FeedbackComment_reportId_fkey" FOREIGN KEY ("reportId") REFERENCES "FeedbackReport"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FeedbackComment" ADD CONSTRAINT "FeedbackComment_authorUserId_fkey" FOREIGN KEY ("authorUserId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
