import "server-only";

import { implementUserOperation } from "@/server/api/execute";

import { disconnectConnectedAppOperation, listConnectedAppsOperation } from "./connectedAppOperations";
import { disconnectConnectedApp, listConnectedApps } from "./oauthServer";

/**
 * The connected-app MCP tools (#352), over the same functions as Settings → Connected apps. They act
 * on the actor's user only; the permission is checked by `executeOperation` before they run.
 */

export const listConnectedAppsImplementation = implementUserOperation(
  listConnectedAppsOperation,
  async (actor) => ({
    apps: (await listConnectedApps(actor.user.id)).map((app) => ({
      id: app.id,
      name: app.name,
      redirectHost: app.redirectHost,
      workspace: !app.allWorkspaces && app.workspaces.length === 1 ? app.workspaces[0] : null,
      allWorkspaces: app.allWorkspaces,
      workspaces: app.workspaces,
      access: app.access,
      connectedAt: app.connectedAt.toISOString(),
      lastUsedAt: app.lastUsedAt?.toISOString() ?? null
    }))
  })
);

export const disconnectConnectedAppImplementation = implementUserOperation(
  disconnectConnectedAppOperation,
  async (actor, input) => {
    await disconnectConnectedApp(actor.user.id, input.connectedAppId);

    return { disconnected: true as const };
  }
);
