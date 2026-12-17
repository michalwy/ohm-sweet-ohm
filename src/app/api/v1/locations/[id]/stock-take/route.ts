import { restOperation } from "@/server/api/rest";
import { postStockTakeImplementation } from "@/server/inventory/inventoryApi";

export const POST = restOperation(postStockTakeImplementation);
