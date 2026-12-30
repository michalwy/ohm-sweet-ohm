import "server-only";

import { createHash, randomBytes } from "node:crypto";

import { Prisma } from "@/generated/prisma/client";
import { ADMIN_PERMISSION } from "@/server/access-control/permissions";
import { isExternalIdentity } from "@/server/auth/identitySource";
import { workspaceDb } from "@/server/db/prisma";
import { normalizeBaseUrl } from "@/server/oauth/oauthValues";

import {
  joinPath,
  normalizeInvitationEmail,
  pendingInvitationWhere,
  WORKSPACE_INVITATION_LIFETIME_DAYS
} from "./invitationPolicy";
import { countUse } from "@/server/telemetry/usage";

/**
 * Workspace member management (#58): the members of one workspace, their roles, removal, and the
 * invitations that bring new people in. Everything here acts for the one workspace it is given; the
 * caller has resolved the actor and checked `members:read` or `members:write` on it.
 *
 * Two rules beyond the permission:
 *
 * - **A workspace keeps an administrator.** A change that would leave no member whose roles hold
 *   `admin` (an account with the deletion mark does not count) is refused with `last-administrator`.
 *   The workspace's row is locked first, so two changes cannot each leave the other as the last one.
 * - **Only an administrator gives or takes administration.** `members:write` lets a person manage
 *   members, and the editor role holds it; without this rule they could make themselves an
 *   administrator. Inviting with, giving or taking a role that holds `admin`, and removing a member
 *   who holds one, needs the acting person's own roles to hold `admin` (`workspace-requires-admin`).
 *   Their roles are read here, so the rule holds for a token, which never carries `admin`, too.
 */

const DAY_MS = 24 * 60 * 60 * 1000;

export type MemberRoleView = { name: string; administers: boolean };

export type WorkspaceMemberView = {
  userId: string;
  name: string | null;
  email: string;
  roles: string[];
  administers: boolean;
  memberSince: Date;
};

export type WorkspaceInvitationView = {
  id: string;
  email: string;
  roles: string[];
  invitedBy: string | null;
  /** The operator of the installation invited, not a member (#685). */
  invitedByOperator: boolean;
  createdAt: Date;
  expiresAt: Date;
};

export type WorkspaceMembersView = {
  members: WorkspaceMemberView[];
  invitations: WorkspaceInvitationView[];
  roles: MemberRoleView[];
};

const roleSelect = {
  id: true,
  name: true,
  permissions: { where: { permissionKey: ADMIN_PERMISSION }, select: { permissionKey: true } }
} as const;

type RoleRow = { id: string; name: string; permissions: { permissionKey: string }[] };

function administers(role: RoleRow) {
  return role.permissions.length > 0;
}

function hashToken(token: string) {
  return createHash("sha256").update(token, "utf8").digest("hex");
}

/** The address of an invitation link, on the instance's public URL. */
export function invitationLinkUrl(token: string) {
  const base = normalizeBaseUrl(process.env.BETTER_AUTH_URL ?? "http://localhost:3000");

  return `${base}${joinPath(token)}`;
}

/** The token's hash as stored; the token itself exists only in the link. */
export function invitationTokenHash(token: string) {
  return hashToken(token);
}

function byName<T extends { name: string }>(rows: T[]) {
  return [...rows].sort((a, b) => a.name.localeCompare(b.name));
}

