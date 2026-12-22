import "server-only";

import { ADMIN_PERMISSION } from "@/server/access-control/permissions";
import { assignWorkspaceMemberRoles } from "@/server/access-control/members";
import { instanceTaskDb, prisma, workspaceDb } from "@/server/db/prisma";
import { getPgBoss } from "@/server/db/pgBoss";
import { archiveWorkspace, restoreWorkspace } from "@/server/workspaces/archiveMutations";
import { enqueueWorkspaceDeletion } from "@/server/workspaces/deletionQueue";
import { getRetentionDays } from "@/server/workspaces/retentionConfig";

import { getStorageUsage, getWorkspaceBytes } from "./adminStorage";
import { adminWorkspaceState, type AdminWorkspaceState } from "./instanceAdminPolicy";

/**
 * The admin panel's view of workspaces (#437) and of who belongs to them (#438). Every workspace
 * on the instance, whoever's it is, with its members and lifecycle. Callers have checked that the
 * acting user is an instance administrator.
 *
 * The lifecycle is the workspace's own (ADR 0016): archive, restore while no deletion is
 * scheduled, and permanent deletion of an archived workspace through the same deletion queue a
 * workspace administrator uses. The memberships are the instance administrator's tool, not the
 * workspace's member management (#58): an existing account is attached with roles of the
 * workspace, and a workspace always keeps a member who administers it. Memberships of an archived
 * workspace are left as they are until it is restored.
 */

export type { AdminWorkspaceState };

export type AdminWorkspaceMember = {
  userId: string;
  email: string;
  name: string | null;
  /** Whether the account is deleted (#513): it keeps its membership until it is restored or purged. */
  deleted: boolean;
  /** The member's role names in the workspace, sorted. */
  roles: string[];
  /** Whether one of the member's roles holds the administrator permission. */
  administers: boolean;
  joinedAt: Date;
};

export type AdminWorkspaceSummary = {
  id: string;
  name: string;
  slug: string;
  createdAt: Date;
  state: AdminWorkspaceState;
  archivedAt: Date | null;
  /** When an archived workspace is due for automatic deletion; null when not archived. */
  deletionDueAt: Date | null;
  /** When its permanent deletion was scheduled; null when it was not. */
  deletionScheduledAt: Date | null;
  memberCount: number;
  bytes: number;
};

export type AdminWorkspace = AdminWorkspaceSummary & {
  members: AdminWorkspaceMember[];
  /** The workspace's role names, sorted: what a member can be given. */
  roles: string[];
};

export type AdminWorkspaceFilter = "active" | "archived" | "all";

const DAY_MS = 24 * 60 * 60 * 1000;

const workspaceSelect = {
  id: true,
  name: true,
  slug: true,
  createdAt: true,
  archivedAt: true,
  deletionScheduledAt: true,
  _count: { select: { members: true } }
} as const;

type WorkspaceRow = {
  id: string;
  name: string;
  slug: string;
  createdAt: Date;
  archivedAt: Date | null;
  deletionScheduledAt: Date | null;
  _count: { members: number };
};

function toSummary(row: WorkspaceRow, bytes: number): AdminWorkspaceSummary {
  return {
    id: row.id,
    name: row.name,
    slug: row.slug,
    createdAt: row.createdAt,
    state: adminWorkspaceState(row),
    archivedAt: row.archivedAt,
    deletionDueAt: row.archivedAt ? new Date(row.archivedAt.getTime() + getRetentionDays() * DAY_MS) : null,
    deletionScheduledAt: row.deletionScheduledAt,
    memberCount: row._count.members,
    bytes
  };
}

async function workspaceBytes(): Promise<Map<string, number>> {
  const storage = await getStorageUsage();

  return new Map(storage.workspaces.map((workspace) => [workspace.id, workspace.bytes]));
}

/** Every workspace, oldest first; `active` leaves archived ones out, `archived` shows only them. */
export async function listAdminWorkspaces(filter: AdminWorkspaceFilter = "all"): Promise<AdminWorkspaceSummary[]> {
  const [rows, bytes] = await Promise.all([
    instanceTaskDb("workspace-directory").workspace.findMany({
      where: filter === "active" ? { archivedAt: null } : filter === "archived" ? { archivedAt: { not: null } } : {},
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
      select: workspaceSelect
    }),
    workspaceBytes()
  ]);

  return rows.map((row) => toSummary(row, bytes.get(row.id) ?? 0));
}

/** How many workspaces are active and how many archived (deletion in progress included). */
export async function countAdminWorkspaces(): Promise<{ active: number; archived: number }> {
  const directory = instanceTaskDb("workspace-directory");
  const [active, archived] = await Promise.all([
    directory.workspace.count({ where: { archivedAt: null } }),
    directory.workspace.count({ where: { archivedAt: { not: null } } })
  ]);

  return { active, archived };
}

