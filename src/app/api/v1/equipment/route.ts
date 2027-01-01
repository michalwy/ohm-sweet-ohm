import { restOperation } from "@/server/api/rest";
import { createEquipmentImplementation, listEquipmentImplementation } from "@/server/equipment/equipmentApi";

export const GET = restOperation(listEquipmentImplementation);
export const POST = restOperation(createEquipmentImplementation);
