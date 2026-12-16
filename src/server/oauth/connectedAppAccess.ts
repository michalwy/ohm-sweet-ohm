import "server-only";

import {
  resolveMemberActor,
  type UserActor,
  type WorkspaceActor,
  type WorkspaceSummary
} from "@/server/access-control/actor";
import type { EffectivePermissions } from "@/server/access-control/effectivePermissions";
import type { PermissionKey } from "@/server/access-control/permissions";
import { prisma } from "@/server/db/prisma";
import type { OAuthConnection } from "@/server/oauth/oauthServer";

/**
 * Where a connected app may act (#348, ADR 0032 § 3). Its grant's scope is a set of the user's
 * workspaces or all of them; "all" is read when the call is made, so a workspace created or joined
 * later is reached at once and one the user has left is not. The scope is a boundary: a workspace
 * outside it does not exist for the app, whichever tool names it.
 */

function inScope(connection: OAuthConnection, workspaceId: string) {
  return connection.allWorkspaces || connection.workspaceIds.includes(workspaceId);
}

/**
 * The active workspaces of the scope the user is still a member of, oldest membership first: the
 * workspaces a call of the app can act in now.
 */
export async function listConnectedAppWorkspaces(
  connection: OAuthConnection
): Promise<WorkspaceSummary[]> {
  const memberships = await prisma.workspaceMember.findMany({
    where: {
      userId: connection.user.id,
      workspace: { archivedAt: null },
      ...(connection.allWorkspaces ? {} : { workspaceId: { in: connection.workspaceIds } })
    },
    orderBy: { createdAt: "asc" },
    select: { workspace: { select: { id: true, name: true, slug: true } } }
  });

  return memberships.map(({ workspace }) => workspace);
}

/**
 * The app as its user in one workspace: the grant's preset intersected with the user's roles there,
 * through the same `resolveMemberActor` sessions and API tokens use. `null` outside the scope, for a
 * workspace the user is not a member of, and for an archived one.
 */
export function resolveConnectedAppWorkspaceActor(
  connection: OAuthConnection,
  workspaceId: string
): Promise<WorkspaceActor | null> {
  if (!inScope(connection, workspaceId)) {
    return Promise.resolve(null);
  }

  return resolveMemberActor(
    {
      userId: connection.user.id,
      workspace: { id: workspaceId },
      tokenPermissions: connection.permissions
    },
    { allowArchived: false }
  );
}

/**
 * The app as its user, for operations that act for the user rather than in a workspace: checked
 * against the grant's own access preset (ADR 0032 § 3), and seeing only the scope's workspaces.
 */
export function connectedAppUserActor(
  connection: OAuthConnection,
  reachable: readonly WorkspaceSummary[]
): UserActor {
  return {
    source: "token",
    user: connection.user,
    permissions: new Set<PermissionKey>(connection.permissions),
    reachesAllWorkspaces: connection.allWorkspaces,
    reachableWorkspaces: reachable,
    defaultWorkspace: reachable.length === 1 ? reachable[0] : null,
    visibleWorkspaceIds: connection.allWorkspaces ? null : connection.workspaceIds,
    permissionsIn: async (workspaceId): Promise<EffectivePermissions> =>
      (await resolveConnectedAppWorkspaceActor(connection, workspaceId))?.permissions ??
      new Set<PermissionKey>()
  };
}
