import "server-only";

import { workspaceDb } from "@/server/db/prisma";

export async function archiveWorkspace(workspaceId: string): Promise<void> {
  await workspaceDb(workspaceId).workspace.update({
    where: { id: workspaceId },
    data: { archivedAt: new Date() }
  });
}

export async function restoreWorkspace(workspaceId: string): Promise<void> {
  await workspaceDb(workspaceId).workspace.update({
    where: { id: workspaceId },
    data: { archivedAt: null }
  });
}
