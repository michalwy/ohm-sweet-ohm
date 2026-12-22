import "server-only";

import type { UserActor, WorkspaceActor, WorkspaceSummary } from "@/server/access-control/actor";
import {
  listArchivedScopeWorkspaces,
  listScopeWorkspaces,
  resolveScopedWorkspaceActor,
  scopedUserActor,
  type ArchivedScopeWorkspace
} from "@/server/access-control/workspaceScope";
import type { OAuthConnection } from "@/server/oauth/oauthServer";

/**
 * Where a connected app may act (#348, ADR 0032 § 3). Its grant's scope is a set of the user's
 * workspaces or all of them; "all" is read when the call is made, so a workspace created or joined
 * later is reached at once and one the user has left is not. The scope is a boundary: a workspace
 * outside it does not exist for the app, whichever tool names it. The rules are shared with
 * personal API tokens (#349) in `workspaceScope.ts`; the grant's preset is its permission set.
 */

/**
 * The active workspaces of the scope the user is still a member of, oldest membership first: the
 * workspaces a call of the app can act in now.
 */
export function listConnectedAppWorkspaces(connection: OAuthConnection): Promise<WorkspaceSummary[]> {
  return listScopeWorkspaces(connection);
}

/** The archived workspaces of the scope: no call acts in one, and a call that means one is told so (#586). */
export function listConnectedAppArchivedWorkspaces(
  connection: OAuthConnection
): Promise<ArchivedScopeWorkspace[]> {
  return listArchivedScopeWorkspaces(connection);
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
  return resolveScopedWorkspaceActor(connection, workspaceId);
}

/**
 * The app as its user, for operations that act for the user rather than in a workspace: checked
 * against the grant's own access preset (ADR 0032 § 3), and seeing only the scope's workspaces.
 */
export function connectedAppUserActor(
  connection: OAuthConnection,
  reachable: readonly WorkspaceSummary[]
): UserActor {
  return scopedUserActor(connection, reachable);
}
