import "server-only";

import type { User } from "@/generated/prisma/client";
import {
  resolveMemberActor,
  type UserActor,
  type WorkspaceActor,
  type WorkspaceSummary
} from "@/server/access-control/actor";
import type { EffectivePermissions } from "@/server/access-control/effectivePermissions";
import type { PermissionKey } from "@/server/access-control/permissions";
import { userDb } from "@/server/db/prisma";

/**
 * Where a scoped credential may act (ADR 0032 § 3): a connected app's grant (#348) or a personal
 * API token (#349). Its scope is a set of the user's workspaces or all of them; "all" is read when
 * the call is made, so a workspace created or joined later is reached at once and one the user has
 * left is not. The scope is a boundary: a workspace outside it does not exist for the credential,
 * whichever tool or endpoint names it.
 */
export type ScopedCredential = {
  user: User;
  /** The credential's own permission set, before any role is intersected. */
  permissions: readonly PermissionKey[];
  /** True: every workspace the user is a member of when a call is made. */
  allWorkspaces: boolean;
  /** The chosen workspaces, when not `allWorkspaces`. */
  workspaceIds: readonly string[];
  /**
   * A feedback triage token (#537): it acts in no workspace, whatever its scope says, and its user
   * actor is marked so that only the feedback administration tools accept it.
   */
  feedbackTriage?: boolean;
};

function inScope(credential: ScopedCredential, workspaceId: string) {
  return credential.allWorkspaces || credential.workspaceIds.includes(workspaceId);
}

/**
 * The active workspaces of the scope the user is still a member of, oldest membership first: the
 * workspaces a call with the credential can act in now.
 */
export async function listScopeWorkspaces(credential: ScopedCredential): Promise<WorkspaceSummary[]> {
  const memberships = await userDb(credential.user.id).workspaceMember.findMany({
    where: {
      userId: credential.user.id,
      workspace: { archivedAt: null },
      ...(credential.allWorkspaces ? {} : { workspaceId: { in: [...credential.workspaceIds] } })
    },
    orderBy: { createdAt: "asc" },
    select: { workspace: { select: { id: true, name: true, slug: true } } }
  });

  return memberships.map(({ workspace }) => workspace);
}

/**
 * The credential as its user in one workspace: its permission set intersected with the user's roles
 * there, through the same `resolveMemberActor` a session uses. `null` outside the scope, for a
 * workspace the user is not a member of, and for an archived one.
 */
export function resolveScopedWorkspaceActor(
  credential: ScopedCredential,
  workspaceId: string
): Promise<WorkspaceActor | null> {
  if (credential.feedbackTriage || !inScope(credential, workspaceId)) {
    return Promise.resolve(null);
  }

  return resolveMemberActor(
    {
      userId: credential.user.id,
      workspace: { id: workspaceId },
      tokenPermissions: [...credential.permissions]
    },
    { allowArchived: false }
  );
}

/**
 * The credential as its user, for operations that act for the user rather than in a workspace:
 * checked against the credential's own permission set (ADR 0032 § 3), and seeing only the scope's
 * workspaces.
 */
export function scopedUserActor(
  credential: ScopedCredential,
  reachable: readonly WorkspaceSummary[]
): UserActor {
  return {
    source: "token",
    user: credential.user,
    permissions: new Set<PermissionKey>(credential.permissions),
    reachesAllWorkspaces: credential.allWorkspaces,
    reachableWorkspaces: reachable,
    defaultWorkspace: reachable.length === 1 ? reachable[0] : null,
    visibleWorkspaceIds: credential.allWorkspaces ? null : [...credential.workspaceIds],
    ...(credential.feedbackTriage ? { feedbackTriageOnly: true as const } : {}),
    permissionsIn: async (workspaceId): Promise<EffectivePermissions> =>
      (await resolveScopedWorkspaceActor(credential, workspaceId))?.permissions ??
      new Set<PermissionKey>()
  };
}

/**
 * Who a scoped credential is when a request is made: the caller as its user, the workspaces its
 * workspace operations can act in, and how to resolve it in one of them for one call. Both adapters
 * (MCP and REST) take this shape and choose the workspace of each call from it.
 */
export type ScopedConnection = {
  userActor: UserActor;
  /** The active workspaces a workspace operation may act in, oldest membership first. */
  reachable: readonly WorkspaceSummary[];
  /** The caller in one reachable workspace; `null` when it can no longer act there. */
  actorIn: (workspaceId: string) => Promise<WorkspaceActor | null>;
};

/** The connection of a credential; `null` when its scope reaches no active workspace of its user. */
export async function openScopedConnection(
  credential: ScopedCredential
): Promise<ScopedConnection | null> {
  const reachable = await listScopeWorkspaces(credential);

  if (reachable.length === 0) {
    return null;
  }

  return {
    userActor: scopedUserActor(credential, reachable),
    reachable,
    actorIn: (workspaceId) => resolveScopedWorkspaceActor(credential, workspaceId)
  };
}
