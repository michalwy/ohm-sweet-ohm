import { restOperation } from "@/server/api/rest";
import { undoPurchaseOrderReceiptImplementation } from "@/server/purchase-orders/purchaseOrderApi";

export const POST = restOperation(undoPurchaseOrderReceiptImplementation);
