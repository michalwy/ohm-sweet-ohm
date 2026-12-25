import { restOperation } from "@/server/api/rest";
import { returnPurchaseOrderItemImplementation } from "@/server/purchase-orders/purchaseOrderApi";

export const POST = restOperation(returnPurchaseOrderItemImplementation);
