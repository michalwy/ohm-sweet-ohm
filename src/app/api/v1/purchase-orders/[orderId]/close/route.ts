import { restOperation } from "@/server/api/rest";
import {
  closePurchaseOrderImplementation
} from "@/server/purchase-orders/purchaseOrderApi";

export const POST = restOperation(closePurchaseOrderImplementation);
