import { restOperation } from "@/server/api/rest";
import { undoPurchaseOrderReturnImplementation } from "@/server/purchase-orders/purchaseOrderApi";

export const POST = restOperation(undoPurchaseOrderReturnImplementation);