/** The members, the pending invitations and the roles that can be given, of one workspace. */
export async function listWorkspaceMembers(workspaceId: string): Promise<WorkspaceMembersView> {
  const now = new Date();

  return workspaceDb(workspaceId).$transaction(async (tx) => {
    const [members, invitations, roles] = await Promise.all([
      tx.workspaceMember.findMany({
        where: { workspaceId },
        orderBy: [{ createdAt: "asc" }, { id: "asc" }],
        select: memberSelect
      }),
      tx.workspaceInvitation.findMany({
        where: { workspaceId, ...pendingInvitationWhere(now) },
        orderBy: [{ createdAt: "asc" }, { id: "asc" }],
        select: {
          id: true,
          email: true,
          createdAt: true,
          expiresAt: true,
          createdByOperator: true,
          createdBy: { select: { name: true, email: true } },
          roles: { select: { role: { select: { name: true } } } }
        }
      }),
      tx.role.findMany({ where: { workspaceId }, orderBy: { name: "asc" }, select: roleSelect })
    ]);

    return {
      members: members.map(toMemberView),
      invitations: invitations.map((invitation) => ({
        id: invitation.id,
        email: invitation.email,
        roles: invitation.roles.map(({ role }) => role.name).sort((a, b) => a.localeCompare(b)),
        invitedBy: invitation.createdBy ? invitation.createdBy.name || invitation.createdBy.email : null,
        invitedByOperator: invitation.createdByOperator,
        createdAt: invitation.createdAt,
        expiresAt: invitation.expiresAt
      })),
      roles: roles.map((role) => ({ name: role.name, administers: administers(role) }))
    };
  });
}

/** Locks the workspace's row for the rest of the transaction: member changes go one at a time. */
async function lockWorkspace(tx: Prisma.TransactionClient, workspaceId: string) {
  const rows = await tx.$queryRaw<{ id: string }[]>`SELECT "id" FROM "Workspace" WHERE "id" = ${workspaceId} FOR UPDATE`;

  if (rows.length === 0) {
    throw new Error("workspace-not-found");
  }
}

/** The named roles of the workspace, or `role-not-in-workspace` when one is not. */
async function resolveRoles(tx: Prisma.TransactionClient, workspaceId: string, roleNames: readonly string[]) {
  const names = [...new Set(roleNames.map((name) => name.trim()).filter(Boolean))];

  if (names.length === 0) {
    throw new Error("member-requires-role");
  }

  const roles = await tx.role.findMany({ where: { workspaceId, name: { in: names } }, select: roleSelect });

  if (roles.length !== names.length) {
    throw new Error("role-not-in-workspace");
  }

  return roles;
}

/** Whether the acting person's own roles in the workspace hold `admin`. */
async function actingPersonAdministers(tx: Prisma.TransactionClient, workspaceId: string, userId: string) {
  const member = await tx.workspaceMember.findUnique({
    where: { workspaceId_userId: { workspaceId, userId } },
    select: { roles: { select: { role: { select: roleSelect } } } }
  });

  return member?.roles.some(({ role }) => administers(role)) ?? false;
}

async function requireActingAdministrator(tx: Prisma.TransactionClient, workspaceId: string, userId: string) {
  if (!(await actingPersonAdministers(tx, workspaceId, userId))) {
    throw new Error("workspace-requires-admin");
  }
}

/** Members other than `exceptMemberId` whose roles hold `admin`; a deleted account does not count. */
async function otherAdministrators(tx: Prisma.TransactionClient, workspaceId: string, exceptMemberId: string) {
  return tx.workspaceMember.count({
    where: {
      workspaceId,
      id: { not: exceptMemberId },
      user: { deletedAt: null },
      roles: { some: { role: { permissions: { some: { permissionKey: ADMIN_PERMISSION } } } } }
    }
  });
}

async function findMember(tx: Prisma.TransactionClient, workspaceId: string, userId: string) {
  const member = await tx.workspaceMember.findUnique({
    where: { workspaceId_userId: { workspaceId, userId } },
    select: { id: true, roles: { select: { role: { select: roleSelect } } } }
  });

  if (!member) {
    throw new Error("member-not-found");
  }

  return { id: member.id, administers: member.roles.some(({ role }) => administers(role)) };
}

function log(event: string, fields: Record<string, string>) {
  console.log(JSON.stringify({ event, ...fields }));
}

