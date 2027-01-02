import { sendEquipmentFile } from "@/server/equipment/equipmentFileRoutes";

export const dynamic = "force-dynamic";

type Context = { params: Promise<{ workspaceSlug: string; equipmentId: string; fileId: string }> };

/** A file of an equipment record, for its page (#897). */
export async function GET(request: Request, { params }: Context) {
  return sendEquipmentFile(request, await params);
}

export const HEAD = GET;
