import { z } from "zod";

import { defineOperation } from "@/server/api/operations";

/**
 * Workspace members and invitations (#58). Pure, so unit tests and the OpenAPI document can load
 * it; the implementations are in `memberApi.ts`, the rules in `workspaceMembers.ts`.
 *
 * Listing needs `members:read`, every change `members:write`. Giving or taking a role that holds
 * `admin` — inviting with one, setting one, changing or removing a member who holds one — also needs
 * the user's own administrative role in the workspace (`workspace-requires-admin`), and a workspace
 * always keeps an administrator (`last-administrator`).
 */

const rolesInput = z
  .array(z.string().min(1).max(200))
  .min(1)
  .max(50)
  .describe("Role names (list_workspace_members has them).");

export const memberSchema = z.object({
  userId: z.string(),
  name: z.string().nullable(),
  email: z.string(),
  roles: z.array(z.string()),
  administers: z.boolean(),
  memberSince: z.iso.datetime()
});

export const invitationSchema = z.object({
  id: z.string(),
  email: z.string(),
  roles: z.array(z.string()),
  invitedBy: z.string().nullable().describe("null when that account is gone or the operator invited."),
  invitedByOperator: z.boolean(),
  createdAt: z.iso.datetime(),
  expiresAt: z.iso.datetime()
});

export const listWorkspaceMembersOperation = defineOperation({
  name: "list_workspace_members",
  description:
    "Members, pending invitations, and the roles to give; administers: holds admin.",
  permission: "members:read",
  input: z.object({}),
  output: z.object({
    members: z.array(memberSchema),
    invitations: z.array(invitationSchema),
    roles: z.array(z.object({ name: z.string(), administers: z.boolean() }))
  })
});

export const inviteWorkspaceMemberOperation = defineOperation({
  name: "invite_workspace_member",
  description:
    "Invites an address for 7 days. No email is sent: pass on the single-use link (shown only now); with an external sign-in provider there is none and the verified address is admitted.",
  permission: "members:write",
  input: z.object({
    email: z.string().min(3).max(254),
    roles: rolesInput
  }),
  output: z.object({
    invitation: invitationSchema,
    url: z.string().nullable()
  })
});

export const cancelWorkspaceInvitationOperation = defineOperation({
  name: "cancel_workspace_invitation",
  description: "Cancels a pending invitation and its link.",
  permission: "members:write",
  input: z.object({ invitationId: z.string().min(1) }),
  output: z.object({ cancelled: z.literal(true) })
});

export const setWorkspaceMemberRolesOperation = defineOperation({
  name: "set_workspace_member_roles",
  description: "Replaces a member's roles with the named ones.",
  permission: "members:write",
  input: z.object({
    userId: z.string().min(1),
    roles: rolesInput
  }),
  output: memberSchema
});

export const removeWorkspaceMemberOperation = defineOperation({
  name: "remove_workspace_member",
  description:
    "Removes a member at once; what they created stays.",
  permission: "members:write",
  input: z.object({ userId: z.string().min(1) }),
  output: z.object({ removed: z.literal(true) })
});
