import { restOperation } from "@/server/api/rest";
import { changeEquipmentStateImplementation } from "@/server/equipment/equipmentApi";

export const POST = restOperation(changeEquipmentStateImplementation);
