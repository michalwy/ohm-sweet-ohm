import { z } from "zod";

import { PERMISSIONS } from "@/server/access-control/permissions";
import { defineOperation } from "@/server/api/operations";

import { API_TOKEN_ACCESS_LEVELS } from "./apiTokenPermissions";

/**
 * The user's personal API tokens in MCP (#352): listing them and revoking one, as Settings → API
 * tokens does. Pure, so unit tests can load it; the implementations are in `apiTokenApi.ts`.
 *
 * The owner, 2026-12-16 (ADR 0032 § 6): **a token can never create a token**, so there is no create
 * operation, and **no credential is ever returned** — a token's value exists only once, when the
 * signed-in user creates it in the app. Tokens are the user's own, across all their workspaces, as
 * the Settings page lists them. Listing is `workspace:read`; revoking changes data and is
 * `workspace:write`, which a read-only token or connection does not hold (the same rule as the
 * admin tools' writes, `requireInstanceAdminActor`).
 */

const workspaceRefSchema = z.object({
  id: z.string().describe("The workspace's id."),
  name: z.string().describe("The workspace's name."),
  slug: z.string().describe("The workspace's slug, as in its URL /w/<slug>.")
});

export const apiTokenSummarySchema = z.object({
  id: z.string().describe("The token's id (not its value, which is never shown again)."),
  name: z.string().describe("The name the user gave the token."),
  workspace: workspaceRefSchema
    .nullable()
    .describe("The workspace the token works in when it was given exactly one; null when it reaches several or all."),
  allWorkspaces: z
    .boolean()
    .describe("True: the token reaches every workspace of the user, including ones created or joined later."),
  workspaces: z
    .array(workspaceRefSchema)
    .describe("The workspaces the token was given, in the order chosen; empty when allWorkspaces is true."),
  access: z.enum(API_TOKEN_ACCESS_LEVELS).describe("read-only, read-write or custom."),
  permissions: z
    .array(z.enum(PERMISSIONS))
    .describe("The token's own permission set, before the intersection with the user's roles."),
  createdAt: z.iso.datetime().describe("When the token was created (ISO 8601, UTC)."),
  expiresAt: z.iso.datetime().nullable().describe("When the token expires; null when it never does."),
  lastUsedAt: z.iso.datetime().nullable().describe("When the token was last used (to the minute); null when never."),
  status: z
    .enum(["active", "expired", "workspace-archived", "no-access"])
    .describe("Whether the token is accepted now: active, expired, workspace-archived when every workspace it reaches is archived, or no-access when the user is a member of none of them.")
});

export const listApiTokensOperation = defineOperation({
  name: "list_api_tokens",
  description:
    "The user's personal API tokens, in every workspace, newest first — what Settings → API tokens lists: name, workspaces, access, expiry, last use and status. Never a token's value. Tokens are created only by the user in the app.",
  permission: "workspace:read",
  input: z.object({}),
  output: z.object({ tokens: z.array(apiTokenSummarySchema).describe("The tokens, newest first.") })
});

export const revokeApiTokenOperation = defineOperation({
  name: "revoke_api_token",
  description:
    "Revoke one of the user's API tokens, by its id from list_api_tokens: it stops working at once. This cannot be undone. Revoking the token this connection uses ends this connection. Needs a connection that may write. Errors: api-token-not-found.",
  permission: "workspace:write",
  input: z.object({
    tokenId: z.string().min(1).max(64).describe("The token's id, from list_api_tokens.")
  }),
  output: z.object({ revoked: z.literal(true).describe("The token was revoked.") })
});
