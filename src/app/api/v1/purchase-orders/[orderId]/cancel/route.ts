import { restOperation } from "@/server/api/rest";
import {
  cancelPurchaseOrderImplementation
} from "@/server/purchase-orders/purchaseOrderApi";

export const POST = restOperation(cancelPurchaseOrderImplementation);
