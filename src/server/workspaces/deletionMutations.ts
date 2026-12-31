import "server-only";

import type { Prisma } from "@/generated/prisma/client";
import { workspaceDb } from "@/server/db/prisma";
import { moveApiTokensOffWorkspace } from "@/server/api-tokens/apiTokens";
import { moveOAuthGrantsOffWorkspace } from "@/server/oauth/oauthServer";
import { deleteDomainRows } from "@/server/workspaces/domainRows";

export async function executeWorkspaceDeletion(
  workspaceId: string,
  triggeredBy: string
): Promise<void> {
  const workspace = await workspaceDb(workspaceId).workspace.findUnique({
    where: { id: workspaceId },
    select: { deletionScheduledAt: true }
  });

  if (!workspace) {
    console.log(
      JSON.stringify({ event: "workspace-deletion-skipped", reason: "already-deleted", workspaceId })
    );
    return;
  }

  if (!workspace.deletionScheduledAt) {
    console.log(
      JSON.stringify({ event: "workspace-deletion-skipped", reason: "not-scheduled", workspaceId })
    );
    return;
  }

  const start = performance.now();

  await workspaceDb(workspaceId).$transaction((tx) => deleteWorkspaceRows(tx, workspaceId));

  const durationMs = Math.round(performance.now() - start);
  console.log(
    JSON.stringify({ event: "workspace-deleted", workspaceId, triggeredBy, durationMs })
  );
}

/**
 * Deletes a workspace and everything in it, inside the caller's transaction. Shared by the
 * scheduled deletion above and the admin panel's immediate deletion (#324), so both remove exactly
 * the same rows.
 */
export async function deleteWorkspaceRows(
  tx: Prisma.TransactionClient,
  workspaceId: string
): Promise<void> {
  // workspace.delete() at the end cascades only what remains.
  await deleteDomainRows(tx, workspaceId);

  // A connected app that reaches other workspaces too must survive (#348): its pre-#348 column
  // cascades with the workspace it names, so it is moved to another workspace of its scope first.
  await moveOAuthGrantsOffWorkspace(tx, workspaceId);
  // The same for a personal API token that reaches other workspaces too (#349).
  await moveApiTokensOffWorkspace(tx, workspaceId);

  // Delete the workspace; remaining workspace-scoped tables (WorkspaceMember, Role,
  // ExchangeRate, integrations, etc.) are cleaned up by their CASCADE relations.
  await tx.workspace.delete({ where: { id: workspaceId } });
}
