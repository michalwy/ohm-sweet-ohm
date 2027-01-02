import { restFileUpload, restOperation } from "@/server/api/rest";
import { listEquipmentFilesImplementation } from "@/server/equipment/equipmentApi";
import { addEquipmentFileFromBodyOperation } from "@/server/equipment/equipmentFileEndpoints";
import { addEquipmentFile } from "@/server/equipment/equipmentFiles";

export const GET = restOperation(listEquipmentFilesImplementation);
export const POST = restFileUpload(addEquipmentFileFromBodyOperation, (actor, { id, name }, file) =>
  addEquipmentFile({ actor, equipmentId: id, name, ...file })
);
