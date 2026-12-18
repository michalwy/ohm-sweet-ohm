import "server-only";

import { ADMIN_PERMISSION, type PermissionKey } from "@/server/access-control/permissions";
import { workspaceDb } from "@/server/db/prisma";

type WorkspacePermissionInput = {
  userId: string;
  workspaceId: string;
  permission: PermissionKey;
};

/**
 * A role-only check for a user in a workspace, archived or not.
 *
 * Domain functions that take `{ userId, workspaceId }` re-check with it as defence in depth. It
 * knows nothing of API tokens, so it is never the authorization of a request: the adapter in front
 * of the domain function — a server action, a REST endpoint, an MCP tool — checks the request's
 * `WorkspaceActor` first (ADR 0030, `docs/agents/architecture.md`).
 *
 * The caller names the workspace it already acts in, so the permissions of the roles the user holds
 * there are read acting for that workspace, in one statement (#554): `admin` grants everything
 * (ADR 0005), and a user who is no member holds no role.
 */
export async function hasWorkspacePermission({
  userId,
  workspaceId,
  permission
}: WorkspacePermissionInput) {
  if (!userId || !workspaceId) {
    return false;
  }

  const held = await workspaceDb(workspaceId).rolePermission.findMany({
    where: {
      permissionKey: { in: [ADMIN_PERMISSION, permission] },
      role: { members: { some: { workspaceMember: { userId } } } }
    },
    select: { permissionKey: true },
    take: 1
  });

  return held.length > 0;
}

export async function authorizeWorkspacePermission(
  input: WorkspacePermissionInput
) {
  const isAllowed = await hasWorkspacePermission(input);

  if (!isAllowed) {
    throw new Error("workspace-permission-denied");
  }
}
