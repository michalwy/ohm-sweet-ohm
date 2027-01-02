import { restFileDownload } from "@/server/api/rest";
import { openEquipmentFile } from "@/server/equipment/equipmentFiles";
import { getEquipmentFileContentOperation } from "@/server/equipment/equipmentFileEndpoints";

export const GET = restFileDownload(getEquipmentFileContentOperation, (actor, { id, fileId, version }) =>
  openEquipmentFile({ actor, equipmentId: id, fileId, version })
);
