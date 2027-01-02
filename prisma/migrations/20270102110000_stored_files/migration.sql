-- Files that people add, kept in a file store outside the database (#910, ADR 0057). Only adds: two types, two
-- tables and a column with a default. No existing row is read for its content, changed or removed.
--
-- The release before this one works on: it neither reads nor writes the tables, and its own insert into
-- "InstanceSettings" gets the default. When it deletes a workspace, the files' rows go by CASCADE and the objects
-- are left without a file by SET NULL, which is what has this release delete them from the store later.

-- CreateEnum
CREATE TYPE "PictureState" AS ENUM ('PREPARING', 'READY', 'FAILED');

-- CreateEnum
CREATE TYPE "StoredObjectKind" AS ENUM ('CONTENT', 'PAGE_PICTURE', 'LIST_PICTURE');

-- AlterTable
ALTER TABLE "InstanceSettings" ADD COLUMN     "fileStoreId" TEXT NOT NULL DEFAULT gen_random_uuid();

-- CreateTable
CREATE TABLE "StoredFile" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    -- Text people write, which lists of files are sorted by (#584).
    "name" TEXT COLLATE "und-x-icu" NOT NULL,
    "contentType" TEXT NOT NULL,
    "size" BIGINT NOT NULL,
    "pictureState" "PictureState",
    "pictureAttempts" INTEGER NOT NULL DEFAULT 0,
    "createdByUserId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "StoredFile_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "StoredObject" (
    "key" TEXT NOT NULL,
    "store" TEXT NOT NULL,
    "kind" "StoredObjectKind" NOT NULL,
    "size" BIGINT NOT NULL,
    "fileId" TEXT,
    "leaseEndsAt" TIMESTAMP(3) NOT NULL,
    "removalAttempts" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "StoredObject_pkey" PRIMARY KEY ("key")
);

-- CreateIndex
CREATE INDEX "StoredFile_workspaceId_size_idx" ON "StoredFile"("workspaceId", "size");

-- CreateIndex
CREATE INDEX "StoredFile_pictureState_idx" ON "StoredFile"("pictureState");

-- CreateIndex
CREATE UNIQUE INDEX "StoredObject_fileId_kind_key" ON "StoredObject"("fileId", "kind");

-- AddForeignKey
ALTER TABLE "StoredFile" ADD CONSTRAINT "StoredFile_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "StoredFile" ADD CONSTRAINT "StoredFile_createdByUserId_fkey" FOREIGN KEY ("createdByUserId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "StoredObject" ADD CONSTRAINT "StoredObject_fileId_fkey" FOREIGN KEY ("fileId") REFERENCES "StoredFile"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- What the app holds to, held by the database too.
ALTER TABLE "StoredFile" ADD CONSTRAINT "StoredFile_size_positive" CHECK ("size" > 0);
ALTER TABLE "StoredObject" ADD CONSTRAINT "StoredObject_size_positive" CHECK ("size" > 0);

-- A workspace's rows (ADR 0047). "StoredObject" is the installation's own: it names no workspace, and the
-- clean-up of the store must never take an object it was not shown for one that has no record.
ALTER TABLE "StoredFile" ENABLE ROW LEVEL SECURITY;

CREATE POLICY workspace_scope ON "StoredFile"
  USING ("workspaceId" = current_setting('oso.workspace_id', true))
  WITH CHECK ("workspaceId" = current_setting('oso.workspace_id', true));

-- The worker's search for pictures whose smaller versions are still to be made, in any workspace.
CREATE POLICY picture_preparation ON "StoredFile" FOR SELECT
  USING (current_setting('oso.instance_task', true) = 'picture-preparation' AND "pictureState" = 'PREPARING');
