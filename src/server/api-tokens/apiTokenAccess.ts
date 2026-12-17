import "server-only";

import type { ActorResolveOptions, WorkspaceActor } from "@/server/access-control/actor";
import { openScopedConnection, type ScopedConnection } from "@/server/access-control/workspaceScope";
import { recordApiTokenUse, verifyApiToken } from "@/server/api-tokens/apiTokens";
import { prisma } from "@/server/db/prisma";

/**
 * Where a personal API token may act (#349, ADR 0032 § 3), by the same rules as a connected app
 * (`workspaceScope.ts`): its scope is a set of its user's workspaces or all of them, every call acts
 * in exactly one, and its permission set is intersected with the user's roles in the workspace of
 * the call. A token made before #349 reaches exactly the one workspace it was created for.
 */

/**
 * The connection of a raw API token: `null` for a malformed, unknown or expired token, and for one
 * whose scope reaches no active workspace of its user (archived or left) — refused like an invalid
 * token, as a token whose one workspace was archived or left always was. A token that resolves has
 * its last-used time recorded.
 */
export async function resolveApiTokenConnection(value: string): Promise<ScopedConnection | null> {
  const verified = await verifyApiToken(value);

  if (!verified) {
    return null;
  }

  const user = await prisma.user.findUnique({ where: { id: verified.userId } });

  // A deleted account's tokens are removed with the deletion (#513); this refuses it regardless.
  if (!user || user.deletedAt) {
    return null;
  }

  const connection = await openScopedConnection({
    user,
    permissions: verified.permissions,
    allWorkspaces: verified.allWorkspaces,
    workspaceIds: verified.workspaceIds,
    feedbackTriage: verified.feedbackTriage
  });

  if (connection) {
    await recordApiTokenUse(verified.tokenId);
  }

  return connection;
}

/**
 * The actor for a raw API token that reaches exactly one workspace (#273): the token's user there,
 * with the token's set intersected with the user's roles. `null` when `resolveApiTokenConnection`
 * refuses the token, and for a token that reaches several workspaces, whose callers must name one
 * (the MCP `workspace` argument, the REST workspace header). Archived workspaces are never reached,
 * whatever `allowArchived` says: workspace lifecycle actions act for the user (ADR 0032 § 3).
 */
export async function resolveTokenActor(
  value: string,
  // Kept for the callers' signature; a token never reaches an archived workspace.
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  options: ActorResolveOptions = {}
): Promise<WorkspaceActor | null> {
  const connection = await resolveApiTokenConnection(value);

  if (!connection || connection.reachable.length !== 1) {
    return null;
  }

  return connection.actorIn(connection.reachable[0].id);
}
