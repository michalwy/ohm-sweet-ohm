import { z } from "zod";

import { defineOperation } from "@/server/api/operations";

/**
 * The instance administrator's workspace operations (#437) and membership operations (#438),
 * offered as `admin_…` MCP tools beside those of `adminOperations.ts`. Pure, so unit tests can load
 * it; the implementations are in `adminApi.ts`. Like every admin operation, `permission` is `null`
 * and each implementation checks that the token's user is an instance administrator, and that a
 * tool that changes anything has a token that may write.
 */

const ADMIN_ONLY = "Instance administrators only.";

const workspaceIdInput = z
  .string()
  .min(1)
  .max(64)
  .describe("The workspace's id, from admin_list_workspaces or admin_list_users.");
const userIdInput = z.string().min(1).max(64).describe("The user's id, from admin_list_users.");
const roleNamesInput = z
  .array(z.string().min(1).max(100))
  .min(1)
  .max(20)
  .describe("Role names of the workspace (see roles in admin_get_workspace), e.g. [\"owner\"], [\"editor\"], [\"reader\"].");

export const adminWorkspaceSummarySchema = z.object({
  id: z.string().describe("The workspace's id."),
  name: z.string().describe("The workspace's name."),
  slug: z.string().describe("The workspace's slug, as in its URL /w/<slug>."),
  createdAt: z.iso.datetime().describe("When the workspace was created (ISO 8601, UTC)."),
  state: z
    .enum(["active", "archived", "deleting"])
    .describe("active; archived (restorable until deleted); deleting (permanent deletion scheduled, not restorable)."),
  archivedAt: z.iso.datetime().nullable().describe("When it was archived; null when it is not."),
  deletionDueAt: z.iso
    .datetime()
    .nullable()
    .describe("When an archived workspace is due for automatic deletion; null when it is not archived."),
  deletionScheduledAt: z.iso
    .datetime()
    .nullable()
    .describe("When its permanent deletion was scheduled; null when it was not."),
  memberCount: z.number().int().describe("How many members it has."),
  bytes: z.number().int().describe("Bytes of the workspace's rows (as admin_get_storage_usage).")
});

export const adminWorkspaceSchema = adminWorkspaceSummarySchema.extend({
  roles: z.array(z.string()).describe("The workspace's role names, sorted: what a member can be given."),
  members: z
    .array(
      z.object({
        userId: z.string().describe("The member's user id."),
        email: z.string().describe("The member's email address."),
        name: z.string().nullable().describe("The member's display name; null when unset."),
        deleted: z.boolean().describe("Whether the account is deleted (restorable; admin_restore_user)."),
        roles: z.array(z.string()).describe("The member's role names, sorted."),
        administers: z.boolean().describe("Whether one of the member's roles holds the administrator permission."),
        joinedAt: z.iso.datetime().describe("When the member joined (ISO 8601, UTC).")
      })
    )
    .describe("Every member, earliest first.")
});

export const adminListWorkspacesOperation = defineOperation({
  name: "admin_list_workspaces",
  description: `${ADMIN_ONLY} Every workspace on the instance, oldest first: state (active, archived, deleting), member count and storage.`,
  permission: null,
  input: z.object({
    state: z
      .enum(["active", "archived", "all"])
      .default("all")
      .describe("active leaves archived workspaces out; archived shows only them. Default all.")
  }),
  output: z.object({ workspaces: z.array(adminWorkspaceSummarySchema).describe("The workspaces, oldest first.") })
});

export const adminGetWorkspaceOperation = defineOperation({
  name: "admin_get_workspace",
  description: `${ADMIN_ONLY} One workspace with its members (roles, whether they administer it) and the roles it has.`,
  permission: null,
  input: z.object({ workspaceId: workspaceIdInput }),
  output: adminWorkspaceSchema
});

export const adminArchiveWorkspaceOperation = defineOperation({
  name: "admin_archive_workspace",
  description: `${ADMIN_ONLY} Archive any workspace: its members can no longer open it until it is restored, and it is deleted automatically after the retention period. Nobody is notified.`,
  permission: null,
  input: z.object({ workspaceId: workspaceIdInput }),
  output: adminWorkspaceSchema
});

export const adminRestoreWorkspaceOperation = defineOperation({
  name: "admin_restore_workspace",
  description: `${ADMIN_ONLY} Restore an archived workspace, unless its permanent deletion is already scheduled.`,
  permission: null,
  input: z.object({ workspaceId: workspaceIdInput }),
  output: adminWorkspaceSchema
});

export const adminDeleteWorkspaceOperation = defineOperation({
  name: "admin_delete_workspace",
  description: `${ADMIN_ONLY} Permanently delete an archived workspace now, with everything in it — not restorable. Archive it first. confirmSlug must repeat the workspace's slug. The deletion runs in the background; the workspace shows state deleting until it is gone.`,
  permission: null,
  input: z.object({
    workspaceId: workspaceIdInput,
    confirmSlug: z.string().min(1).max(200).describe("The workspace's slug, repeated to confirm the deletion.")
  }),
  output: adminWorkspaceSchema
});

export const adminAttachUserOperation = defineOperation({
  name: "admin_attach_user",
  description: `${ADMIN_ONLY} Make an existing account a member of a workspace with the given roles. Name the account by userId or email. Refused for an archived workspace and for an account that already is a member. Nobody is notified.`,
  permission: null,
  input: z.object({
    workspaceId: workspaceIdInput,
    userId: userIdInput.optional().describe("The user's id, from admin_list_users. Give this or email."),
    email: z.string().min(3).max(320).optional().describe("The account's email address, when userId is not given."),
    roleNames: roleNamesInput.default(["owner"]).describe("Role names of the workspace to give. Default [\"owner\"].")
  }),
  output: adminWorkspaceSchema
});

export const adminSetMemberRolesOperation = defineOperation({
  name: "admin_set_member_roles",
  description: `${ADMIN_ONLY} Replace a member's roles in a workspace. A workspace always keeps a member who administers it. Refused for an archived workspace.`,
  permission: null,
  input: z.object({ workspaceId: workspaceIdInput, userId: userIdInput, roleNames: roleNamesInput }),
  output: adminWorkspaceSchema
});

export const adminDetachUserOperation = defineOperation({
  name: "admin_detach_user",
  description: `${ADMIN_ONLY} Take an account out of a workspace. Refused when it would leave the workspace without a member who administers it (its last member included); archive or delete the workspace instead. Refused for an archived workspace. Nobody is notified.`,
  permission: null,
  input: z.object({ workspaceId: workspaceIdInput, userId: userIdInput }),
  output: adminWorkspaceSchema
});
