import "server-only";

import type { WorkspaceActor } from "@/server/access-control/actor";
import type { ScopedConnection } from "@/server/access-control/workspaceScope";
import type { OperationError } from "@/server/api/operations";
import {
  chooseCallWorkspace,
  explainArchivedWorkspace,
  workspaceNotFoundError,
  type WorkspaceChoiceSource
} from "@/server/mcp/workspaceArgument";

/**
 * The caller in the workspace of one call (ADR 0032 § 3), for both adapters: the workspace the call
 * names (MCP's `workspace` argument, REST's `OSO-Workspace` header) or the only one the connection
 * reaches, and the caller resolved there with its roles, before the operation's own checks run.
 *
 * A call that means an archived workspace of the connection's scope is refused with that reason
 * (#586); any other workspace it does not reach is `workspace-not-found`, whether it exists or not.
 */
export async function resolveCallActor(
  connection: ScopedConnection,
  named: unknown,
  source: WorkspaceChoiceSource
): Promise<{ ok: true; actor: WorkspaceActor } | { ok: false; error: OperationError }> {
  const chosen = chooseCallWorkspace(connection.reachable, named, source);

  if (chosen.ok) {
    const actor = await connection.actorIn(chosen.workspace.id);

    if (actor) {
      return { ok: true, actor };
    }
  } else if (chosen.error.code !== "workspace-not-found") {
    return chosen;
  }

  return {
    ok: false,
    error:
      explainArchivedWorkspace(await connection.listArchived(), named, source) ??
      workspaceNotFoundError(source)
  };
}
