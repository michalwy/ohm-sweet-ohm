import { restOperation } from "@/server/api/rest";
import {
  deleteEquipmentImplementation,
  getEquipmentImplementation,
  updateEquipmentImplementation
} from "@/server/equipment/equipmentApi";

export const GET = restOperation(getEquipmentImplementation);
export const PATCH = restOperation(updateEquipmentImplementation);
export const DELETE = restOperation(deleteEquipmentImplementation);