export type MemberChangeInput = {
  workspaceId: string;
  /** Who makes the change; their own roles decide whether they may touch administration. */
  actingUserId: string;
  userId: string;
};

/**
 * Replaces a member's roles with the named roles of the workspace. Throws `member-not-found`,
 * `member-requires-role`, `role-not-in-workspace`, `workspace-requires-admin`, `last-administrator`.
 */
export async function setWorkspaceMemberRoles(
  input: MemberChangeInput & { roles: readonly string[] }
): Promise<WorkspaceMemberView> {
  const view = await workspaceDb(input.workspaceId).$transaction(async (tx) => {
    await lockWorkspace(tx, input.workspaceId);

    const member = await findMember(tx, input.workspaceId, input.userId);
    const roles = await resolveRoles(tx, input.workspaceId, input.roles);
    const willAdminister = roles.some(administers);

    // Giving administration, or changing the roles of someone who administers at all.
    if (willAdminister || member.administers) {
      await requireActingAdministrator(tx, input.workspaceId, input.actingUserId);
    }

    if (member.administers && !willAdminister && (await otherAdministrators(tx, input.workspaceId, member.id)) === 0) {
      throw new Error("last-administrator");
    }

    await tx.workspaceMemberRole.deleteMany({ where: { workspaceMemberId: member.id } });
    await tx.workspaceMemberRole.createMany({
      data: roles.map((role) => ({ workspaceMemberId: member.id, roleId: role.id }))
    });

    return readMember(tx, member.id);
  });

  log("workspace-member-roles-set", {
    workspaceId: input.workspaceId,
    actingUserId: input.actingUserId,
    userId: input.userId
  });

  return view;
}

const memberSelect = {
  createdAt: true,
  user: { select: { id: true, name: true, email: true } },
  roles: { select: { role: { select: roleSelect } } }
} as const;

type MemberRow = {
  createdAt: Date;
  user: { id: string; name: string | null; email: string };
  roles: { role: RoleRow }[];
};

function toMemberView(member: MemberRow): WorkspaceMemberView {
  const memberRoles = byName(member.roles.map(({ role }) => role));

  return {
    userId: member.user.id,
    name: member.user.name,
    email: member.user.email,
    roles: memberRoles.map(({ name }) => name),
    administers: memberRoles.some(administers),
    memberSince: member.createdAt
  };
}

async function readMember(tx: Prisma.TransactionClient, memberId: string) {
  return toMemberView(await tx.workspaceMember.findUniqueOrThrow({ where: { id: memberId }, select: memberSelect }));
}

/**
 * Takes a person out of the workspace. They lose access at their next request; what they created
 * stays. Throws `member-not-found`, `workspace-requires-admin`, `last-administrator`.
 */
export async function removeWorkspaceMember(input: MemberChangeInput) {
  await workspaceDb(input.workspaceId).$transaction(async (tx) => {
    await lockWorkspace(tx, input.workspaceId);

    const member = await findMember(tx, input.workspaceId, input.userId);

    if (member.administers) {
      await requireActingAdministrator(tx, input.workspaceId, input.actingUserId);

      if ((await otherAdministrators(tx, input.workspaceId, member.id)) === 0) {
        throw new Error("last-administrator");
      }
    }

    await tx.workspaceMember.delete({ where: { id: member.id } });
  });

  log("workspace-member-removed", {
    workspaceId: input.workspaceId,
    actingUserId: input.actingUserId,
    userId: input.userId
  });
}

export type InviteInput = {
  workspaceId: string;
  actingUserId: string;
  email: string;
  roles: readonly string[];
};

export type CreatedInvitation = {
  invitation: WorkspaceInvitationView;
  /** The link to pass on, in local identity mode only; shown this once. */
  url: string | null;
};

