import "server-only";

import type { Prisma } from "@/generated/prisma/client";
import { workspaceDb } from "@/server/db/prisma";

export type UnitListItem = {
  id: string;
  name: string;
  symbol: string;
  allowsFraction: boolean;
};

export async function getUnitsForWorkspace(
  workspaceId: string,
  db: Prisma.TransactionClient = workspaceDb(workspaceId)
): Promise<UnitListItem[]> {
  return db.unit.findMany({
    where: {
      workspaceId
    },
    orderBy: [{ name: "asc" }, { id: "asc" }],
    select: {
      id: true,
      name: true,
      symbol: true,
      allowsFraction: true
    }
  });
}
