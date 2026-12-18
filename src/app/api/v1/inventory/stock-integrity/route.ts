import { restOperation } from "@/server/api/rest";
import { getStockIntegrityReportImplementation } from "@/server/inventory/inventoryApi";

export const GET = restOperation(getStockIntegrityReportImplementation);
