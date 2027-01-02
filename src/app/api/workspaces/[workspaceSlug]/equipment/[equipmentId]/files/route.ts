import { receiveEquipmentFile } from "@/server/equipment/equipmentFileRoutes";

export const dynamic = "force-dynamic";

/** Adds a file to an equipment record, from its page (#897). */
export async function POST(
  request: Request,
  { params }: { params: Promise<{ workspaceSlug: string; equipmentId: string }> }
) {
  return receiveEquipmentFile(request, await params);
}
