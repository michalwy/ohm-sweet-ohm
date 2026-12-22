import "server-only";

import { OWNER_ROLE_NAME } from "@/server/access-control/permissions";
import { enterWorkspace, instanceTaskDb, prisma } from "@/server/db/prisma";
import { deleteWorkspaceRows } from "@/server/workspaces/deletionMutations";

import {
  accountPurgeDate,
  accountState,
  matchesAccountFilter,
  type AccountFilter,
  type AccountState
} from "./accountDeletionPolicy";
import { getInstanceAdminChecker } from "./instanceAdmin";
import { isSolelyOwnedWorkspace } from "./instanceAdminPolicy";

/**
 * The admin panel's view of accounts (#324): every user, the workspaces they belong to (with their
 * role there and the member count), and the deletions: the soft one, restorable for 30 days (#513,
 * ADR 0040), the permanent one, and deleting the user's data. Callers have checked that the acting
 * user is an instance administrator.
 */

export type AdminUserWorkspace = {
  id: string;
  name: string;
  slug: string;
  /** The user's role names in the workspace, sorted. */
  roles: string[];
  /** Whether the user holds the owner role there. */
  owner: boolean;
  /** Whether "delete the user's data" deletes it: the user owns it and no other member does. */
  solelyOwned: boolean;
  memberCount: number;
  archived: boolean;
};

export type AdminUser = {
  id: string;
  email: string;
  name: string | null;
  createdAt: Date;
  instanceAdmin: boolean;
  /** Active, deleted (restorable until `purgeAt`) or purging (#513). */
  state: AccountState;
  deletedAt: Date | null;
  /** When a deleted account is purged; null for an active one. */
  purgeAt: Date | null;
  workspaces: AdminUserWorkspace[];
};

const membershipSelect = {
  workspace: {
    select: {
      id: true,
      name: true,
      slug: true,
      archivedAt: true,
      _count: { select: { members: true } },
      members: {
        where: { roles: { some: { role: { name: OWNER_ROLE_NAME } } } },
        select: { userId: true }
      }
    }
  },
  roles: { select: { role: { select: { name: true } } } }
} as const;

type MembershipRow = {
  workspace: {
    id: string;
    name: string;
    slug: string;
    archivedAt: Date | null;
    _count: { members: number };
    members: { userId: string }[];
  };
  roles: { role: { name: string } }[];
};

function toAdminUserWorkspace(userId: string, membership: MembershipRow): AdminUserWorkspace {
  const roles = membership.roles.map(({ role }) => role.name).sort((a, b) => a.localeCompare(b, "en"));
  const owner = roles.includes(OWNER_ROLE_NAME);
  const otherOwnerCount = membership.workspace.members.filter((member) => member.userId !== userId).length;

  return {
    id: membership.workspace.id,
    name: membership.workspace.name,
    slug: membership.workspace.slug,
    roles,
    owner,
    solelyOwned: isSolelyOwnedWorkspace({ userIsOwner: owner, otherOwnerCount }),
    memberCount: membership.workspace._count.members,
    archived: membership.workspace.archivedAt !== null
  };
}

async function loadUsers(where: { id?: string }): Promise<AdminUser[]> {
  // Accounts with their workspaces, whoever's they are: the administration panel's directory.
  const users = await instanceTaskDb("workspace-directory").user.findMany({
    where,
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    select: {
      id: true,
      email: true,
      name: true,
      createdAt: true,
      deletedAt: true,
      purgeStartedAt: true,
      memberships: { select: membershipSelect, orderBy: { createdAt: "asc" } }
    }
  });

  const isAdmin = await getInstanceAdminChecker();

  return users.map((user) => ({
    id: user.id,
    email: user.email,
    name: user.name,
    createdAt: user.createdAt,
    instanceAdmin: isAdmin(user.id),
    state: accountState(user),
    deletedAt: user.deletedAt,
    purgeAt: user.deletedAt ? accountPurgeDate(user.deletedAt) : null,
    workspaces: user.memberships.map((membership) => toAdminUserWorkspace(user.id, membership))
  }));
}

/** Every account, oldest first, with what it owns; `filter` narrows them by state. */
export async function listAdminUsers(filter: AccountFilter = "all"): Promise<AdminUser[]> {
  return (await loadUsers({})).filter((user) => matchesAccountFilter(user.state, filter));
}

/** One account; throws `user-not-found`. */
export async function getAdminUser(userId: string): Promise<AdminUser> {
  const [user] = await loadUsers({ id: userId });

  if (!user) {
    throw new Error("user-not-found");
  }

  return user;
}

export type AdminDeletionResult = {
  /** The workspaces deleted, with everything in them. */
  deletedWorkspaces: { id: string; name: string; slug: string }[];
  /** Whether the account itself was deleted. */
  userDeleted: boolean;
};

/** Generous: a demo workspace has a few thousand rows, and the deletion runs in one transaction. */
const DELETION_TIMEOUT_MS = 120_000;

async function guardDeletion(actingUserId: string, userId: string): Promise<AdminUser> {
  if (actingUserId === userId) {
    throw new Error("cannot-delete-self");
  }

  const user = await getAdminUser(userId);

  if (user.instanceAdmin) {
    throw new Error("cannot-delete-instance-admin");
  }

  return user;
}

