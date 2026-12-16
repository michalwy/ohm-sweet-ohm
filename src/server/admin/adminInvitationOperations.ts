import { z } from "zod";

import { defineOperation } from "@/server/api/operations";

/**
 * The instance administrator's sign-up invitations (#439) as `admin_…` MCP tools. Pure; the
 * implementations are in `adminApi.ts`. `permission` is `null`: each implementation checks the
 * instance administrator, and a read-write token for a change.
 */

const ADMIN_ONLY = "Instance administrators only.";

export const adminInvitationSchema = z.object({
  id: z.string().describe("The invitation's id."),
  note: z.string().nullable().describe("Who it is for; null when not noted."),
  createdAt: z.iso.datetime().describe("When it was created."),
  expiresAt: z.iso.datetime().describe("When it stops working."),
  createdByEmail: z.string().nullable().describe("Who created it; null once that account is deleted.")
});

export const adminListInvitationsOperation = defineOperation({
  name: "admin_list_invitations",
  description: `${ADMIN_ONLY} The sign-up invitations that can still be used (not used, revoked or expired), newest first.`,
  permission: null,
  input: z.object({}),
  output: z.object({ invitations: z.array(adminInvitationSchema).describe("Usable invitations, newest first.") })
});

export const adminCreateInvitationOperation = defineOperation({
  name: "admin_create_invitation",
  description: `${ADMIN_ONLY} Create a sign-up invitation: a link that lets one person create an account while registration is closed. It works once and expires after 7 days. The link is returned only now; nothing is emailed.`,
  permission: null,
  input: z.object({
    note: z.string().max(200).optional().describe("Who it is for, seen only by administrators.")
  }),
  output: adminInvitationSchema.extend({
    url: z.string().describe("The sign-up link to send to the person. Shown only once.")
  })
});

export const adminRevokeInvitationOperation = defineOperation({
  name: "admin_revoke_invitation",
  description: `${ADMIN_ONLY} Withdraw a sign-up invitation that can still be used.`,
  permission: null,
  input: z.object({ invitationId: z.string().min(1).max(64).describe("The id, from admin_list_invitations.") }),
  output: z.object({ id: z.string().describe("The revoked invitation's id.") })
});
