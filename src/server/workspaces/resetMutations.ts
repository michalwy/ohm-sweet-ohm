import "server-only";

import { workspaceDb } from "@/server/db/prisma";
import { deleteDomainRows } from "@/server/workspaces/domainRows";

export async function wipeDomainData(workspaceId: string): Promise<void> {
  await workspaceDb(workspaceId).$transaction((tx) => deleteDomainRows(tx, workspaceId));
}
