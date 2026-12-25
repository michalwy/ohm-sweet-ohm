-- Whether the operator of the installation made a workspace invitation, and not a member (#685). Only
-- adds: one column with a constant default. No existing row is rewritten, and the release before this
-- one works on, as it neither reads nor writes the column.

-- AlterTable
ALTER TABLE "WorkspaceInvitation" ADD COLUMN     "createdByOperator" BOOLEAN NOT NULL DEFAULT false;
