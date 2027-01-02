import { restOperation } from "@/server/api/rest";
import {
  deleteEquipmentFileImplementation,
  updateEquipmentFileImplementation
} from "@/server/equipment/equipmentApi";

export const PATCH = restOperation(updateEquipmentFileImplementation);
export const DELETE = restOperation(deleteEquipmentFileImplementation);
