import "server-only";

import { implementUserOperation } from "@/server/api/execute";
import { getRegistrationState, setRegistrationOpen, type RegistrationState } from "@/server/auth/registration";

import {
  adminDeleteUserDataOperation,
  adminDeleteUserOperation,
  adminGetStockIntegrityOperation,
  adminGetRegistrationOperation,
  adminGetStorageUsageOperation,
  adminGetUserOperation,
  adminListUsersOperation,
  adminRestoreUserOperation,
  adminSetRegistrationOpenOperation
} from "./adminOperations";
import { getStorageUsage } from "./adminStorage";
import { assertSlugConfirmed } from "./adminActionCore";
import {
  adminCreateInvitationOperation,
  adminListInvitationsOperation,
  adminRevokeInvitationOperation
} from "./adminInvitationOperations";
import {
  createSignUpInvitation,
  listUsableSignUpInvitations,
  revokeSignUpInvitation,
  type SignUpInvitationSummary
} from "@/server/auth/signUpInvitations";
import {
  adminArchiveWorkspaceOperation,
  adminAttachUserOperation,
  adminDeleteWorkspaceOperation,
  adminDetachUserOperation,
  adminGetWorkspaceOperation,
  adminListWorkspacesOperation,
  adminRestoreWorkspaceOperation,
  adminSetMemberRolesOperation
} from "./adminWorkspaceOperations";
import {
  adminArchiveWorkspace,
  adminAttachUser,
  adminDeleteWorkspace,
  adminDetachUser,
  adminRestoreWorkspace,
  adminSetMemberRoles,
  getAdminWorkspace,
  listAdminWorkspaces,
  type AdminWorkspace,
  type AdminWorkspaceSummary
} from "./adminWorkspaces";
import {
  deleteAdminUser,
  deleteAdminUserData,
  deleteAdminUserPermanently,
  getAdminUser,
  listAdminUsers,
  restoreAdminUser,
  type AdminUser
} from "./adminUsers";
import { requireInstanceAdminActor } from "./instanceAdmin";
import { getStockIntegrityReport } from "./stockIntegrity";

/** The admin MCP tools' implementations (#324); each checks the instance administrator first. */

export function toAdminUserOutput(user: AdminUser) {
  return {
    ...user,
    createdAt: user.createdAt.toISOString(),
    deletedAt: user.deletedAt?.toISOString() ?? null,
    purgeAt: user.purgeAt?.toISOString() ?? null
  };
}

export function toRegistrationOutput(state: RegistrationState) {
  return { ...state, updatedAt: state.updatedAt?.toISOString() ?? null };
}

export const adminListUsersImplementation = implementUserOperation(adminListUsersOperation, async (actor, input) => {
  await requireInstanceAdminActor(actor, { write: false });

  return { users: (await listAdminUsers(input.state)).map(toAdminUserOutput) };
});

export const adminGetUserImplementation = implementUserOperation(adminGetUserOperation, async (actor, input) => {
  await requireInstanceAdminActor(actor, { write: false });

  return toAdminUserOutput(await getAdminUser(input.userId));
});

export const adminDeleteUserImplementation = implementUserOperation(
  adminDeleteUserOperation,
  async (actor, input) => {
    await requireInstanceAdminActor(actor, { write: true });

    if (input.permanently) {
      return { ...(await deleteAdminUserPermanently(actor.user.id, input.userId)), purgeAt: null };
    }

    const user = await deleteAdminUser(actor.user.id, input.userId);

    return { deletedWorkspaces: [], userDeleted: false, purgeAt: user.purgeAt?.toISOString() ?? null };
  }
);

export const adminRestoreUserImplementation = implementUserOperation(adminRestoreUserOperation, async (actor, input) => {
  await requireInstanceAdminActor(actor, { write: true });

  return toAdminUserOutput(await restoreAdminUser(actor.user.id, input.userId));
});

export const adminDeleteUserDataImplementation = implementUserOperation(
  adminDeleteUserDataOperation,
  async (actor, input) => {
    await requireInstanceAdminActor(actor, { write: true });

    return deleteAdminUserData(actor.user.id, input.userId);
  }
);

export const adminGetStorageUsageImplementation = implementUserOperation(
  adminGetStorageUsageOperation,
  async (actor) => {
    await requireInstanceAdminActor(actor, { write: false });

    return getStorageUsage();
  }
);

export const adminGetRegistrationImplementation = implementUserOperation(
  adminGetRegistrationOperation,
  async (actor) => {
    await requireInstanceAdminActor(actor, { write: false });

    return toRegistrationOutput(await getRegistrationState());
  }
);

export const adminSetRegistrationOpenImplementation = implementUserOperation(
  adminSetRegistrationOpenOperation,
  async (actor, input) => {
    await requireInstanceAdminActor(actor, { write: true });

    return toRegistrationOutput(await setRegistrationOpen(input.open, actor.user.id));
  }
);