/** The active workspaces an account is not a member of, with their role names: where it can be attached. */
export async function listAttachableWorkspaces(
  userId: string
): Promise<{ id: string; name: string; slug: string; roles: string[] }[]> {
  const rows = await instanceTaskDb("workspace-directory").workspace.findMany({
    where: { archivedAt: null, members: { none: { userId } } },
    orderBy: [{ name: "asc" }, { id: "asc" }],
    select: { id: true, name: true, slug: true, roles: { select: { name: true }, orderBy: { name: "asc" } } }
  });

  return rows.map((row) => ({ ...row, roles: row.roles.map(({ name }) => name) }));
}

/** One workspace with its members and roles; throws `workspace-not-found`. */
export async function getAdminWorkspace(workspaceId: string): Promise<AdminWorkspace> {
  const row = await workspaceDb(workspaceId).workspace.findUnique({
    where: { id: workspaceId },
    select: {
      ...workspaceSelect,
      roles: { select: { name: true }, orderBy: { name: "asc" } },
      members: {
        orderBy: [{ createdAt: "asc" }, { id: "asc" }],
        select: {
          createdAt: true,
          user: { select: { id: true, email: true, name: true, deletedAt: true } },
          roles: {
            select: { role: { select: { name: true, permissions: { select: { permissionKey: true } } } } }
          }
        }
      }
    }
  });

  if (!row) {
    throw new Error("workspace-not-found");
  }

  return {
    ...toSummary(row, await getWorkspaceBytes(row.id)),
    roles: row.roles.map(({ name }) => name),
    members: row.members.map((member) => ({
      userId: member.user.id,
      email: member.user.email,
      name: member.user.name,
      deleted: member.user.deletedAt !== null,
      roles: member.roles.map(({ role }) => role.name).sort((a, b) => a.localeCompare(b, "en")),
      administers: member.roles.some(({ role }) =>
        role.permissions.some(({ permissionKey }) => permissionKey === ADMIN_PERMISSION)
      ),
      joinedAt: member.createdAt
    }))
  };
}

async function loadLifecycle(workspaceId: string) {
  const workspace = await workspaceDb(workspaceId).workspace.findUnique({
    where: { id: workspaceId },
    select: { id: true, archivedAt: true, deletionScheduledAt: true }
  });

  if (!workspace) {
    throw new Error("workspace-not-found");
  }

  return workspace;
}

/** Archives any workspace. Throws `workspace-not-found`, `workspace-already-archived`. */
export async function adminArchiveWorkspace(actingUserId: string, workspaceId: string): Promise<AdminWorkspace> {
  const workspace = await loadLifecycle(workspaceId);

  if (workspace.archivedAt) {
    throw new Error("workspace-already-archived");
  }

  await archiveWorkspace(workspaceId);
  log("admin-workspace-archived", actingUserId, { workspaceId });

  return getAdminWorkspace(workspaceId);
}

/**
 * Restores an archived workspace, unless its permanent deletion is already scheduled. Throws
 * `workspace-not-found`, `workspace-not-archived`, `workspace-deletion-scheduled`.
 */
export async function adminRestoreWorkspace(actingUserId: string, workspaceId: string): Promise<AdminWorkspace> {
  const workspace = await loadLifecycle(workspaceId);

  if (!workspace.archivedAt) {
    throw new Error("workspace-not-archived");
  }

  if (workspace.deletionScheduledAt) {
    throw new Error("workspace-deletion-scheduled");
  }

  await restoreWorkspace(workspaceId);
  log("admin-workspace-restored", actingUserId, { workspaceId });

  return getAdminWorkspace(workspaceId);
}

export type ScheduleWorkspaceDeletion = (workspaceId: string) => Promise<void>;

const scheduleThroughQueue: ScheduleWorkspaceDeletion = async (workspaceId) =>
  enqueueWorkspaceDeletion(workspaceId, "manual", await getPgBoss());

/**
 * Schedules the permanent deletion of an archived workspace now, through the same queue as a
 * workspace administrator's "Permanently delete": the workspace shows *deletion in progress* until
 * the worker removes it. Throws `workspace-not-found`, `workspace-not-archived`,
 * `workspace-deletion-scheduled`.
 */
export async function adminDeleteWorkspace(
  actingUserId: string,
  workspaceId: string,
  schedule: ScheduleWorkspaceDeletion = scheduleThroughQueue
): Promise<AdminWorkspace> {
  const workspace = await loadLifecycle(workspaceId);

  if (!workspace.archivedAt) {
    throw new Error("workspace-not-archived");
  }

  if (workspace.deletionScheduledAt) {
    throw new Error("workspace-deletion-scheduled");
  }

  await schedule(workspaceId);
  log("admin-workspace-deletion-scheduled", actingUserId, { workspaceId });

  return getAdminWorkspace(workspaceId);
}

/** The workspace's roles by name; throws `role-not-in-workspace` for a name it does not have. */
async function resolveRoleIds(workspaceId: string, roleNames: readonly string[]): Promise<string[]> {
  const names = [...new Set(roleNames.map((name) => name.trim()).filter(Boolean))];

  if (names.length === 0) {
    throw new Error("member-requires-role");
  }

  const roles = await workspaceDb(workspaceId).role.findMany({ where: { workspaceId, name: { in: names } }, select: { id: true } });

  if (roles.length !== names.length) {
    throw new Error("role-not-in-workspace");
  }

  return roles.map(({ id }) => id);
}

