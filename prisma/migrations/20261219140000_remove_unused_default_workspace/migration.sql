-- #573: a new installation no longer keeps the empty "Default workspace" that
-- 20260520120000_add_workspace_access_control inserts. That migration stays as it is, so this one
-- removes the workspace again, but only on an installation that has never been used: no account at
-- all and no member in the workspace. An installation with any account keeps its default workspace.
-- Everything that belongs to a workspace is deleted with it (ON DELETE CASCADE); on an unused
-- installation that is only what the migrations themselves created for it.
DELETE FROM "Workspace" AS w
WHERE w."id" = 'default-workspace'
  AND w."slug" = 'default'
  AND NOT EXISTS (SELECT 1 FROM "User")
  AND NOT EXISTS (SELECT 1 FROM "WorkspaceMember" AS m WHERE m."workspaceId" = w."id");
