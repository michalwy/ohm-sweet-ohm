import { z } from "zod";

import { defineOperation } from "@/server/api/operations";

import { OAUTH_GRANT_ACCESS_LEVELS } from "./oauthValues";

/**
 * The user's connected apps in MCP (#352): listing them and disconnecting one, as Settings →
 * Connected apps does. Pure, so unit tests can load it; the implementations are in
 * `connectedAppApi.ts`. No OAuth credential (client secret, code or token) is ever returned (the
 * owner, 2026-12-16, ADR 0032 § 6). Listing is `workspace:read`; disconnecting changes data and is
 * `workspace:write`, which a read-only token or connection does not hold.
 */

const connectedAppWorkspaceSchema = z.object({
  id: z.string().describe("The workspace's id."),
  name: z.string().describe("The workspace's name."),
  slug: z.string().describe("The workspace's slug, as in its URL /w/<slug>.")
});

export const connectedAppSchema = z.object({
  id: z.string().describe("The connection's id, for disconnect_connected_app."),
  name: z.string().describe("The app's name, as it registered itself."),
  redirectHost: z.string().describe("The host the app signs in through; empty when unknown."),
  workspace: connectedAppWorkspaceSchema
    .nullable()
    .describe(
      "The workspace the app was given access to, when it was given exactly one; null when it reaches several or all (see workspaces and allWorkspaces)."
    ),
  allWorkspaces: z
    .boolean()
    .describe("Whether the app reaches every workspace of the user, including ones created or joined later."),
  workspaces: z
    .array(connectedAppWorkspaceSchema)
    .describe("The workspaces the app was given access to, oldest membership first; empty when it reaches all of them."),
  access: z.enum(OAUTH_GRANT_ACCESS_LEVELS).describe("read-only or read-write."),
  connectedAt: z.iso.datetime().describe("When the user approved the app (ISO 8601, UTC)."),
  lastUsedAt: z.iso.datetime().nullable().describe("When the app last used OSO (to the minute); null when never.")
});

export const listConnectedAppsOperation = defineOperation({
  name: "list_connected_apps",
  description:
    "The apps the user has connected to OSO (such as a claude.ai connector), newest first — what Settings → Connected apps lists: name, the workspaces it reaches, access, when connected and last used.",
  permission: "workspace:read",
  input: z.object({}),
  output: z.object({ apps: z.array(connectedAppSchema).describe("The connected apps, newest first.") })
});

export const disconnectConnectedAppOperation = defineOperation({
  name: "disconnect_connected_app",
  description:
    "Disconnect one of the user's connected apps, by its id from list_connected_apps: its access ends at once and it must be approved again to reconnect. Disconnecting the app this connection belongs to ends this connection. Needs a connection that may write. Errors: connected-app-not-found.",
  permission: "workspace:write",
  input: z.object({
    connectedAppId: z.string().min(1).max(64).describe("The connection's id, from list_connected_apps.")
  }),
  output: z.object({ disconnected: z.literal(true).describe("The app was disconnected.") })
});