async function findUser(input: { userId?: string; email?: string }) {
  const email = input.email?.trim().toLowerCase();
  const user = input.userId
    ? await prisma.user.findUnique({ where: { id: input.userId }, select: { id: true, deletedAt: true } })
    : email
      ? await prisma.user.findFirst({
          where: { email: { equals: email, mode: "insensitive" } },
          select: { id: true, deletedAt: true }
        })
      : null;

  if (!user) {
    throw new Error("user-not-found");
  }

  // A deleted account (#513) joins no workspace until it is restored.
  if (user.deletedAt) {
    throw new Error("user-deleted");
  }

  return user;
}

/**
 * Makes an existing account a member of a workspace with the given roles (#438). Refused for a
 * workspace that is archived (it has to be restored first) and for an account that already is a
 * member. Throws `workspace-not-found`, `workspace-archived`, `user-not-found`, `user-deleted`, `already-member`,
 * `member-requires-role`, `role-not-in-workspace`.
 */
export async function adminAttachUser(
  actingUserId: string,
  input: { workspaceId: string; userId?: string; email?: string; roleNames: readonly string[] }
): Promise<AdminWorkspace> {
  const workspace = await loadLifecycle(input.workspaceId);

  if (workspace.archivedAt) {
    throw new Error("workspace-archived");
  }

  const user = await findUser(input);
  const roleIds = await resolveRoleIds(workspace.id, input.roleNames);
  const existing = await workspaceDb(input.workspaceId).workspaceMember.findUnique({
    where: { workspaceId_userId: { workspaceId: workspace.id, userId: user.id } },
    select: { id: true }
  });

  if (existing) {
    throw new Error("already-member");
  }

  await workspaceDb(input.workspaceId).workspaceMember.create({
    data: {
      workspaceId: workspace.id,
      userId: user.id,
      roles: { create: roleIds.map((roleId) => ({ roleId })) }
    }
  });
  log("admin-member-attached", actingUserId, { workspaceId: workspace.id, userId: user.id });

  return getAdminWorkspace(workspace.id);
}

async function loadMember(workspaceId: string, userId: string) {
  const workspace = await loadLifecycle(workspaceId);

  if (workspace.archivedAt) {
    throw new Error("workspace-archived");
  }

  const member = await workspaceDb(workspaceId).workspaceMember.findUnique({
    where: { workspaceId_userId: { workspaceId, userId } },
    select: {
      id: true,
      roles: { select: { role: { select: { permissions: { select: { permissionKey: true } } } } } }
    }
  });

  if (!member) {
    throw new Error("not-member");
  }

  return member;
}

/**
 * Replaces a member's roles (#438). A workspace keeps at least one member who administers it.
 * Throws `workspace-not-found`, `workspace-archived`, `not-member`, `member-requires-role`,
 * `role-not-in-workspace`, `workspace-requires-admin`.
 */
export async function adminSetMemberRoles(
  actingUserId: string,
  input: { workspaceId: string; userId: string; roleNames: readonly string[] }
): Promise<AdminWorkspace> {
  const member = await loadMember(input.workspaceId, input.userId);
  const roleIds = await resolveRoleIds(input.workspaceId, input.roleNames);

  await assignWorkspaceMemberRoles({ workspaceId: input.workspaceId, workspaceMemberId: member.id, roleIds });
  log("admin-member-roles-set", actingUserId, { workspaceId: input.workspaceId, userId: input.userId });

  return getAdminWorkspace(input.workspaceId);
}

/**
 * Takes an account out of a workspace (#438). Refused when it would leave the workspace with no
 * member who administers it — its last member included — since nobody could manage it any more.
 * Throws `workspace-not-found`, `workspace-archived`, `not-member`, `workspace-requires-admin`.
 */
export async function adminDetachUser(
  actingUserId: string,
  input: { workspaceId: string; userId: string }
): Promise<AdminWorkspace> {
  const member = await loadMember(input.workspaceId, input.userId);
  const otherAdministrators = await workspaceDb(input.workspaceId).workspaceMember.count({
    where: {
      workspaceId: input.workspaceId,
      id: { not: member.id },
      // A deleted account (#513) administers nothing until it is restored.
      user: { deletedAt: null },
      roles: { some: { role: { permissions: { some: { permissionKey: ADMIN_PERMISSION } } } } }
    }
  });

  if (otherAdministrators === 0) {
    throw new Error("workspace-requires-admin");
  }

  await workspaceDb(input.workspaceId).workspaceMember.delete({ where: { id: member.id } });
  log("admin-member-detached", actingUserId, { workspaceId: input.workspaceId, userId: input.userId });

  return getAdminWorkspace(input.workspaceId);
}

function log(event: string, actingUserId: string, fields: Record<string, string>) {
  console.log(JSON.stringify({ event, actingUserId, ...fields }));
}
