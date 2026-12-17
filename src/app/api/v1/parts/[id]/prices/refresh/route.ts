import { restOperation } from "@/server/api/rest";
import { refreshPartPricesImplementation } from "@/server/parts/supplierPricesApi";

export const POST = restOperation(refreshPartPricesImplementation);