export const adminGetStockIntegrityImplementation = implementUserOperation(
  adminGetStockIntegrityOperation,
  async (actor, input) => {
    await requireInstanceAdminActor(actor, { write: false });

    return getStockIntegrityReport({ workspaceId: input.workspaceId });
  }
);

function iso(date: Date | null) {
  return date?.toISOString() ?? null;
}

export function toAdminWorkspaceSummaryOutput(workspace: AdminWorkspaceSummary) {
  return {
    id: workspace.id,
    name: workspace.name,
    slug: workspace.slug,
    createdAt: workspace.createdAt.toISOString(),
    state: workspace.state,
    archivedAt: iso(workspace.archivedAt),
    deletionDueAt: iso(workspace.deletionDueAt),
    deletionScheduledAt: iso(workspace.deletionScheduledAt),
    memberCount: workspace.memberCount,
    bytes: workspace.bytes
  };
}

export function toAdminWorkspaceOutput(workspace: AdminWorkspace) {
  return {
    ...toAdminWorkspaceSummaryOutput(workspace),
    roles: workspace.roles,
    members: workspace.members.map((member) => ({ ...member, joinedAt: member.joinedAt.toISOString() }))
  };
}

export const adminListWorkspacesImplementation = implementUserOperation(
  adminListWorkspacesOperation,
  async (actor, input) => {
    await requireInstanceAdminActor(actor, { write: false });

    return { workspaces: (await listAdminWorkspaces(input.state)).map(toAdminWorkspaceSummaryOutput) };
  }
);

export const adminGetWorkspaceImplementation = implementUserOperation(
  adminGetWorkspaceOperation,
  async (actor, input) => {
    await requireInstanceAdminActor(actor, { write: false });

    return toAdminWorkspaceOutput(await getAdminWorkspace(input.workspaceId));
  }
);

export const adminArchiveWorkspaceImplementation = implementUserOperation(
  adminArchiveWorkspaceOperation,
  async (actor, input) => {
    await requireInstanceAdminActor(actor, { write: true });

    return toAdminWorkspaceOutput(await adminArchiveWorkspace(actor.user.id, input.workspaceId));
  }
);

export const adminRestoreWorkspaceImplementation = implementUserOperation(
  adminRestoreWorkspaceOperation,
  async (actor, input) => {
    await requireInstanceAdminActor(actor, { write: true });

    return toAdminWorkspaceOutput(await adminRestoreWorkspace(actor.user.id, input.workspaceId));
  }
);

export const adminDeleteWorkspaceImplementation = implementUserOperation(
  adminDeleteWorkspaceOperation,
  async (actor, input) => {
    await requireInstanceAdminActor(actor, { write: true });
    await assertSlugConfirmed(input.workspaceId, input.confirmSlug);

    return toAdminWorkspaceOutput(await adminDeleteWorkspace(actor.user.id, input.workspaceId));
  }
);

export const adminAttachUserImplementation = implementUserOperation(
  adminAttachUserOperation,
  async (actor, input) => {
    await requireInstanceAdminActor(actor, { write: true });

    return toAdminWorkspaceOutput(await adminAttachUser(actor.user.id, input));
  }
);

export const adminSetMemberRolesImplementation = implementUserOperation(
  adminSetMemberRolesOperation,
  async (actor, input) => {
    await requireInstanceAdminActor(actor, { write: true });

    return toAdminWorkspaceOutput(await adminSetMemberRoles(actor.user.id, input));
  }
);

export const adminDetachUserImplementation = implementUserOperation(
  adminDetachUserOperation,
  async (actor, input) => {
    await requireInstanceAdminActor(actor, { write: true });

    return toAdminWorkspaceOutput(await adminDetachUser(actor.user.id, input));
  }
);

function toInvitationOutput(invitation: SignUpInvitationSummary) {
  return { ...invitation, createdAt: invitation.createdAt.toISOString(), expiresAt: invitation.expiresAt.toISOString() };
}

export const adminListInvitationsImplementation = implementUserOperation(
  adminListInvitationsOperation,
  async (actor) => {
    await requireInstanceAdminActor(actor, { write: false });

    return { invitations: (await listUsableSignUpInvitations()).map(toInvitationOutput) };
  }
);

export const adminCreateInvitationImplementation = implementUserOperation(
  adminCreateInvitationOperation,
  async (actor, input) => {
    await requireInstanceAdminActor(actor, { write: true });

    const { invitation, url } = await createSignUpInvitation(actor.user.id, input.note ?? null);

    return { ...toInvitationOutput(invitation), url };
  }
);

export const adminRevokeInvitationImplementation = implementUserOperation(
  adminRevokeInvitationOperation,
  async (actor, input) => {
    await requireInstanceAdminActor(actor, { write: true });
    await revokeSignUpInvitation(actor.user.id, input.invitationId);

    return { id: input.invitationId };
  }
);
