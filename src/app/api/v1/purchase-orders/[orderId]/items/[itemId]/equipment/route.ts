import { restOperation } from "@/server/api/rest";
import {
  addReceivedItemToEquipmentImplementation,
  undoAddReceivedItemToEquipmentImplementation
} from "@/server/purchase-orders/purchaseOrderApi";

export const POST = restOperation(addReceivedItemToEquipmentImplementation);
export const DELETE = restOperation(undoAddReceivedItemToEquipmentImplementation);
