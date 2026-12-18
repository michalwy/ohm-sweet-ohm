-- CreateTable
CREATE TABLE "WorkspaceInvitation" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "tokenHash" TEXT,
    "createdByUserId" TEXT,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "acceptedAt" TIMESTAMP(3),
    "acceptedByUserId" TEXT,
    "declinedAt" TIMESTAMP(3),
    "cancelledAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "WorkspaceInvitation_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "WorkspaceInvitationRole" (
    "invitationId" TEXT NOT NULL,
    "roleId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "WorkspaceInvitationRole_pkey" PRIMARY KEY ("invitationId","roleId")
);

-- CreateIndex
CREATE UNIQUE INDEX "WorkspaceInvitation_tokenHash_key" ON "WorkspaceInvitation"("tokenHash");

-- CreateIndex
CREATE INDEX "WorkspaceInvitation_workspaceId_idx" ON "WorkspaceInvitation"("workspaceId");

-- CreateIndex
CREATE INDEX "WorkspaceInvitation_email_idx" ON "WorkspaceInvitation"("email");

-- CreateIndex
CREATE INDEX "WorkspaceInvitation_createdByUserId_idx" ON "WorkspaceInvitation"("createdByUserId");

-- CreateIndex
CREATE INDEX "WorkspaceInvitation_acceptedByUserId_idx" ON "WorkspaceInvitation"("acceptedByUserId");

-- CreateIndex
CREATE INDEX "WorkspaceInvitationRole_roleId_idx" ON "WorkspaceInvitationRole"("roleId");

-- AddForeignKey
ALTER TABLE "WorkspaceInvitation" ADD CONSTRAINT "WorkspaceInvitation_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "WorkspaceInvitation" ADD CONSTRAINT "WorkspaceInvitation_createdByUserId_fkey" FOREIGN KEY ("createdByUserId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "WorkspaceInvitation" ADD CONSTRAINT "WorkspaceInvitation_acceptedByUserId_fkey" FOREIGN KEY ("acceptedByUserId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "WorkspaceInvitationRole" ADD CONSTRAINT "WorkspaceInvitationRole_invitationId_fkey" FOREIGN KEY ("invitationId") REFERENCES "WorkspaceInvitation"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "WorkspaceInvitationRole" ADD CONSTRAINT "WorkspaceInvitationRole_roleId_fkey" FOREIGN KEY ("roleId") REFERENCES "Role"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Row-level security (#554, ADR 0047): an invitation is its workspace's data, and so are its roles.

ALTER TABLE "WorkspaceInvitation" ENABLE ROW LEVEL SECURITY;

CREATE POLICY workspace_scope ON "WorkspaceInvitation"
  USING ("workspaceId" = current_setting('oso.workspace_id', true))
  WITH CHECK ("workspaceId" = current_setting('oso.workspace_id', true));

ALTER TABLE "WorkspaceInvitationRole" ENABLE ROW LEVEL SECURITY;

CREATE POLICY workspace_scope ON "WorkspaceInvitationRole"
  USING (EXISTS (
    SELECT 1 FROM "WorkspaceInvitation" parent
    WHERE parent."id" = "WorkspaceInvitationRole"."invitationId" AND parent."workspaceId" = current_setting('oso.workspace_id', true)
  ))
  WITH CHECK (EXISTS (
    SELECT 1 FROM "WorkspaceInvitation" parent
    WHERE parent."id" = "WorkspaceInvitationRole"."invitationId" AND parent."workspaceId" = current_setting('oso.workspace_id', true)
  ));

-- The named read of the invited person (#58): before they are a member, an invitation is found by
-- its link's token or by the person's email, with the name of the workspace it is for. Read only;
-- a workspace's row only behind an invitation to it, nothing else inside the workspace.

CREATE POLICY workspace_invitation ON "WorkspaceInvitation" FOR SELECT
  USING (current_setting('oso.instance_task', true) = 'workspace-invitation');

CREATE POLICY workspace_invitation ON "Workspace" FOR SELECT
  USING (current_setting('oso.instance_task', true) = 'workspace-invitation' AND EXISTS (
    SELECT 1 FROM "WorkspaceInvitation" invitation
    WHERE invitation."workspaceId" = "Workspace"."id"
  ));