/**
 * Invites an email address with the named roles. In local identity mode the answer carries the
 * link, which exists only here (the token's hash is stored); in external mode there is no link and
 * the person is admitted when they arrive from the provider with that verified address. The app
 * sends no email either way. Throws `invalid-email`, `member-requires-role`, `role-not-in-workspace`,
 * `workspace-requires-admin`, `already-member`, `invitation-already-pending`.
 */
export async function inviteWorkspaceMember(input: InviteInput): Promise<CreatedInvitation> {
  const email = normalizeInvitationEmail(input.email);

  if (!email) {
    throw new Error("invalid-email");
  }

  const external = isExternalIdentity();
  const token = external ? null : randomBytes(32).toString("base64url");
  const now = new Date();

  const invitation = await workspaceDb(input.workspaceId).$transaction(async (tx) => {
    await lockWorkspace(tx, input.workspaceId);

    const roles = await resolveRoles(tx, input.workspaceId, input.roles);

    if (roles.some(administers)) {
      await requireActingAdministrator(tx, input.workspaceId, input.actingUserId);
    }

    const member = await tx.workspaceMember.findFirst({
      where: { workspaceId: input.workspaceId, user: { email: { equals: email, mode: "insensitive" } } },
      select: { id: true }
    });

    if (member) {
      throw new Error("already-member");
    }

    const pending = await tx.workspaceInvitation.findFirst({
      where: { workspaceId: input.workspaceId, email, ...pendingInvitationWhere(now) },
      select: { id: true }
    });

    if (pending) {
      throw new Error("invitation-already-pending");
    }

    return tx.workspaceInvitation.create({
      data: {
        workspaceId: input.workspaceId,
        email,
        tokenHash: token ? hashToken(token) : null,
        createdByUserId: input.actingUserId,
        createdAt: now,
        expiresAt: new Date(now.getTime() + WORKSPACE_INVITATION_LIFETIME_DAYS * DAY_MS),
        roles: { create: roles.map((role) => ({ roleId: role.id })) }
      },
      select: {
        id: true,
        email: true,
        createdAt: true,
        expiresAt: true,
        createdByOperator: true,
        createdBy: { select: { name: true, email: true } },
        roles: { select: { role: { select: { name: true } } } }
      }
    });
  });

  countUse("invitation_created", { workspaceId: input.workspaceId, work: invitation.id });
  log("workspace-invitation-created", {
    workspaceId: input.workspaceId,
    actingUserId: input.actingUserId,
    invitationId: invitation.id
  });

  return {
    invitation: {
      id: invitation.id,
      email: invitation.email,
      roles: invitation.roles.map(({ role }) => role.name).sort((a, b) => a.localeCompare(b)),
      invitedBy: invitation.createdBy ? invitation.createdBy.name || invitation.createdBy.email : null,
      invitedByOperator: invitation.createdByOperator,
      createdAt: invitation.createdAt,
      expiresAt: invitation.expiresAt
    },
    url: token ? invitationLinkUrl(token) : null
  };
}

/**
 * Cancels a pending invitation; its link stops working at once. A new one can be made for the same
 * address afterwards. Throws `invitation-not-found` for one that is not pending in this workspace.
 */
export async function cancelWorkspaceInvitation(input: {
  workspaceId: string;
  actingUserId: string;
  invitationId: string;
}) {
  const now = new Date();
  const { count } = await workspaceDb(input.workspaceId).workspaceInvitation.updateMany({
    where: { id: input.invitationId, workspaceId: input.workspaceId, ...pendingInvitationWhere(now) },
    data: { cancelledAt: now }
  });

  if (count === 0) {
    throw new Error("invitation-not-found");
  }

  log("workspace-invitation-cancelled", {
    workspaceId: input.workspaceId,
    actingUserId: input.actingUserId,
    invitationId: input.invitationId
  });
}

/** Turns a unique-index clash on a membership into `already-member`. */
export function asAlreadyMember(error: unknown): unknown {
  if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
    return new Error("already-member");
  }

  return error;
}
