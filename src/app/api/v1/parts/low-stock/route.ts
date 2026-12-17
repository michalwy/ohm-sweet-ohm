import { restOperation } from "@/server/api/rest";
import { listLowStockPartsImplementation } from "@/server/parts/partsApi";

export const GET = restOperation(listLowStockPartsImplementation);
