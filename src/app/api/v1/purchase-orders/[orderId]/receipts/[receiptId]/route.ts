import { restOperation } from "@/server/api/rest";
import { changePurchaseOrderReceiptDateImplementation } from "@/server/purchase-orders/purchaseOrderApi";

export const PATCH = restOperation(changePurchaseOrderReceiptDateImplementation);
