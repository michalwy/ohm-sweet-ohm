import "server-only";

import type { PgBoss } from "pg-boss";

import { instanceTaskDb } from "@/server/db/prisma";
import { enqueueWorkspaceDeletion } from "@/server/workspaces/deletionQueue";
import { getRetentionDays } from "@/server/workspaces/retentionConfig";

export async function enqueueExpiredArchivedWorkspaces(boss: PgBoss): Promise<number> {
  const retentionDays = getRetentionDays();
  const cutoff = new Date(Date.now() - retentionDays * 24 * 60 * 60 * 1000);

  // The one read of the sweep: which archived workspaces are due. Nothing inside them (#554).
  const expired = await instanceTaskDb("retention-sweep").workspace.findMany({
    where: {
      archivedAt: { not: null, lte: cutoff },
      deletionScheduledAt: null
    },
    select: { id: true }
  });

  for (const { id } of expired) {
    await enqueueWorkspaceDeletion(id, "retention-expiry", boss);
  }

  return expired.length;
}
