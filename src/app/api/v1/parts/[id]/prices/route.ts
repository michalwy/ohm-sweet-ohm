import { restOperation } from "@/server/api/rest";
import { getPartPricesImplementation, setPartPriceImplementation } from "@/server/parts/supplierPricesApi";

export const GET = restOperation(getPartPricesImplementation);
export const PUT = restOperation(setPartPriceImplementation);
