import { restOperation } from "@/server/api/rest";
import { getStockValueReportImplementation } from "@/server/inventory/inventoryApi";

export const GET = restOperation(getStockValueReportImplementation);
