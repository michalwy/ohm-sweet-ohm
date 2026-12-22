import "server-only";

import type { Prisma, User } from "@/generated/prisma/client";
import {
  getEffectivePermissions,
  permissionSetGrants,
  type EffectivePermissions
} from "@/server/access-control/effectivePermissions";
import { PERMISSIONS, type PermissionKey } from "@/server/access-control/permissions";
import { enterWorkspace, prisma, readUser } from "@/server/db/prisma";

const actorWorkspaceSelect = {
  id: true,
  name: true,
  slug: true,
  primaryCurrency: true,
  defaultPriceEntryMode: true,
  defaultTaxRate: true,
  activeSupplierProvider: true,
  defaultLocationId: true,
  archivedAt: true,
  deletionScheduledAt: true,
  createdAt: true,
  updatedAt: true
} as const;

/**
 * Who is acting, in which workspace, with which permissions (ADR 0030, #271).
 *
 * Every server action — and later every REST endpoint and MCP tool — authorizes against a
 * `WorkspaceActor`, whether the request carried a Better Auth session or an API token. Resolve one
 * with `resolveWorkspaceActor` (`src/server/auth/currentActor.ts`); never check a permission against
 * the session directly.
 */
export type WorkspaceActor = {
  source: "session" | "token";
  user: User;
  workspace: ActorWorkspace;
  permissions: EffectivePermissions;
};

export type ActorWorkspace = Prisma.WorkspaceGetPayload<{ select: typeof actorWorkspaceSelect }>;

export type ActorResolveOptions = {
  /**
   * Archived workspaces are denied (ADR 0016) unless the caller manages the workspace's own
   * lifecycle — archiving, restoring, scheduling deletion — and opts in.
   */
  allowArchived?: boolean;
};


const permissionKeys = new Set<string>(PERMISSIONS);

/**
 * The person's membership of the workspace, and the permissions of the roles they hold there.
 *
 * One transaction in two steps (#554, ADR 0047): the membership is read as the person, which is all
 * a person's own scope shows of a workspace; the roles are the workspace's own rows, read acting for
 * the workspace the membership has just proven. The person's own account needs neither scope, so it
 * is read beside them.
 */
async function loadMembership(
  userId: string,
  workspace: { id: string } | { slug: string }
) {
  const [user, membership] = await Promise.all([
    prisma.user.findUnique({ where: { id: userId } }),
    readUser(userId, async (asUser) => {
      const membership = await asUser.workspaceMember.findFirst({
        where: {
          userId,
          workspace: "id" in workspace ? { id: workspace.id } : { slug: workspace.slug }
        },
        select: {
          id: true,
          workspace: { select: actorWorkspaceSelect }
        }
      });

      if (!membership) {
        return null;
      }

      const inWorkspace = await enterWorkspace(asUser, membership.workspace.id);
      const permissions = await inWorkspace.rolePermission.findMany({
        where: { role: { members: { some: { workspaceMemberId: membership.id } } } },
        select: { permissionKey: true }
      });

      return { workspace: membership.workspace, permissions };
    })
  ]);

  return user && membership ? { user, ...membership } : null;
}

/**
 * Builds the actor for a known user in a workspace given by id or slug. `null` when the user is not
 * a member, or the workspace is archived and `allowArchived` is not set.
 *
 * `tokenPermissions` is `null` for a browser session and the token's permission set for an API
 * token; the effective permissions are then the intersection with the user's roles.
 */
export async function resolveMemberActor(
  {
    userId,
    workspace,
    tokenPermissions = null
  }: {
    userId: string;
    workspace: { id: string } | { slug: string };
    tokenPermissions?: PermissionKey[] | null;
  },
  options: ActorResolveOptions = {}
): Promise<WorkspaceActor | null> {
  const membership = await loadMembership(userId, workspace);

  if (!membership) {
    return null;
  }

  if (membership.workspace.archivedAt && !options.allowArchived) {
    return null;
  }

  const rolePermissions = membership.permissions
    .map(({ permissionKey }) => permissionKey)
    .filter((key): key is PermissionKey => permissionKeys.has(key));

  return {
    source: tokenPermissions === null ? "session" : "token",
    user: membership.user,
    workspace: membership.workspace,
    permissions: getEffectivePermissions({ rolePermissions, tokenPermissions })
  };
}

/** A workspace's id, name and slug: how a caller is told which workspace it acts in. */
export type WorkspaceSummary = Pick<ActorWorkspace, "id" | "name" | "slug">;

/**
 * Who is acting for operations that act for the user rather than in a workspace (ADR 0032 § 3):
 * `whoami`, the user's workspace list and lifecycle, display preferences, feedback, the token and
 * connected-app lists, the administrator's tools. There is no workspace of the call, so there is no
 * role to intersect with.
 *
 * - A connected app's (#348) actor holds its grant's own access preset, and sees only the
 *   workspaces of its scope.
 * - A personal API token's (#349) actor is built the same way, from the token's own permission set
 *   and scope (`workspaceScope.ts`).
 * - A session actor, bound to the workspace of its URL, is turned into one by
 *   `userActorFromWorkspaceActor`: its permissions are those it holds in that workspace, and it sees
 *   every workspace of its user.
 */
export type UserActor = {
  source: "session" | "token";
  user: User;
  permissions: EffectivePermissions;
  /** Whether the caller reaches every workspace of its user, including ones created or joined later. */
  reachesAllWorkspaces: boolean;
  /** The active workspaces a workspace operation of the caller may act in, oldest membership first. */
  reachableWorkspaces: readonly WorkspaceSummary[];
  /** The workspace a call that names none acts in; `null` when the caller reaches several or none. */
  defaultWorkspace: WorkspaceSummary | null;
  /**
   * The workspaces the user's workspace list, archiving and restoring may see (#348: a connected
   * app's scope is a hard boundary); `null` for every workspace of the user.
   */
  visibleWorkspaceIds: readonly string[] | null;
  /** The permissions the caller holds when it acts in one of its user's workspaces; empty where it cannot. */
  permissionsIn: (workspaceId: string) => Promise<EffectivePermissions>;
  /**
   * Set for a feedback triage token (#537): the caller may use the feedback administration tools
   * of an instance administrator and nothing else (`requireInstanceAdminActor`, the MCP tool list).
   */
  feedbackTriageOnly?: true;
};

export function isWorkspaceActor(actor: WorkspaceActor | UserActor): actor is WorkspaceActor {
  return "workspace" in actor;
}

export function userActorFromWorkspaceActor(actor: WorkspaceActor): UserActor {
  const workspace = { id: actor.workspace.id, name: actor.workspace.name, slug: actor.workspace.slug };

  return {
    source: actor.source,
    user: actor.user,
    permissions: actor.permissions,
    reachesAllWorkspaces: false,
    reachableWorkspaces: [workspace],
    defaultWorkspace: workspace,
    visibleWorkspaceIds: null,
    permissionsIn: async (workspaceId) =>
      workspaceId === actor.workspace.id ? actor.permissions : new Set<PermissionKey>()
  };
}

export function actorHasPermission(
  actor: Pick<WorkspaceActor | UserActor, "permissions">,
  permission: PermissionKey
) {
  return permissionSetGrants(actor.permissions, permission);
}

export function requireActorPermission(actor: WorkspaceActor, permission: PermissionKey) {
  if (!actorHasPermission(actor, permission)) {
    throw new Error("workspace-permission-denied");
  }
}
