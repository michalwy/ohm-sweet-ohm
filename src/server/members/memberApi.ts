import "server-only";

import { implementOperation } from "@/server/api/execute";
import {
  cancelWorkspaceInvitationOperation,
  inviteWorkspaceMemberOperation,
  listWorkspaceMembersOperation,
  removeWorkspaceMemberOperation,
  setWorkspaceMemberRolesOperation
} from "@/server/members/memberOperations";
import {
  cancelWorkspaceInvitation,
  inviteWorkspaceMember,
  listWorkspaceMembers,
  removeWorkspaceMember,
  setWorkspaceMemberRoles,
  type WorkspaceInvitationView,
  type WorkspaceMemberView
} from "@/server/members/workspaceMembers";

/**
 * The member operations (#58), over the same domain functions as the server actions in
 * `memberActions.ts`. Every call acts in the actor's workspace; `executeOperation` checks the
 * operation's permission, and the domain functions check the user's own roles where administration
 * is given or taken.
 */

function toMemberOutput(member: WorkspaceMemberView) {
  return { ...member, memberSince: member.memberSince.toISOString() };
}

function toInvitationOutput(invitation: WorkspaceInvitationView) {
  return {
    ...invitation,
    createdAt: invitation.createdAt.toISOString(),
    expiresAt: invitation.expiresAt.toISOString()
  };
}

export const listWorkspaceMembersImplementation = implementOperation(listWorkspaceMembersOperation, async (actor) => {
  const view = await listWorkspaceMembers(actor.workspace.id);

  return {
    members: view.members.map(toMemberOutput),
    invitations: view.invitations.map(toInvitationOutput),
    roles: view.roles
  };
});

export const inviteWorkspaceMemberImplementation = implementOperation(
  inviteWorkspaceMemberOperation,
  async (actor, input) => {
    const created = await inviteWorkspaceMember({
      workspaceId: actor.workspace.id,
      actingUserId: actor.user.id,
      email: input.email,
      roles: input.roles
    });

    return { invitation: toInvitationOutput(created.invitation), url: created.url };
  }
);

export const cancelWorkspaceInvitationImplementation = implementOperation(
  cancelWorkspaceInvitationOperation,
  async (actor, input) => {
    await cancelWorkspaceInvitation({
      workspaceId: actor.workspace.id,
      actingUserId: actor.user.id,
      invitationId: input.invitationId
    });

    return { cancelled: true as const };
  }
);

export const setWorkspaceMemberRolesImplementation = implementOperation(
  setWorkspaceMemberRolesOperation,
  async (actor, input) =>
    toMemberOutput(
      await setWorkspaceMemberRoles({
        workspaceId: actor.workspace.id,
        actingUserId: actor.user.id,
        userId: input.userId,
        roles: input.roles
      })
    )
);

export const removeWorkspaceMemberImplementation = implementOperation(
  removeWorkspaceMemberOperation,
  async (actor, input) => {
    await removeWorkspaceMember({ workspaceId: actor.workspace.id, actingUserId: actor.user.id, userId: input.userId });

    return { removed: true as const };
  }
);