/**
 * Deletes a user's data entirely (#324): every workspace the user solely owns, and everything in
 * it, at once — not restorable. Co-owned workspaces stay with their other owners, and the account
 * stays. Throws `cannot-delete-self`, `cannot-delete-instance-admin` or `user-not-found`.
 */
export async function deleteAdminUserData(actingUserId: string, userId: string): Promise<AdminDeletionResult> {
  const user = await guardDeletion(actingUserId, userId);
  const doomed = user.workspaces.filter((workspace) => workspace.solelyOwned);

  await prisma.$transaction(
    async (tx) => {
      for (const workspace of doomed) {
        await deleteWorkspaceRows(await enterWorkspace(tx, workspace.id), workspace.id);
      }
    },
    { timeout: DELETION_TIMEOUT_MS }
  );

  logDeletion("admin-user-data-deleted", actingUserId, userId, doomed);

  return { deletedWorkspaces: doomed.map(({ id, name, slug }) => ({ id, name, slug })), userDeleted: false };
}

/**
 * Deletes an account softly (#513, ADR 0040): it is marked deleted and its credentials go at once
 * (sessions, API tokens, connected apps with their codes and tokens), so it is signed out and
 * disconnected now. Nothing else is touched: memberships, roles, workspaces and records stay, and
 * `restoreAdminUser` brings it back exactly as it was until the worker purges it, 30 days later
 * (`accountPurge.ts`). Throws `cannot-delete-self`, `cannot-delete-instance-admin`,
 * `user-not-found` or `user-already-deleted`.
 */
export async function deleteAdminUser(actingUserId: string, userId: string, now: Date = new Date()): Promise<AdminUser> {
  await guardDeletion(actingUserId, userId);

  await prisma.$transaction(async (tx) => {
    const marked = await tx.user.updateMany({
      where: { id: userId, deletedAt: null },
      data: { deletedAt: now, deletedByUserId: actingUserId }
    });

    if (marked.count === 0) {
      throw new Error("user-already-deleted");
    }

    await tx.session.deleteMany({ where: { userId } });
    await tx.apiToken.deleteMany({ where: { userId } });
    // A grant's authorization codes and tokens cascade with it.
    await tx.oAuthGrant.deleteMany({ where: { userId } });
  });

  logDeletion("admin-user-soft-deleted", actingUserId, userId, []);

  return getAdminUser(userId);
}

/**
 * Restores a deleted account (#513) until its purge starts: the mark is cleared in one conditional
 * update that also requires no purge to have started, so a restore and a purge cannot both win.
 * Throws `user-not-found`, `user-not-deleted` or `user-purge-started`.
 */
export async function restoreAdminUser(actingUserId: string, userId: string): Promise<AdminUser> {
  const restored = await prisma.user.updateMany({
    where: { id: userId, deletedAt: { not: null }, purgeStartedAt: null },
    data: { deletedAt: null, deletedByUserId: null }
  });

  if (restored.count === 0) {
    const user = await prisma.user.findUnique({ where: { id: userId }, select: { deletedAt: true } });

    if (!user) {
      throw new Error("user-not-found");
    }

    throw new Error(user.deletedAt ? "user-purge-started" : "user-not-deleted");
  }

  logDeletion("admin-user-restored", actingUserId, userId, []);

  return getAdminUser(userId);
}

/**
 * Deletes an account permanently, at once (#324; "Delete permanently now" since #513), whether it
 * is active or already deleted: see `purgeAccount`. Throws `cannot-delete-self`,
 * `cannot-delete-instance-admin` or `user-not-found`.
 */
export async function deleteAdminUserPermanently(actingUserId: string, userId: string): Promise<AdminDeletionResult> {
  await guardDeletion(actingUserId, userId);

  const deletedWorkspaces = await purgeAccount(userId);

  logDeletion("admin-user-deleted", actingUserId, userId, deletedWorkspaces);

  return { deletedWorkspaces, userDeleted: true };
}

/**
 * Removes an account for good: the account, its sessions, API tokens, connected apps and
 * memberships, and every workspace it is the only member of (nobody could reach it any more).
 * Records it created in shared workspaces stay, without their creator. Used by "Delete permanently
 * now" and by the purge of a deleted account (`accountPurge.ts`). Throws `user-not-found`.
 */
export async function purgeAccount(userId: string): Promise<{ id: string; name: string; slug: string }[]> {
  const user = await getAdminUser(userId);
  const doomed = user.workspaces.filter((workspace) => workspace.memberCount === 1);

  await prisma.$transaction(
    async (tx) => {
      // One transaction over the account and its workspaces: it acts for each workspace in turn.
      for (const workspace of doomed) {
        await deleteWorkspaceRows(await enterWorkspace(tx, workspace.id), workspace.id);
      }

      await tx.user.delete({ where: { id: userId } });
    },
    { timeout: DELETION_TIMEOUT_MS }
  );

  return doomed.map(({ id, name, slug }) => ({ id, name, slug }));
}

function logDeletion(
  event: string,
  actingUserId: string,
  userId: string,
  workspaces: readonly { id: string }[]
) {
  console.log(
    JSON.stringify({ event, actingUserId, userId, workspaceIds: workspaces.map(({ id }) => id) })
  );
}
